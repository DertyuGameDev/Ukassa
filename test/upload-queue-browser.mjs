import assert from 'node:assert/strict';
import { launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const env = await launchFixture({ fixtureExtension: false, telegramDemo: true });
const { context, extensionId, origin, page } = env;
const optionsUrl = 'chrome-extension://' + extensionId + '/options.html#telegram=';
const settings = page.locator('#watson-telegram-settings-page');
const frame = () => page.frames().find((item) => item.url().startsWith(optionsUrl)) ||
  page.waitForEvent('framenavigated', { predicate: (item) => item.url().startsWith(optionsUrl) });
const sql = "CREATE TABLE Rates (course TEXT, duration TEXT); INSERT INTO Rates VALUES ('Курс по акварели', 'Пробный урок длится 47 минут.');";
// One slide containing «Расписание по выходным.»
const pptx = Buffer.from('UEsDBBQAAAAIAAAAIVwCip2RTQAAAFsAAAAVAAAAcHB0L3NsaWRlcy9zbGlkZTEueG1ssymwKs5JsbNJtCoAEUUgosTuwoILGy42Xth/YQeQ3HBh74UdF7YqALn7FC5suth9sfXCvgtbLuy92H1hj56NPkgDiCwCk0Bj9CFmAgBQSwECFAMUAAAACAAAACFcAoqdkU0AAABbAAAAFQAAAAAAAAAAAAAAgAEAAAAAcHB0L3NsaWRlcy9zbGlkZTEueG1sUEsFBgAAAAABAAEAQwAAAIAAAAAAAA==', 'base64');
const finishFirst = Promise.withResolvers();
const finishRetry = Promise.withResolvers();
const uploads = [];

try {
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>#LeftColumn { width: 340px; height: 100vh; } #Settings { height: 100%; }
    .left-header { height: 56px; } .settings-main-scroll { height: 120px; }</style>
    <main id="Main"><aside id="LeftColumn"><div id="Settings"><div class="Transition_slide Transition_slide-active" style="height: 100%">
      <header class="left-header">Настройки</header><div class="settings-main-scroll">
        <div><button data-testid="settings-account">Аккаунт</button></div>
      </div>
    </div></div></aside></main>` }));
  await page.goto(webA);
  await signIn(env);
  const entry = page.locator('#watson-telegram-settings-entry');
  await entry.click();
  const options = await frame();
  await options.getByRole('button', { name: 'Создать базу магазина' }).click();
  await options.locator('#knowledge-account').waitFor();

  let firstReads = 0;
  await context.route(origin + '/api/v1/knowledge', async (route) => {
    if (uploads.some(({ name }) => name === 'Расписание.sql') && ++firstReads === 2) await finishFirst.promise;
    await route.continue();
  });
  await context.route(origin + '/api/v1/knowledge/file', async (route) => {
    const { name, id, offset } = route.request().postDataJSON();
    uploads.push({ name, id, offset });
    if (name === 'Слайды.pptx') {
      if (uploads.filter((file) => file.name === name).length === 1) {
        await route.fulfill({ status: 409, json: { code: 'test_interrupted', message: 'Повторите загрузку.' } });
        return;
      }
      await finishRetry.promise;
    }
    await route.continue();
  });

  const files = options.getByLabel('Файлы о компании');
  await files.setInputFiles({ name: 'Расписание.sql', mimeType: 'text/plain', buffer: Buffer.from(sql) });
  await options.locator('#knowledge-files > li').filter({ hasText: 'Расписание.sql' }).filter({ hasText: 'В контексте' }).waitFor();
  assert.equal(await options.locator('#knowledge-controls').getAttribute('aria-busy'), 'true');
  assert(await files.isEnabled());
  await files.setInputFiles({ name: 'Слайды.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: pptx });
  await options.locator('#upload-results').getByText('Слайды.pptx · Ожидает загрузки.').waitFor();
  assert.equal(uploads.length, 1);

  async function closeDuringUpload() {
    await options.locator('#settings-view').evaluate((main) => {
      main.tabIndex = -1;
      main.focus();
    });
    await page.keyboard.press('Escape');
    await options.locator('#settings-view[inert]').waitFor({ state: 'attached' });
    assert(await settings.isVisible());
  }

  await closeDuringUpload();
  finishFirst.resolve();
  const retry = options.locator('#upload-button');
  await retry.waitFor();
  await options.locator('#settings-view[inert]').waitFor({ state: 'detached' });
  assert.equal(uploads.length, 2);
  assert(await settings.isVisible());

  await retry.click();
  await closeDuringUpload();
  finishRetry.resolve();
  await settings.waitFor({ state: 'detached' });
  assert.equal(uploads.length, 3);
  assert.deepEqual(uploads[1], uploads[2]);

  await entry.click();
  const reopened = await frame();
  const ready = reopened.locator('#knowledge-files > li').filter({ hasText: 'В контексте' });
  await ready.filter({ hasText: 'Расписание.sql' }).waitFor();
  await ready.filter({ hasText: 'Слайды.pptx' }).waitFor();
  assert.equal(await ready.count(), 2);
  console.log('SQL and PPTX queued in separate selections. Closing waits; retry preserves the upload ID and stores one copy.');
} finally {
  finishFirst.resolve();
  finishRetry.resolve();
  await env.close();
}
