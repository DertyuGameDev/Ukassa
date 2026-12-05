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
    if (body.action === 'generate' && requests.length === 2) {
      await route.fulfill({ status: 503, json: { code: 'fixture_style_failure', message: 'Не удалось создать стиль. Попробуйте ещё раз.' } });
      return;
    }
    if (body.action === 'reset') await releaseReset.promise;
    await route.continue();
  });

  const samples = Array.from({ length: 300 }, () => 'Здравствуйте! Подскажите, когда вам удобно созвониться. Спасибо за ответ.').join('\n');
  const input = options.getByLabel('Ваши сообщения');
  await input.fill(samples);
  await options.getByRole('button', { name: 'Создать стиль' }).click();
  const status = options.locator('#style-status');
  await status.filter({ hasText: 'Стиль сохранён для этого магазина.' }).waitFor().catch(async (error) => {
    throw new Error('Стиль не сохранён. ' + await status.textContent(), { cause: error });
  });
  assert.equal(await input.inputValue(), '');
  await options.locator('#style-profile').getByText('Доброжелательный').waitFor();
  await options.locator('#style-profile').getByText('На «вы»').waitFor();
  assert.deepEqual(requests[0], { org: 'kurs', action: 'generate', samples });

  await input.fill('Спасибо! Подскажите, когда вам удобно.');
  await options.getByRole('button', { name: 'Создать стиль' }).click();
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
  console.log('Writing style fixture passed: Telegram only, keyboard, generation, error retention, shop isolation and reset on close.');
} finally {
  releaseReset.resolve();
  await env.close();
}
