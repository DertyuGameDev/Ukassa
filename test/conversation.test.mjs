import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';

test('published extension requests keep working with local rules beside the new client', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-extension-compatibility-'));
  let relayCalls = 0;
  const relay = createServer((request, response) => {
    relayCalls++;
    response.writeHead(503, { 'content-type': 'application/json' }).end('{}');
  });
  let app;
  try {
    await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    settings.conversationModel = { ...settings.model, provider: 'codex',
      codexUrl: 'http://127.0.0.1:' + relay.address().port, key: 'test-bridge', timeout: 5000 };
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const shop = settings.orgs.get('kurs');
    const knowledge = new Knowledge(app.store, settings);
    const name = 'Учебное расписание.txt';
    const quote = 'Занятие «Акварель» длится 47 минут.';
    const input = { org: shop.id, chat: digest('legacy-extension'), phase: 'reply',
      messages: [{ role: 'buyer', text: 'Сколько длится занятие «Акварель»?' }], summaries: [], complete: true, includeEvidence: true };
    const { org, chat, includeEvidence } = input;
    const outreach = { org, chat, includeEvidence };
    const legacy = { ...input, latency: 'fast' };
    const request = (path, body, key = fixtureKeys.crm) => fetch(origin + '/api/v1/' + path, { method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    assert.equal((await request('conversation', legacy, fixtureKeys.reader)).status, 403);
    assert.equal((await request('conversation', legacy)).status, 409);
    knowledge.register(shop, shop.storeRef);
    const bytes = Buffer.from(quote);
    await knowledge.upload(shop, { id: randomUUID(), name, mime: 'text/plain', size: bytes.length,
      offset: 0, data: bytes.toString('base64') });

    const result = await request('conversation', legacy);
    assert.equal(result.status, 200);
    const advice = await result.json();
    assert.match(advice.draft, /47 минут/u);
    assert.deepEqual(advice.evidence, [{ source: name, quote }]);
    assert.equal(advice.orderRequested, false);
    const digestResponse = await request('conversation', { ...legacy, phase: 'digest' });
    assert.equal(digestResponse.status, 200);
    assert.match((await digestResponse.json()).summary, /Акварель/u);
    const firstContact = await request('outreach', { ...outreach, latency: 'fast' });
    assert.equal(firstContact.status, 200);
    assert.deepEqual((await firstContact.json()).evidence, [{ source: name, quote }]);
    assert.equal(relayCalls, 0);

    let quickStatus;
    for (let attempt = 0; attempt < 13 && quickStatus !== 429; attempt++) {
      const quick = await request('conversation', legacy);
      quickStatus = quick.status;
      await quick.body?.cancel();
    }
    assert.equal(quickStatus, 429);
    assert.equal((await request('conversation', input)).status, 200);
    assert.equal((await request('outreach', outreach)).status, 200);
    assert.equal(relayCalls, 2);
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await new Promise((resolve) => relay.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a late staff offer does not override the buyer choice in a long conversation or its digest', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-buyer-choice-'));
  const watercolor = 'Занятие «Акварель» длится 47 минут.';
  const pottery = 'Занятие «Керамика» длится 60 минут.';
  const competingSources = [];
  const relay = createServer(async (request, response) => {
    const { input } = JSON.parse(Buffer.concat(await Array.fromAsync(request)));
    const sourceIndex = input.sources.findIndex(({ excerpt }) => excerpt === pottery);
    competingSources.push(sourceIndex);
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      summary: 'Покупатель спрашивает о длительности.', recommendation: 'Ответьте на вопрос.',
      draft: pottery, callOpening: '', orderRequested: false, evidence: [{ sourceIndex: Math.max(sourceIndex, 0), quote: pottery }]
    }));
  });
  let app;
  try {
    await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    settings.conversationModel = { ...settings.model, provider: 'codex',
      codexUrl: 'http://127.0.0.1:' + relay.address().port, key: 'test-bridge', timeout: 5000 };
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const shop = settings.orgs.get('kurs');
    const knowledge = new Knowledge(app.store, settings);
    knowledge.register(shop, shop.storeRef);
    async function addSource(name, quote) {
      const id = randomUUID();
      const bytes = Buffer.from(quote);
      await knowledge.upload(shop, { id, name, mime: 'text/plain', size: bytes.length, offset: 0, data: bytes.toString('base64') });
      return id;
    }

    const chosen = await addSource('Акварель.txt', watercolor);
    await addSource('Керамика.txt', pottery);
    for (const name of ['Лепка', 'Рисунок', 'Эскиз', 'Пастель', 'Фотография', 'Каллиграфия', 'Коллаж', 'Гравюра']) {
      await addSource(name + '.txt', 'Занятие «' + name + '» длится 90 минут.');
    }

    const buyer = (text) => ({ role: 'buyer', text });
    const staff = (text) => ({ role: 'staff', text });
    const offer = staff('Могу предложить занятие «Керамика».');
    const followup = buyer('А сколько оно длится?');
    const messages = [buyer('Выбираю занятие «Акварель».'),
      ...Array.from({ length: 138 }, () => staff('Обсуждаем адрес и время визита.')), offer, followup];
    async function conversation(history, { phase = 'reply', latency, summaries = [] } = {}) {
      const response = await fetch(origin + '/api/v1/conversation', {
        method: 'POST', headers: { authorization: 'Bearer ' + fixtureKeys.crm, 'content-type': 'application/json' },
        body: JSON.stringify({ org: shop.id, chat: digest('buyer-choice'), phase, latency, messages: history,
          summaries, complete: true, includeEvidence: true })
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    const expected = [{ source: 'Акварель.txt', quote: watercolor }];
    const first = await conversation(messages.slice(0, 100), { phase: 'digest' });
    const second = await conversation(messages.slice(100, 105), { phase: 'digest' });
    assert(first.summary.length <= 1000);
    assert.match(first.summary, /Покупатель: Выбираю занятие «Акварель»\./u);
    for (const latency of [undefined, 'fast']) {
      for (const result of [
        await conversation(messages, { latency }),
        await conversation(messages.slice(-36), { latency, summaries: [first.summary, second.summary] }),
        await conversation([...messages.slice(0, -1), buyer('Не выбираю занятие «Керамика».'), followup], { latency })
      ]) {
        assert.match(result.draft, /47 минут/u);
        assert.deepEqual(result.evidence, expected);
        assert.equal(result.checks[0].status, 'confirmed');
        assert.equal(result.orderRequested, false);
      }
    }
    assert.equal(competingSources.length, 3);
    assert(competingSources.every((index) => index === -1));

    for (const history of [
      [offer, followup],
      [...messages.slice(0, -1), buyer('Выбираю занятие «Керамика».'), followup],
      [...messages.slice(0, -1), buyer('А по керамике сколько длится занятие?')]
    ]) {
      const result = await conversation(history, { latency: 'fast' });
      assert.deepEqual(result.evidence, [{ source: 'Керамика.txt', quote: pottery }]);
    }

    knowledge.manage(shop, { sourceId: chosen, action: 'disable' });
    for (const latency of [undefined, 'fast']) {
      const missing = await conversation(messages, { latency });
      assert.match(missing.draft, /пока не могу подтвердить срок действия/iu);
      assert.doesNotMatch(missing.draft, /60 минут/u);
      assert.deepEqual(missing.evidence, []);
      assert.equal(missing.checks[0].status, 'missing');
    }
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await new Promise((resolve) => relay.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('conversation digest and reply require authorization and a readable active knowledge source', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-conversation-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    const shop = settings.orgs.get('kurs');
    const messages = [
      { role: 'buyer', text: 'Мне интересно вводное занятие по акварели.' },
      { role: 'buyer', text: 'А сколько оно длится?' }
    ];

    async function conversation(phase, { key = fixtureKeys.crm, org = shop.id, summaries = [], history = messages, includeEvidence } = {}) {
      const response = await fetch(origin + '/api/v1/conversation', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
        body: JSON.stringify({ org, chat: digest('conversation-active-chat'), phase, messages: history, summaries,
          complete: phase === 'reply', includeEvidence })
      });
      return { status: response.status, data: await response.json() };
    }
    function error(response) { return [response.status, response.data.code]; }

    assert.deepEqual(error(await conversation('reply', { key: null })), [401, 'access_key']);
    assert.deepEqual(error(await conversation('reply', { key: fixtureKeys.reader })), [403, 'scope']);
    assert.deepEqual(error(await conversation('reply', { org: 'ateliye' })), [403, 'organization_access']);

    knowledge.register(shop, shop.storeRef);
    for (const phase of ['digest', 'reply']) {
      assert.deepEqual(error(await conversation(phase)), [409, 'knowledge_missing']);
    }

    const id = randomUUID();
    const bytes = Buffer.from('Вводное занятие по керамике длится 60 минут. Вводное занятие по акварели длится 45 минут.');
    await knowledge.upload(shop, { id, name: 'Акварель.txt', mime: 'text/plain',
      size: bytes.length, offset: 0, data: bytes.toString('base64') });

    const digestResponse = await conversation('digest', { history: messages.slice(0, 1) });
    assert.equal(digestResponse.status, 200);
    assert.deepEqual(Object.keys(digestResponse.data), ['summary']);
    assert.equal(typeof digestResponse.data.summary, 'string');
    assert.ok(digestResponse.data.summary.trim());

    const reply = await conversation('reply', { history: messages.slice(1), summaries: [digestResponse.data.summary] });
    assert.equal(reply.status, 200);
    assert.deepEqual(Object.keys(reply.data).sort(), ['draft', 'orderRequested', 'recommendation', 'summary']);
    for (const key of ['draft', 'recommendation', 'summary']) {
      assert.equal(typeof reply.data[key], 'string');
      assert.ok(reply.data[key].trim());
    }
    assert.match(reply.data.summary, /акварел/u);
    assert.match(reply.data.summary, /сколько оно длится/u);
    assert.match(reply.data.draft, /45 минут/u);
    assert.match(reply.data.recommendation, /Акварель\.txt/u);
    assert.equal(reply.data.orderRequested, false);

    const cited = await conversation('reply', {
      history: messages.slice(1), summaries: [digestResponse.data.summary], includeEvidence: true
    });
    assert.equal(cited.status, 200);
    assert.deepEqual(cited.data.evidence, [{ source: 'Акварель.txt', quote: 'Вводное занятие по акварели длится 45 минут.' }]);

    const purchase = await conversation('reply', { history: [
      messages[0], { role: 'buyer', text: 'Берём «Стандарт» на двоих, пришлите ссылку.' }
    ] });
    assert.equal(purchase.status, 200);
    assert.equal(purchase.data.orderRequested, true);

    const unrelatedId = randomUUID();
    const unrelatedFact = 'Вводное занятие по керамике длится 60 минут.';
    const unrelatedBytes = Buffer.from(unrelatedFact);
    await knowledge.upload(shop, { id: unrelatedId, name: 'Керамика.txt', mime: 'text/plain',
      size: unrelatedBytes.length, offset: 0, data: unrelatedBytes.toString('base64') });
    knowledge.manage(shop, { sourceId: id, action: 'disable' });

    const unrelatedReply = await conversation('reply', {
      history: [{ role: 'buyer', text: 'Сколько минут длится вводное занятие по акварели?' }], includeEvidence: true
    });
    assert.equal(unrelatedReply.status, 200);
    assert.deepEqual(unrelatedReply.data.evidence, []);
    assert.doesNotMatch(unrelatedReply.data.draft, /керамике|60 минут/u);

    const unrelatedFollowup = await conversation('reply', {
      history: messages.slice(1), summaries: [digestResponse.data.summary], includeEvidence: true
    });
    assert.equal(unrelatedFollowup.status, 200);
    assert.deepEqual(unrelatedFollowup.data.evidence, []);
    assert.doesNotMatch(unrelatedFollowup.data.draft, /керамике|60 минут/u);

    const generalQuestion = await conversation('reply', {
      history: [{ role: 'buyer', text: 'Сколько минут длится вводное занятие?' }], includeEvidence: true
    });
    assert.equal(generalQuestion.status, 200);
    assert.deepEqual(generalQuestion.data.evidence, [{ source: 'Керамика.txt', quote: unrelatedFact }]);

    knowledge.manage(shop, { sourceId: unrelatedId, action: 'disable' });
    for (const phase of ['digest', 'reply']) {
      assert.deepEqual(error(await conversation(phase)), [409, 'knowledge_missing']);
    }
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('insurance dialogue answers each confirmed condition and stops after a refusal', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-sales-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    const shop = settings.orgs.get('kurs');
    knowledge.register(shop, shop.storeRef);
    const addSource = async (name, value) => {
      const id = randomUUID();
      const bytes = Buffer.from(value);
      await knowledge.upload(shop, { id, name, mime: 'text/plain', size: bytes.length, offset: 0, data: bytes.toString('base64') });
      return id;
    };
    await addSource('00-Оглавление.md', '# База знаний страховой компании\n| Учебные ответы на вопросы после покупки |');
    await addSource('Сырые сценарии.csv', 'sport,Страхование для спорта,Покрытие,Травма на тренировке,Участник получил травму.');
    const contract = await addSource('Условия полисов.csv', [
      'Продукт;Покрытие;Срок;Исключения;Цена',
      'Страхование для спорта;Травмы на любительских тренировках;12 месяцев;Профессиональные соревнования;1250 ₽',
      'Страхование квартиры;Повреждение водой;6 месяцев;Косметические дефекты;2490 ₽'
    ].join('\n'));
    const buyer = (text) => ({ role: 'buyer', text });
    const staff = (text) => ({ role: 'staff', text });
    async function reply(messages) {
      const response = await fetch(origin + '/api/v1/conversation', {
        method: 'POST', headers: { authorization: 'Bearer ' + fixtureKeys.crm, 'content-type': 'application/json' },
        body: JSON.stringify({ org: shop.id, chat: digest('sales-fixture'), phase: 'reply', messages, summaries: [],
          complete: false, includeEvidence: true })
      });
      assert.equal(response.status, 200);
      return response.json();
    }

    const cold = await reply([staff('/start'), buyer('Готов к новому прогону. Напишите мне холодное предложение от имени страховой компании.')]);
    assert.match(cold.callOpening, /Удобно/u);
    assert.doesNotMatch(cold.draft, /оглавление|база знаний|учебные ответы|sport,/iu);

    const question = buyer('Меня интересует «Страхование для спорта». Что входит в покрытие?');
    const warm = await reply([staff('Здравствуйте! Могу подобрать полис.'), question]);
    assert.match(warm.draft, /травмы на любительских тренировках/iu);
    assert.doesNotMatch(warm.draft, /^(?:здравствуйте)|sport,|участник получил/iu);
    assert.equal(warm.checks[0].status, 'confirmed');

    const second = await reply([question, staff(warm.draft), buyer('На какой срок действует страховка, какие есть исключения и сколько стоит один полис?')]);
    assert.match(second.draft, /12 месяцев/);
    assert.match(second.draft, /профессиональные соревнования/iu);
    assert.match(second.draft, /1250 ₽/);
    assert.doesNotMatch(second.draft, /травмы на любительских тренировках|2490 ₽/iu);
    assert.equal(second.checks.length, 3);
    assert(second.checks.every(({ status, source }) => status === 'confirmed' && source === 'Условия полисов.csv'));

    const hot = await reply([question, buyer('Беру «Страхование для спорта», пришлите ссылку на оплату.')]);
    assert.equal(hot.orderRequested, true);
    assert.match(hot.callOpening, /оформление|оформлени|сверить/iu);

    const refusal = await reply([staff('Могу предложить вам страховку. Вам интересно такое предложение?'), buyer('нет.')]);
    assert.equal(refusal.draft, '');
    assert.equal(refusal.callOpening, '');
    assert.equal(refusal.orderRequested, false);

    for (const name of ['Акварель', 'Керамика', 'Графика', 'Лепка', 'Фотография', 'Каллиграфия']) {
      await addSource(name + '.txt', 'Вводное занятие по направлению «' + name + '» стоит 790 ₽.');
    }
    const options = await reply([staff('Здравствуйте! Хотите подобрать страховку?'), buyer('Какие варианты?')]);
    assert.match(options.draft, /Страхование для спорта/u);
    assert.match(options.draft, /Страхование квартиры/u);
    assert.equal(options.checks.length, 2);
    assert(options.checks.every(({ status, source }) => status === 'confirmed' && source === 'Условия полисов.csv'));

    knowledge.manage(shop, { sourceId: contract, action: 'disable' });
    const missing = await reply([question, buyer('А сколько стоит полис?')]);
    assert.equal(missing.checks[0].status, 'missing');
    assert.deepEqual(missing.evidence, []);
    assert.match(missing.draft, /пока не могу подтвердить цену/iu);
    assert.match(missing.recommendation, /цену/u);
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});
