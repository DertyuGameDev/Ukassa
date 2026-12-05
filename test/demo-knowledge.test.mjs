import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digest, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { createDemoHandler } from '../server/demo-hosted.mjs';
import { KB_CHUNK_BYTES, KB_DEMO_FILE_BYTES, KB_DEMO_VERSIONS } from '../server/knowledge.mjs';
import { remoteState } from '../server/remote-state.mjs';

test('hosted demo imports multiple batches and chunked files with scoped storage and expiry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-demo-import-'));
  const relayDirectory = join(directory, 'relay');
  const key = 'fixture-relay-key-demo-import-test-only';
  let relay, demo, database;
  const server = createServer((request, response) => {
    if (request.url.startsWith('/private/state/')) return relay.handlePublic(request, response);
    demo(request, response).then((handled) => {
      if (!handled) response.writeHead(404).end();
    }).catch(() => response.writeHead(500).end());
  });
  try {
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const settings = { ...await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: join(directory, 'app') }),
      publicOrigin: origin };
    relay = makeApplication({ ...settings, stateRelay: { directory: relayDirectory, hash: digest(key) } });
    const stateFor = (sid) => remoteState(origin, key, 'fixture', { demo: sid });
    let external = false;
    demo = createDemoHandler(settings, { secret: 'fixture-demo-import-signing-secret', stateFor(sid) {
      const state = stateFor(sid);
      return external ? state : { read: state.read, write: state.write };
    } });

    async function call(path, body, token) {
      const response = await fetch(origin + '/api/v1/' + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json() };
    }
    async function json(path, body, token) {
      const { status, data } = await call(path, body, token);
      assert.equal(status, 200, path + ' · ' + (data.code || data.message || ''));
      return data;
    }
    async function register() {
      const { token } = await json('demo/login', {});
      const { organizations: [organization] } = await json('session', undefined, token);
      const { id: org, shopId } = organization;
      await json('knowledge/register', { org, shopId }, token);
      return { token, org, shopId, sid: shopId.slice('fixture-'.length) };
    }
    function uploadPart(scope, { id, name, size }, bytes, offset = 0) {
      const mime = name.endsWith('.txt') ? 'text/plain' : name.endsWith('.xlsx')
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/octet-stream';
      return call('knowledge/file', { org: scope.org, shopId: scope.shopId, id, name, size,
        mime, offset, data: bytes.toString('base64') }, scope.token);
    }
    async function upload(scope, name, bytes, id = randomUUID()) {
      for (let offset = 0; offset < bytes.length;) {
        const { status, data } = await uploadPart(scope, { id, name, size: bytes.length },
          bytes.subarray(offset, offset + KB_CHUNK_BYTES), offset);
        assert.equal(status, 200, name + ' · ' + (data.code || data.message || ''));
        assert.equal(data.received, Math.min(offset + KB_CHUNK_BYTES, bytes.length));
        assert.equal(data.complete, data.received === bytes.length);
        offset = data.received;
      }
      return id;
    }
    async function download(scope, id) {
      const parts = [];
      for (let offset = 0; ;) {
        const part = await json('knowledge/download', { org: scope.org, id, offset }, scope.token);
        parts.push(Buffer.from(part.data, 'base64'));
        if (part.complete) return Buffer.concat(parts);
        offset = part.received;
      }
    }

    const first = await register();
    const legacy = Buffer.from('Правила исходной демо-базы.');
    const legacyId = await upload(first, 'Старая версия.txt', legacy);
    const workbook = await readFile(new URL('./fixtures/demo-sports-policy.xlsx', import.meta.url));
    const legacyXlsx = await upload(first, 'Старая таблица.xlsx', workbook);
    const inlineState = stateFor(first.sid);
    const previous = await inlineState.read();
    const legacyDatabasePath = join(directory, 'legacy.sqlite');
    await writeFile(legacyDatabasePath, previous.data);
    const legacyDatabase = new DatabaseSync(legacyDatabasePath);
    let updated;
    try {
      updated = legacyDatabase.prepare('SELECT updated FROM knowledge_files WHERE id = ?').get(legacyXlsx).updated;
      legacyDatabase.prepare("UPDATE knowledge_files SET excerpt = '' WHERE id = ?").run(legacyXlsx);
      legacyDatabase.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { legacyDatabase.close(); }
    const emptyTag = await inlineState.write(await readFile(legacyDatabasePath), previous.etag);
    assert(emptyTag);
    external = true;
    const recovered = await json('knowledge', { org: first.org }, first.token);
    assert(recovered.sourceNames.includes('Старая таблица.xlsx'));
    const recoveredVersion = recovered.sources.find(({ id }) => id === legacyXlsx).versions[0];
    assert.equal(recoveredVersion.indexed, 1);
    assert.equal(recoveredVersion.updated, updated);
    assert.notEqual((await inlineState.read()).etag, emptyTag);
    assert.deepEqual(await download(first, legacyXlsx), workbook);
    const modernXlsx = await upload(first, 'Условия полисов.xlsx', workbook);
    const withXlsx = await json('knowledge', { org: first.org }, first.token);
    assert.equal(withXlsx.sources.find(({ id }) => id === modernXlsx).versions[0].indexed, 1);
    assert.deepEqual(await download(first, modernXlsx), workbook);
    const advice = await json('conversation', {
      org: first.org, chat: digest('xlsx-import-fixture'), phase: 'reply', summaries: [], complete: true, includeEvidence: true,
      messages: [{ role: 'buyer', text: 'Что входит в покрытие «Страхование для спорта»?' }]
    }, first.token);
    assert.match(advice.draft, /любительских тренировках/iu);
    assert(advice.checks.some(({ label, status }) => label === 'Покрытие' && status === 'confirmed'));
    for (const prefix of ['Условия', 'Правила']) {
      for (let index = 0; index < 10; index++) {
        await upload(first, prefix + ' ' + index + '.txt', Buffer.from('Документ ' + index + ' доступен в магазине.'));
      }
    }
    const binary = Buffer.alloc(KB_CHUNK_BYTES * 2 + 19, 51);
    binary.fill(33, KB_CHUNK_BYTES);
    const largeId = await upload(first, 'Многокусковый файл.bin', binary);
    const replay = await uploadPart(first, { id: largeId, name: 'Многокусковый файл.bin', size: binary.length },
      binary.subarray(0, KB_CHUNK_BYTES));
    assert.deepEqual(replay, { status: 200, data: { received: binary.length, complete: true } });
    assert.equal((await uploadPart(first, { id: largeId, name: 'Многокусковый файл.bin', size: binary.length },
      Buffer.alloc(KB_CHUNK_BYTES, 99))).data.code, 'file_offset');
    assert.deepEqual(await download(first, largeId), binary);
    assert.deepEqual(await download(first, legacyId), legacy);
    assert.equal((await json('knowledge', { org: first.org }, first.token)).sources.length, 24);
    assert((await stateFor(first.sid).read()).data.length < binary.length);

    const firstChunk = Buffer.alloc(KB_CHUNK_BYTES);
    assert.equal((await uploadPart(first, { id: randomUUID(), name: 'Слишком большой.bin', size: KB_DEMO_FILE_BYTES + 1 },
      firstChunk)).data.code, 'demo_file_size');
    for (let index = 0; index < 2; index++) {
      assert.equal((await uploadPart(first, { id: randomUUID(), name: 'В процессе ' + index + '.bin', size: KB_DEMO_FILE_BYTES },
        firstChunk)).status, 200);
    }
    assert.equal((await uploadPart(first, { id: randomUUID(), name: 'Превышение квоты.bin', size: KB_DEMO_FILE_BYTES },
      firstChunk)).data.code, 'demo_storage_limit');
    await upload(first, 'Маленький файл после отказа.txt', Buffer.from('Маленький файл загрузился.'));
    const current = await json('knowledge', { org: first.org }, first.token);
    const versions = current.sources.reduce((total, { versions }) => total + versions.length, 0);
    for (let index = versions; index < KB_DEMO_VERSIONS; index++) {
      await upload(first, 'Дополнительный источник ' + index + '.txt', Buffer.from('Сведения источника ' + index + '.'));
    }
    assert.equal((await uploadPart(first, { id: randomUUID(), name: 'Сверх лимита.txt', size: 1 },
      Buffer.from('x'))).data.code, 'demo_file_limit');

    const second = await register();
    assert.deepEqual((await json('knowledge', { org: second.org }, second.token)).sources, []);
    assert.equal((await call('knowledge/download', { org: second.org, id: largeId, offset: 0 }, second.token)).status, 404);
    await assert.rejects(stateFor(second.sid).loadKnowledgeChunk(first.shopId, largeId, 0), { code: 'REMOTE_STATE_CHUNK_PATH' });
    const crossed = await call('knowledge/file', { org: second.org, shopId: first.shopId, id: randomUUID(),
      name: 'Чужой.txt', mime: 'text/plain', size: 1, offset: 0, data: 'eA==' }, second.token);
    assert.equal(crossed.status, 403);
    assert.equal(crossed.data.code, 'shop_scope');
    const otherBytes = Buffer.from('Данные второго магазина.');
    await upload(second, 'Объект второго магазина.txt', otherBytes, largeId);
    assert.deepEqual(await download(second, largeId), otherBytes);
    assert.deepEqual(await download(first, largeId), binary);
    const privateChunk = await fetch(origin + '/private/state/knowledge/' + first.shopId + '/' + largeId + '/0');
    assert.equal(privateChunk.status, 401);
    await privateChunk.text();

    database = new DatabaseSync(join(relayDirectory, 'relay.sqlite'));
    const count = (sid) => database.prepare('SELECT count(*) AS total FROM demo_chunks WHERE sid = ?').get(sid).total;
    assert(count(first.sid) > 20);
    database.prepare('UPDATE demo_snapshots SET updated = 0 WHERE sid = ?').run(first.sid);
    assert.equal(await stateFor(first.sid).loadKnowledgeChunk(first.shopId, largeId, 0), null);
    await upload(second, 'Следующий объект.txt', Buffer.from('Демо-магазин остаётся активным.'));
    assert.equal(count(first.sid), 0);
    assert.equal(count(second.sid), 2);
  } finally {
    database?.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await relay?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
