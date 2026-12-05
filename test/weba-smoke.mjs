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
  const slowBuyer = { id: 32, role: 'buyer', text: 'Отложенный запрос покупателя' };
  const newestBuyer = { id: 33, role: 'buyer', text: 'Подскажите, проходят ли занятия по будням?' };
  const timeoutBuyer = { id: 34, role: 'buyer', text: 'Запрос с задержкой' };
  const mediaBuyer = { id: 35, role: 'buyer', text: '', media: 'photo' };
  const reopenBuyer = { id: 36, role: 'buyer', text: 'Повторный вопрос после открытия панели' };
  const withCaption = { id: 37, role: 'buyer', text: 'Можно сверить условия на фото?', media: 'photo' };
  const readImage = 'Подпись, прочитанная из изображения';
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
        row.className = 'Message' + (role === 'staff' ? ' own' : '');
        row.style.minHeight = '48px';
        const paragraph = document.createElement('p');
        paragraph.className = 'text-content';
        paragraph.textContent = text;
        row.append(paragraph);
        if (media === 'photo') row.insertAdjacentHTML('beforeend', '<img class="full-media" width="1" height="1" alt="" ' +
          'src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPZ0AAAAASUVORK5CYII=">');
        container.append(row);
      }
      if (atEnd) container.insertAdjacentHTML('beforeend', '<div class="list-bottom-marker"></div>');
      window.watsonArrival = performance.now();
      element.querySelector('.Transition_slide-active').replaceChildren(container);
      element.scrollTop = atEnd ? element.scrollHeight : 30;
      return element.scrollTop;
    }, { messages, atEnd });
  }
  async function timedStatus(label) {
    const result = await page.waitForFunction((expected) => {
      const state = document.getElementById('otmetka-extension').shadowRoot.getElementById('conversation-status');
      if (state.textContent === expected) return { ms: Math.round(performance.now() - window.watsonArrival) };
    }, label);
    return (await result.jsonValue()).ms;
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
  const orders = [];
  const firstPreload = Promise.withResolvers();
  const releasePreload = Promise.withResolvers();
  const firstReply = Promise.withResolvers();
  const releaseStaleReply = Promise.withResolvers();
  const releaseTimeoutReply = Promise.withResolvers();
  const attachmentStarted = Promise.withResolvers();
  const releaseAttachment = Promise.withResolvers();
  const captionAttachmentStarted = Promise.withResolvers();
  const releaseCaptionAttachment = Promise.withResolvers();
  let attachments = 0;
  const reopenStarted = Promise.withResolvers();
  const releaseClosedReply = Promise.withResolvers();
  let reopenRequests = 0;
  async function observed(promise, route) {
    let timer;
    try {
      await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Expected request to ' + route)), 7500);
      })]);
    } finally { clearTimeout(timer); }
  }
  const latestText = (body) => body.messages.findLast(({ role }) => role === 'buyer')?.text;
  let provider = 'blocked';
  context.on('request', (request) => {
    if (request.url() === origin + '/api/v1/conversation') requests.push(request.postDataJSON());
    if (request.url() === origin + '/api/v1/analyze') orders.push(request.postDataJSON());
  });
  await context.route(origin + '/api/v1/conversation', async (route) => {
    const text = latestText(route.request().postDataJSON());
    if (text === slowBuyer.text || text === timeoutBuyer.text) {
      if (text === slowBuyer.text) firstReply.resolve();
      await (text === slowBuyer.text ? releaseStaleReply.promise : releaseTimeoutReply.promise);
      await route.fulfill({ json: { summary: '', recommendation: '', draft: 'Просроченная ссылка', orderRequested: true } }).catch(() => {});
      return;
    }
    if (text === reopenBuyer.text) {
      reopenRequests++;
      if (reopenRequests === 1) {
        reopenStarted.resolve();
        await releaseClosedReply.promise;
        await route.fulfill({ json: { summary: '', recommendation: '', draft: 'Ответ из закрытой панели', orderRequested: false } }).catch(() => {});
      } else {
        await route.fulfill({ json: { summary: '', recommendation: '', draft: 'Ответ после открытия панели', orderRequested: false } });
      }
      return;
    }
    if (text === readImage || text === withCaption.text || text === withCaption.text + '\n' + readImage) {
      const draft = text === readImage ? 'Ответ после чтения изображения'
        : text === withCaption.text ? 'Ответ по подписи' : 'Ответ по подписи и изображению';
      await route.fulfill({ json: { summary: '', recommendation: '', draft, orderRequested: text !== withCaption.text } });
      return;
    }
    await route.continue();
  });
  await context.route(origin + '/api/v1/attachment', async (route) => {
    if (++attachments === 1) {
      attachmentStarted.resolve();
      await releaseAttachment.promise;
    } else {
      captionAttachmentStarted.resolve();
      await releaseCaptionAttachment.promise;
    }
    await route.fulfill({ json: { text: readImage, summary: '' } });
  });
  await context.route(origin + '/api/v1/context', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), telegramHistory: true } });
  });
  await context.route(origin + '/api/v1/telegram/history', async (route) => {
    const { beforeId } = route.request().postDataJSON();
    pages.push(beforeId ?? null);
    if (provider === 'blocked') {
      firstPreload.resolve();
      await releasePreload.promise;
      await route.fulfill({ json: { messages: standard, nextBeforeId: 20 } }).catch(() => {});
    } else if (provider === 'unavailable') {
      await route.fulfill({ status: 503, json: { code: 'telegram_unavailable' } });
    } else if (provider === 'initial') {
      await route.fulfill({ json: beforeId ? { messages: [...older, { id: 3, role: 'staff', text: 'Ранний факт Bratan' }], nextBeforeId: null }
        : { messages: [...standard, outgoing, incoming, newBuyer], nextBeforeId: 20 } });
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
  await observed(firstPreload.promise, 'telegram/history');
  assert.equal(await list.evaluate((element) => element.scrollTop), initialPosition);
  assert.deepEqual(pages, [null]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].complete, false);
  assert.equal(requests[0].latency, 'fast');

  const oldPosition = await setWindow([...older, ...standard.slice(0, 3)], false);
  provider = 'unavailable';
  releasePreload.resolve();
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
  const backfillPage = context.waitForEvent('requestfinished', { predicate: (request) =>
    request.url() === origin + '/api/v1/telegram/history' && request.postDataJSON().beforeId === 20 });
  await setWindow([...standard, outgoing, incoming, newBuyer], true);
  await status('Прочитано · 13');
  await backfillPage;
  assert.deepEqual(pages, [null, null, null, 20]);
  provider = 'incremental';
  const recent = [...standard, outgoing, incoming, newBuyer, lastBuyer];
  const incrementalPage = context.waitForEvent('requestfinished', { predicate: (request) =>
    request.url() === origin + '/api/v1/telegram/history' });
  await setWindow(recent, true);
  await status('Прочитано · 15');
  await incrementalPage;
  assert.deepEqual(pages, [null, null, null, 20, null]);
  assert.equal(requests.length, 4);
  assert.equal(requests[3].messages.filter(({ text }) => text === 'Ранний факт Bratan').length, 1);

  const choice = 'Выбираю «Стандарт» для ребёнка.';
  const anchors = Array.from({ length: 110 }, (_, index) => index === 45
    ? { id: index + 4, role: 'buyer', text: choice }
    : { id: index + 4, role: 'staff', text: 'Контекст ' + index });
  const history = [older[0], ...anchors, ...recent.map((row) => ({ ...row, id: row.id + 120 }))];
  const pending = { ...slowBuyer, id: slowBuyer.id + 120 };
  const latest = { ...newestBuyer, id: newestBuyer.id + 120 };
  const overdue = { ...timeoutBuyer, id: timeoutBuyer.id + 120 };
  const photo = { ...mediaBuyer, id: mediaBuyer.id + 120 };
  provider = 'unavailable';
  await setWindow([...history, pending], true);
  await observed(firstReply.promise, 'conversation');
  await setWindow([...history, pending, latest], true);
  const fastReplyMs = await timedStatus('Доступная часть · 100');
  assert(fastReplyMs < 3000, 'A newer reply must not wait for an earlier request: ' + fastReplyMs + ' ms');
  const latestInput = requests.find((request) => latestText(request) === newestBuyer.text);
  assert.equal(latestInput.messages.length, 100);
  assert.equal(latestInput.messages[0].text, older[0].text);
  assert.equal(latestInput.messages.at(-1).text, newestBuyer.text);
  assert(latestInput.messages.some(({ text }) => text === choice));
  assert.equal(latestInput.complete, false);
  releaseStaleReply.resolve();
  await page.waitForTimeout(200);
  assert.doesNotMatch(await panel.locator('#suggestion-draft').textContent(), /Просроченная ссылка/u);

  await setWindow([...history, pending, latest, overdue], true);
  const deadlineMs = await timedStatus('Сверка недоступна');
  assert(deadlineMs < 3000, 'A timed-out request must finish the visible wait within three seconds: ' + deadlineMs + ' ms');
  assert.equal(await panel.locator('#suggestion-draft').isVisible(), false);
  releaseTimeoutReply.resolve();

  await setWindow([...history, pending, latest, overdue, photo], true);
  await observed(attachmentStarted.promise, 'attachment');
  assert.equal(requests.filter((request) => latestText(request) === '[Фото]').length, 1);
  releaseAttachment.resolve();
  await panel.getByRole('button', { name: /Ответ после чтения изображения/u }).waitFor();
  await setWindow([...history, pending, latest, overdue, photo, { ...reopenBuyer, id: reopenBuyer.id + 120 }], true);
  await observed(reopenStarted.promise, 'conversation before closing');
  await panel.getByRole('button', { name: 'Закрыть панель' }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.waitForTimeout(3100);
  releaseClosedReply.resolve();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  const reopenedDraft = panel.locator('#suggestion-draft').filter({ hasText: 'Ответ после открытия панели' });
  await reopenedDraft.waitFor();
  assert.equal(await reopenedDraft.textContent(), 'Ответ после открытия панели');
  assert.equal(reopenRequests, 2);

  await setWindow([...history, pending, latest, overdue, photo, { ...withCaption, id: withCaption.id + 120 }], true);
  await observed(captionAttachmentStarted.promise, 'caption attachment');
  const captionDraft = panel.locator('#suggestion-draft').filter({ hasText: 'Ответ по подписи' });
  assert.equal(await captionDraft.textContent(), 'Ответ по подписи');
  releaseCaptionAttachment.resolve();
  await panel.locator('#suggestion-draft').filter({ hasText: 'Ответ по подписи и изображению' }).waitFor();

  assert(requests.every(({ latency, phase, summaries }) => latency === 'fast' && phase === 'reply' && !summaries.length));
  assert.deepEqual(orders, []);
  assert.equal(await composer.innerText(), 'Несохранённый черновик Telegram');
  console.log(JSON.stringify({ kind: 'weba_fixture', capture: 'passed', reusedHistoryNode: true, explicitSelection: true,
    passiveHistory: true, outgoingIgnored: true, bratanFallback: true, bratanIncremental: true,
    fastReplyMs, deadlineMs, staleReplyIgnored: true, mediaRefinement: true, replyAfterReopening: true }));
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
