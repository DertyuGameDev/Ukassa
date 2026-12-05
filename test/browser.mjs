import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { launchFixture, signIn, evidence } from './fixture-browser.mjs';

const model = process.env.BROWSER_MODEL || 'fixture';
const record = process.env.RECORD_BROWSER === '1';
const env = await launchFixture({ model, record });
const { page, context, origin, app } = env;
const stage = [];
let paymentEvidence;
const panel = page.getByRole('complementary', { name: /Watson\.ai/u });
const ask = (name) => panel.getByRole('button', { name });
const shot = (name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
const step = (text) => { stage.push(text); console.log('✓ ' + text); };
const hold = () => record ? page.waitForTimeout(1400) : Promise.resolve();

async function add(choice) {
  await page.getByLabel('Учебные реплики').selectOption(choice);
  await page.getByRole('button', { name: 'Добавить в чат' }).click();
}
async function inspect(word) {
  const field = word.endsWith('.') ? '#reason' : '#payment';
  const exact = new RegExp('^' + word.replaceAll('.', '[.]') + '$', 'u');
  await panel.locator(field).filter({ hasText: exact }).waitFor({ timeout: 60_000 });
}

try {
  await page.goto(origin + '/demo/');
  const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
  await launcher.focus();
  assert(await launcher.evaluate((element) => element.matches(':focus-visible')));
  await page.keyboard.press('Enter');
  await panel.waitFor();
  await signIn(env, { fromPanel: true });
  await ask('Разобрать сообщение').click();
  await panel.getByRole('button', { name: /Подтвердить 3\s?980/u }).waitFor({ timeout: 60_000 });
  await panel.getByText(/Прайс «Линия курса»/u).waitFor();
  await shot('01-proposal-light');
  step('Вход сотрудника, фокус с клавиатуры, заказ на 3 980 ₽ и источник цены');
  await hold();

  await ask(/Подтвердить 3\s?980/u).click();
  await inspect('Платёж ожидается');
  const link = panel.getByRole('link', { name: 'Открыть оплату' });
  const originalUrl = await link.getAttribute('href');
  assert.match(originalUrl, /fixture-kurs/);
  const version = await page.locator('#order-number').textContent();
  await ask('Вставить в чат').click();
  await page.waitForFunction(() => document.getElementById('editable-message-text').innerText.includes('Ссылка на оплату'));
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await shot('02-pending-light');
  step('Подтверждённое создание через MCP и вставка черновика в исходный диалог');
  await hold();

  await add('again');
  await ask('Разобрать сообщение').click();
  await inspect('Найдена ссылка на платёж этого заказа.');
  assert.equal(await link.getAttribute('href'), originalUrl);
  assert.equal(await page.locator('#order-number').textContent(), version);
  assert.equal(app.store.all('SELECT id FROM fixture_payments').length, 1);
  await add('paid');
  await ask('Разобрать сообщение').click();
  await inspect('Платёж ожидается.');
  await inspect('Платёж ожидается');
  step('Повторная просьба возвращает ту же ссылку, слова клиента оставляют pending');
  await hold();

  const [buyer] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await buyer.getByRole('button', { name: 'Оплатить на стенде' }).click();
  await buyer.locator('p[role=status]').filter({ hasText: 'Оплачено на стенде' }).waitFor().catch(async (error) => {
    console.log('Checkout:', (await buyer.locator('body').innerText()).slice(0, 300));
    throw error;
  });
  await page.bringToFront();
  await inspect('Сделка завершена');
  await panel.getByText('Платёж ожидается.', { exact: true }).waitFor({ state: 'hidden' });
  await page.locator('#otmetka-celebration').waitFor();
  assert.equal(await page.locator('#otmetka-celebration').evaluate((node) => getComputedStyle(node).pointerEvents), 'none');
  await page.waitForTimeout(160);
  await shot('03-completion-light');
  const settledOrder = app.store.get('SELECT id, version FROM orders');
  const settledPayment = app.store.attempt(settledOrder.id, settledOrder.version);
  const trail = app.store.events(settledOrder.id).reverse().filter(({ tool }) =>
    ['create_payment', 'get_payment', 'deal_completed'].includes(tool)).map(({ at, tool, result, ms }) => ({
    at: new Date(at).toISOString(), tool, result, milliseconds: ms
  }));
  assert(trail.some(({ tool, result }) => tool === 'get_payment' && result === 'succeeded'));
  assert(trail.some(({ tool, result }) => tool === 'get_payment' && result === 'pending'));
  paymentEvidence = { order: version, paymentRef: settledPayment.provider_id.slice(0, 8),
    currency: settledPayment.currency, amountMinor: settledPayment.amount_minor, track: trail };
  await page.locator('#otmetka-celebration').waitFor({ state: 'detached' });
  await ask('Разобрать сообщение').click();
  await inspect('Сделка завершена.');
  await page.reload();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  await inspect('Сделка завершена');
  assert.equal(await page.locator('#order-number').textContent(), version);
  assert.equal(await page.locator('#otmetka-celebration').count(), 0);
  step('Оплата на стенде, фоновый get_payment, одно конфетти и сохранение после перезагрузки');
  await hold();

  const lightPanelColor = await panel.evaluate((node) => getComputedStyle(node).backgroundColor);
  await page.getByRole('button', { name: 'Тёмная тема' }).click();
  await page.waitForFunction((lightColor) => {
    const root = document.getElementById('otmetka-extension').shadowRoot;
    const app = root.querySelector('.ot-root');
    return app.dataset.scheme === 'dark' && getComputedStyle(app).colorScheme === 'dark' &&
      getComputedStyle(root.getElementById('panel')).backgroundColor !== lightColor;
  }, lightPanelColor);
  await shot('04-completion-dark');
  await page.getByRole('button', { name: 'Другой акцент' }).click();
  await page.waitForFunction(() => getComputedStyle(document.getElementById('otmetka-extension').shadowRoot.querySelector('.ot-root'))
    .getPropertyValue('--accent').trim() === '#e2a8ff');
  step('Тёмная тема и смена пользовательского акцента применяются без перезагрузки');

  await page.getByRole('button', { name: /Алексей Иванов/u }).click();
  await panel.locator('#capture').filter({ hasText: /Вы обещали 1\s?800 ₽ за место/u }).waitFor();
  await panel.getByRole('heading', { name: 'Черновик ответа' }).waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#editable-message-text').innerText(), '');
  await ask('Разобрать сообщение').click();
  await panel.locator('#reason').filter({ hasText: /Согласуйте актуальную сумму с покупателем/u }).waitFor({ timeout: 60_000 });
  await panel.getByText(/1\s?800 ₽ за место/u).waitFor();
  assert(await ask(/Подтвердить 3\s?980/u).isDisabled());
  await shot('05-price-conflict');
  await page.getByRole('checkbox', { name: 'Покупатель согласовал актуальную сумму' }).check();
  assert(await ask(/Подтвердить 3\s?980/u).isEnabled());
  step('Смена диалога убирает прежний черновик, конфликт цен требует отдельного согласия');
  await hold();

  await page.getByRole('button', { name: /Ольга Волкова/u }).click();
  await panel.locator('#capture').filter({ hasText: 'Берём «Стандарт» на двоих, пришлите ссылку.' }).waitFor();
  await panel.getByLabel('Бизнес', { exact: true }).selectOption('ateliye');
  await add('quote');
  await page.locator('.Message[data-message-id="2"] .text-content').evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await ask('Разобрать сообщение').click();
  assert.equal(await panel.locator('#capture').textContent(), 'Берём «Стандарт» на двоих, пришлите ссылку.');
  await ask(/Подтвердить 3\s?300/u).click({ timeout: 60_000 });
  await inspect('Платёж ожидается');
  assert.match(await link.getAttribute('href'), /fixture-ateliye/);
  await shot('06-second-business');
  step('Второй бизнес рассчитывает 3 300 ₽ и обращается к отдельному магазину');
  await hold();
  if (record) console.log(JSON.stringify({ managerTake: await page.video().path(), buyerTake: await buyer.video().path() }));
  await buyer.close();
  await writeFile(join(evidence, 'browser-' + model + '.json'), JSON.stringify({
    checkedAt: new Date().toISOString(), environment: 'local Chromium and MCP fixture',
    model, steps: stage, payment: paymentEvidence
  }, null, 2) + '\n');
  console.log(JSON.stringify({ kind: 'browser_fixture', model, stages: stage.length }));
} catch (error) {
  await shot('browser-failure').catch(() => {});
  throw error;
} finally {
  await env.close();
}
