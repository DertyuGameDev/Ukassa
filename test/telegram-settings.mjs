import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fixtureKeys } from '../server/config.mjs';
import { Knowledge } from '../server/knowledge.mjs';
import { launchFixture } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const env = await launchFixture({ fixtureExtension: false, telegramDemo: true, inspectPanel: true });
const { app, origin, page, context, extensionId } = env;
const optionsUrl = 'chrome-extension://' + extensionId + '/options.html';
const entry = page.locator('#watson-telegram-settings-entry');
const settings = page.locator('#watson-telegram-settings-page');
const heading = page.locator('#watson-telegram-settings-header');
const sidebar = page.locator('#LeftColumn');
const frameFor = (prefix) => {
  const matches = (frame) => frame.url().startsWith(prefix);
  return page.frames().find(matches) || page.waitForEvent('framenavigated', { predicate: matches, timeout: 12_000 });
};

const releaseOldReply = Promise.withResolvers();
const releaseUpload = Promise.withResolvers();
const releaseIndex = Promise.withResolvers();

try {
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html>
    <html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>WebA settings fixture</title>
    <style>
      :root { --color-background: #fff; --color-background-secondary: #e9eff4; --color-text: #162238;
        --color-text-secondary: #526170; --color-primary: #2355a8; --color-primary-foreground: #fff; }
      :root.theme-dark { --color-background: #192129; --color-background-secondary: #121b22;
        --color-text: #f0f3f5; --color-text-secondary: #adb8c6; --color-primary: #9ac0ff;
        --color-primary-foreground: #162238; color-scheme: dark; }
      body { margin: 0; color: var(--color-text); font: 16px system-ui; }
      #Main { display: flex; height: 100dvh; }
      #LeftColumn { width: min(320px, 100vw); height: 100%; background: var(--color-background-secondary); }
      #Settings, #LeftColumn .Transition_slide { height: 100%; }
      #MiddleColumn { flex: 1; background: var(--color-background); }
      .Transition_slide-inactive { display: none; }
      .left-header { height: 56px; padding-inline: 8px; box-sizing: border-box; display: flex; align-items: center;
        flex: none; background: var(--color-background); }
      .settings-main-scroll, .settings-content { height: calc(100% - 56px); overflow: auto; }
      .settings-main-scroll .profile { height: 260px; }
      .settings-main-scroll .other-options { height: 920px; }
      .settings-main-scroll .island { margin: 12px; padding: 6px; border-radius: 12px; background: var(--color-background); }
      .settings-main-scroll [data-list-row] { min-height: 52px; width: 100%; }
      @media (max-width: 600px) {
        #LeftColumn { position: fixed; inset: 0; width: 100vw; }
        #Main.chat-open #LeftColumn { transform: translateX(-100%); }
      }
    </style>
    <main id="Main" style="width: 100%">
      <div id="LeftColumn" class="Transition">
        <div id="chats" class="Transition_slide Transition_slide-active">
          <button type="button" id="open-settings">Настройки Telegram</button>
        </div>
        <div id="settings-slide" class="Transition_slide Transition_slide-inactive">
          <div id="Settings" class="Transition">
            <section id="main-settings" class="Transition_slide Transition_slide-active">
              <div class="left-header" data-testid="settings-header">
                <button type="button" data-testid="settings-back" aria-label="Назад">←</button>
                <h3 id="settings-title">Настройки</h3>
              </div>
              <div class="settings-main-scroll custom-scroll">
                <div class="profile"><button id="profile">Редактировать профиль</button></div>
                <div id="account-group" class="island">
                  <button type="button" data-list-row data-testid="settings-account">Аккаунт</button>
                  <button type="button" data-list-row data-testid="settings-general">Общие настройки</button>
                  <button type="button" data-list-row data-testid="settings-privacy" id="privacy">Конфиденциальность</button>
                </div>
                <div class="island other-options">Другие настройки</div>
              </div>
            </section>
            <section id="sub-settings" class="Transition_slide Transition_slide-inactive">
              <div class="left-header" data-testid="settings-header">
                <button id="back" type="button">Назад</button><h3>Конфиденциальность</h3>
              </div>
              <div class="settings-content custom-scroll">Кто может видеть профиль</div>
            </section>
          </div>
        </div>
      </div>
      <section id="MiddleColumn">Переписка</section>
    </main>
    <aside id="UserInfo"><div class="settings-main-scroll">Информация о пользователе</div></aside>
    <script>
      function route(from, to) {
        document.getElementById(from).className = 'Transition_slide Transition_slide-inactive';
        document.getElementById(to).className = 'Transition_slide Transition_slide-active';
      }
      document.getElementById('open-settings').onclick = () => route('chats', 'settings-slide');
      document.getElementById('privacy').onclick = () => route('main-settings', 'sub-settings');
      document.getElementById('back').onclick = () => route('sub-settings', 'main-settings');
    </script>` }));
  await page.goto(webA);
  const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
  await launcher.waitFor();
  assert.equal(await entry.count(), 0);
  const hostLayout = () => page.locator('#Main').evaluate((main) => ({ style: main.getAttribute('style'),
    sidebar: main.querySelector('#LeftColumn').getBoundingClientRect().toJSON(),
    chat: main.querySelector('#MiddleColumn').getBoundingClientRect().toJSON() }));
  const desktop = await hostLayout();

  await page.getByRole('button', { name: 'Настройки Telegram' }).click();
  await page.locator('#Settings #account-group > #watson-telegram-settings-entry').waitFor();
  assert.equal(await entry.evaluate((element) => element.previousElementSibling.id), 'privacy');
  await page.locator('#privacy').click();
  await entry.waitFor({ state: 'detached' });
  await page.locator('#account-group').evaluate((group) => {
    for (const nativeRow of group.children) nativeRow.removeAttribute('data-testid');
  });
  await page.locator('#back').click();
  await page.locator('#Settings #account-group > #watson-telegram-settings-entry').waitFor();

  const tabsBefore = context.pages().length;
  const list = page.locator('#main-settings .settings-main-scroll');
  await list.evaluate((element) => { element.scrollTop = 190; });
  await page.locator('#privacy').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-entry');
  const scrollBefore = await list.evaluate((element) => element.scrollTop);
  assert(scrollBefore > 0);
  await page.keyboard.press('Enter');
  await page.locator('#main-settings [data-testid="settings-header"] > #watson-telegram-settings-header').waitFor();
  await page.locator('#main-settings > #watson-telegram-settings-page').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-header');
  const embedded = await frameFor(optionsUrl + '#telegram=');
  await embedded.locator('#settings-view').waitFor();
  assert.equal(await page.locator('#settings-title').isVisible(), false);
  assert.equal(await page.locator('dialog[open], #watson-telegram-settings-dialog').count(), 0);
  assert.equal(context.pages().length, tabsBefore);
  assert.deepEqual(await hostLayout(), desktop);
  const within = await settings.boundingBox();
  assert.equal(within.width, desktop.sidebar.width);
  assert.equal(within.y, desktop.sidebar.y + 56);
  assert.equal(within.height, desktop.sidebar.height - 56);
  assert(await embedded.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await embedded.locator('body[data-scheme=light][data-telegram-theme=true]').waitFor();
  assert.equal(await embedded.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(233, 239, 244)');
  await page.evaluate(() => document.documentElement.classList.add('theme-dark'));
  await embedded.locator('body[data-scheme=dark][data-telegram-theme=true]').waitFor();
  assert.equal(await embedded.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(18, 27, 34)');

  await page.evaluate((url) => {
    const rogue = document.createElement('iframe');
    rogue.id = 'ungranted-options';
    rogue.src = url;
    document.body.append(rogue);
  }, embedded.url());
  const ungranted = page.frameLocator('#ungranted-options');
  await ungranted.locator('#embed-blocked').waitFor();
  assert.equal(await ungranted.locator('#settings-view').isVisible(), false);
  await page.locator('#ungranted-options').evaluate((element) => element.remove());

  async function login(frame, key) {
    await frame.getByLabel('Ключ сотрудника').fill(key);
    await frame.getByRole('button', { name: 'Войти', exact: true }).click();
    await frame.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  }
  await login(embedded, fixtureKeys.lead);
  await embedded.getByRole('button', { name: 'Проверить каталог и MCP' }).click();
  await embedded.locator('#result').filter({ hasText: 'create_payment' }).waitFor();
  await embedded.getByRole('button', { name: 'Выйти', exact: true }).click();
  await login(embedded, fixtureKeys.kurs);
  assert.equal(await embedded.getByRole('button', { name: 'Проверить каталог и MCP' }).isVisible(), false);

  await page.setViewportSize({ width: 390, height: 700 });
  const mobile = await embedded.evaluate(() => ({ width: innerWidth, height: innerHeight,
    scrollWidth: document.documentElement.scrollWidth }));
  assert(mobile.width <= 390 && mobile.height <= 700 && mobile.scrollWidth === mobile.width);
  await embedded.getByRole('button', { name: 'Выйти', exact: true }).focus();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-entry');
  assert.equal(await page.locator('#settings-title').isVisible(), true);
  assert.equal(await list.evaluate((element) => element.scrollTop), scrollBefore);

  await entry.click();
  const reopened = await frameFor(optionsUrl + '#telegram=');
  await reopened.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  await page.evaluate(() => {
    document.getElementById('settings-slide').className = 'Transition_slide Transition_slide-inactive';
    document.getElementById('chats').className = 'Transition_slide Transition_slide-active';
  });
  await entry.waitFor({ state: 'detached' });
  await settings.waitFor({ state: 'detached' });

  await page.evaluate(() => document.getElementById('Main').classList.add('chat-open'));
  await launcher.click();
  const gear = page.getByRole('button', { name: 'Настройки', exact: true });
  await gear.click();
  const fromGear = await frameFor(optionsUrl + '#telegram=');
  await fromGear.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  assert((await sidebar.boundingBox()).x >= 0);
  await heading.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-header');
  await page.keyboard.press('Enter');
  await settings.waitFor({ state: 'detached' });
  assert((await sidebar.boundingBox()).x < 0);
  assert(await gear.evaluate((element) => element.matches(':focus')));
  assert.equal(context.pages().length, tabsBefore);
  const standalone = await context.newPage();
  await standalone.goto(optionsUrl);
  await standalone.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  await standalone.getByRole('button', { name: 'Выйти', exact: true }).click();
  await login(standalone, fixtureKeys.lead);
  await standalone.close();

  const org = { id: 'kurs', storeRef: 'fixture-kurs' };
  const knowledge = new Knowledge(app.store, { mode: 'fixture', model: { provider: 'fixture' },
    dataDir: dirname(app.store.get('PRAGMA database_list').file) });
  const v1 = Buffer.from('Вводное занятие по акварели длится 45 минут.');
  knowledge.register(org, org.storeRef);
  const versionId = randomUUID();
  await knowledge.upload(org, { id: versionId, name: 'Условия.txt', mime: 'text/plain', size: v1.length, offset: 0,
    data: v1.toString('base64') });
  const sourceId = knowledge.details(org).sources[0].id;
  const rendered = Promise.withResolvers();
  const uploadStarted = Promise.withResolvers();
  const indexStarted = Promise.withResolvers();
  const historyRequests = [];
  const replies = [];
  const contextRequests = [];
  const older = { id: 11, role: 'buyer', text: 'Интересует вводное занятие по акварели.' };
  const question = { id: 12, role: 'buyer', text: 'Сколько оно длится?' };
  const followup = { id: 13, role: 'buyer', text: 'Подскажите, сколько минут длится занятие?' };
  let transcript = [older, question];
  let olderRequest;
  await context.route(origin + '/api/v1/context', async (route) => {
    contextRequests.push(route.request().postDataJSON());
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), telegramHistory: true } });
  });
  await context.route(origin + '/api/v1/telegram/history', async (route) => {
    historyRequests.push(route.request().postDataJSON());
    await route.fulfill({ json: { messages: transcript, nextBeforeId: null } });
  });
  await context.route(origin + '/api/v1/conversation', async (route) => {
    const body = route.request().postDataJSON();
    if (body.phase !== 'reply') { await route.continue(); return; }
    replies.push(body);
    const response = await route.fetch();
    if (replies.length === 2) {
      olderRequest = route.request();
      assert.match((await response.json()).draft, /45 минут/u);
      rendered.resolve();
      await releaseOldReply.promise;
    }
    await route.fulfill({ response });
  });
  await context.route(origin + '/api/v1/knowledge/file', async (route) => {
    uploadStarted.resolve();
    await releaseUpload.promise;
    await route.continue();
  });
  await context.route(origin + '/api/v1/knowledge/index', async (route) => {
    const body = route.request().postDataJSON();
    assert.equal(body.attachment?.type, 'visual');
    indexStarted.resolve();
    await releaseIndex.promise;
    const response = await route.fetch({ postData: { ...body, attachment: { type: 'text',
      text: 'Вводное занятие по акварели длится 75 минут.' } } });
    await route.fulfill({ response });
  });

  await page.bringToFront();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((message) => {
    location.hash = '501';
    const column = document.getElementById('MiddleColumn');
    column.innerHTML = `
      <header class="MiddleHeader"><div class="ChatInfo"><span class="Avatar" data-peer-id="501"></span></div></header>
      <div class="messages-layout">
        <div class="MessageList Transition" data-list-key="501_0_thread" style="height: 200px; overflow: auto">
          <div class="Transition_slide Transition_slide-active" style="height: fit-content">
            <div class="messages-container"><div class="backwards-trigger"></div>
              <article class="Message" data-message-id="${message.id}"><p class="text-content">${message.text}</p></article>
              <div class="list-bottom-marker"></div>
            </div>
          </div>
        </div>
        <div id="editable-message-text" contenteditable="true" role="textbox" aria-label="Поле ввода сообщения"></div>
      </div>`;
  }, question);
  const draftWith = (text) => page.waitForFunction((contents) => document.getElementById('otmetka-extension')
    ?.shadowRoot.getElementById('suggestion-draft').value.includes(contents), text);
  await draftWith('45 минут');
  assert.equal(historyRequests.length, 1);
  assert.equal(replies.length, 1);

  transcript = [...transcript, followup];
  await page.locator('.list-bottom-marker').evaluate((marker, row) => {
    const message = document.createElement('article');
    message.className = 'Message';
    message.dataset.messageId = row.id;
    const paragraph = document.createElement('p');
    paragraph.className = 'text-content';
    paragraph.textContent = row.text;
    message.append(paragraph);
    marker.before(message);
  }, followup);
  await rendered.promise;
  assert.equal(historyRequests.length, 2);

  await gear.click();
  const uploadFrame = await frameFor(optionsUrl + '#telegram=');
  await uploadFrame.locator('#knowledge-account').waitFor();
  await uploadFrame.locator('#replace-options > summary').click();
  await uploadFrame.locator('#replace-source').selectOption(sourceId);
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await uploadFrame.locator('#facts-files').setInputFiles({ name: 'Условия.png', mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64') });
  await uploadStarted.promise;
  await uploadFrame.locator('#settings-view').evaluate((view) => {
    view.tabIndex = -1;
    view.focus();
  });
  const forced = () => contextRequests.filter(({ refreshKnowledge }) => refreshKnowledge).length;
  const beforeRefresh = forced();
  await page.keyboard.press('Escape');
  await uploadFrame.locator('#settings-view[inert]').waitFor({ state: 'attached' });
  assert(await settings.isVisible());
  assert.equal(forced(), beforeRefresh);
  releaseUpload.resolve();
  await indexStarted.promise;
  assert(await settings.isVisible());
  assert.equal(forced(), beforeRefresh);
  releaseIndex.resolve();
  await settings.waitFor({ state: 'detached' });
  await draftWith('75 минут');
  const olderDelivered = context.waitForEvent('requestfinished', { predicate: (request) => request === olderRequest });
  releaseOldReply.resolve();
  await olderDelivered;
  await page.waitForFunction(() => document.getElementById('otmetka-extension').shadowRoot.getElementById('panel')
    .getAttribute('aria-busy') === 'false');
  assert.equal(forced(), beforeRefresh + 1);
  assert.equal(replies.length, 3);
  assert.equal(historyRequests.length, 2);
  assert.deepEqual(replies[2].messages, transcript.map(({ role, text }) => ({ role, text })));
  assert.equal(replies[2].complete, true);
  assert.match(await page.locator('#suggestion-draft').inputValue(), /75 минут/u);
  assert.equal((await page.locator('#editable-message-text').innerText()).trim(), '');
  assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);

  await gear.click();
  const unchanged = await frameFor(optionsUrl + '#telegram=');
  await unchanged.locator('#knowledge-account').waitFor();
  const unchangedCheck = context.waitForEvent('requestfinished', { predicate: (request) => request.url() === origin + '/api/v1/context' &&
    request.postDataJSON()?.refreshKnowledge === true });
  await page.keyboard.press('Enter');
  await settings.waitFor({ state: 'detached' });
  await unchangedCheck;
  await page.waitForTimeout(250);
  assert.equal(forced(), beforeRefresh + 2);
  assert.equal(replies.length, 3);
  assert.equal(historyRequests.length, 2);
  console.log('Telegram Settings fixture passed: native group and header, light/dark palette, permissions, focus, scroll and mobile sidebar');
  console.log('Knowledge refresh fixture passed: waits for file and index, reuses history, ignores the stale reply, skips unchanged revisions');
} finally {
  releaseUpload.resolve();
  releaseIndex.resolve();
  releaseOldReply.resolve();
  await env.close();
}
