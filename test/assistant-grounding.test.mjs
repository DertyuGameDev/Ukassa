import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantTask, conversationChecks, conversationEvidence } from '../server/assistant.mjs';

const source = 'Каталог.csv';
const catalog = [{ name: source, excerpt: [
  'Продукт;Категория;Описание;Кому подходит;Покрытие;Цена',
  'Спорт;Страхование;Полис для любительского спорта;Спортсмены от 16 лет;Травмы на тренировках;1250 ₽',
  'Поездки;Страхование;Полис для путешествий;Взрослые от 18 лет;Медицинская помощь в поездке;2390 ₽',
  'Акварель;Курсы;Вводный урок акварели;Новички;Материалы;500 ₽'
].join('\n') }];
const proposal = 'Предлагаю полис «Спорт».';

async function reply(staff, buyer, sources = catalog) {
  const input = { business: 'Учебный магазин', complete: true, summaries: [], sources,
    messages: [{ role: 'staff', text: staff }, { role: 'buyer', text: buyer }] };
  const result = await assistantTask({ provider: 'fixture' }, 'conversationReply', input);
  return { ...result, checks: conversationChecks(sources, input), evidence: conversationEvidence(sources, result.evidence) };
}

test('short questions use the last offer and cite the matching catalog condition', async () => {
  const product = await reply(proposal, 'А что за страховка?');
  assert.equal(product.draft, '«Спорт» — полис для любительского спорта.');
  assert.deepEqual(product.checks, [
    { label: 'Что за страховка', status: 'confirmed', source, quote: 'Полис для любительского спорта' }
  ]);

  const options = await reply('Можем подобрать страховку.', 'А какие есть варианты?');
  assert.equal(options.draft, 'Можно выбрать «Спорт» и «Поездки».');
  assert.deepEqual(options.checks.map(({ status, quote }) => [status, quote]), [['confirmed', 'Спорт'], ['confirmed', 'Поездки']]);
  assert.deepEqual(options.evidence, [{ source, quote: 'Спорт' }, { source, quote: 'Поездки' }]);

  const conditions = await reply(proposal, 'Что входит, для кого он и сколько стоит?');
  assert.deepEqual(conditions.checks.map(({ label, quote }) => [label, quote]), [
    ['Покрытие', 'Травмы на тренировках'], ['Кому подходит', 'Спортсмены от 16 лет'], ['Цена', '1250 ₽']
  ]);
  assert.doesNotMatch(conditions.draft, /2390|500|путешеств/iu);
  assert.equal((await reply(proposal, 'А сколько?')).checks[0].quote, '1250 ₽');
});

test('missing conditions stay actionable without fabricating a buyer draft', async () => {
  const rows = [{ name: 'Условия полисов.csv', excerpt: 'Полис;Покрытие\nСпорт;Травмы на тренировках' }];
  const partial = await reply(proposal, 'Что за страховка, что входит и сколько стоит?', rows);
  assert.deepEqual(partial.checks.map(({ label, status }) => [label, status]), [
    ['Что за страховка', 'confirmed'], ['Покрытие', 'confirmed'], ['Цена', 'missing']
  ]);
  assert.match(partial.draft, /травмы на тренировках/iu);
  assert.doesNotMatch(partial.draft, /уточню|вернусь|₽/iu);
  assert.match(partial.recommendation, /цену/iu);
  assert.equal(partial.evidence.length, 1);

  const absent = await reply(proposal, 'Сколько стоит?', rows);
  assert.equal(absent.draft, '');
  assert.deepEqual(absent.checks, [{ label: 'Цена', status: 'missing' }]);
  assert.match(absent.recommendation, /цену/iu);
  assert.deepEqual(absent.evidence, []);
});

test('a media label, acknowledgement or refusal do not become a factual reply', async () => {
  for (const text of ['[Стикер]', '[Фото]', '🙂', 'ок', 'Нет, спасибо.']) {
    const result = await reply(proposal, text);
    assert.equal(result.draft, '', text);
    assert.deepEqual(result.checks, [], text);
    assert.deepEqual(result.evidence, [], text);
  }
  const caption = await reply(proposal, '[Фото] А что за страховка?');
  assert.equal(caption.checks[0]?.status, 'confirmed');
});

test('a question listing several risks keeps each citation and missing condition separate', async () => {
  const policy = 'Предлагаю полис «Маяк».';
  const name = 'Маяк.txt';
  const damage = 'Полис Маяк покрывает повреждение учебного оборудования.';
  const theft = 'Полис Маяк покрывает кражу оборудования.';
  const other = { name: 'Север.txt', excerpt: 'Полис Север покрывает кражу оборудования.' };
  const damageCheck = { label: 'Покрытие · повреждение оборудования', status: 'confirmed', source: name, quote: damage };
  for (const question of [
    'Полис Маяк покрывает повреждение оборудования и кражу?',
    'Какое возмещение по полису Маяк за повреждение оборудования и кражу?'
  ]) {
    const partial = await reply(policy, question, [{ name, excerpt: damage }, other]);
    assert.deepEqual(partial.checks, [damageCheck, { label: 'Покрытие · кражу', status: 'missing' }]);
    assert.deepEqual(partial.evidence, [{ source: name, quote: damage }]);
    assert.equal(partial.draft, damage);
    assert.match(partial.recommendation, /кражу/u);

    const full = await reply(policy, question, [{ name, excerpt: `${damage}\n${theft}` }, other]);
    assert.deepEqual(full.checks, [damageCheck,
      { label: 'Покрытие · кражу', status: 'confirmed', source: name, quote: theft }]);
    assert.deepEqual(full.evidence, [{ source: name, quote: damage }, { source: name, quote: theft }]);
  }
});

test('covered risks in one cell share a quote, while an excluded risk stays missing', async () => {
  const name = 'Условия полисов.csv';
  const question = 'Полис Маяк покрывает повреждение оборудования, кражу и пожар?';
  const quote = 'Повреждение оборудования и пожар, кроме кражи';
  const result = await reply('Могу предложить полис «Маяк».', question,
    [{ name, excerpt: `Полис;Покрытие\nМаяк;${quote}` }]);
  assert.deepEqual(result.checks, [
    { label: 'Покрытие · повреждение оборудования', status: 'confirmed', source: name, quote },
    { label: 'Покрытие · кражу', status: 'missing' },
    { label: 'Покрытие · пожар', status: 'confirmed', source: name, quote }
  ]);
  assert.deepEqual(result.evidence, [{ source: name, quote }]);
  assert.match(result.recommendation, /кражу/u);
  assert.equal(result.draft.match(/пожар/giu).length, 1);

  const crossed = await reply('Могу предложить полис «Маяк».', 'Полис Маяк покрывает поломку зеркала и кражу двигателя?',
    [{ name, excerpt: 'Полис;Покрытие\nМаяк;Поломка двигателя и кража зеркала' }]);
  assert.deepEqual(crossed.checks.map(({ status }) => status), ['missing', 'missing']);
  assert.deepEqual(crossed.evidence, []);
  assert.equal(crossed.draft, '');
});
