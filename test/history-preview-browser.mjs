import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { Knowledge } from '../server/knowledge.mjs';
import { launchFixture, signIn } from './fixture-browser.mjs';

const env = await launchFixture({ fixtureExtension: false, inspectPanel: true });
const { page, context, origin, app } = env;
const telegram = 'https://web.telegram.org/a/';
const buyer = (id, text) => ({ id, text, role: 'buyer' });
const refining = buyer(211, 'Сколько длится занятие по акварели?');
const confirmed = buyer(311, 'Сколько стоит вводное занятие?');
const restricted = buyer(411, 'Можно выбрать занятие на воскресенье?');
const earlier = buyer(110, 'Договорились на воскресенье.');
const outage = buyer(511, 'Как проходит онлайн-консультация?');
const outageFollowup = buyer(512, 'А когда она начинается?');
const replyByBuyer = new Map([
  [refining.text, { preview: 'Подскажите, какое занятие вас интересует?', final: 'Вводное занятие длится 45 минут.' }],
  [confirmed.text, { preview: 'Вводное занятие стоит 500 рублей.' }],
  [outage.text, { final: 'Консультация проходит онлайн.' }],
  [outageFollowup.text, { final: 'Подскажите, на какой день вы записаны?' }]
]);
const scenarios = new Map([
  ['501', { target: refining, earlier, waiting: Promise.withResolvers(), release: Promise.withResolvers(),
    refining: Promise.withResolvers(), refined: Promise.withResolvers() }],
  ['502', { target: confirmed, earlier, waiting: Promise.withResolvers(), release: Promise.withResolvers() }],
  ['503', { target: restricted, forbidden: true }],
  ['504', { target: outage, unavailable: true, requests: 0 }]
]);
const requests = [];

function row({ id, text }) {
  return `<article class="Message" data-message-id="${id}"><p class="text-content">${text}</p></article>`;
}

