import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { moneyValue, parseMoney } from '../server/catalog.mjs';
import { evidence, launchFixture, signIn } from './fixture-browser.mjs';

const sampleCases = [
  { id: 'B01', text: 'Берём «Стандарт» на двоих, пришлите ссылку.', sku: 'standard', quantity: 2 },
  { id: 'B02', text: 'Готов оплатить три места по тарифу «Плюс».', sku: 'plus', quantity: 3 },
  { id: 'B03', text: 'Пришлите ссылку на одно место на тариф «Стандарт».', sku: 'standard', quantity: 1 },
  { id: 'B04', text: 'Оформите два места на «Плюс», пожалуйста.', sku: 'plus', quantity: 2 },
  { id: 'B05', text: 'Берём три места на тариф «Стандарт». Пришлите ссылку.', sku: 'standard', quantity: 3 },
  { id: 'B06', text: 'Хочу купить одно место на «Плюс», пришлите ссылку.', sku: 'plus', quantity: 1 }
];
const fiveMatched = process.argv.includes('--five-matched');
const cases = fiveMatched
  ? Array.from({ length: 5 }, (_, index) => ({ ...sampleCases[0], id: 'P0' + (index + 1) }))
  : sampleCases;

const model = process.env.BROWSER_MODEL || 'fixture';
const env = await launchFixture({ model, reducedMotion: 'reduce' });
const { page, context, origin, app } = env;
const org = { id: 'kurs', storeRef: 'fixture-kurs', token: 'fixture-store-kurs' };
const catalog = [
  { id: 'standard', title: 'Стандарт', unitMinor: 199000 },
  { id: 'plus', title: 'Плюс', unitMinor: 349000 }
];
const manual = await context.newPage();

function timer() {
  let milliseconds = 0;
  let actions = 0;
  return {
    async act(fn) {
      const start = performance.now();
      await fn();
      milliseconds += performance.now() - start;
      actions += 1;
    },
    metrics: () => ({ activeMs: Math.round(milliseconds), actions })
  };
}

async function prepManual(fixture) {
  await manual.bringToFront();
  let attempt;
  let payment;
  await manual.exposeFunction('createManual' + fixture.id, async (value) => {
    const minor = parseMoney(value);
    if (!minor) throw new Error('Введена неверная сумма.');
    attempt = { id: randomUUID(), amount_minor: minor, currency: 'RUB', store_ref: org.storeRef,
      description: 'Manual benchmark ' + fixture.id };
    payment = await app.payments.mcp.create(org, attempt);
    return payment.url;
  });
  await manual.exposeFunction('statusManual' + fixture.id, async () => {
    const result = await app.payments.mcp.get(org, { ...attempt, provider_id: payment.id });
    return result.status;
  });
  await manual.setContent(`<!doctype html><html lang="ru"><meta charset="utf-8"><title>Контрольный процесс</title>
    <main>
      <h1>Ручная обработка заказа на стенде</h1>
      <blockquote>${fixture.text}</blockquote>
      <button onclick="document.getElementById('catalog').hidden=false">Открыть прайс</button>
      <section id="catalog" hidden><label for="sku">Тариф прайса</label>
        <select id="sku"><option value="">Выберите тариф</option>
          ${catalog.map((item) => '<option value="' + item.id + '" data-minor="' + item.unitMinor + '">' + item.title + '</option>').join('')}
        </select><output id="unit"></output>
      </section>
      <button onclick="document.getElementById('shop').hidden=false">Открыть кабинет оплаты</button>
      <section id="shop" hidden><label for="amount">Сумма в рублях</label><input id="amount" inputmode="decimal">
        <button id="generate">Сформировать ссылку</button>
        <output id="url"></output>
      </section>
      <button onclick="document.getElementById('dialog').hidden=false">Вернуться к переписке</button>
      <section id="dialog" hidden><label for="reply">Текст ответа</label><textarea id="reply"></textarea>
        <button id="send">Отправить</button><output id="sent"></output></section>
      <button id="verify" disabled>Сверить оплату</button><output id="checked"></output>
    </main>
    <script>
      (() => {
      const el = (id) => document.getElementById(id);
      el('sku').onchange = () => { el('unit').textContent = el('sku').selectedOptions[0].dataset.minor || ''; };
      el('generate').onclick = async () => { el('url').textContent = await window['createManual${fixture.id}'](el('amount').value); };
      el('send').onclick = () => { el('sent').textContent = el('reply').value; el('verify').disabled = false; };
      el('verify').onclick = async () => { el('checked').textContent = await window['statusManual${fixture.id}'](); };
      })();
    </script></html>`);
  return () => ({ attempt, payment });
}

