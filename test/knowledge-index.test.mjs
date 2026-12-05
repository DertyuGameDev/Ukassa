import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { indexKnowledgeSource, salesEvidence } from '../server/sales-evidence.mjs';
import { xlsxDocumentSource } from '../server/xlsx-source.mjs';

const reference = { id: 'version-1', sourceId: 'source-1' };
const anchor = { versionId: reference.id, sourceId: reference.sourceId };
const index = (name, excerpt, truncated) => indexKnowledgeSource({ name, excerpt, ...reference, truncated });
const legacyFacts = (source) => salesEvidence([source]).map(({ sourceIndex, ...fact }) => fact);
const plainFacts = (facts) => facts.map(({ productId, locator, available, ...fact }) => fact);

test('SQL and SQLite facts preserve tariff keys, availability, aliases and exact source quotes', () => {
  for (const kind of ['SQL', 'SQLite']) {
    const name = kind === 'SQL' ? 'Тарифы.sql' : 'Тарифы.sqlite3';
    const excerpt = [
      `Таблица ${kind}: tariffs`,
      'tariff_id\tshop_id\tname\tpremium_kopecks\tcurrency\tterm_days\tlimit_kopecks\tavailable',
      'sport\tshop-test\tСтрахование для спорта\t69000\tRUB\t30\t5000000\t1',
      'gadget\tshop-test\tСтрахование гаджета\t129000\tRUB\t30\t2000000\tfalse',
      'apartment\tshop-test\tСтрахование квартиры\t139000\tRUB\t30\t4000000\tunknown',
      '', `Таблица ${kind}: tariff_aliases`, 'tariff_id\talias', 'sport\tСпорт', 'gadget\tТелефон'
    ].join('\n');
    const { facts, aliases, cases } = index(name, excerpt, true);
    assert.deepEqual(plainFacts(facts), legacyFacts({ name, excerpt }));
    assert.deepEqual(aliases, [{ productId: 'sport', alias: 'Спорт' }, { productId: 'gadget', alias: 'Телефон' }]);
    assert.deepEqual(cases, []);
    const premium = facts.find(({ kind, productId }) => kind === 'price' && productId === 'sport');
    assert.equal(premium.quote, '69000');
    assert.match(premium.normalizedAmount, /^690\s*₽$/u);
    assert.equal(premium.available, true);
    assert.deepEqual(premium.locator, { ...anchor, table: 'tariffs', column: 'premium_kopecks', recordId: 'sport' });
    assert(facts.filter(({ productId }) => productId === 'gadget').every(({ available }) => available === false));
    assert(facts.filter(({ productId }) => productId === 'apartment').every((fact) => !('available' in fact)));
    assert(facts.every(({ quote }) => excerpt.includes(quote)));
  }
});

test('CSV coverage and cases retain source rows after valid multiline records', () => {
  const coverage = 'tariff_id,Тариф,В покрытии,Исключения\r\n' +
    'sport,Страхование для спорта,"Травмы на тренировках,\r\nвключая растяжения",Профессиональные соревнования\r\n' +
    'gadget,Страхование гаджета,Разбитый после падения экран,Косметические царапины';
  const { facts } = index('02-Покрытие.csv', coverage);
  assert.deepEqual(plainFacts(facts), legacyFacts({ name: '02-Покрытие.csv', excerpt: coverage }));
  const sport = facts.find(({ kind, productId }) => kind === 'coverage' && productId === 'sport');
  assert(sport.quote.includes('\r\n'));
  assert.deepEqual(sport.locator, { ...anchor, row: 2, column: 'В покрытии', recordId: 'sport' });
  assert.equal(facts.find(({ kind, productId }) => kind === 'coverage' && productId === 'gadget').locator.row, 4);
  assert(index('02-Покрытие.csv', coverage, true).facts.every(({ productId }) => productId === 'sport'));

  const casesCsv = [
    'case_id,tariff_id,Тариф,Случай,Что произошло,Решение,Почему,Что уточнить',
    'A05,apartment,Страхование квартиры,Два эпизода,"Старая труба подтекала месяц.\r\nЗатем затопили соседи.",Разобрать отдельно,"Сверьте исключение износа и отдельный разовый залив.",Когда случился каждый эпизод?',
    'A08,apartment,Страхование квартиры,"Прорвало трубу, причина неизвестна",Воду заметили сразу.,Нужно уточнить,"Сначала выясните причину, а затем проверяйте исключение.",Что известно о причине разрыва?'
  ].join('\r\n');
  const result = index('07-Ситуации.csv', casesCsv);
  assert.deepEqual(result.facts, []);
  assert.deepEqual(result.aliases, []);
  assert.deepEqual(result.cases.map(({ caseId, decision, locator }) => [caseId, decision, locator.row]),
    [['A05', 'Разобрать отдельно', 2], ['A08', 'Нужно уточнить', 4]]);
  assert.deepEqual(result.cases[1], { caseId: 'A08', productId: 'apartment', product: 'Страхование квартиры',
    situation: 'Прорвало трубу, причина неизвестна. Воду заметили сразу.', decision: 'Нужно уточнить',
    quote: 'Сначала выясните причину, а затем проверяйте исключение.', ask: 'Что известно о причине разрыва?',
    locator: { ...anchor, row: 4, column: 'Почему', recordId: 'A08' } });
  assert(result.cases.every(({ quote }) => casesCsv.includes(quote)));
  assert.deepEqual(legacyFacts({ name: '07-Ситуации.csv', excerpt: casesCsv }), []);
});

test('sheet headers, archive members and prose sections carry the positions actually available', async () => {
  const workbook = await readFile(new URL('./fixtures/demo-sports-policy.xlsx', import.meta.url));
  const { text } = xlsxDocumentSource(workbook, 12000);
  const sheet = index('Полисы.xlsx', text).facts.find(({ kind }) => kind === 'coverage');
  assert.deepEqual(sheet.locator, { ...anchor, sheet: 'Полисы', column: 'Покрытие' });
  assert.deepEqual(index('04-Проверки.xlsx', text), { facts: [], aliases: [], cases: [] });

  const archive = 'Документы из ZIP\n\n### Каталог/Прайс.csv\n\ntariff_id;Тариф;Цена\nsport;Страхование для спорта;690 ₽';
  const archived = index('Documents.zip', archive).facts.find(({ kind }) => kind === 'price');
  assert.deepEqual(archived.locator, { ...anchor, member: 'Каталог/Прайс.csv', row: 2, column: 'Цена', recordId: 'sport' });

  const markdown = '# Тарифы\n\n## Порядок оформления\n- Полис действует на\nпротяжении 30 дней. Запись проходит по телефону.\n';
  const source = { name: 'Правила.md', excerpt: markdown };
  const facts = index(source.name, source.excerpt).facts;
  assert.deepEqual(plainFacts(facts), legacyFacts(source));
  assert.deepEqual(facts.map(({ locator }) => locator),
    [{ ...anchor, section: 'Порядок оформления', row: 4 }, { ...anchor, section: 'Порядок оформления', row: 5 }]);
});
