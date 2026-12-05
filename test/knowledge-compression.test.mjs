import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assistantTask } from '../server/assistant.mjs';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';
import { focusTableSource, salesEvidence } from '../server/sales-evidence.mjs';
import { salesDialogue, salesFactTarget } from '../server/sales-dialogue.mjs';

const price = '8 760 ₽';
const term = '16 недель';
const coverage = 'Отмена рейса, задержка багажа и утрата багажа';
const otherRows = (start) => Array.from({ length: 125 }, (_, index) => {
  const number = start + index;
  return `Полис Север Плюс ${number};Покрытие;Облако вариантов ${number} и отдельное условие для сравнения`;
});

test('a late price keeps its row when earlier records fit the same product and keywords', () => {
  const name = 'Тарифы.csv';
  const catalogue = ['Продукт;Параметр;Значение', ...Array.from({ length: 10 }, (_, index) =>
    `Полис Север;Описание;Правила, от которых зависит, сколько стоит оформление ${index}.`),
  'Полис Север;Цена;' + price].join('\n');
  const dialogue = salesDialogue({ messages: [{ role: 'buyer', text: 'Полис «Север» сколько стоит?' }] });
  const excerpt = focusTableSource(name, catalogue, { dialogue, target: salesFactTarget(dialogue), limit: 6000,
    rank: (text) => Number(text.includes('сколько стоит')), truncated: false });
  assert(salesEvidence([{ name, excerpt }]).some(({ kind, quote }) => kind === 'price' && quote === price));
});

test('model request keeps exact terms of one product from the beginning, middle and end of a catalogue', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-compact-knowledge-'));
  const codexBin = join(directory, 'codex-fixture');
  const promptFile = join(directory, 'prompt.json');
  const requests = [];
  let app;
  const bridge = createServer(async (req, res) => {
    const raw = Buffer.concat(await Array.fromAsync(req));
    const message = JSON.parse(raw);
    requests.push({ raw, ...message });
    const result = await assistantTask({ provider: 'codex', codexBin, timeout: 5000 }, message.task, message.input);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
  });

  try {
    await writeFile(codexBin, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const input = readFileSync(0, 'utf8');
writeFileSync(${JSON.stringify(promptFile)}, input);
const { facts } = JSON.parse(input);
const selected = facts.filter(({quote}) => ${JSON.stringify([price, term, coverage])}.includes(quote));
const text = JSON.stringify({ summary: 'Вопрос об условиях.', recommendation: 'Сверьте условия.',
  draft: selected.map(({statement, text}) => statement || text).join(' '), callOpening: '', orderRequested: false,
  evidence: selected.map(({sourceIndex, quote}) => ({sourceIndex, quote})) });
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
console.log(JSON.stringify({ type: 'turn.completed' }));
`, { mode: 0o700 });
    await once(bridge.listen(0, '127.0.0.1'), 'listening');
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: join(directory, 'app') });
    const org = settings.orgs.get('kurs');
    settings.conversationModel = { provider: 'codex', codexUrl: 'http://127.0.0.1:' + bridge.address().port,
      timeout: 8000, key: 'local-fixture' };
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    knowledge.register(org, org.storeRef);
    const csv = ['Продукт;Параметр;Значение', 'Полис Север;Цена;' + price, ...otherRows(1),
      'Полис Север;Срок;' + term, ...otherRows(126), 'Полис Север;Покрытие;' + coverage].join('\n');
    assert(csv.length < 24_000);

    async function request(path, data) {
      const response = await fetch(origin + '/api/v1/' + path, { method: 'POST', headers: {
        authorization: 'Bearer ' + fixtureKeys.lead, 'content-type': 'application/json'
      }, body: JSON.stringify({ org: org.id, ...data }) });
      const result = await response.json();
      assert.equal(response.status, 200, path + ' · ' + (result.code || ''));
      return result;
    }
    async function upload(name, mime, bytes) {
      const id = randomUUID();
      await request('knowledge/file', { id, name, mime, size: bytes.length, offset: 0, data: bytes.toString('base64') });
      return id;
    }

    const id = await upload('Тарифы.csv', 'text/csv', Buffer.from(csv));
    await upload('Дополнительные условия.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      await readFile(new URL('./fixtures/demo-sports-policy.xlsx', import.meta.url)));
    const initial = await request('context', { chat: digest('knowledge-compression'), refreshKnowledge: true });
    const reply = await request('conversation', { chat: digest('knowledge-compression'), phase: 'reply', includeEvidence: true,
      messages: [{ role: 'buyer', text: 'Полис «Север» сколько стоит, каков срок действия и что входит в покрытие?' }],
      summaries: [], complete: true });
    const prompt = await readFile(promptFile, 'utf8');
    const wire = requests.at(-1);
    t.diagnostic(JSON.stringify({ contextChars: wire.input.contextMarkdown.length,
      modelInputBytes: Buffer.byteLength(prompt), relayInputBytes: wire.raw.length }));
    assert.match(wire.input.contextMarkdown, /Тарифы\.csv · таблица/u);
    assert.match(wire.input.contextMarkdown, /Дополнительные условия\.xlsx · таблица/u);
    assert.doesNotMatch(wire.input.contextMarkdown, /Продукт;Параметр|Лист XLSX:|Отмена рейса|Север Плюс/u);
    assert.doesNotMatch(prompt, /Север Плюс|Облако вариантов/u);
    assert(!wire.raw.includes('Облако вариантов 250'));
    assert(wire.input.contextMarkdown.length < 500);
    assert(Buffer.byteLength(prompt) < 6_000);
    assert(wire.raw.length < 6_000);
    for (const quote of [price, term, coverage]) {
      assert(reply.draft.includes(quote));
      assert(reply.evidence.some((item) => item.source === 'Тарифы.csv' && item.quote === quote));
    }
    assert(!reply.draft.includes('Север Плюс'));
    assert.equal((await request('context', { chat: digest('knowledge-compression'), refreshKnowledge: true })).knowledge.revision,
      initial.knowledge.revision);
    assert.equal(Buffer.from((await request('knowledge/download', { id, offset: 0 })).data, 'base64').toString(), csv);
  } finally {
    await app?.stop();
    if (bridge.listening) await new Promise((resolve) => bridge.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
