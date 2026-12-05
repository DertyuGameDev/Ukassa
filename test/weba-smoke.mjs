import assert from 'node:assert/strict';
import { launchFixture, signIn } from './fixture-browser.mjs';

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
  const layout = () => page.locator('#Main').evaluate((element) =>
    ({ rect: element.getBoundingClientRect().toJSON(), width: element.style.width }));
  const before = await layout();
  const panel = page.getByRole('complementary', { name: /Watson\.ai/u });
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  await signIn(preview);
  const analyze = panel.locator('#analyze');
  const capture = panel.locator('#capture');
  const captured = async (text) => {
    await analyze.click();
    await capture.filter({ hasText: text }).waitFor();
    assert.equal(await capture.textContent(), text);
  };

  await captured(first);
  assert.deepEqual(await layout(), before);
  await page.locator('.Message.own .text-content').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await captured(own);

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
  await captured(caption);
  assert.equal(await page.locator('#editable-message-text').innerText(), '');
  console.log(JSON.stringify({ kind: 'weba_fixture', capture: 'passed', reusedHistoryNode: true, explicitSelection: true }));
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
