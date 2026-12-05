import assert from 'node:assert/strict';
import { fixtureKeys } from '../server/config.mjs';
import { launchFixture } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const env = await launchFixture({ fixtureExtension: false, inspectPanel: true });
const { page, context, extensionId } = env;
const optionsUrl = 'chrome-extension://' + extensionId + '/options.html';
const entry = page.locator('#watson-telegram-settings-entry');
const dialog = page.locator('#watson-telegram-settings-dialog');
const frameFor = (prefix) => {
  const matches = (frame) => frame.url().startsWith(prefix);
  return page.frames().find(matches) || page.waitForEvent('framenavigated', { predicate: matches, timeout: 12_000 });
};

try {
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html>
    <html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>WebA settings fixture</title>
    <style>
      body { margin: 0; font: 16px system-ui; }
      #Main { display: flex; height: 100dvh; }
      #LeftColumn { width: min(320px, 100vw); }
      .Transition_slide-inactive { display: none; }
      .settings-main-scroll { min-height: 120px; }
    </style>
    <main id="Main" style="width: 100%">
      <div id="LeftColumn" class="Transition">
        <div id="chats" class="Transition_slide Transition_slide-active">
          <button type="button" id="open-settings">Настройки Telegram</button>
        </div>
        <div id="settings-slide" class="Transition_slide Transition_slide-inactive">
          <div id="Settings" class="Transition">
            <section id="main-settings" class="Transition_slide Transition_slide-active">
              <h1>Настройки</h1>
              <div class="settings-main-scroll custom-scroll">
                <div><button id="profile">Редактировать профиль</button></div>
                <div><button id="privacy">Конфиденциальность</button></div>
              </div>
            </section>
            <section id="sub-settings" class="Transition_slide Transition_slide-inactive">
              <div class="settings-content custom-scroll">
                <h1>Конфиденциальность</h1><button id="back">Назад</button>
              </div>
            </section>
          </div>
        </div>
      </div>
      <aside id="UserInfo"><div class="settings-main-scroll">Информация о пользователе</div></aside>
    </main>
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
  const hostLayout = () => page.locator('#Main').evaluate((main) =>
    ({ rect: main.getBoundingClientRect().toJSON(), style: main.getAttribute('style') }));
  const desktop = await hostLayout();

  await page.getByRole('button', { name: 'Настройки Telegram' }).click();
  await page.locator('#Settings .settings-main-scroll #watson-telegram-settings-entry').waitFor();
  await page.locator('#privacy').click();
  await entry.waitFor({ state: 'detached' });
  await page.locator('#back').click();
  await entry.waitFor();

  const tabsBefore = context.pages().length;
  await page.locator('#profile').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-entry');
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'attached' });
  const embedded = await frameFor(optionsUrl + '#telegram=');
  await embedded.locator('#settings-view').waitFor();
  assert.equal(context.pages().length, tabsBefore);
  assert.deepEqual(await hostLayout(), desktop);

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
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'watson-telegram-settings-entry');

  await entry.click();
  const reopened = await frameFor(optionsUrl + '#telegram=');
  await reopened.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  await page.evaluate(() => {
    document.getElementById('settings-slide').className = 'Transition_slide Transition_slide-inactive';
    document.getElementById('chats').className = 'Transition_slide Transition_slide-active';
  });
  await entry.waitFor({ state: 'detached' });
  await dialog.waitFor({ state: 'detached' });

  await launcher.click();
  const gear = page.getByRole('button', { name: 'Настройки', exact: true });
  await gear.click();
  const fromGear = await frameFor(optionsUrl + '#telegram=');
  await fromGear.getByRole('button', { name: 'Выйти', exact: true }).focus();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert(await gear.evaluate((element) => element.matches(':focus')));
  assert.equal(context.pages().length, tabsBefore);
  const standalone = await context.newPage();
  await standalone.goto(optionsUrl);
  await standalone.getByRole('button', { name: 'Выйти', exact: true }).waitFor();
  await standalone.close();
  console.log('Telegram Settings fixture passed: native entry, embedded login and permissions, focus, mobile and cleanup');
} finally {
  await env.close();
}
