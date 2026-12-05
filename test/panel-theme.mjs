import assert from 'node:assert/strict';
import { join } from 'node:path';
import { evidence, launchFixture, signIn } from './fixture-browser.mjs';

const webA = 'https://web.telegram.org/a/';
const env = await launchFixture({ fixtureExtension: false, telegramDemo: true, inspectPanel: true });
const { page, context, extensionId } = env;
const themes = {
  light: { bg: '#fffdf5', surface: '#eee8d8', selected: '#e5ddc8', text: '#282419', muted: '#514c3c',
    border: '#a49a80', accent: '#d9ef8a', link: '#486023', ink: '#fff', shade: '#cde076', press: '#c5d66f', expectedInk: [0, 0, 0, 255] },
  dark: { bg: '#302a36', surface: '#1e1926', selected: '#3e3245', text: '#f4edf1', muted: '#c5b7c8',
    border: '#70556d', accent: '#542897', link: '#e0b7fc', ink: '#fff', shade: '#4c268b', press: '#432479', expectedInk: [255, 255, 255, 255] }
};
const telegramVariables = { bg: '--color-background', surface: '--color-background-secondary', selected: '--color-background-selected',
  text: '--color-text', muted: '--color-text-secondary', border: '--color-borders', accent: '--color-primary',
  link: '--color-links', ink: '--color-primary-foreground', shade: '--color-primary-shade', press: '--color-primary-shade-darker' };

function colors(side) {
  const root = side === 'panel' ? document.getElementById('otmetka-extension').shadowRoot : document;
  const chrome = getComputedStyle(side === 'panel' ? root.querySelector('#panel') : document.body);
  const button = getComputedStyle(root.querySelector(side === 'panel' ? '#knowledge-action' : '#demo-login'));
  const field = getComputedStyle(root.querySelector(side === 'panel' ? '#org' : '#key'));
  const hint = getComputedStyle(root.querySelector(side === 'panel' ? '#knowledge-gate-hint' : '#hint'));
  const pixel = new OffscreenCanvas(1, 1).getContext('2d');
  const rgba = (color) => {
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = color;
    pixel.fillRect(0, 0, 1, 1);
    return [...pixel.getImageData(0, 0, 1, 1).data];
  };
  return {
    surface: rgba(chrome.backgroundColor), text: rgba(chrome.color), muted: rgba(hint.color),
    field: rgba(field.backgroundColor), border: rgba(field.borderTopColor),
    accent: rgba(button.backgroundColor), ink: rgba(button.color), font: chrome.fontFamily, blur: chrome.backdropFilter
  };
}

