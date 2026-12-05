import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assistantTask, conversationChecks, conversationEvidence } from '../server/assistant.mjs';

const fixture = { provider: 'fixture' };

async function reply(question, sources, knowledge) {
  const input = { business: 'Учебный магазин', complete: true, summaries: [], sources, knowledge,
    messages: [{ role: 'buyer', text: question }] };
  const result = await assistantTask(fixture, 'conversationReply', input);
  const evidence = conversationEvidence(sources, result.evidence, knowledge);
  return { ...result, evidence, checks: conversationChecks(sources, input, evidence, knowledge) };
}

test('conflicting price is withheld even when the legacy parser finds it, with other evidence retained', async () => {
  const product = 'Рисунок';
  const productId = 'drawing';
  const original = 'Курс «Рисунок» стоит 1490 ₽.';
  const updated = 'Курс «Рисунок» стоит 1590 ₽.';
  const duration = 'Курс «Рисунок» длится 45 минут.';
  const sources = [{ name: 'Прайс.txt', excerpt: original + '\n' + duration }, { name: 'Каталог.txt', excerpt: updated }];
  const price = { kind: 'price', sourceIndex: 0, quote: original, text: original, value: '1490 ₽', product, productId,
    context: product, locator: { sourceId: 'original', versionId: 'v1', row: 2 } };
  const term = { kind: 'duration', sourceIndex: 0, quote: duration, text: duration, value: '45 минут', product, productId,
    context: product, locator: { sourceId: 'original', versionId: 'v1', row: 3 } };
  const knowledge = { productId, cases: [], facts: [price, term], conflicts: [{ kind: 'price', product, alternatives: [
    { sourceIndex: 0, quote: original, value: '1490 ₽', locator: price.locator },
    { sourceIndex: 1, quote: updated, value: '1590 ₽', locator: { sourceId: 'catalog', versionId: 'v2', row: 4 } }
  ] }] };
  const result = await reply('Сколько стоит курс «Рисунок» и сколько он длится?', sources, knowledge);
  assert.match(result.draft, /пока не могу подтвердить цену/iu);
  assert.doesNotMatch(result.draft, /1490|1590/u);
  assert.match(result.draft, /45 минут/u);
  assert.match(result.recommendation, /1\s490\s*₽ и 1\s590\s*₽/u);
  assert.deepEqual(result.evidence.map(({ quote, locator }) => [quote, locator.row]), [[duration, 3], [original, 2], [updated, 4]]);
  assert.deepEqual(result.checks.map(({ status, locator }) => [status, locator?.row]), [['missing', undefined], ['confirmed', 3]]);
  assert.equal(result.orderRequested, false);
});

test('an indexed case can supply a client question, while exact source text gates the case', async () => {
  const quote = 'В учебном примере не установлено, была ли травма во время тренировки.';
  const ask = 'Травма произошла во время тренировки или после неё?';
  const locator = { row: 8, column: 'Почему', recordId: 'S08' };
  const sources = [{ name: 'Ситуации.csv', excerpt: quote }];
  const example = { sourceIndex: 0, caseId: 'S08', productId: 'sport', product: 'Страхование для спорта',
    situation: 'Травма около спортзала. Момент получения травмы не установлен.', decision: 'Нужно уточнить', quote, ask, locator };
  const knowledge = { productId: 'sport', facts: [], cases: [example], conflicts: [] };
  const result = await reply('Как быть, если травмировался возле спортзала?', sources, knowledge);
  assert.match(result.draft, /Пока не могу подтвердить/iu);
  assert.ok(result.draft.endsWith(ask));
  assert.deepEqual(result.evidence, [{ source: 'Ситуации.csv', quote, locator }]);
  assert.equal(result.checks[0].locator.recordId, 'S08');

  const instruction = 'Уточните момент получения травмы.';
  const manager = await reply('Как быть, если травмировался возле спортзала?', sources,
    { ...knowledge, cases: [{ ...example, ask: instruction }] });
  assert.equal(manager.recommendation, instruction);
  assert.doesNotMatch(manager.draft, /Уточните/u);

  const unavailable = await reply('Как быть, если травмировался возле спортзала?', sources,
    { ...knowledge, cases: [{ ...example, quote: 'Этот текст отсутствует в источнике.' }] });
  assert.equal(unavailable.evidence.length, 0);
  assert.ok(!unavailable.draft.includes(ask));
});

