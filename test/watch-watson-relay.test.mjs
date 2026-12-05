import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { watchRelay } from '../tools/watch-watson-relay.mjs';

const integrator = 'https://watson-fixture.invalid';
const key = 'synthetic-state-credential-for-watcher-test';
const origin = (number) => `https://watcher-test-${number}.tunnelmole.net`;

async function listener() {
  const server = createServer();
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return server;
}

const close = (server) => new Promise((done) => server.close(done));

test('the watcher retries publishing, rotates the owned children and releases both ports', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'watson-relay-watcher-'));
  t.after(() => rm(temporary, { force: true, recursive: true }));
  const [local, ingress] = await Promise.all([listener(), listener()]);
  const localPort = local.address().port;
  const publicPort = ingress.address().port;
  const envFile = join(temporary, 'relay.env');
  const tunnel = join(temporary, 'tunnel.mjs');
  const launches = join(temporary, 'launches');
  const stopSecond = join(temporary, 'stop-second');
  const env = [
    'APP_MODE=fixture', 'MODEL_PROVIDER=fixture', `APP_PORT=${localPort}`, `APP_PUBLIC_PORT=${publicPort}`,
    `CONFIG_DIR=${JSON.stringify(temporary)}`, 'APP_BUSINESSES_FILE=organizations.json',
    `DATA_DIR=${JSON.stringify(join(temporary, 'local'))}`, `WATSON_STATE_DIRECTORY=${JSON.stringify(temporary)}`,
    `WATSON_STATE_BRIDGE_KEY=${key}`, 'WATCHER_ADMIN=synthetic-admin-credential-for-watcher-test',
    'APP_ALLOWED_ORIGINS=', 'MODEL_CODEX_URL=', 'OTMETKA_MODEL_BRIDGE_KEY=', 'OTMETKA_CODEX_BRIDGE=0'
  ].join('\n');
  try {
    await Promise.all([
      writeFile(envFile, env),
      writeFile(join(temporary, 'organizations.json'), JSON.stringify({
        organizations: [{ id: 'qa', name: 'QA', catalog: 'catalog.json', storeRef: 'fixture-qa', environment: 'test', tokenEnv: 'WATCHER_SHOP' }],
        staff: [{ id: 'qa', name: 'QA', tokenEnv: 'WATCHER_ADMIN', memberships: { qa: { role: 'admin', chats: '*' } } }]
      })),
      writeFile(tunnel, String.raw`import { once } from 'node:events';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
const probe = createConnection({ host: '127.0.0.1', port: Number(process.argv[2]) });
await once(probe, 'connect');
probe.destroy();
const launches = ${JSON.stringify(launches)};
const previous = existsSync(launches) ? readFileSync(launches, 'utf8').trim().split('\n').length : 0;
appendFileSync(launches, process.pid + '\n');
console.log('https://watcher-test-' + (previous + 1) + '.tunnelmole.net ⟶ http://localhost:' + process.argv[2]);
setInterval(() => { if (previous === 1 && existsSync(${JSON.stringify(stopSecond)})) process.exit(0); }, 10);
`)
    ]);
    await assert.rejects(watchRelay(envFile, tunnel, integrator), /Relay port \d+ is unavailable/u);
    await assert.rejects(readFile(launches), { code: 'ENOENT' });
  } finally {
    await Promise.all([close(local), close(ingress)]);
  }

  const shutdown = new AbortController();
  const verification = Promise.withResolvers();
  const publications = [];
  const healthy = new Set();
  let firstOriginFailures = 0;
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    if (url.pathname === '/healthz') {
      if (url.origin === origin(1) && publications.length === 2) {
        firstOriginFailures++;
        return new Response(null, { status: 502 });
      }
      const request = httpGet({ hostname: '127.0.0.1', port: publicPort, path: '/healthz',
        headers: { Host: url.host }, signal: options.signal });
      const [response] = await once(request, 'response');
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      if (response.statusCode === 200) healthy.add(url.origin);
      return new Response(Buffer.concat(chunks), { status: response.statusCode });
    }
    const body = JSON.parse(options.body);
    publications.push({ address: url.href, method: options.method, origin: body.origin,
      authorized: options.headers.Authorization === 'Bearer ' + key, healthy: healthy.has(body.origin) });
    if (publications.length === 1) return new Response(null, { status: 503 });
    if (body.origin === origin(2)) await writeFile(stopSecond, 'exit');
    if (body.origin === origin(3)) verification.resolve();
    return new Response(null, { status: 204 });
  });

  const watcher = watchRelay(envFile, tunnel, integrator, { signal: shutdown.signal, interval: 25, restartDelay: 25 });
  try {
    await Promise.race([verification.promise, watcher.then(() => assert.fail('Watcher stopped early')),
      pause(12_000, undefined, { ref: false }).then(() => assert.fail('Expected rotation did not complete'))]);
  } finally {
    shutdown.abort();
    await watcher;
  }
  assert.deepEqual(publications, [origin(1), origin(1), origin(2), origin(3)].map((origin) => ({
    address: integrator + '/api/v1/internal/relay', method: 'PUT', origin, authorized: true, healthy: true
  })));
  assert.equal(firstOriginFailures, 2);
  const children = (await readFile(launches, 'utf8')).trim().split('\n').map(Number);
  assert.equal(children.length, 3);
  for (const pid of children) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  for (const port of [localPort, publicPort]) {
    const socket = createServer();
    await once(socket.listen(port, '127.0.0.1'), 'listening');
    await close(socket);
  }
  assert.equal(await readFile(envFile, 'utf8'), env);
});
