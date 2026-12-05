import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Knowledge } from '../server/knowledge.mjs';
import { launchFixture, signIn } from './fixture-browser.mjs';

const env = await launchFixture({ fixtureExtension: false, telegramDemo: true, inspectPanel: true });
const { app, context, page, extensionId, origin } = env;
const telegram = 'https://web.telegram.org/a/';
const course = 'Страхование для спорта';
const quote = 'Травмы на тренировках';
const file = '02-Покрытие.csv';
const secondaryFile = 'Полисы.txt';
const located = { sourceId: 'proof-source', versionId: 'proof-version', section: '<img src=x>', row: 2,
  column: 'В покрытии', recordId: 'sport' };

try {
  const knowledge = new Knowledge(app.store, { mode: 'fixture', model: { provider: 'fixture' },
    dataDir: dirname(app.store.get('PRAGMA database_list').file) });
  const org = { id: 'kurs', storeRef: 'fixture-kurs' };
  knowledge.register(org, org.storeRef);
  for (const [name, text] of [[file, 'tariff_id,Тариф,В покрытии,Исключения\nsport,' +
    course + ',' + quote + ',Профессиональные соревнования'], [secondaryFile, 'Полис действует после оплаты.']]) {
    const bytes = Buffer.from(text);
    await knowledge.upload(org, { id: randomUUID(), name, mime: 'text/plain', size: bytes.length, offset: 0,
      data: bytes.toString('base64') });
  }
  const worker = context.serviceWorkers().find((candidate) => new URL(candidate.url()).hostname === extensionId);
  await worker.evaluate(() => chrome.storage.session.set({ demoSignedOut: true }));

  await page.route(telegram, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<meta charset="utf-8"><style>#Main{display:flex;height:100dvh}#LeftColumn{width:340px}#Settings,.Transition_slide{height:100%}' +
    '.left-header{height:56px}.settings-main-scroll{height:150px}#MiddleColumn{flex:1}.MessageList{height:230px}</style>' +
    '<main id="Main"><aside id="LeftColumn"><div id="Settings"><div class="Transition_slide Transition_slide-active">' +
    '<header class="left-header"><h3>Настройки</h3></header><div class="settings-main-scroll"><div>' +
    '<button data-testid="settings-account">Аккаунт</button></div></div></div></div></aside>' +
    '<section id="MiddleColumn"><header class="MiddleHeader"><div class="ChatInfo"><span class="Avatar" data-peer-id="501"></span>' +
    '<h2 class="title">Проверка карты</h2></div></header><div class="messages-layout">' +
    '<div class="MessageList" data-list-key="501_0_thread"><div class="messages-container"><article class="Message" data-message-id="11">' +
    '<p class="text-content">Какие травмы покрывает полис для спорта?</p></article><div class="list-bottom-marker"></div></div></div>' +
    '<div id="editable-message-text" contenteditable="true"></div></div></section></main>'
  }));

  await context.route(origin + '/api/v1/conversation', async (route) => {
    const body = route.request().postDataJSON();
    assert.equal(body.includeEvidence, true);
    assert.equal(body.includeLocators, true);
    await route.fulfill({ json: {
      draft: 'Полис покрывает травмы на тренировках.',
      checks: [{ label: 'Покрытие', status: 'confirmed', source: file, quote }],
      evidence: [{ source: file, quote, locator: located }, { source: secondaryFile, quote: 'Полис действует после оплаты.' }]
    } });
  });

  await page.goto(telegram + '#501');
  await signIn(env);
  const panel = page.getByRole('complementary', { name: 'Watson.ai', exact: true });
  await panel.getByRole('tab', { name: 'Источники' }).click();
  const proof = panel.locator('#verified-sources');
  const location = proof.locator('.source-locator');
  await location.waitFor();
  assert.match(await location.textContent(), /Раздел <img src=x> · Строка 2 · Столбец В покрытии · Запись sport/u);
  assert.match(await location.textContent(), /Версия proof-version · ID файла proof-source/u);
  assert.equal(await location.count(), 1);
  assert.equal(await proof.locator('img').count(), 0);
  await proof.getByText('Полис действует после оплаты.').waitFor();

  await page.locator('#watson-telegram-settings-entry').click();
  const matches = (frame) => frame.url().startsWith('chrome-extension://' + extensionId + '/options.html#telegram=');
  const options = page.frames().find(matches) || await page.waitForEvent('framenavigated', { predicate: matches });
  await options.getByRole('tab', { name: 'Файлы' }).focus();
  await page.keyboard.press('ArrowRight');
  const tab = options.getByRole('tab', { name: 'Контекст модели' });
  assert.equal(await tab.getAttribute('aria-selected'), 'true');
  assert(await tab.evaluate((element) => element.matches(':focus')));
  const map = options.getByRole('article', { name: 'Карта источников базы' });
  await map.getByRole('heading', { name: 'Карта базы магазина', level: 4 }).waitFor();
  assert.match(await map.innerText(), /ID sport[\s\S]*02-Покрытие\.csv/u);
  assert.doesNotMatch(await map.innerText(), /Травмы на тренировках/u);

  await page.setViewportSize({ width: 390, height: 844 });
  assert(await map.evaluate((element) => element.scrollWidth <= element.clientWidth));
  const [download] = await Promise.all([
    page.waitForEvent('download'), options.getByRole('button', { name: 'Скачать .md' }).click()
  ]);
  assert.equal(download.suggestedFilename(), 'context.md');
  assert.match(await readFile(await download.path(), 'utf8'), /## Продукты и источники[\s\S]*ID sport/u);
  console.log('Knowledge map browser passed: locators with old responses, safe text, keyboard tab, mobile layout and Markdown download.');
} finally {
  await env.close();
}
