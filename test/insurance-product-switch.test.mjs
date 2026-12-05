import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';
import { salesDialogue, salesFactTopic, selectSalesFacts } from '../server/sales-dialogue.mjs';
import { salesEvidence } from '../server/sales-evidence.mjs';

const coverage = 'Тестовое покрытие.csv';
const rates = 'Учебные тарифы.sql';
const table = [
  'tariff_id,Тариф,В покрытии,Исключения,Что уточнить',
  'travel,Страхование поездки,Экстренная помощь в России,Плановая помощь,Что произошло?',
  'sport,Страхование для спорта,Травма на любительской тренировке,Профессиональные соревнования,Когда произошла травма?',
  'device,Страхование гаджета,Разбитый экран после падения телефона,"Кража и косметические царапины",Что именно повреждено?',
  'home,Страхование квартиры,Пожар и залив квартиры,Постепенные протечки и износ,Что было повреждено?'
].join('\n');
const dump = `CREATE TABLE rates (name TEXT, premium_kopecks INTEGER, currency TEXT, term_days INTEGER, limit_kopecks INTEGER);
INSERT INTO rates VALUES ('Страхование поездки',99000,'RUB',7,10000000),
  ('Страхование для спорта',69000,'RUB',30,5000000),('Страхование гаджета',129000,'RUB',30,2000000);`;
const buyer = (text) => ({ role: 'buyer', text });
const staff = (text) => ({ role: 'staff', text });