try {
  const knowledge = new Knowledge(app.store, { mode: 'fixture', model: { provider: 'fixture' },
    dataDir: dirname(app.store.get('PRAGMA database_list').file) });
  const org = { id: 'kurs', storeRef: 'fixture-kurs' };
  const source = Buffer.from('Вводное занятие по акварели длится 45 минут. Цена 500 рублей.');
  knowledge.register(org, org.storeRef);
  await knowledge.upload(org, { id: randomUUID(), name: 'Порядок работы.txt', mime: 'text/plain', size: source.length,
    offset: 0, data: source.toString('base64') });

  await page.route(telegram, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <meta charset="utf-8"><title>Контекст Watson.ai</title>
    <style>#Main { height: 100vh; } #MiddleColumn { min-height: 500px; }
    .MessageList { height: 200px; overflow: auto; } #editable-message-text { height: 40px; }</style>
    <div id="Main"><main id="MiddleColumn">
      <header class="MiddleHeader"><div class="ChatInfo"><span class="Avatar" data-peer-id="501"></span>
        <h2 class="title">Тестовый диалог</h2></div></header>
      <div class="messages-layout">
        <div class="MessageList" data-list-key="501_0_thread"><div class="messages-container">
          <div class="backwards-trigger"></div>${row(refining)}<div class="list-bottom-marker"></div>
        </div></div>
        <div id="editable-message-text" contenteditable="true">Текст менеджера</div>
      </div>
    </main></div>` }));

  // Exercise the same composer controls as a live shop in this synthetic browser.
  await context.route(origin + '/api/v1/session', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), mode: 'live' } });
  });
  await context.route(origin + '/api/v1/context', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), telegramHistory: true } });
  });
  await context.route(origin + '/api/v1/telegram/history', async (route) => {
    const { peer, beforeId } = route.request().postDataJSON();
    const scenario = scenarios.get(peer);
    assert(scenario, 'Only synthetic chat history can be read.');
    if (scenario.forbidden) {
      await route.fulfill({ status: 403, json: { code: 'telegram_not_readable', message: 'Чтение закрыто.' } });
    } else if (scenario.unavailable) {
      scenario.requests++;
      await route.fulfill({ status: 503, json: { code: 'telegram_unavailable' } });
    } else if (beforeId) {
      scenario.waiting.resolve();
      await scenario.release.promise;
      await route.fulfill({ json: { messages: [scenario.earlier], nextBeforeId: null } });
    } else {
      await route.fulfill({ json: { messages: [scenario.target], nextBeforeId: scenario.target.id } });
    }
  });
  await context.route(origin + '/api/v1/conversation', async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const target = body.messages.findLast(({ role }) => role === 'buyer')?.text;
    const reply = replyByBuyer.get(target);
    assert(reply, 'Only the approved test dialog can be analyzed.');
    if (body.latency === 'fast') {
      await route.fulfill({ json: { draft: reply.preview, checks: [{ label: 'Условия', status: 'confirmed',
        source: 'Порядок работы.txt', quote: 'Пример текста из базы' }] } });
    } else {
      scenarios.get('501').refining.resolve();
      await scenarios.get('501').refined.promise;
      await route.fulfill({ json: { draft: reply.final, checks: [] } });
    }
  });

  await page.goto(telegram + '#501');
  await signIn(env);
  const panel = page.getByRole('complementary', { name: 'Watson.ai', exact: true });
  const draft = panel.locator('#suggestion-draft');
  const status = (text) => panel.locator('#conversation-status').filter({ hasText: text }).waitFor();
  const elapsed = () => performance.now() - start;
  const start = performance.now();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  await scenarios.get('501').waiting.promise;
  await status('Ответ по последним сообщениям');
  assert.equal(await draft.inputValue(), replyByBuyer.get(refining.text).preview);
  const firstDraftMs = Math.round(elapsed());
  assert(await panel.getByRole('button', { name: 'Вставить в чат' }).isEnabled());
  assert(await panel.getByRole('button', { name: 'Копировать', exact: true }).isEnabled());
  assert(await panel.getByRole('button', { name: 'Отправить в Telegram' }).isDisabled());
  assert.deepEqual(requests.map(({ latency }) => latency), ['fast']);

  scenarios.get('501').release.resolve();
  await scenarios.get('501').refining.promise;
  const edited = 'Мой ответ после ручной правки.';
  await draft.fill(edited);
  scenarios.get('501').refined.resolve();
  await status('Прочитано · 2');
  assert.equal(await draft.inputValue(), edited);
  assert.deepEqual(requests.map(({ latency }) => latency), ['fast', undefined]);
  assert(requests[1].messages.some(({ text }) => text === earlier.text));

  async function switchChat(peer, target) {
    await page.evaluate(({ peer, id, text }) => {
      const list = document.querySelector('.MessageList');
      list.dataset.listKey = peer + '_0_thread';
      document.querySelector('.Avatar').dataset.peerId = peer;
      list.querySelector('.Message').dataset.messageId = id;
      list.querySelector('.text-content').textContent = text;
      location.hash = '#' + peer;
    }, { peer, ...target });
  }

  await switchChat('502', confirmed);
  await scenarios.get('502').waiting.promise;
  await status('Ответ по последним сообщениям');
  assert.equal(await draft.inputValue(), replyByBuyer.get(confirmed.text).preview);
  await page.mouse.move(400, 180);
  await page.mouse.wheel(0, -180);
  await status('Доступная часть · 1');
  scenarios.get('502').release.resolve();
  assert.equal(await draft.inputValue(), replyByBuyer.get(confirmed.text).preview);
  assert.equal(requests.length, 3);

  await switchChat('503', restricted);
  await status('Сверка недоступна');
  assert.equal(requests.length, 3, 'A refused history must not send the visible text for early analysis.');

  await switchChat('504', outage);
  await status('Доступная часть · 1');
  await switchChat('504', outageFollowup);
  await status('Доступная часть · 2');
  assert.equal(scenarios.get('504').requests, 1, 'A recent technical failure uses the available history on the next message.');
  assert.deepEqual(requests.slice(-2).map(({ messages }) => messages.at(-1).text), [outage.text, outageFollowup.text]);

  assert.equal(await page.locator('#editable-message-text').innerText(), 'Текст менеджера');
  console.log(`History preview passed: first usable draft ${firstDraftMs}ms before older page, final context, preserved edit, cancellation, access denied and technical fallback.`);
} finally {
  for (const scenario of scenarios.values()) {
    scenario.release?.resolve();
    scenario.refined?.resolve();
  }
  await env.close();
}
