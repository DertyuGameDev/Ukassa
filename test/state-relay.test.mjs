import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { KB_CHUNK_BYTES } from '../server/knowledge.mjs';
import { STATE_CHUNK_PATH, StateRelay } from '../server/state-relay.mjs';

test('relay persists snapshot leases and enforces compare-and-swap between connections', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-state-relay-'));
  let relay = new StateRelay(directory);
  const peer = new StateRelay(directory);
  try {
    assert.equal(await relay.read(), null);
    const lease = { id: randomUUID(), until: Date.now() + 90_000 };
    const locked = await relay.write({ data: null, lease });
    assert.deepEqual(await peer.read(), { data: null, lease, etag: locked.etag });
    await assert.rejects(peer.write({ data: null, lease: null }), { status: 412 });
    await assert.rejects(peer.write({ data: 'invalid base64', lease: null, etag: locked.etag }), { status: 400 });

    const snapshots = ['first', 'second'].map((value) => Buffer.from(value).toString('base64'));
    const outcomes = await Promise.allSettled([relay, peer].map((connection, index) =>
      connection.write({ data: snapshots[index], lease: null, etag: locked.etag })));
    const winner = outcomes.findIndex(({ status }) => status === 'fulfilled');
    assert.notEqual(winner, -1);
    assert.equal(outcomes[1 - winner].reason?.status, 412);

    relay.close();
    relay = new StateRelay(directory);
    assert.deepEqual(await relay.read(), { data: snapshots[winner], lease: null, etag: outcomes[winner].value.etag });
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(join(directory, 'relay.sqlite'))).mode & 0o777, 0o600);
  } finally {
    relay.close();
    peer.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('relay only accepts scoped immutable knowledge chunks and preserves exact bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-state-chunks-'));
  const relay = new StateRelay(directory);
  const shop = '111111';
  const id = randomUUID();
  const inputs = [Buffer.from('first'), Buffer.from('second')];
  try {
    assert.ok(STATE_CHUNK_PATH.test('/private/state/knowledge/' + shop + '/' + id + '/' + KB_CHUNK_BYTES));
    assert.equal(STATE_CHUNK_PATH.test('/private/state/knowledge/' + shop + '/' + id + '/00'), false);
    await assert.rejects(relay.loadChunk(shop, id, KB_CHUNK_BYTES), { status: 404 });
    await assert.rejects(relay.saveChunk('shop', id, 0, inputs[0]), { status: 400 });
    await assert.rejects(relay.saveChunk(shop, id, 1, inputs[0]), { status: 400 });

    const outcomes = await Promise.allSettled(inputs.map((data) => relay.saveChunk(shop, id, KB_CHUNK_BYTES, data)));
    const winner = outcomes.findIndex(({ status }) => status === 'fulfilled');
    assert.notEqual(winner, -1);
    assert.equal(outcomes[1 - winner].reason?.status, 409);
    await relay.saveChunk(shop, id, KB_CHUNK_BYTES, inputs[winner]);
    assert.deepEqual(await relay.loadChunk(shop, id, KB_CHUNK_BYTES), inputs[winner]);
    await assert.rejects(relay.loadChunk('222222', id, KB_CHUNK_BYTES), { status: 404 });
  } finally {
    relay.close();
    await rm(directory, { recursive: true, force: true });
  }
});
