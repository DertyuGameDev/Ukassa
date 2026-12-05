import assert from 'node:assert/strict';
import test from 'node:test';
import { remoteState } from '../server/remote-state.mjs';

const origin = 'http://127.0.0.1:49175';
const key = 'fixture-remote-snapshot-test-key-0000';
const missing = () => Response.json({ code: 'snapshot_missing' }, { status: 404 });

test('only the relay missing-snapshot response opens an empty state', async (t) => {
  let reply = missing;
  const methods = [];
  t.mock.method(globalThis, 'fetch', async (_url, { method }) => {
    methods.push(method);
    return reply();
  });

  const live = remoteState(origin, key, 'live');
  const demo = remoteState(origin, key, 'fixture', { demo: 'a'.repeat(32) });
  assert.equal(await live.read(), null);
  assert.equal(await demo.read(), null);

  const invalidMisses = [
    () => new Response('<html>Unknown tunnel</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    () => new Response('{"code":"snapshot_missing"}', { status: 404 }),
    () => Response.json({ code: 'route_missing' }, { status: 404 }),
    () => new Response('{', { status: 404, headers: { 'Content-Type': 'application/json' } })
  ];
  for (const invalid of invalidMisses) {
    reply = invalid;
    await assert.rejects(live.read(), { code: 'REMOTE_STATE_HTTP_404' });
    await assert.rejects(demo.read(), { code: 'REMOTE_STATE_HTTP_404' });
    await assert.rejects(live.acquire(), { code: 'REMOTE_STATE_HTTP_404' });
  }
  assert.deepEqual(new Set(methods), new Set(['GET']));
});

test('remote snapshot acquisition rereads the newest state after a CAS conflict', async (t) => {
  const current = Buffer.from('snapshot created by another writer');
  const final = Buffer.from('updated snapshot');
  const requests = [];
  const replies = [missing(), new Response(null, { status: 412 }),
    Response.json({ data: current.toString('base64'), lease: null, etag: 'current' }),
    Response.json({ etag: 'leased' }), Response.json({ etag: 'finished' })];
  t.mock.method(globalThis, 'fetch', async (_url, { method, body }) => {
    requests.push({ method, ...(body && { input: JSON.parse(body) }) });
    return replies.shift();
  });

  const state = remoteState(origin, key, 'live');
  const writer = await state.acquire();
  assert.deepEqual(writer.data, current);
  await writer.finish(final);
  assert.deepEqual(requests.map(({ method }) => method), ['GET', 'PUT', 'GET', 'PUT', 'PUT']);
  assert.equal(requests[1].input.etag, undefined);
  assert.equal(requests[3].input.etag, 'current');
  assert.deepEqual(requests[4].input, { etag: 'leased', data: final.toString('base64'), lease: null });
});