try {
  await page.route(webA, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body { margin: 0; }
      #Main { height: 100dvh; display: flex; padding: 0; font-family: Arial, sans-serif; color: var(--color-text); }
      #LeftColumn { width: 340px; height: 100%; background: var(--color-background-secondary); flex: none; }
      #Settings, .Transition_slide { height: 100%; }
      .left-header { height: 56px; padding: 0 12px; box-sizing: border-box; }
      .settings-main-scroll { height: 130px; padding: 0 12px; }
      #MiddleColumn { flex: 1; background: repeating-linear-gradient(45deg, var(--color-background) 0 22px, var(--color-background-selected) 22px 44px); }
      @media (max-width: 600px) { #LeftColumn[data-watson-settings-active] { width: 100vw; } }
    </style>
    <main id="Main"><aside id="LeftColumn"><div id="Settings"><div class="Transition_slide Transition_slide-active">
      <header class="left-header" data-testid="settings-header"><h3>Настройки</h3></header>
      <div class="settings-main-scroll"><div><button data-testid="settings-account">Аккаунт</button></div></div>
    </div></div></aside><section id="MiddleColumn" aria-label="Переписка"></section></main>` }));
  await page.goto(webA);
  const main = page.locator('#Main');
  const setTheme = (scheme, theme) => main.evaluate((element, { scheme, theme, telegramVariables }) => {
    for (const [name, variable] of Object.entries(telegramVariables)) element.style.setProperty(variable, theme[name]);
    document.documentElement.classList.toggle('theme-dark', scheme === 'dark');
  }, { scheme, theme, telegramVariables });
  await setTheme('light', themes.light);
  const chat = page.locator('#MiddleColumn');
  const desktop = await chat.boundingBox();
  await page.getByRole('button', { name: 'Watson.ai', exact: true }).click();
  const panel = page.locator('#panel');
  await panel.waitFor();
  await page.locator('#watson-telegram-settings-entry').click();
  const optionsUrl = 'chrome-extension://' + extensionId + '/options.html#telegram=';
  const matches = (item) => item.url().startsWith(optionsUrl);
  const settings = page.frames().find(matches) || await page.waitForEvent('framenavigated', { predicate: matches });
  await settings.locator('#settings-view').waitFor();

  async function checkTheme(scheme, theme) {
    await setTheme(scheme, theme);
    await settings.waitForFunction(({ scheme, accent }) => document.body.dataset.scheme === scheme &&
      document.body.style.getPropertyValue('--telegram-accent') === accent, { scheme, accent: theme.accent });
    const settle = async (element) => {
      await Promise.allSettled(element.getAnimations({ subtree: true }).map((animation) => animation.finished));
    };
    await Promise.all([panel.evaluate(settle), settings.locator('body').evaluate(settle)]);
    const [right, left] = await Promise.all([page.evaluate(colors, 'panel'), settings.evaluate(colors, 'settings')]);
    for (const role of ['text', 'muted', 'field', 'border', 'accent', 'ink', 'font']) assert.deepEqual(right[role], left[role], role);
    assert.deepEqual(right.ink, theme.expectedInk);
    assert.equal(right.font, 'Arial, sans-serif');
    assert(right.surface.slice(0, 3).every((channel, index) => Math.abs(channel - left.surface[index]) <= 2));
    assert.equal(left.surface[3], 255);
    assert(right.surface[3] > 220 && right.surface[3] < 255);
    assert.match(right.blur, /blur\(/u);
  }

  for (const [scheme, theme] of Object.entries(themes)) {
    await checkTheme(scheme, theme);
    await page.screenshot({ path: join(evidence, 'panel-theme-' + scheme + '.png'), animations: 'disabled' });
  }
  await checkTheme('dark', { ...themes.dark, accent: '#f4df9a', expectedInk: [0, 0, 0, 255] });
  assert.deepEqual(await chat.boundingBox(), desktop);

  await page.setViewportSize({ width: 390, height: 844 });
  assert(await settings.evaluate(() => document.documentElement.scrollWidth <= innerWidth && innerWidth <= 390));
  await page.screenshot({ path: join(evidence, 'panel-theme-mobile-settings.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.locator('#watson-telegram-settings-page').waitFor({ state: 'detached' });
  const bounds = await panel.boundingBox();
  assert(bounds.width <= 374 && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  assert.match((await page.evaluate(colors, 'panel')).blur, /blur\(/u);
  await page.screenshot({ path: join(evidence, 'panel-theme-mobile-chat.png'), animations: 'disabled' });

  await page.emulateMedia({ contrast: 'more' });
  const opaque = await page.evaluate(colors, 'panel');
  assert.equal(opaque.blur, 'none');
  assert.equal(opaque.surface[3], 255);

  await page.emulateMedia({ contrast: 'no-preference' });
  await panel.getByRole('button', { name: 'Закрыть панель' }).click();
  await main.evaluate((element) => { element.style.fontFamily = 'system-ui'; });
  await setTheme('dark', themes.dark);
  await signIn(env);
  await page.locator('#watson-telegram-settings-entry').click();
  const styleSettings = page.frames().find(matches) || await page.waitForEvent('framenavigated', { predicate: matches });
  await styleSettings.getByRole('button', { name: 'Создать базу магазина' }).click();
  await styleSettings.getByRole('tab', { name: 'Стиль ответа' }).click();
  await styleSettings.waitForFunction(() => getComputedStyle(document.body).fontFamily === 'system-ui');
  const spacing = await styleSettings.evaluate(() => {
    const action = document.getElementById('style-from-chat');
    const help = document.getElementById('style-chat-help');
    return { gap: help.getBoundingClientRect().top - action.getBoundingClientRect().bottom,
      font: getComputedStyle(help).fontFamily, size: Number.parseFloat(getComputedStyle(help).fontSize),
      width: document.documentElement.scrollWidth, viewport: innerWidth };
  });
  assert(spacing.gap >= 4 && spacing.gap <= 12);
  assert.equal(spacing.font, 'system-ui');
  assert.equal(spacing.size, 13);
  assert.equal(spacing.width, spacing.viewport);
  await page.screenshot({ path: join(evidence, 'panel-theme-mobile-style.png'), animations: 'disabled' });
  console.log('Telegram theme fixture passed: shared light/dark palette, live accent, glass, opaque contrast mode, and style settings at 390px.');
} finally {
  await env.close();
}
