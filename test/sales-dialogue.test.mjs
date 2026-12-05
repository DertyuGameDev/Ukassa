import assert from 'node:assert/strict';
import test from 'node:test';
import { salesDialogue, selectSalesFacts } from '../server/sales-dialogue.mjs';
import { salesEvidence } from '../server/sales-evidence.mjs';

const buyer = (text) => ({ role: 'buyer', text });
const staff = (text) => ({ role: 'staff', text });
const candidate = (sourceIndex, quote, context, text = quote) => ({ sourceIndex, quote, text, context });

test('sales dialogue routes refusals, objections and explicit orders separately', () => {
  const proposal = staff('Предлагаю полис «Спорт». Хотите узнать условия?');
  for (const [messages, stage] of [
    [[], 'cold'],
    [[buyer('/start')], 'cold'],
    [[buyer('Тест: пришлите холодное предложение страхования.')], 'cold'],
    [[buyer('Мне пришло холодное предложение страхования.')], 'warm'],
    [[proposal], 'waiting'],
    [[proposal, buyer('нет.')], 'closed'],
    [[staff('Записать вас на вводное занятие по акварели?'), buyer('Нет.')], 'closed'],
    [[staff('Вас записать?'), buyer('Нет.')], 'closed'],
    [[staff('Здравствуйте! Могу ли записать вас на вторник?'), buyer('Нет.')], 'closed'],
    [[staff('Вы раньше занимались акварелью?'), buyer('Нет.')], 'warm'],
    [[staff('Я успел записать вас на вторник?'), buyer('Нет.')], 'warm'],
    [[staff('Записать вас? Вы раньше занимались акварелью?'), buyer('Нет.')], 'warm'],
    [[staff('Записать вас?'), buyer('Нет, а сколько стоит?')], 'warm'],
    [[proposal, buyer('Больше не звоните.')], 'closed'],
    [[proposal, buyer('Нет, а сколько стоит?')], 'warm'],
    [[proposal, buyer('Это дорого. Если травмы включены, куплю.')], 'warm'],
    [[proposal, buyer('Сколько стоит и как оформить?')], 'warm'],
    [[proposal, buyer('Оформите заказ. Готова оплатить.')], 'hot'],
    [[proposal, buyer('Берём «Стандарт» на двоих, пришлите ссылку.')], 'hot'],
    [[buyer('Сколько действует?'), staff('Проверяю условия.')], 'waiting']
  ]) {
    assert.equal(salesDialogue({ messages }).stage, stage, JSON.stringify(messages));
  }
  assert.deepEqual(salesDialogue({ messages: [proposal, buyer('Нет, а сколько стоит?')] }).fields,
    [{ id: 'price', label: 'Цена' }]);
  assert.deepEqual(salesDialogue({ messages: [proposal, buyer('Что не входит в покрытие?')] }).fields,
    [{ id: 'exclusions', label: 'Исключения' }]);
  assert.deepEqual(salesDialogue({ messages: [proposal, buyer('Какие травмы исключены?')] }).fields,
    [{ id: 'exclusions', label: 'Исключения' }]);
  assert.equal(salesDialogue({ messages: [buyer('нет.')],
    summaries: ['Менеджер: Предложил оформить полис «Спорт».'] }).stage, 'closed');
  assert.equal(salesDialogue({ messages: [buyer('Нет.')],
    summaries: ['Менеджер: Записать вас на вводное занятие?'] }).stage, 'closed');
});

test('duration facts stay on the last named product, including short follow-ups', () => {
  const watercolor = candidate(0, 'Вводное занятие по акварели длится 45 минут.', 'Акварель.txt');
  const pottery = candidate(0, 'Вводное занятие по керамике длится 60 минут.', 'Акварель.txt');
  const introduction = buyer('Мне интересно вводное занятие по акварели.');
  const question = buyer('А сколько оно длится?');
  const direct = salesDialogue({ messages: [introduction, staff('Уточню.'), question] });
  const summarized = salesDialogue({ messages: [question], summaries: ['Покупатель: ' + introduction.text] });
  for (const dialogue of [direct, summarized]) {
    assert.deepEqual(dialogue.fields, [{ id: 'term', label: 'Срок' }]);
    assert.deepEqual(selectSalesFacts(dialogue, [pottery, watercolor]), [{ ...watercolor, field: 'term' }]);
    assert.deepEqual(selectSalesFacts(dialogue, [pottery]), []);
  }
  const switchBuyer = buyer('А по керамике сколько длится занятие?');
  assert.deepEqual(selectSalesFacts(salesDialogue({ messages: [introduction, switchBuyer] }), [watercolor, pottery]),
    [{ ...pottery, field: 'term' }]);
  const unspecified = salesDialogue({ messages: [buyer('Сколько минут длится вводное занятие?')] });
  assert.deepEqual(selectSalesFacts(unspecified, [watercolor, pottery]), []);
  assert.deepEqual(selectSalesFacts(unspecified, [pottery]), [{ ...pottery, field: 'term' }]);
});

