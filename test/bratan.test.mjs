import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';

const fakeBratan = `#!${process.execPath}\n` + String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  appendFileSync('requests.jsonl', JSON.stringify({ method, params }) + '\n');
  const reply = { jsonrpc: '2.0', id };
  if (method === 'initialize') {
    reply.result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'synthetic-bratan', version: '1.0.0' } };
  } else if (method === 'tools/call' && params.name === 'get_chat_history') {
    const { chat, before_id: beforeId } = params.arguments;
    const ids = beforeId ? [200, 199] : Array.from({ length: 200 }, (_, index) => 400 - index);
    const messages = ids.map((id) => ({ id, chat_id: Number(chat), out: id % 2 === 0,
      text: 'Реплика ' + id, media: id === 400 ? 'photo' : null }));
    reply.result = { content: [], structuredContent: { chat_id: Number(chat), count: messages.length, messages } };
  } else {
    reply.error = { code: -32601, message: 'Unexpected tool or method' };
  }
  process.stdout.write(JSON.stringify(reply) + '\n');
}
`;

test('Bratan history is read-only and bound to the configured actor, shop, and Telegram peer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-test-bratan-'));
  let app;
  try {
    const command = join(directory, 'fake-bratan.mjs');
    await writeFile(command, fakeBratan, { mode: 0o700 });
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: join(directory, 'db'),
      WATSON_BRATAN_COMMAND: command, WATSON_BRATAN_DIRECTORY: directory, WATSON_BRATAN_ORG: 'kurs',
      WATSON_BRATAN_ACTOR: 'lead', BRATAN_TOKEN: 'synthetic-test-token' });
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const peer = '-1001234567890';
    const scope = { org: 'kurs', chat: digest('weba:' + peer + ':main') };
    const knowledge = new Knowledge(app.store, settings);
    const shop = settings.orgs.get(scope.org);
    knowledge.register(shop, shop.storeRef);

    async function request(path, body, key = fixtureKeys.lead) {
      const response = await fetch(origin + '/api/v1/' + path, { method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    }
    const history = (extra, key) => request('telegram/history', { ...scope, peer, ...extra }, key);
    const error = ({ status, data }) => [status, data.code];
    const archiveLog = join(directory, 'requests.jsonl');

    assert.deepEqual(error(await history()), [409, 'knowledge_missing']);
    const id = randomUUID();
    const source = Buffer.from('Курс для начинающих. Первое занятие длится 45 минут.');
    await knowledge.upload(shop, { id, name: 'Курс.txt', mime: 'text/plain', size: source.length,
      offset: 0, data: source.toString('base64') });

    assert.deepEqual(error(await history({}, fixtureKeys.kurs)), [403, 'telegram_scope']);
    assert.deepEqual(error(await history({ org: 'ateliye' })), [403, 'telegram_scope']);
    assert.deepEqual(error(await history({ peer: '-1001234567891' })), [403, 'telegram_chat']);
    assert.deepEqual(error(await history({ peer: 'channel-name' })), [400, 'invalid_input']);
    assert.deepEqual(error(await history({ tool: 'send_message' })), [400, 'invalid_input']);
    await assert.rejects(readFile(archiveLog), { code: 'ENOENT' });
    assert.equal((await request('context', scope)).data.telegramHistory, true);
    assert.equal((await request('context', scope, fixtureKeys.kurs)).data.telegramHistory, undefined);

    const first = await history();
    assert.equal(first.status, 200);
    assert.equal(first.data.nextBeforeId, 201);
    assert.deepEqual(first.data.messages.map(({ id }) => id), Array.from({ length: 200 }, (_, index) => 201 + index));
    assert.deepEqual(first.data.messages.at(-1), { id: 400, role: 'staff', text: 'Реплика 400', media: 'photo' });

    const second = await history({ beforeId: first.data.nextBeforeId });
    assert.equal(second.status, 200);
    assert.equal(second.data.nextBeforeId, null);
    assert.deepEqual(second.data.messages, [
      { id: 199, role: 'buyer', text: 'Реплика 199' }, { id: 200, role: 'staff', text: 'Реплика 200' }
    ]);

    knowledge.manage(shop, { sourceId: id, action: 'disable' });
    assert.deepEqual(error(await history()), [409, 'knowledge_missing']);
    const toolCalls = (await readFile(archiveLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
      .filter(({ method }) => method === 'tools/call');
    assert.deepEqual(toolCalls.map(({ params }) => params), [
      { name: 'get_chat_history', arguments: { chat: peer, limit: 200 } },
      { name: 'get_chat_history', arguments: { chat: peer, limit: 200, before_id: 201 } }
    ]);
  } finally {
    await app?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
