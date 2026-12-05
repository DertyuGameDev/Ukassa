import assert from 'node:assert/strict';
import { launchFixture } from './fixture-browser.mjs';

const env = await launchFixture({ fixtureExtension: false });
try {
  const page = env.page;
  const response = await page.goto('https://web.telegram.org/a/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  assert(response?.ok());
  await page.waitForFunction(() => !!document.getElementById('otmetka-extension'), undefined, { timeout: 20_000 });
  assert(await page.locator('#otmetka-extension').evaluate((host) => host.shadowRoot === null));
  console.log(JSON.stringify({ kind: 'weba_shell', url: 'https://web.telegram.org/a/', extension: 'mounted', authenticated: false }));
} finally {
  await env.close();
}