test('coverage, contractual term, exclusions, and price get their own literal facts', () => {
  const hospital = candidate(0, 'Полис «Спорт» покрывает госпитализацию.', 'Спорт');
  const coverage = candidate(1, 'Полис «Спорт» покрывает травмы при любительских тренировках до 100 000 ₽.', 'Спорт');
  const wrongTerm = candidate(0, 'Подача заявления на выплату допускается в срок до 10 дней.', 'Спорт');
  const term = candidate(2, '365', 'Спорт', 'Срок для «Спорт» (дней) — 365.');
  const exclusion = candidate(2, 'Травмы на профессиональных соревнованиях', 'Спорт',
    'Исключения для «Спорт» — Травмы на профессиональных соревнованиях.');
  const price = candidate(2, '1490', 'Спорт', 'Стоимость для «Спорт» (руб.) — 1490.');
  const wrongPlan = candidate(3, 'Полис «Старт» стоит 500 ₽.', 'Спорт');
  const messages = [staff('Предлагаю полис «Спорт».'),
    buyer('Покрывает ли травмы? Какой срок действия? Какие исключения? Сколько стоит?')];
  const dialogue = salesDialogue({ messages });
  assert.deepEqual(dialogue.fields.map(({ id }) => id), ['coverage', 'term', 'exclusions', 'price']);
  assert.deepEqual(selectSalesFacts(dialogue, [hospital, coverage, wrongTerm, term, exclusion, wrongPlan, price]), [
    { ...coverage, field: 'coverage' }, { ...term, field: 'term' },
    { ...exclusion, field: 'exclusions' }, { ...price, field: 'price' }
  ]);
  assert.deepEqual(selectSalesFacts(dialogue, [hospital, coverage, wrongTerm, wrongPlan]), [{ ...coverage, field: 'coverage' }]);
});

test('a price question in the same sentence does not narrow the coverage question', () => {
  const coverage = candidate(0, 'Полис «Спорт» покрывает травмы на любительских тренировках.', 'Спорт');
  const price = candidate(0, 'Страховой полис «Спорт» стоит 1490 ₽.', 'Спорт');
  const question = buyer('Что входит в покрытие и сколько стоит один полис?');
  for (const messages of [[question], [staff('Предлагаю полис «Спорт».'), question]]) {
    const dialogue = salesDialogue({ messages });
    assert.deepEqual(dialogue.fields.map(({ id }) => id), ['coverage', 'price']);
    assert.deepEqual(selectSalesFacts(dialogue, [coverage, price]), [
      { ...coverage, field: 'coverage' }, { ...price, field: 'price' }
    ]);
  }
  const specific = salesDialogue({ messages: [staff('Предлагаю полис «Спорт».'),
    buyer('Покрывает ли травмы и сколько стоит один полис?')] });
  const hospital = candidate(0, 'Полис «Спорт» покрывает госпитализацию.', 'Спорт');
  assert.deepEqual(selectSalesFacts(specific, [hospital, coverage, price]), [
    { ...coverage, field: 'coverage' }, { ...price, field: 'price' }
  ]);
});

