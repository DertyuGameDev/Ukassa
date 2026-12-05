import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Knowledge } from '../server/knowledge.mjs';
import { launchFixture, signIn, evidence } from './fixture-browser.mjs';

const model = process.env.BROWSER_MODEL || 'fixture';
const record = process.env.RECORD_BROWSER === '1';
const env = await launchFixture({ model, record });
const { page, context, origin, app } = env;
const stage = [];
let paymentEvidence;
const panel = page.getByRole('complementary', { name: /Watson\.ai/u });
const suggestion = panel.locator('#suggestion-draft');
const sendDraft = panel.getByRole('button', { name: 'Отправить в Telegram', exact: true });
const composer = page.locator('#editable-message-text');
const ask = (name) => panel.getByRole('button', { name });
const tab = (name) => panel.getByRole('tab', { name });
const shot = (name) => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
const step = (text) => { stage.push(text); console.log('✓ ' + text); };
const hold = () => record ? page.waitForTimeout(1400) : Promise.resolve();

async function add(choice) {
  await page.getByLabel('Учебные реплики').selectOption(choice);
  await page.getByRole('button', { name: 'Добавить в чат' }).click();
}
async function inspectPayment(text) {
  await tab('Оплата').click();
  await panel.locator('#payment').filter({ hasText: text }).waitFor({ timeout: 60_000 });
}
async function inspectHistory(count) {
  await tab('Ответ').click();
  await panel.locator('#conversation-status').filter({ hasText: 'Прочитано · ' + count }).waitFor({ timeout: 60_000 });
}

