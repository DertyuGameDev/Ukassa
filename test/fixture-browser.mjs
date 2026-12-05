import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { build } from '../tools/build-extension.mjs';
import { fixtureKeys, readSettings, root } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';

export const evidence = join(root, '.local', 'evidence');

export async function launchFixture({ model = 'fixture', reducedMotion = 'no-preference', record = false,
  fixtureExtension = true, telegramDemo = false, publicOrigin, inspectPanel = false } = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'otmetka-browser-'));
  const settings = await readSettings({ ...process.env, APP_MODE: 'fixture', DATA_DIR: join(temp, 'db'),
    APP_PUBLIC_ORIGIN: undefined, APP_BUSINESSES_FILE: undefined, MODEL_PROVIDER: model, POLL_INTERVAL_MS: '3500' });
  const app = makeApplication(settings);
  const origin = await app.start({ port: 0 });
  let context;
  try {
    const extension = await build({ fixture: fixtureExtension, telegramDemo, origin: publicOrigin, port: Number(new URL(origin).port),
      output: join(temp, 'extension') });
    if (inspectPanel) {
      const path = join(extension, 'panel.js');
      const code = await readFile(path, 'utf8');
      await writeFile(path, code.replace("mode: adapter.fixture ? 'open' : 'closed'", "mode: 'open'"));
    }
    await mkdir(evidence, { recursive: true });
    const data = record ? { recordVideo: { dir: join(evidence, 'recording'), size: { width: 1440, height: 900 } } } : {};
    context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      ...(process.env.BROWSER_BINARY ? { executablePath: process.env.BROWSER_BINARY } : { channel: 'chromium' }),
      headless: true, viewport: { width: 1440, height: 900 }, reducedMotion, ...data,
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
    });
    context.setDefaultTimeout(7500);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10_000 });
    const extensionId = new URL(worker.url()).hostname;
    const page = context.pages()[0] || await context.newPage();
    return {
      app, origin, context, page, extensionId,
      async close() {
        await context.close();
        await app.stop();
        await rm(temp, { recursive: true, force: true });
      }
    };
  } catch (error) {
    await context?.close();
    await app.stop();
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

export async function signIn(env, { fromPanel = false, staffKey = fixtureKeys.lead } = {}) {
  let options;
  if (fromPanel) {
    [options] = await Promise.all([env.context.waitForEvent('page'), env.page.getByRole('button', { name: 'Настройки' }).click()]);
  } else {
    options = await env.context.newPage();
    await options.goto('chrome-extension://' + env.extensionId + '/options.html');
  }
  await options.getByLabel('Ключ сотрудника').fill(staffKey);
  await options.getByRole('button', { name: 'Войти', exact: true }).click();
  await options.getByText('Вход выполнен. Вернитесь в чат.', { exact: true }).waitFor();
  await options.close();
  await env.page.bringToFront();
}
