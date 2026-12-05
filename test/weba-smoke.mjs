import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchFixture } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const first = 'Что входит в тариф «Стандарт»?';
const own = 'Уточню расписание занятий.';
const caption = 'Сколько стоит тариф «Плюс»?';

const preview = await launchFixture({ fixtureExtension: false, inspectPanel: true });
try {
  const { page } = preview;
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
  const prepareHistory = (loadPrevious) => list.evaluate((element, addPrevious) => {
    element.onscroll = null;
    element.style.height = '180px';
    element.style.overflowAnchor = 'none';
    const slide = element.querySelector('.Transition_slide-active');
    const messages = document.createElement('div');
    messages.className = 'messages-container';
    const row = (id, own, text) => `<article class="Message${own ? ' own' : ''}" data-message-id="${id}" style="min-height: 48px">
      <p class="text-content">${text}</p></article>`;
    messages.innerHTML = '<div class="backwards-trigger"></div>' +
      Array.from({ length: 8 }, (_, index) => row(20 + index, index % 2, 'Реплика ' + (index + 1))).join('') +
      '<div class="list-bottom-marker"></div>';
    messages.querySelector('[data-message-id="26"]').insertAdjacentHTML('beforeend',
      '<img class="full-media" width="1" height="1" alt="">');
    slide.replaceChildren(messages);
    element.scrollTop = element.scrollHeight;
    if (addPrevious) element.onscroll = () => {
      if (element.scrollTop <= 1 && !messages.querySelector('[data-message-id="1"]')) {
        messages.querySelector('.backwards-trigger').insertAdjacentHTML('afterend',
          row(1, false, 'Старый вопрос') + row(2, true, 'Старый ответ'));
      }
    };
    return element.scrollTop;
  }, loadPrevious);

  await prepareHistory(true);
  const anchorOffset = () => list.evaluate((element) =>
    element.querySelector('[data-message-id="27"]').getBoundingClientRect().top - element.getBoundingClientRect().top);
  const beforeScan = await anchorOffset();
  const history = await page.evaluate(async () => {
    const adapter = globalThis.otmetkaWebA;
    return adapter.collectHistory(adapter.current());
  });
  assert.equal(history.complete, true);
  assert.deepEqual(history.messages.map(({ id }) => id), ['1', '2', '20', '21', '22', '23', '24', '25', '26', '27']);
  assert.deepEqual(history.messages.find(({ id }) => id === '2'), { id: '2', role: 'staff', text: 'Старый ответ' });
  assert.deepEqual(history.messages.find(({ id }) => id === '26'), { id: '26', role: 'buyer', text: 'Реплика 7', media: 'photo' });
  assert(Math.abs(await anchorOffset() - beforeScan) < 2, 'History collection restores the original anchor');

  const start = await prepareHistory(false);
  await page.evaluate(() => {
    const adapter = globalThis.otmetkaWebA;
    globalThis.testHistoryScan = adapter.collectHistory(adapter.current());
  });
  await page.waitForFunction((initial) => document.querySelector('.MessageList').scrollTop < initial, start);
  const newTop = await list.evaluate((element) => {
    location.hash = '#503';
    element.dataset.listKey = '503_-1_thread';
    document.querySelector('.ChatInfo .Avatar').dataset.peerId = '503';
    element.scrollTop = 41;
    return element.scrollTop;
  });
  const interrupted = await page.evaluate(() => globalThis.testHistoryScan);
  assert.equal(interrupted.complete, false);
  assert.equal(await list.evaluate((element) => element.scrollTop), newTop);
  assert.equal(await composer.innerText(), 'Несохранённый черновик Telegram');
  console.log(JSON.stringify({ kind: 'weba_fixture', capture: 'passed', reusedHistoryNode: true, explicitSelection: true,
    restoredHistoryPosition: true, abortedOnChatChange: true }));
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
