import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Knowledge } from '../server/knowledge.mjs';
import { launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const first = 'Что входит в тариф «Стандарт»?';
const own = 'Уточню расписание занятий.';
const caption = 'Сколько стоит тариф «Плюс»?';

const preview = await launchFixture({ fixtureExtension: false, inspectPanel: true });
try {
  const { app, context, page, origin } = preview;
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html>
    <html lang="ru"><meta charset="utf-8"><title>WebA capture fixture</title>
    <style>
      body { margin: 0; font: 16px system-ui; }
      #Main { height: 100dvh; }
      #MiddleColumn { display: grid; grid-template-rows: 60px 1fr; height: 100%; }
      .messages-layout { display: grid; grid-template-rows: minmax(0, 1fr) 64px; }
      .MessageList { overflow: auto; padding: 16px; }
      .text-content { margin: 0; padding: 8px; }
      #editable-message-text { border: 1px solid; margin: 8px; }
    </style>
    <div id="Main" style="width: 100%">
      <main id="MiddleColumn">
        <header class="MiddleHeader">
          <div class="ChatInfo"><span class="Avatar" data-peer-id="501"></span><h2 class="title">Первый чат</h2></div>
        </header>
        <div class="messages-layout">
          <div class="MessageList Transition" data-list-key="501_0_thread">
            <section class="Transition_slide Transition_slide-active">
              <article class="Message" data-message-id="11">
                <p class="text-content">${first}<span class="MessageMeta">12:30</span></p>
              </article>
              <article class="Message own" data-message-id="12">
                <p class="text-content">${own}</p>
              </article>
            </section>
          </div>
          <div id="editable-message-text" contenteditable="true" role="textbox" aria-label="Поле ввода сообщения"></div>
        </div>
      </main>
    </div>` }));

  await page.goto(webA + '#501');
  const adapterSource = await readFile(new URL('../extension/weba.js', import.meta.url), 'utf8');
  await page.addScriptTag({ content: 'const OT_CONFIG = { fixture: false };\n' + adapterSource });
  const layout = () => page.locator('#Main').evaluate((element) =>
    ({ rect: element.getBoundingClientRect().toJSON(), width: element.style.width }));
  const before = await layout();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  const capture = () => page.evaluate(() => {
    const adapter = globalThis.otmetkaWebA;
    const frame = adapter.current();
    return adapter.capture(frame, adapter.selection(frame), false)?.text;
  });
  assert.equal(await capture(), first);
  assert.deepEqual(await layout(), before);
  await page.locator('.Message.own .text-content').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  assert.equal(await capture(), own);

  await page.evaluate(() => { location.hash = '#502'; });
  await page.locator('.MessageList').evaluate((list, text) => {
    list.dataset.listKey = '502_0_thread';
    document.querySelector('.ChatInfo .Avatar').dataset.peerId = '502';
    document.querySelector('.ChatInfo .title').textContent = 'Второй чат';
    list.querySelector('.Transition_slide-active').innerHTML = `
      <article class="Message" data-message-id="21">
        <div class="content-inner">
          <p class="text-content"><span class="MessageMeta">12:31</span></p>
          <p class="text-content">${text}</p>
        </div>
      </article>`;
  }, caption);
  assert.equal(await capture(), caption);

  const list = page.locator('.MessageList');
  const composer = page.locator('#editable-message-text');
  await composer.fill('Несохранённый черновик Telegram');
  const standard = Array.from({ length: 8 }, (_, index) => ({
    id: 20 + index, role: index % 2 ? 'staff' : 'buyer', text: 'Реплика ' + (index + 1), ...(index === 6 && { media: 'photo' })
  }));
  const older = [{ id: 1, role: 'buyer', text: 'Старый вопрос' }, { id: 2, role: 'staff', text: 'Старый ответ' }];
  const outgoing = { id: 28, role: 'staff', text: 'Сообщение менеджера' };
  const incoming = { id: 29, role: 'buyer', text: 'Будут ли занятия по воскресеньям?' };
  const newBuyer = { id: 30, role: 'buyer', text: 'Как проходит консультация?' };
  const lastBuyer = { id: 31, role: 'buyer', text: 'Можно уточнить время занятия?' };
  const cleared = { id: 32, role: 'action', text: 'History was cleared' };
  const afterClear = { id: 33, role: 'buyer', text: 'Сколько стоит пробное занятие и сколько оно длится?' };
  async function setWindow(messages, atEnd) {
    return list.evaluate((element, { messages, atEnd }) => {
      element.style.height = '180px';
      element.style.overflowAnchor = 'none';
      const container = document.createElement('div');
      container.className = 'messages-container';
      container.innerHTML = '<div class="backwards-trigger"></div>';
      for (const { id, role, text, media } of messages) {
        const row = document.createElement('article');
        row.dataset.messageId = id;
        row.className = role === 'action' ? 'ActionMessage message-list-item' : 'Message' + (role === 'staff' ? ' own' : '');
        row.style.minHeight = '48px';
        const paragraph = document.createElement('p');
        paragraph.className = 'text-content';
        if (role === 'action') paragraph.setAttribute('role', 'button');
        paragraph.textContent = text;
        row.append(paragraph);
        if (media === 'photo') row.insertAdjacentHTML('beforeend', '<img class="full-media" width="1" height="1" alt="">');
        container.append(row);
      }
      if (atEnd) container.insertAdjacentHTML('beforeend', '<div class="list-bottom-marker"></div>');
      element.querySelector('.Transition_slide-active').replaceChildren(container);
      element.scrollTop = atEnd ? element.scrollHeight : 30;
      return element.scrollTop;
    }, { messages, atEnd });
  }
  const initialPosition = await setWindow(standard, true);
  await list.evaluate((element) => {
    element.scrollTo = () => { throw new Error('Watson.ai must leave Telegram scroll position alone'); };
  });
  const available = await page.evaluate(() => {
    const adapter = globalThis.otmetkaWebA;
    return adapter.collectHistory(adapter.current());
  });
  assert.equal(available.complete, false);
  assert.equal(available.messages.length, 8);
  assert.equal(await list.evaluate((element) => element.scrollTop), initialPosition);
  assert.deepEqual(available.messages.find(({ id }) => id === '26'), { id: '26', role: 'buyer', text: 'Реплика 7', media: 'photo' });

  const requests = [];
  const pages = [];
  let provider = 'unavailable';
  let paidCard;
  let remoteAddOnHistory;
  context.on('request', (request) => {
    if (request.url() !== origin + '/api/v1/conversation') return;
    const body = request.postDataJSON();
    if (body?.phase === 'reply') requests.push(body);
  });
  await context.route(origin + '/api/v1/context', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, telegramHistory: true, card: paidCard || data.card } });
  });
  await context.route(origin + '/api/v1/telegram/history', async (route) => {
    const { beforeId } = route.request().postDataJSON();
    pages.push(beforeId ?? null);
    if (remoteAddOnHistory) {
      await route.fulfill({ json: { messages: remoteAddOnHistory, nextBeforeId: null } });
    } else if (provider === 'unavailable') {
      await route.fulfill({ status: 503, json: { code: 'telegram_unavailable' } });
    } else if (provider === 'initial') {
      await route.fulfill({ json: beforeId ? { messages: older, nextBeforeId: null }
        : { messages: [...standard, outgoing, incoming, newBuyer], nextBeforeId: 20 } });
    } else if (provider === 'cleared') {
      await route.fulfill({ json: { messages: [...older, lastBuyer, afterClear], nextBeforeId: cleared.id } });
    } else {
      await route.fulfill({ json: { messages: [newBuyer, lastBuyer], nextBeforeId: 30 } });
    }
  });
  const knowledge = new Knowledge(app.store, { mode: 'fixture', model: { provider: 'fixture' },
    dataDir: dirname(app.store.get('PRAGMA database_list').file) });
  const org = { id: 'kurs', storeRef: 'fixture-kurs' };
  const source = Buffer.from('Учебный центр проводит консультации и занятия по будням и по воскресеньям.');
  knowledge.register(org, org.storeRef);
  await knowledge.upload(org, { id: randomUUID(), name: 'Порядок работы.txt', mime: 'text/plain', size: source.length,
    offset: 0, data: source.toString('base64') });
  await signIn(preview);
  const panel = page.getByRole('complementary', { name: 'Watson.ai', exact: true });
  const status = (text) => panel.locator('#conversation-status').filter({ hasText: text }).waitFor();
  await status('Доступная часть · 8');
  assert.equal(await list.evaluate((element) => element.scrollTop), initialPosition);
  assert.deepEqual(pages, [null]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].complete, false);

  const oldPosition = await setWindow([...older, ...standard.slice(0, 3)], false);
  await page.waitForTimeout(900);
  assert.equal(await list.evaluate((element) => element.scrollTop), oldPosition);
  await setWindow([...standard, outgoing], true);
  await page.waitForTimeout(950);
  assert.equal(requests.length, 1);
  assert.deepEqual(pages, [null]);
  await setWindow([...standard, outgoing, incoming], true);
  await status('Прочитано · 12');
  assert.equal(requests.length, 2);
  assert.equal(requests[1].complete, true);
  assert.equal(requests[1].messages.filter(({ text }) => text === 'Старый вопрос').length, 1);
  await setWindow([...standard, outgoing, incoming], true);
  await page.waitForTimeout(950);
  assert.equal(requests.length, 2);

  provider = 'initial';
  await page.waitForTimeout(1_500);
  await setWindow([...standard, outgoing, incoming, newBuyer], true);
  await status('Прочитано · 13');
  assert.deepEqual(pages, [null, null, null, 20]);
  provider = 'incremental';
  await setWindow([...standard, outgoing, incoming, newBuyer, lastBuyer], true);
  await status('Прочитано · 14');
  assert.deepEqual(pages, [null, null, null, 20, null]);
  assert.equal(requests.length, 4);
  provider = 'cleared';
  const freshReply = context.waitForEvent('request', { predicate: (request) => request.url() === origin + '/api/v1/conversation' &&
    request.postDataJSON()?.phase === 'reply' });
  await setWindow([lastBuyer, cleared, afterClear], true);
  const freshBody = (await freshReply).postDataJSON();
  assert.deepEqual(freshBody.messages, [{ role: 'buyer', text: afterClear.text }]);
  assert.deepEqual(freshBody.summaries, []);
  assert.equal(freshBody.complete, true);
  assert.deepEqual(pages, [null, null, null, 20, null, null]);
  assert.equal(await composer.innerText(), 'Несохранённый черновик Telegram');
  await status('Прочитано · 1');

  paidCard = {
    id: randomUUID(), status: 'succeeded', label: 'Сделка завершена',
    snapshot: { amountMinor: 1990, items: [], conflicts: [] }, journal: [],
    addOn: { name: 'Практический сборник', unitMinor: 990, benefit: 'Пять упражнений по теме курса.', source: 'Каталог' }
  };
  provider = 'unavailable';
  await panel.getByRole('button', { name: 'Закрыть панель' }).click();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  await panel.getByRole('tab', { name: 'Оплата' }).click();
  const addOn = panel.locator('#order-add-on');
  await addOn.waitFor();
  const sentAddOn = { id: 34, role: 'staff', text: await addOn.locator('#add-on-draft').textContent() };
  const followUp = { id: 35, role: 'buyer', text: 'Как проходит консультация?' };
  await panel.getByRole('tab', { name: 'Ответ', exact: true }).click();
  await setWindow([afterClear, sentAddOn, followUp], true);
  await status('Прочитано · 3');
  assert.notEqual(await addOn.getAttribute('hidden'), null, 'Отправленное предложение скрыто');

  await setWindow([followUp, { id: 36, role: 'buyer', text: 'Можно уточнить время занятия?' }], true);
  await status('Прочитано · 4');
  assert.equal(await list.locator('[data-message-id="34"]').count(), 0);
  assert.notEqual(await addOn.getAttribute('hidden'), null, 'Предложение не возвращается после выгрузки исходящей реплики');

  await page.evaluate(() => {
    document.querySelector('.MessageList').dataset.listKey = '503_0_thread';
    document.querySelector('.ChatInfo .Avatar').dataset.peerId = '503';
    location.hash = '#503';
  });
  const otherBuyer = { id: 40, role: 'buyer', text: 'Что входит в «Практический сборник»?' };
  await setWindow([otherBuyer], true);
  await status('Доступная часть · 1');
  assert.equal(await addOn.getAttribute('hidden'), null, 'Предложение доступно в другом диалоге');

  const otherFollowUp = { id: 41, role: 'buyer', text: 'Как проходит консультация?' };
  remoteAddOnHistory = [sentAddOn, otherFollowUp];
  await page.waitForTimeout(1_500);
  await setWindow([otherBuyer, otherFollowUp], true);
  await status('Прочитано · 2');
  assert.equal(await list.locator('[data-message-id="34"]').count(), 0);
  assert.notEqual(await addOn.getAttribute('hidden'), null, 'Учтено исходящее предложение из Bratan');
  console.log(JSON.stringify({ kind: 'weba_fixture', capture: 'passed', reusedHistoryNode: true, explicitSelection: true,
    passiveHistory: true, outgoingIgnored: true, bratanFallback: true, bratanIncremental: true, clearedHistory: true,
    addOnHiddenAfterWindowChange: true }));
} finally {
  await preview.close();
}

const shell = await launchFixture({ fixtureExtension: false });
try {
  const { page } = shell;
  const response = await page.goto(webA, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  assert(response?.ok());
  await page.waitForFunction(() => !!document.getElementById('otmetka-extension'), undefined, { timeout: 20_000 });
  assert(await page.locator('#otmetka-extension').evaluate((host) => host.shadowRoot === null));
  console.log(JSON.stringify({ kind: 'weba_shell', url: webA, extension: 'mounted', authenticated: false }));
} finally {
  await shell.close();
}