try {
  await page.goto(origin + '/demo/');
  const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
  await launcher.focus();
  assert(await launcher.evaluate((element) => element.matches(':focus-visible')));
  await page.keyboard.press('Enter');
  await panel.waitFor();
  await ask('Войти').waitFor();
  assert.equal(await suggestion.isVisible(), false);
  await signIn(env, { fromPanel: true });
  const knowledgeGate = panel.locator('#knowledge-gate-title').filter({ hasText: /баз/iu });
  await knowledgeGate.waitFor();
  assert.equal(await suggestion.isVisible(), false);
  assert.equal(app.store.get('SELECT count(*) AS total FROM orders').total, 0);

  const knowledge = new Knowledge(app.store, { mode: 'fixture', model: { provider: model },
    dataDir: dirname(app.store.get('PRAGMA database_list').file) });
  const courses = { id: 'kurs', storeRef: 'fixture-kurs' };
  const studio = { id: 'ateliye', storeRef: 'fixture-ateliye' };
  async function addSource(org, text) {
    knowledge.register(org, org.storeRef);
    const id = randomUUID();
    const bytes = Buffer.from(text);
    await knowledge.upload(org, { id, name: 'Прайс.txt', mime: 'text/plain',
      size: bytes.length, offset: 0, data: bytes.toString('base64') });
    return id;
  }
  const sourceId = await addSource(courses, 'Прайс «Линия курса». Тариф «Стандарт» стоит 1990 ₽ за место. Тариф «Стандарт» включает две встречи с преподавателем.');
  await addSource(studio, 'Прайс ателье. Тариф «Стандарт» стоит 1650 ₽ за место.');
  knowledge.manage(courses, { sourceId, action: 'disable' });
  await page.reload();
  await launcher.click();
  await knowledgeGate.waitFor();
  assert.equal(await suggestion.isVisible(), false);
  assert.equal(app.store.get('SELECT count(*) AS total FROM orders').total, 0);
  knowledge.manage(courses, { sourceId, action: 'enable' });
  await page.reload();
  await launcher.click();

  await inspectHistory(2);
  await suggestion.waitFor();
  assert.ok((await suggestion.inputValue()).trim());
  await panel.locator('#copy').waitFor();
  assert(await panel.locator('#copy').isEnabled());
  assert.equal(await composer.innerText(), '');
  assert.equal(await ask('Разобрать сообщение').count(), 0);
  const paymentNudge = ask(/Оформить оплату/u);
  await paymentNudge.waitFor({ timeout: 60_000 });
  assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  await shot('01-proposal-light');
  step('Вход, активная база, автоматическая подсказка и заказ на 3 980 ₽');
  await hold();

  await paymentNudge.click();
  await ask(/Подтвердить 3\s?980/u).click();
  await inspectPayment('Платёж ожидается');
  const link = panel.locator('#open-payment');
  const originalUrl = await link.getAttribute('href');
  assert.match(originalUrl, /fixture-kurs/);
  const originalOrder = app.store.get('SELECT id, version FROM orders');
  await tab('Ответ').click();
  await composer.fill('Набранный вручную черновик');
  await suggestion.click();
  assert.equal(await composer.innerText(), 'Набранный вручную черновик');
  assert.equal(await page.locator('.Message.own').filter({ hasText: 'Ссылка на оплату' }).count(), 0);
  await sendDraft.click();
  await panel.locator('#notice').filter({ hasText: 'В поле уже есть черновик' }).waitFor();
  assert.equal(await composer.innerText(), 'Набранный вручную черновик');
  await composer.fill('');
  await suggestion.fill((await suggestion.inputValue()) + ' Буду на связи.');
  await sendDraft.click();
  const sent = page.locator('.Message.own').filter({ hasText: 'Ссылка на оплату' });
  await sent.waitFor();
  assert.match(await sent.textContent(), /Буду на связи\./u);
  assert.equal(await sent.count(), 1);
  assert.equal(await composer.innerText(), '');
  assert(await sendDraft.isDisabled());
  await shot('02-pending-light');
  step('Подтверждённое создание через MCP и явная отправка с защитой ручного черновика');
  await hold();

  await add('again');
  await inspectHistory(4);
  await inspectPayment('Платёж ожидается');
  assert.equal(await link.getAttribute('href'), originalUrl);
  assert.deepEqual(app.store.get('SELECT id, version FROM orders'), originalOrder);
  assert.equal(app.store.all('SELECT id FROM fixture_payments').length, 1);
  await add('paid');
  await inspectHistory(5);
  await inspectPayment('Платёж ожидается');
  await ask('Проверить статус').click();
  await page.waitForFunction(() => !document.getElementById('otmetka-extension').shadowRoot.getElementById('check').disabled);
  step('Повторная просьба возвращает ту же ссылку, слова клиента оставляют pending');
  await hold();

  const question = 'Что входит в тариф «Стандарт» и сколько он стоит?';
  await page.evaluate((text) => window.append('buyer', text), question);
  await inspectHistory(6);
  const factcheck = panel.locator('#factcheck');
  assert.equal(await panel.locator('#factcheck-question').textContent(), question);
  assert.equal(await factcheck.locator('#verified-sources').isVisible(), false);
  await tab('Ответ').press('ArrowRight');
  assert.equal(await tab(/Источники/u).getAttribute('aria-selected'), 'true');
  await factcheck.locator('#verified-sources').waitFor();
  assert.match(await factcheck.locator('#verified-sources').textContent(), /две встречи с преподавателем/u);
  await shot('07-context-sources');
  await tab('Ответ').click();
  assert.match(await suggestion.inputValue(), /две встречи с преподавателем/u);
  const originalDraft = await suggestion.inputValue();
  await suggestion.fill(originalDraft + ' Могу помочь подобрать время.');
  const sentBeforePreview = await page.locator('.Message.own').count();
  await ask('По пунктам').click();
  assert.match(await suggestion.inputValue(), /Цена — .*1990 ₽/u);
  assert.equal(await page.locator('.Message.own').count(), sentBeforePreview);
  assert.equal(await composer.innerText(), '');
  await ask('Обычный').click();
  assert.equal(await suggestion.inputValue(), originalDraft + ' Могу помочь подобрать время.');
  assert.doesNotMatch(await suggestion.inputValue(), /Ссылка на оплату/u);
  await shot('08-answer-editor');
  assert.equal(await link.getAttribute('href'), originalUrl);
  step('Фактчек новой входящей реплики показывает содержание тарифа рядом с черновиком');

  await page.evaluate(() => {
    document.querySelector('.MessageList .Message:not(.own):last-child p').textContent = 'Отказываюсь. Пожалуйста, больше не пишите.';
  });
  await panel.locator('#suggestion-next').filter({ hasText: 'Завершите переписку.' }).waitFor();
  assert.equal(await suggestion.isVisible(), false);

  await page.evaluate(() => window.append('buyer', 'Нет, спасибо'));
  await inspectHistory(7);
  assert.equal(await suggestion.isVisible(), false);
  assert.equal(await panel.locator('#draft-actions').isVisible(), false);
  assert.equal(await composer.innerText(), '');
  await inspectPayment('Платёж ожидается');
  assert.equal(await link.getAttribute('href'), originalUrl);
  step('Отказ скрывает быстрый ответ и сохраняет ссылку ожидающего платежа в карточке');

  const [buyer] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await buyer.getByRole('button', { name: 'Оплатить на стенде' }).click();
  await buyer.locator('p[role=status]').filter({ hasText: 'Оплачено на стенде' }).waitFor().catch(async (error) => {
    console.log('Checkout:', (await buyer.locator('body').innerText()).slice(0, 300));
    throw error;
  });
  await page.bringToFront();
  await inspectPayment('Сделка завершена');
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
  paymentEvidence = { order: '№ ' + settledOrder.id.slice(0, 8).toUpperCase() + ' · v' + settledOrder.version,
    paymentRef: settledPayment.provider_id.slice(0, 8),
    currency: settledPayment.currency, amountMinor: settledPayment.amount_minor, track: trail };
  await page.locator('#otmetka-celebration').waitFor({ state: 'detached' });
  await page.reload();
  await launcher.click();
  await inspectPayment('Сделка завершена');
  assert.deepEqual(app.store.get('SELECT id, version FROM orders'), originalOrder);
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
  await tab('Оплата').click({ timeout: 60_000 });
  await panel.locator('#conflict').filter({ hasText: /1\s?800\s+₽ за место/u }).waitFor({ timeout: 60_000 });
  assert.equal(await composer.innerText(), '');
  assert(await ask(/Подтвердить 3\s?980/u).isDisabled());
  await shot('05-price-conflict');
  await page.getByRole('checkbox', { name: 'Покупатель согласовал актуальную сумму' }).check();
  assert(await ask(/Подтвердить 3\s?980/u).isEnabled());
  step('Смена диалога убирает прежний черновик, конфликт цен требует отдельного согласия');
  await hold();

  await page.getByRole('button', { name: /Ольга Волкова/u }).click();
  await panel.getByLabel('Бизнес', { exact: true }).selectOption('ateliye');
  await page.waitForFunction(() => {
    const business = document.getElementById('otmetka-extension').shadowRoot.getElementById('org');
    return business.value === 'ateliye' && !business.disabled;
  });
  await tab('Оплата').click({ timeout: 60_000 });
  await ask(/Подтвердить 3\s?300/u).click({ timeout: 60_000 });
  await inspectPayment('Платёж ожидается');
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
