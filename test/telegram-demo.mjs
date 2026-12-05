import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from '../server/config.mjs';
import { evidence, launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const publicOrigin = process.env.BROWSER_ORIGIN;
const staffKey = process.env.BROWSER_STAFF_KEY;
const record = process.env.RECORD_BROWSER === '1';
if (publicOrigin) assert(staffKey, 'BROWSER_STAFF_KEY is required for the HTTPS stand.');
const model = process.env.BROWSER_MODEL || 'fixture';
const modelLabel = publicOrigin ? (process.env.BROWSER_MODEL_LABEL || 'Модель Ollama') : {
  codex: 'Модель Codex', ollama: 'Модель Ollama', fixture: 'Тестовый разбор'
}[model];
const env = await launchFixture({ model: publicOrigin ? 'fixture' : model,
  fixtureExtension: false, telegramDemo: !publicOrigin, publicOrigin, inspectPanel: true, record });
const { context, page } = env;
const hold = () => record ? page.waitForTimeout(1700) : Promise.resolve();
const fixtures = {
  '': { file: 'index.html', contentType: 'text/html' },
  'demo.css': { file: 'demo.css', contentType: 'text/css' },
  'demo.js': { file: 'demo.js', contentType: 'text/javascript' }
};

try {
  const peer = String(randomInt(100_000, 99_999_999));
  await page.route(webA + '**', async (route) => {
    const asset = fixtures[new URL(route.request().url()).pathname.slice(3)];
    if (!asset) return route.abort();
    const body = await readFile(join(root, 'demo', asset.file), 'utf8');
    return route.fulfill({ contentType: asset.contentType, body: body.replace(/\b501\b/g, peer).replaceAll('/demo/demo.', '/a/demo.') });
  });
  await page.goto(webA);
  const panel = page.getByRole('complementary', { name: /Watson\.ai/u });
  const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
  if (publicOrigin) {
    await launcher.focus();
    await page.keyboard.press('Enter');
    await signIn(env, { staffKey });
  }
  await panel.getByText(modelLabel, { exact: true }).waitFor();
  const summary = panel.locator('#examples summary');
  await summary.focus();
  assert(await summary.evaluate((element) => element.matches(':focus-visible')));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert(await panel.getByLabel('Сценарий').evaluate((element) => element.matches(':focus')));
  await page.keyboard.press('Tab');
  const analyze = panel.getByRole('button', { name: 'Разобрать пример' });
  assert(await analyze.evaluate((element) => element.matches(':focus')));
  await page.keyboard.press('Enter');

  const confirmation = panel.getByRole('button', { name: /Подтвердить 3\s?980/u });
  await confirmation.waitFor({ timeout: 95_000 });
  await panel.getByText(/Прайс «Линия курса»/u).waitFor();
  const name = publicOrigin ? 'telegram-https' : 'telegram-' + model;
  await page.screenshot({ path: join(evidence, name + '-proposal.png'), animations: 'disabled' });
  await hold();
  await confirmation.click();
  const checkout = panel.getByRole('link', { name: 'Открыть симулятор' });
  await checkout.waitFor({ timeout: 35_000 });
  const link = await checkout.getAttribute('href');
  assert(new URL(link).hostname === '127.0.0.1' || (publicOrigin && new URL(link).origin === publicOrigin));
  assert.match(new URL(link).pathname, /\/demo\/pay\/fixture-kurs\//);
  await hold();

  await panel.getByLabel('Сценарий').selectOption('resend');
  await analyze.click();
  await panel.locator('#reason').filter({ hasText: 'Найдена ссылка на платёж этого заказа.' }).waitFor({ timeout: 95_000 });
  assert.equal(await checkout.getAttribute('href'), link);
  await hold();
  const [buyer] = await Promise.all([context.waitForEvent('page'), checkout.click()]);
  await buyer.getByRole('button', { name: 'Оплатить на стенде' }).click();
  await buyer.getByText('Оплачено на стенде', { exact: true }).waitFor();
  await hold();
  await buyer.close();
  await page.bringToFront();
  await panel.locator('#payment').filter({ hasText: 'Сделка завершена' }).waitFor({ timeout: 30_000 });
  await page.locator('#otmetka-celebration').waitFor({ timeout: 10_000 });
  await page.screenshot({ path: join(evidence, name + '-complete.png'), animations: 'disabled' });
  await hold();
  await panel.getByRole('button', { name: 'Закрыть панель' }).focus();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert(await launcher.evaluate((element) => element.matches(':focus')));
  const proof = { checkedAt: new Date().toISOString(), tab: webA, dialogue: 'synthetic DOM served to test browser',
    server: publicOrigin || 'loopback', model: modelLabel, mode: 'mcp-fixture', keyboard: 'passed',
    amountMinor: 398000, reusedCheckout: true, finalPaymentStatus: 'succeeded', confetti: true };
  await writeFile(join(evidence, name + '.json'), JSON.stringify(proof, null, 2) + '\n');
  console.log(JSON.stringify(proof));
  if (record) {
    console.log(JSON.stringify({ managerTake: await page.video().path(), buyerTake: await buyer.video().path() }));
  }
} catch (error) {
  if ((await page.title()).includes('Учебный чат')) {
    await page.screenshot({ path: join(evidence, 'telegram-' + (publicOrigin ? 'https' : model) + '-failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  await env.close();
}