async function manualPath(fixture, sum) {
  const state = await prepManual(fixture);
  const t = timer();
  const began = performance.now();
  const click = (name) => t.act(() => manual.getByRole('button', { name, exact: true }).click());
  await click('Открыть прайс');
  await t.act(() => manual.getByLabel('Тариф прайса').selectOption(fixture.sku));
  const unit = Number(await manual.locator('#unit').textContent());
  await click('Открыть кабинет оплаты');
  await t.act(() => manual.getByLabel('Сумма в рублях').fill(moneyValue(unit * fixture.quantity)));
  await click('Сформировать ссылку');
  await manual.waitForFunction(() => document.getElementById('url').textContent);
  const url = await manual.locator('#url').textContent();
  await click('Вернуться к переписке');
  await t.act(() => manual.getByLabel('Текст ответа').fill('Ссылка на оплату:\n' + url));
  await click('Отправить');
  assert.match(await manual.locator('#sent').textContent(), /\/demo\/pay\//);
  const toLinkMs = Math.round(performance.now() - began);
  const buyerStarted = performance.now();
  app.fixture.settle(org.storeRef, state().payment.id, 'succeeded');
  const simulatedBuyerMs = Math.round(performance.now() - buyerStarted);
  const verifyStarted = performance.now();
  await click('Сверить оплату');
  await manual.waitForFunction(() => document.getElementById('checked').textContent === 'succeeded');
  return { ...t.metrics(), toLinkMs, simulatedBuyerMs, paidToVerifiedMs: Math.round(performance.now() - verifyStarted),
    amountError: state().attempt.amount_minor !== sum, statusError: false };
}

async function extensionPath(fixture, sum, index) {
  await page.bringToFront();
  await page.goto(origin + '/demo/?bench=' + fixture.id);
  await page.locator('.Message .text-content').last().waitFor();
  await page.evaluate(({ text, chat }) => {
    const old = document.querySelector('.MessageList');
    const list = old.cloneNode(true);
    list.querySelector('.Message:last-child .text-content').textContent = text;
    history.replaceState(null, '', '#' + chat);
    old.replaceWith(list);
  }, { text: fixture.text, chat: 601 + index });
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  const analyze = page.locator('#analyze');
  await page.waitForFunction(() => !document.getElementById('otmetka-extension').shadowRoot.querySelector('#analyze').disabled);
  const t = timer();
  const began = performance.now();
  await t.act(() => analyze.click());
  const confirm = page.locator('#confirm');
  await confirm.waitFor({ timeout: 60_000 });
  await t.act(() => confirm.click());
  await page.locator('#open-payment').waitFor();
  const url = new URL(await page.locator('#open-payment').getAttribute('href'));
  const checkoutId = url.pathname.split('/').at(-1);
  await t.act(() => page.locator('#insert').click());
  await page.waitForFunction(() => document.getElementById('editable-message-text').innerText.includes('Ссылка на оплату'));
  await t.act(() => page.getByRole('button', { name: 'Отправить', exact: true }).click());
  const toLinkMs = Math.round(performance.now() - began);
  const existing = app.fixture.get(org.storeRef, checkoutId);
  assert(existing);
  const buyerStarted = performance.now();
  app.fixture.settle(org.storeRef, checkoutId, 'succeeded');
  const simulatedBuyerMs = Math.round(performance.now() - buyerStarted);
  const verifyStarted = performance.now();
  await page.locator('#payment').filter({ hasText: 'Сделка завершена' }).waitFor({ timeout: 16_000 });
  assert.equal(await page.locator('#otmetka-celebration').count(), 0);
  return { ...t.metrics(), toLinkMs, simulatedBuyerMs, paidToVerifiedMs: Math.round(performance.now() - verifyStarted),
    amountError: parseMoney(existing.amount) !== sum, statusError: false };
}

try {
  await page.goto(origin + '/demo/');
  await signIn(env);
  const rows = [];
  for (const [index, fixture] of cases.entries()) {
    const expectedMinor = catalog.find(({ id }) => id === fixture.sku).unitMinor * fixture.quantity;
    const manualFirst = index % 2 === 0;
    let without, withExtension;
    if (manualFirst) without = await manualPath(fixture, expectedMinor);
    withExtension = await extensionPath(fixture, expectedMinor, index);
    if (!manualFirst) without = await manualPath(fixture, expectedMinor);
    rows.push({ ...fixture, expectedMinor, first: manualFirst ? 'manual' : 'extension', manual: without, extension: withExtension });
    console.log(fixture.id, without.actions, withExtension.actions, without.toLinkMs, withExtension.toLinkMs);
  }
  const output = { checkedAt: new Date().toISOString(), model, platform: 'isolated Chromium and MCP fixture',
    ...(fiveMatched && { study: 'five-matched-repetitions' }),
    operator: 'Playwright', rows };
  const filename = 'benchmark-' + (fiveMatched ? 'five-matched-' : '') + model + '.json';
  await writeFile(join(evidence, filename), JSON.stringify(output, null, 2) + '\n');
} finally { await env.close(); }