test('a late insurance topic change keeps each requested risk and converts only the current premium and limit', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-insurance-scope-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    const shop = settings.orgs.get('kurs');
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    knowledge.register(shop, shop.storeRef);
    const advice = '# Что уточнить\nСлов «залив», «травма» или «повреждение телефона» недостаточно для проверки.';
    for (const [name, text] of [[coverage, table], [rates, dump], ['Правила.md', advice]]) {
      const bytes = Buffer.from(text);
      await knowledge.upload(shop, { id: randomUUID(), name, mime: 'text/plain', size: bytes.length,
        offset: 0, data: bytes.toString('base64') });
    }
    async function reply(messages, summaries = []) {
      const response = await fetch(origin + '/api/v1/conversation', { method: 'POST', headers: {
        authorization: 'Bearer ' + fixtureKeys.crm, 'content-type': 'application/json'
      }, body: JSON.stringify({ org: shop.id, chat: digest('switch-topic'), phase: 'reply', includeEvidence: true,
        complete: true, summaries, messages }) });
      assert.equal(response.status, 200);
      return response.json();
    }

    const travel = buyer('Выбираю полис «Страхование поездки».');
    const oldReply = staff('Для поездки назвали прежнюю сумму 99 000 ₽.');
    const longHistory = [travel, ...Array.from({ length: 120 }, () => staff('Обсуждаем оформление.')), oldReply];
    const sportQuestion = buyer('Я услышал, что плановый визит не покрывается. Я-то любитель. ' +
      'Один вывих на нашей обычной тренировке, другой на профессиональном турнире, куда меня заявили. ' +
      'Раз спортсмен один и тот же, оба случая пройдут? И сколько я отдаю за полис и какой максимум по покрытию?');
    const sport = await reply([...longHistory, sportQuestion]);
    assert.deepEqual(sport.checks.map(({ status, quote }) => [status, quote]), [
      ['confirmed', 'Травма на любительской тренировке'], ['confirmed', 'Профессиональные соревнования'],
      ['confirmed', '69000'], ['confirmed', '5000000']
    ]);
    assert.match(sport.draft, /690\s*₽/u);
    assert.match(sport.draft, /50\s*000\s*₽/u);
    assert.doesNotMatch(sport.draft, /99\s*000|поездк|выплатим/u);

    const device = buyer('Вы написали, что полис стоит 99 000 ₽. Один телефон упал и экран треснул. ' +
      'Второй тоже упал, только на рамке царапина. Третий у меня вытащили из сумки. ' +
      'Знакомый говорит, что всё это «повреждение или потеря гаджета». Что у вас реально проходит? ' +
      'Сколько стоит полис и какой там предел?');
    const summary = 'Покупатель: Выбираю полис «Страхование поездки». Менеджер: Обсуждали 99 000 ₽.';
    const gadget = await reply([sportQuestion, staff(sport.draft), device], [summary]);
    assert.deepEqual(gadget.checks.map(({ status, source, quote }) => [status, source, quote]), [
      ['confirmed', coverage, 'Разбитый экран после падения телефона'],
      ['confirmed', coverage, 'Кража и косметические царапины'],
      ['confirmed', coverage, 'Кража и косметические царапины'],
      ['confirmed', rates, '129000'],
      ['confirmed', rates, '2000000']
    ]);
    assert.match(gadget.draft, /1\s*290\s*₽/u);
    assert.match(gadget.draft, /20\s*000\s*₽/u);
    assert.doesNotMatch(gadget.draft, /99\s*000|129000|2000000|профессиональн|поездк/u);
    assert.equal(gadget.evidence.length, 4);

    const followup = await reply([sportQuestion, device, oldReply, buyer('А сколько стоит один полис и каков лимит?')], [summary]);
    assert.deepEqual(followup.checks.map(({ quote }) => quote), ['129000', '2000000']);

    const options = await reply([device, buyer('А какие есть полисы?')], [summary]);
    assert.equal(new Set(options.evidence.map(({ quote }) => quote)).size, 3);

    const home = [device, buyer('А как насчёт страхования квартиры?'), staff('Какие риски вас интересуют?'), buyer('Какие есть?')];
    const homeReply = await reply(home, [summary]);
    assert.deepEqual(homeReply.evidence, [{ source: coverage, quote: 'Пожар и залив квартиры' }]);
    const asteroid = await reply([...home, staff(homeReply.draft), buyer('Покрывает ли страховка квартиры падение метеорита?')], [summary]);
    assert.deepEqual(asteroid.checks, [{ label: 'Покрытие', status: 'missing' }]);
    assert.match(asteroid.draft, /пока не могу подтвердить покрытие/iu);
    assert.doesNotMatch(asteroid.draft, /не предусмотрен/iu);
    assert.deepEqual(asteroid.evidence, []);
    const wear = await reply([...home, staff(homeReply.draft), buyer('Покрывает ли страховка квартиры износ?')], [summary]);
    assert.deepEqual(wear.checks, [{ label: 'Исключение', status: 'confirmed', source: coverage, quote: 'Постепенные протечки и износ' }]);
    assert.match(wear.draft, /этот случай не предусмотрен/iu);
    const fire = await reply([...home, staff(homeReply.draft), buyer('Покрывает ли страховка квартиры пожар?')], [summary]);
    assert.deepEqual(fire.evidence, homeReply.evidence);
    const example = await reply([...home, staff('Постепенные протечки и износ не покрываются. Какие риски вас беспокоят?'), buyer('хз')], [summary]);
    assert.match(example.draft, /например.*залив/iu);
    assert.doesNotMatch(example.draft, /\?|поездк/iu);
    assert.deepEqual(example.checks.map(({ status, quote }) => [status, quote]), [
      ['confirmed', 'Пожар и залив квартиры'], ['confirmed', 'Постепенные протечки и износ']
    ]);
    const unsure = await reply([...home, staff(homeReply.draft), buyer('Хз')], [summary]);
    assert.equal(unsure.draft, '');
    assert.deepEqual(unsure.checks, []);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a university FAQ about a sports course stays in the education context', () => {
  const quote = 'Вводное занятие курса «Спортивная медицина» длится 80 минут.';
  const facts = salesEvidence([{ name: 'FAQ вуза.md', excerpt: '# Курс «Спортивная медицина»\n' + quote },
    { name: coverage, excerpt: table }]);
  const dialogue = salesDialogue({ messages: [buyer('Выбираю полис «Страхование для спорта».'),
    buyer('Сколько длится вводное занятие курса «Спортивная медицина»?')] });
  assert.equal(salesFactTopic(dialogue), '');
  assert.deepEqual(selectSalesFacts(dialogue, facts).map((fact) => fact.quote), [quote]);
});