test('an unknown-cause pipe case is not used for a known cause or a generic flood inquiry', async () => {
  const quote = 'Для разбора нужно понять, связан ли залив с разовым событием или с исключением по износу.';
  const ask = 'Что установили про причину разрыва и состояние трубы?';
  const locator = { row: 9, column: 'Почему', recordId: 'A08' };
  const sources = [{ name: 'Ситуации.csv', excerpt: quote }];
  const knowledge = { productId: 'apartment', facts: [], conflicts: [], cases: [{ sourceIndex: 0, caseId: 'A08',
    productId: 'apartment', product: 'Страхование квартиры', situation: 'Прорвало трубу, причина неизвестна.',
    decision: 'Нужно уточнить', quote, ask, locator }] };
  const ambiguous = await reply('В квартире прорвало трубу. Причина разрыва и состояние трубы пока неизвестны. Покрывается ли залив?', sources, knowledge);
  assert.ok(ambiguous.draft.endsWith(ask));
  assert.deepEqual(ambiguous.evidence, [{ source: 'Ситуации.csv', quote, locator }]);

  for (const question of ['В квартире прорвало трубу из-за износа, покрывается ли?', 'Будет ли покрываться залив квартиры?']) {
    const result = await reply(question, sources, knowledge);
    assert.ok(!result.draft.includes(ask));
    assert.equal(result.evidence.length, 0);
  }
});

test('independent sports risks survive case guidance and an unscoped checked rule reaches Codex', async () => {
  const product = 'Страхование для спорта';
  const productId = 'sport';
  const conditions = [
    ['coverage', 'Травма на любительской тренировке', 'Покрытие'],
    ['exclusions', 'Профессиональные соревнования', 'Исключения'],
    ['price', '690 ₽', 'Стоимость'],
    ['limit', '50 000 ₽', 'Лимит выплаты']
  ];
  const rule = 'По одному лимиту сумму выплаты определить нельзя.';
  const example = 'Тренировка подходит. Травма на профессиональном турнире исключена.';
  const sources = [{ name: 'Условия.txt', excerpt: conditions.map(([, quote]) => quote).join('\n') },
    { name: 'Правила.md', excerpt: rule }, { name: 'Ситуации.csv', excerpt: example }];
  const facts = conditions.map(([kind, quote, label]) => ({ sourceIndex: 0, quote, text: label + ' — ' + quote,
    value: quote, kind, product, productId, context: product }));
  facts.push({ sourceIndex: 1, quote: rule, text: rule, kind: 'rule' });
  const selectedCase = { sourceIndex: 2, caseId: 'S08', quote: example, product, productId,
    situation: 'Два эпизода с одним человеком. Вывих на любительской тренировке и травма на профессиональном турнире.',
    decision: 'Нужно уточнить', ask: 'Когда произошла травма?' };
  const question = 'Один вывих на любительской тренировке. Второй на профессиональном турнире. Оба случая пройдут? Сколько стоит полис и какой максимум по покрытию?';
  const knowledge = { productId, facts, cases: [selectedCase], conflicts: [] };
  for (const decision of ['Нужно уточнить', 'Разобрать отдельно']) {
    const result = await reply(question, sources, { ...knowledge, cases: [{ ...selectedCase, decision }] });
    const conditionsOnly = result.checks.filter(({ quote }) => quote !== example);
    assert.deepEqual(conditionsOnly.map(({ status, quote }) => [status, quote]),
      conditions.map(([, quote]) => ['confirmed', quote]));
  }

  const directory = await mkdtemp(join(tmpdir(), 'watson-indexed-rule-'));
  try {
    const codexBin = join(directory, 'codex-fixture');
    const captured = join(directory, 'prompt.json');
    await writeFile(codexBin, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const input = readFileSync(0, 'utf8');
writeFileSync(${JSON.stringify(captured)}, input);
const { facts, sourceFacts } = JSON.parse(input);
const rule = sourceFacts.find(({ kind }) => kind === 'rule');
const evidence = [...facts, rule].map(({ sourceIndex, quote }) => ({ sourceIndex, quote }));
const text = JSON.stringify({ summary: 'Два эпизода.', recommendation: 'Сверьте условия.',
  draft: 'Травма на тренировке покрывается. Профессиональные соревнования исключены. Полис стоит 690 ₽. Лимит 50 000 ₽. По одному лимиту сумму выплаты определить нельзя.',
  orderRequested: false, callOpening: '', evidence });
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
console.log(JSON.stringify({ type: 'turn.completed' }));
`, { mode: 0o700 });
    const result = await assistantTask({ provider: 'codex', codexBin, timeout: 5000 }, 'conversationReply',
      { business: 'Учебный магазин', messages: [{ role: 'buyer', text: question }], summaries: [], complete: true, sources, knowledge });
    const prompt = JSON.parse(await readFile(captured, 'utf8'));
    assert.equal(prompt.caseGuide, undefined);
    assert.equal(prompt.sourceFacts.find(({ kind }) => kind === 'rule')?.quote, rule);
    assert.ok(result.evidence.some(({ quote }) => quote === rule));
    assert.match(result.draft, /сумму выплаты определить нельзя/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