test('a short request to clarify every condition retains the coverage from the catalog row', () => {
  const candidates = salesEvidence([{ name: 'Условия полисов.csv', excerpt: [
    'Продукт;Покрытие;Срок;Исключения;Цена',
    'Спорт;Травмы на любительских тренировках;12 месяцев;Профессиональные соревнования;1250 ₽'
  ].join('\n') }]);
  const dialogue = salesDialogue({ messages: [buyer('По полису «Спорт» уточните покрытие, срок, исключения и цену.')] });
  assert.deepEqual(selectSalesFacts(dialogue, candidates).map(({ field, quote }) => [field, quote]), [
    ['coverage', 'Травмы на любительских тренировках'],
    ['term', '12 месяцев'],
    ['exclusions', 'Профессиональные соревнования'],
    ['price', '1250 ₽']
  ]);
});

test('compensation questions require an explicitly requested risk in the citation', () => {
  const damaged = candidate(0, 'Полис Маяк покрывает повреждение учебного оборудования.', 'Маяк');
  const theft = candidate(0, 'Полис Маяк покрывает кражу оборудования с выплатой до 50 000 ₽.', 'Маяк');
  for (const question of [
    'Какое возмещение по полису Маяк за кражу?',
    'Какое возмещение по полису Маяк за кражу учебного оборудования?'
  ]) {
    const dialogue = salesDialogue({ messages: [buyer(question)] });
    assert.deepEqual(dialogue.fields, [{ id: 'coverage', label: 'Покрытие' }]);
    assert.deepEqual(selectSalesFacts(dialogue, [damaged]), []);
    assert.deepEqual(selectSalesFacts(dialogue, [damaged, theft]), [{ ...theft, field: 'coverage' }]);
  }
  const exclusions = salesDialogue({ messages: [buyer('Когда нет возмещения по полису Маяк?')] });
  assert.deepEqual(exclusions.fields, [{ id: 'exclusions', label: 'Исключения' }]);
});

test('general follow-ups select literal facts about the current product and newest question', () => {
  const proposal = staff('Предлагаю курс «Акварель».');
  const pottery = candidate(0, 'Курс «Керамика» подходит детям.', 'Акварель.txt');
  const otherTier = candidate(0, 'Курс «Акварель Плюс» подходит детям с 6 лет.', 'Акварель.txt');
  const age = candidate(1, 'На занятие принимаем с 7 лет.', 'Акварель.txt');
  const kids = candidate(2, 'Курс «Акварель» рассчитан на детей.', 'Акварель');
  const ageRange = candidate(2, 'Для курса «Акварель» рекомендуемый возраст от 7 лет.', 'Акварель');
  const teenagers = candidate(2, 'Подростки также могут записаться на курс «Акварель».', 'Акварель');
  const misleadingHeading = candidate(3, 'Занятия проходят по субботам.', 'Акварель для детей');
  const materials = candidate(2, 'Краски и бумагу предоставляем.', 'Акварель');
  const installment = candidate(2, 'Для курса «Акварель» есть рассрочка.', 'Акварель');
  const corpus = [pottery, otherTier, age, kids, { ...age, sourceIndex: 4 }, ageRange, teenagers, materials, misleadingHeading, installment];

  const dialogue = salesDialogue({ messages: [proposal, buyer('А это подойдёт детям?')] });
  assert.deepEqual(dialogue.fields, []);
  assert.equal(dialogue.stage, 'warm');
  assert.deepEqual(new Set(selectSalesFacts(dialogue, corpus).map(({ quote }) => quote)),
    new Set([age.quote, kids.quote, ageRange.quote]));
  assert.deepEqual(selectSalesFacts(dialogue, [pottery, otherTier, misleadingHeading, materials]), []);

  const purchase = salesDialogue({ messages: [proposal, buyer('Беру. Можно оплатить частями?')] });
  assert.equal(purchase.stage, 'hot');
  assert.deepEqual(selectSalesFacts(purchase, corpus), [installment]);

  const unrelated = candidate(3, 'Подрядчик поставляет дорогие материалы для «Акварель».', 'Акварель');
  for (const objection of ['Дорого.', 'Уже есть подрядчик.', 'Я подумаю.', 'Мне это не подходит.']) {
    const reply = salesDialogue({ messages: [proposal, buyer('Подойдёт детям?'), staff('Уточню.'), buyer(objection)] });
    assert.deepEqual(selectSalesFacts(reply, [...corpus, unrelated]), [], objection);
  }
  const unnamed = salesDialogue({ messages: [buyer('А это подойдёт детям?')] });
  assert.deepEqual(selectSalesFacts(unnamed, [pottery, kids]), []);
});
