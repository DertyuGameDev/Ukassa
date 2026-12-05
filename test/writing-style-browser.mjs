import assert from 'node:assert/strict';
import { launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const env = await launchFixture({ fixtureExtension: false, telegramDemo: true });
const { context, extensionId, origin, page } = env;
const optionsUrl = 'chrome-extension://' + extensionId + '/options.html';
const embeddedUrl = optionsUrl + '#telegram=';
const settings = page.locator('#watson-telegram-settings-page');
const openSettings = async () => {
  await page.locator('#watson-telegram-settings-entry').click();
  const matches = (item) => item.url().startsWith(embeddedUrl);
  return page.frames().find(matches) || page.waitForEvent('framenavigated', { predicate: matches });
};
const releaseReset = Promise.withResolvers();
const requests = [];
const corpus = Array.from({ length: 10_000 }, (_, index) =>
  'Спасибо за ответ! Уточню детали к встрече №' + (index + 1) + '.');

try {
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>#LeftColumn { width: 340px; height: 100vh; } #Settings { height: 100%; }
    .left-header { height: 56px; } .settings-main-scroll { height: 120px; }</style>
    <main id="Main"><aside id="LeftColumn"><div id="Settings"><div class="Transition_slide Transition_slide-active" style="height: 100%">
      <header class="left-header">Настройки</header><div class="settings-main-scroll"><div><button data-testid="settings-account">Аккаунт</button></div></div>
    </div></div></aside></main>` }));
  await page.goto(webA);
  await signIn(env);
  const options = await openSettings();
  await options.getByRole('button', { name: 'Создать базу магазина' }).click();
  const styleTab = options.getByRole('tab', { name: 'Стиль ответа' });
  await options.getByRole('tab', { name: 'Контекст модели' }).click();
  await page.keyboard.press('ArrowRight');
  assert.equal(await styleTab.getAttribute('aria-selected'), 'true');
  await options.getByRole('heading', { name: 'Right Like Me', exact: true }).waitFor();
  await options.getByText('Используется стандартный стиль.').waitFor();
  assert(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert(await options.getByRole('button', { name: 'Сбросить', exact: true }).isDisabled());

  await context.route(origin + '/api/v1/knowledge/style', async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.action === 'generate' && requests.length === 4) {
      await route.fulfill({ status: 503, json: { code: 'fixture_style_failure', message: 'Не удалось создать стиль. Попробуйте ещё раз.' } });
      return;
    }
    if (body.action === 'reset') await releaseReset.promise;
    await route.continue();
  });

  const samples = Array.from({ length: 300 }, () => 'Здравствуйте! Подскажите, когда вам удобно созвониться. Спасибо за ответ.').join('\n');
  const input = options.getByLabel('Ваши сообщения');
  const status = options.locator('#style-status');
  await options.evaluate((rows) => {
    chrome.permissions.request = async ({ permissions }) => {
      if (permissions.join(',') !== 'nativeMessaging') throw Error('Wrong native permission');
      if (globalThis.testNativeMode !== 'denied') return true;
      return new Promise((resolve) => { globalThis.testResolvePermission = resolve; });
    };
    const listeners = () => ({
      values: new Set(),
      addListener(listener) { this.values.add(listener); },
      removeListener(listener) { this.values.delete(listener); },
      emit(message) { for (const listener of this.values) listener(message); }
    });
    chrome.runtime.connectNative = (name) => {
      if (name !== 'ai.watson.telegram_style') throw Error('Wrong native connection');
      const onMessage = listeners();
      const onDisconnect = listeners();
      return {
        onMessage, onDisconnect, disconnect() { globalThis.testNativeDisconnected = true; },
        postMessage({ kind, limit }) {
          if (kind !== 'collectStyle' || limit !== 10_000) throw Error('Wrong native request');
          const mode = globalThis.testNativeMode;
          queueMicrotask(() => {
            if (mode === 'unavailable') {
              onMessage.emit({ kind: 'error', code: 'unavailable' });
              return;
            }
            const count = mode === 'complete' ? rows.length : 100;
            for (let offset = 0; offset < count; offset += 100) {
              const samples = rows.slice(offset, offset + 100);
              onMessage.emit({ kind: 'batch', samples, count: offset + samples.length });
            }
            if (mode !== 'wait') onMessage.emit({ kind: 'done', count, complete: mode === 'complete',
              reason: mode === 'complete' ? 'limit' : 'exhausted' });
          });
        }
      };
    };
  }, corpus);
  const fromChat = options.getByRole('button', { name: 'Создать из моих сообщений' });
  await options.evaluate(() => { globalThis.testNativeMode = 'denied'; });
  await fromChat.click();
  await status.filter({ hasText: 'Запрашиваем разрешение Chrome' }).waitFor();
  assert(await fromChat.isDisabled());
  await options.evaluate(() => globalThis.testResolvePermission(false));
  await status.filter({ hasText: 'Разрешите Chrome подключиться к локальному Bratan' }).waitFor();
  assert(await fromChat.isEnabled());
  assert.equal(requests.length, 0);

  await options.evaluate(() => { globalThis.testNativeMode = 'unavailable'; });
  await fromChat.click();
  await status.filter({ hasText: 'Локальный Bratan недоступен. Запустите Bratan и повторите сбор.' }).waitFor();
  assert.equal(requests.length, 0);

  await options.evaluate(() => { globalThis.testNativeMode = 'wait'; });
  await fromChat.click();
  await options.getByRole('button', { name: 'Остановить сбор' }).click();
  await status.filter({ hasText: 'Сбор сообщений остановлен.' }).waitFor();
  assert(await options.evaluate(() => globalThis.testNativeDisconnected));
  assert.equal(requests.length, 0);

  await options.evaluate(() => { globalThis.testNativeMode = 'partial'; });
  await fromChat.click();
  await status.filter({ hasText: 'Учтено 100 сообщений.' }).waitFor();
  assert.deepEqual(requests[0], { org: 'kurs', action: 'generate', samples: corpus.slice(0, 100) });

  await options.evaluate(() => { globalThis.testNativeMode = 'complete'; });
  await fromChat.click();
  await status.filter({ hasText: 'Стиль сохранён для этого магазина.' }).waitFor().catch(async (error) => {
    throw new Error('Стиль из чата не сохранён. ' + await status.textContent(), { cause: error });
  });
  assert.deepEqual(requests[1], { org: 'kurs', action: 'generate', samples: corpus });
  assert.match(await status.textContent(), /Учтено 10\s000 сообщений/u);
  assert.equal(await input.inputValue(), '');
  const bounded = await options.evaluate(() => {
    const huge = Array(10_000).fill('Проверка 🙂'.repeat(140));
    const samples = globalThis.watsonTelegramStyle.toRequestSamples(huge, 'kurs');
    return { count: samples.length, bytes: new TextEncoder().encode(JSON.stringify({ org: 'kurs', action: 'generate', samples })).length };
  });
  assert.equal(bounded.count, 10_000);
  assert(bounded.bytes <= 3_800_000);

  await input.fill(samples);
  await options.getByRole('button', { name: 'Создать из вставленного текста' }).click();
  await status.filter({ hasText: 'Стиль сохранён для этого магазина.' }).waitFor().catch(async (error) => {
    throw new Error('Стиль не сохранён. ' + await status.textContent(), { cause: error });
  });
  assert.equal(await input.inputValue(), '');
  await options.locator('#style-profile').getByText('Доброжелательный').waitFor();
  await options.locator('#style-profile').getByText('На «вы»').waitFor();
  assert.deepEqual(requests[2], { org: 'kurs', action: 'generate', samples });

  await input.fill('Спасибо! Подскажите, когда вам удобно.');
  await options.getByRole('button', { name: 'Создать из вставленного текста' }).click();
  await options.locator('#style-status').filter({ hasText: 'Не удалось создать стиль. Попробуйте ещё раз.' }).waitFor();
  assert.equal(await input.inputValue(), 'Спасибо! Подскажите, когда вам удобно.');
  assert((await options.locator('#style-profile').innerText()).includes('Доброжелательный'));

  const shop = options.getByLabel('Подключённый бизнес');
  await shop.selectOption('ateliye');
  await options.getByRole('button', { name: 'Создать базу магазина' }).click();
  await styleTab.click();
  await options.getByText('Используется стандартный стиль.').waitFor();
  assert.equal(await input.inputValue(), '');
  await shop.selectOption('kurs');
  await styleTab.click();
  await options.locator('#style-profile').getByText('Доброжелательный').waitFor();

  await options.getByRole('button', { name: 'Сбросить', exact: true }).click();
  await options.locator('#style-status').filter({ hasText: 'Возвращаем стандартный стиль…' }).waitFor();
  await page.keyboard.press('Escape');
  await options.locator('#settings-view[inert]').waitFor({ state: 'attached' });
  assert(await settings.isVisible());
  releaseReset.resolve();
  await settings.waitFor({ state: 'detached' });
  assert.deepEqual(requests.at(-1), { org: 'kurs', action: 'reset' });

  const reopened = await openSettings();
  await reopened.getByRole('tab', { name: 'Стиль ответа' }).click();
  await reopened.getByText('Используется стандартный стиль.').waitFor();
  const standalone = await context.newPage();
  await standalone.goto(optionsUrl);
  await standalone.locator('#knowledge-account').waitFor();
  assert.equal(await standalone.locator('#style-tab').isVisible(), false);
  await standalone.close();
  console.log('Writing style fixture passed: 10,000 plain messages, payload cap, cancellation, short corpus, manual text, shop isolation and reset on close.');
} finally {
  releaseReset.resolve();
  await env.close();
}
