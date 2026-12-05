import assert from 'node:assert/strict';
import test from 'node:test';
import { salesEvidence } from '../server/sales-evidence.mjs';

test('sales evidence ignores indexes, tests and scenario rows and retains prose facts', () => {
  const sources = [
    { name: '00-Оглавление.md', excerpt: 'Стоимость по всему каталогу составляет 1 ₽.' },
    { name: '04-Проверки.xlsx', excerpt: 'Цена составляет 5 ₽. Участник получил травму.' },
    { name: 'Архив.csv', excerpt: 'sport,Страхование для спорта,Покрытие,Травма на любительской тренировке,Участник получил травму на тренировке.' },
    { name: 'Полис.md', excerpt: [
      '# Страхование для спорта', '## Условия',
      '- Покрытие **действует** на любительских тренировках.',
      '## Шаблон', 'Полис стоит 17 ₽. Вставьте {{название}} в ответ.',
      '## Срок', 'Полис действует на', 'протяжении 30 дней.',
      '~~~json', '{ "text": "Полис действует 90 дней." }', '~~~'
    ].join('\n') }
  ];
  assert.deepEqual(salesEvidence(sources), [
    { sourceIndex: 3, quote: 'Покрытие **действует** на любительских тренировках.',
      text: 'Покрытие действует на любительских тренировках.', context: 'Страхование для спорта', paragraph: 0 },
    { sourceIndex: 3, quote: 'Полис действует на\nпротяжении 30 дней.',
      text: 'Полис действует на протяжении 30 дней.', context: 'Страхование для спорта', paragraph: 0 }
  ]);
});

test('plain-text contents entries are excluded and the first policy rule is retained', () => {
  const coverage = 'Полис Маяк покрывает повреждение учебного оборудования.';
  const quote = 'Страховая премия за полис составляет 1 490 ₽.';
  for (const heading of ['Оглавление', 'Содержание:']) {
    const excerpt = [
      heading,
      'Условия полиса ............ 2',
      'Кража и возмещение по полису Маяк — 4',
      'Исключения \t8',
      '',
      coverage,
      quote
    ].join('\n');
    const facts = salesEvidence([{ name: 'Правила полиса Маяк.txt', excerpt }]);
    assert.deepEqual(facts.map((fact) => fact.quote), [coverage, quote]);
  }
});

test('recognizable CSV and Markdown table cells become readable facts with verbatim citations', () => {
  const sources = [
    { name: 'Прайс.csv', excerpt: [
      'Товар;Покрытие;Цена, ₽',
      'Спортивный полис;"Травмы, включая переломы,\r\nна любительских тренировках";1200'
    ].join('\r\n') },
    { name: 'Сроки.md', excerpt: [
      '| Продукт | Срок | Исключения |', '| --- | --- | --- |',
      '| Полис для поездок | **30 дней** | Профессиональные соревнования |'
    ].join('\n') },
    { name: 'Выгрузка.csv', excerpt: 'Продукт,Покрытие,test_case\nПолис,Травмы,Участник получил травму.' },
    { name: 'Заготовка.md', excerpt: '{"coverage":"Полис действует 365 дней."}' }
  ];
  const facts = salesEvidence(sources);
  const conditions = facts.filter(({ kind }) => kind !== 'product');
  assert.deepEqual(conditions.map(({ text, context }) => [text, context]), [
    ['Покрытие для «Спортивный полис» — Травмы, включая переломы, на любительских тренировках.', 'Спортивный полис'],
    ['Цена для «Спортивный полис» (₽) — 1200.', 'Спортивный полис'],
    ['Срок для «Полис для поездок» — 30 дней.', 'Полис для поездок'],
    ['Исключения для «Полис для поездок» — Профессиональные соревнования.', 'Полис для поездок']
  ]);
  assert.equal(conditions[0].quote, 'Травмы, включая переломы,\r\nна любительских тренировках');
  assert.equal(conditions[2].quote, '**30 дней**');
  assert.deepEqual(conditions.map(({ statement }) => statement), [
    'Покрытие — Травмы, включая переломы, на любительских тренировках.',
    'Цена (₽) — 1200.',
    'Срок — 30 дней.',
    'Исключения — Профессиональные соревнования.'
  ]);
  assert.deepEqual(facts.filter(({ kind }) => kind === 'product').map(({ quote }) => quote), ['Спортивный полис', 'Полис для поездок']);
  assert(facts.every(({ sourceIndex, quote }) => sources[sourceIndex].excerpt.includes(quote)));
});

test('tabular excerpts from XLSX preserve cell quotes and exclude test workbooks', () => {
  const excerpt = 'Продукт\tПокрытие\tЦена\r\nПолис Маяк\t"Травмы на тренировках,\r\nвключая переломы"\t1250 ₽';
  const sources = [
    { name: '04-Проверки.xlsx', excerpt },
    { name: 'Архив.xlsx', excerpt: 'Продукт\tПокрытие\tТест-кейс\nПолис Маяк\tТравмы\tНет выплаты' },
    { name: 'Полисы.XLSX', excerpt }
  ];
  const facts = salesEvidence(sources);
  assert.deepEqual(facts.map(({ sourceIndex, kind, quote }) => [sourceIndex, kind, quote]), [
    [2, 'coverage', 'Травмы на тренировках,\r\nвключая переломы'], [2, 'price', '1250 ₽'], [2, 'product', 'Полис Маяк']
  ]);
  assert(facts.every(({ sourceIndex, quote }) => sources[sourceIndex].excerpt.includes(quote)));
});
