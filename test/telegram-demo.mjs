import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../server/config.mjs';
import { evidence, launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const publicOrigin = process.env.BROWSER_ORIGIN;
const record = process.env.RECORD_BROWSER === '1';
const model = publicOrigin ? 'fixture' : process.env.BROWSER_MODEL || 'fixture';
const env = await launchFixture({
  model, fixtureExtension: false, telegramDemo: !publicOrigin, publicOrigin, inspectPanel: true, record
});
const { app, context, page, origin } = env;
const baseOrigin = publicOrigin ? new URL(publicOrigin).origin : origin;
const name = publicOrigin ? 'telegram-https' : 'telegram-' + model;
const shot = (stage) => page.screenshot({ path: join(evidence, name + '-' + stage + '.png'), animations: 'disabled' });
const hold = () => record ? page.waitForTimeout(1400) : Promise.resolve();
const timeout = 95_000;
let confirmations = 0;
context.on('request', (request) => {
  if (request.method() === 'POST' && request.url() === baseOrigin + '/api/v1/confirm') confirmations += 1;
});

async function seedLocalProfile() {
  const worker = context.serviceWorkers().find((candidate) => new URL(candidate.url()).hostname === env.extensionId);
  assert(worker, 'Fixture extension service worker is missing.');
  // Disable the bundled demo account in this isolated browser to exercise the staff sign-in form.
  await worker.evaluate(() => chrome.storage.session.set({ demoSignedOut: true }));
  await signIn(env);
  const options = await context.newPage();
  try {
    await options.goto('chrome-extension://' + env.extensionId + '/options.html');
    await options.getByRole('button', { name: 'Создать базу магазина' }).click();
    await options.getByLabel('Файлы о компании').setInputFiles([
      { name: 'Прайс.txt', mimeType: 'text/plain', buffer: Buffer.from('Прайс «Линия курса». Тариф «Стандарт» стоит 1990 ₽ за место.') },
      { name: 'Занятия.md', mimeType: 'text/markdown', buffer: Buffer.from('# Занятия\n\nТариф «Стандарт» включает две встречи с преподавателем.') }
    ]);
    await options.locator('#upload-summary').filter({ hasText: 'Сохранено 2 из 2' }).waitFor();
    await options.locator('#knowledge-status').filter({ hasText: 'База подключена.' }).waitFor();
    await options.getByLabel('Файлы о компании').setInputFiles({
      name: 'Расписание.txt', mimeType: 'text/plain', buffer: Buffer.from('Запись на занятие подтверждает администратор школы.')
    });
    await options.locator('#upload-summary').filter({ hasText: 'Сохранено 1 из 1' }).waitFor();
    await options.locator('#knowledge-status').filter({ hasText: 'База подключена.' }).waitFor();
    await options.screenshot({ path: join(evidence, 'knowledge-files-redesign.png'), animations: 'disabled' });
    await options.getByRole('tab', { name: 'Контекст модели' }).click();
    const preview = options.locator('#context-markdown');
    for (const name of ['Прайс.txt', 'Занятия.md', 'Расписание.txt']) {
      await preview.getByRole('heading', { name, exact: true }).waitFor();
    }
    const [download] = await Promise.all([options.waitForEvent('download'), options.getByRole('button', { name: 'Скачать .md' }).click()]);
    assert.equal(download.suggestedFilename(), 'context.md');
    const markdown = await readFile(await download.path(), 'utf8');
    assert.match(markdown, /## Прайс\.txt[\s\S]*1990 ₽/u);
    assert.match(markdown, /## Занятия\.md[\s\S]*две встречи/u);
    assert.match(markdown, /## Расписание\.txt[\s\S]*подтверждает администратор/u);
    await options.screenshot({ path: join(evidence, 'knowledge-context-redesign.png'), animations: 'disabled' });
  } finally {
    await options.close();
    await page.bringToFront();
  }
}

async function seedHostedDemo() {
  const options = await context.newPage();
  try {
    await options.goto('chrome-extension://' + env.extensionId + '/options.html');
    await options.getByRole('button', { name: 'Войти в демо', exact: true }).click({ timeout });
    await options.locator('#message').filter({ hasText: 'Демо открыто. Вернитесь в чат.' }).waitFor({ timeout });
    await options.getByRole('button', { name: 'Создать демо-базу' }).click({ timeout });
    await options.locator('#knowledge-account').waitFor({ timeout });
    await options.getByLabel('Файлы о компании').setInputFiles({
      name: 'Учебный прайс.txt', mimeType: 'text/plain',
      buffer: Buffer.from('В учебном магазине одно пробное занятие стоит 19,90 ₽. Оплата тестовая.')
    });
    await options.locator('#knowledge-status').filter({ hasText: 'База подключена.' }).waitFor({ timeout });
  } finally {
    await options.close();
    await page.bringToFront();
  }
}

const fixtures = {
  '/a/': { file: 'index.html', contentType: 'text/html' },
  '/a/demo.css': { file: 'demo.css', contentType: 'text/css' },
  '/a/demo.js': { file: 'demo.js', contentType: 'text/javascript' }
};

try {
  if (publicOrigin) await seedHostedDemo();
  else await seedLocalProfile();

  const peer = String(randomInt(100_000, 99_999_999));
  await page.route(webA + '**', async (route) => {
    const asset = fixtures[new URL(route.request().url()).pathname];
    if (!asset) return route.abort();
    let body = (await readFile(join(root, 'demo', asset.file), 'utf8'))
      .replace(/\b501\b/g, peer).replaceAll('/demo/demo.', '/a/demo.');
    if (publicOrigin && asset.file === 'demo.js') {
      body = body.replace('Берём «Стандарт» на двоих, пришлите ссылку.',
        'Хочу купить одно пробное занятие. Пришлите ссылку для оплаты.');
    }
    return route.fulfill({ contentType: asset.contentType + '; charset=utf-8', body });
  });
  await page.goto(webA + '#' + peer);
  await page.locator('.MessageList .Message:not(.own)').waitFor();
  await page.locator('.MessageList').evaluate((list, id) => {
    list.dataset.listKey = id + '_-1_thread';
    const end = document.createElement('div');
    end.className = 'list-bottom-marker';
    list.append(end);
  }, peer);

  const panel = page.getByRole('complementary', { name: 'Watson.ai', exact: true });
  const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
  // The local WebA demo build opens its panel automatically. The hosted build waits for the launcher.
  if (publicOrigin) await launcher.click();
  await panel.locator('#conversation-status').filter({ hasText: 'Прочитано · 2' }).waitFor({ timeout });
  const suggestion = panel.locator('#suggestion-draft');
  await suggestion.waitFor({ timeout });
  assert.ok((await suggestion.inputValue()).trim());
  assert.equal(await page.locator('#editable-message-text').innerText(), '');
  await shot('proposal');
  await hold();
  await panel.getByRole('tab', { name: 'Оплата' }).click({ timeout });
  const confirmation = panel.getByRole('button', { name: publicOrigin ? /Подтвердить 19,90/u : /Подтвердить 3\s?980/u });
  await confirmation.waitFor({ timeout });
  assert.equal(confirmations, 0);
  await confirmation.click();

  const payment = panel.locator('#payment');
  await payment.filter({ hasText: /^Платёж ожидается$/u }).waitFor({ timeout });
  const link = panel.getByRole('link', { name: 'Открыть симулятор', exact: true });
  const checkout = new URL(await link.getAttribute('href'));
  assert.equal(checkout.origin, baseOrigin);
  assert.match(checkout.pathname, publicOrigin
    ? /^\/demo\/pay\/fixture-[a-f0-9]{32}\/[a-f0-9-]{36}$/u
    : /^\/demo\/pay\/fixture-kurs\/[a-f0-9-]{36}$/u);
  const [buyer] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await buyer.waitForURL(checkout.href);
  await buyer.getByText('Симулятор MCP', { exact: true }).waitFor();
  await buyer.getByRole('button', { name: 'Оплатить на стенде', exact: true }).click();
  await buyer.getByRole('status').filter({ hasText: /^Оплачено на стенде$/u }).waitFor({ timeout });
  await buyer.close();
  await page.bringToFront();
  await payment.filter({ hasText: /^Сделка завершена$/u }).waitFor({ timeout });
  assert.equal(await payment.getAttribute('data-status'), 'succeeded');
  assert.equal(confirmations, 1);
  if (!publicOrigin) assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 1);
  if (publicOrigin) {
    const addOn = panel.locator('#order-add-on');
    await addOn.getByText('Дополнение к заказу', { exact: true }).waitFor({ timeout });
    assert.match(await addOn.locator('#add-on-draft').textContent(), /Практический сборник.+9,90/u);
    const composer = page.locator('#editable-message-text');
    assert.equal(await composer.innerText(), '');
    await addOn.getByRole('button', { name: 'Вставить предложение в чат' }).click();
    assert.match(await composer.innerText(), /Практический сборник/u);
    assert.equal(await page.locator('.Message.own').filter({ hasText: 'Практический сборник' }).count(), 0);
  }
  await shot('complete');
  await hold();
  await panel.getByRole('button', { name: 'Закрыть панель' }).focus();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert(await launcher.evaluate((element) => element.matches(':focus')));

  const proof = {
    checkedAt: new Date().toISOString(), tab: webA, dialogue: 'synthetic DOM served to test browser',
    server: publicOrigin || 'loopback', model, mode: 'mcp-fixture', keyboard: 'passed',
    amountMinor: publicOrigin ? 1990 : 398000, automaticSuggestion: true, confirmations, finalPaymentStatus: 'succeeded'
  };
  await writeFile(join(evidence, name + '.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof));
  if (record) console.log(JSON.stringify({ managerTake: await page.video().path(), buyerTake: await buyer.video().path() }));
} catch (error) {
  if ((await page.title()).includes('Учебный чат')) await shot('failure').catch(() => {});
  throw error;
} finally {
  await env.close();
}
