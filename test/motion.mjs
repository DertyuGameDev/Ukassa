import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evidence, launchFixture, signIn } from './fixture-browser.mjs';

const results = [];
for (const reducedMotion of ['no-preference', 'reduce']) {
  const env = await launchFixture({ reducedMotion });
  const { origin, page } = env;
  try {
    await page.goto(origin + '/demo/');
    const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
    const panel = page.locator('#panel');
    const close = panel.getByRole('button', { name: 'Закрыть панель' });
    const composer = page.locator('#editable-message-text');
    const layout = () => page.evaluate(() => {
      const main = document.getElementById('Main');
      const composer = document.getElementById('editable-message-text');
      const rect = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      return { main: rect(main), mainStyle: main.getAttribute('style'), inlineWidth: main.style.getPropertyValue('width'),
        inlinePriority: main.style.getPropertyPriority('width'), composer: rect(composer),
        composerStyle: composer.style.cssText, draft: composer.textContent };
    });
    const settle = () => panel.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    });
    const closeWithEscape = async (before) => {
      await close.focus();
      await page.keyboard.press('Escape');
      assert.deepEqual(await layout(), before);
      await launcher.waitFor();
      assert.equal(await launcher.getAttribute('aria-expanded'), 'false');
      assert(await launcher.evaluate((element) => element.matches(':focus')));
      await settle();
      await panel.waitFor({ state: 'hidden' });
      assert.deepEqual(await layout(), before);
    };
    const checkBounds = async (maxWidth) => {
      const { width, height } = page.viewportSize();
      const bounds = await panel.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.y >= 0);
      assert(bounds.x + bounds.width <= width && bounds.y + bounds.height <= height);
      assert(bounds.width <= maxWidth, 'Panel exceeds its compact width');
      const { backdrop, alpha } = await panel.evaluate((element) => {
        const style = getComputedStyle(element);
        const pixel = new OffscreenCanvas(1, 1).getContext('2d');
        pixel.fillStyle = style.backgroundColor;
        pixel.fillRect(0, 0, 1, 1);
        return { backdrop: style.backdropFilter, alpha: pixel.getImageData(0, 0, 1, 1).data[3] };
      });
      assert.match(backdrop, /blur\(/u);
      assert(alpha > 0 && alpha < 255, 'The glass fill must let the chat show through');
    };
    const checkScroll = async () => {
      const result = await panel.locator('.scroll').evaluate((element) => {
        const sample = document.createElement('p');
        sample.textContent = 'Длинное содержимое панели. '.repeat(350);
        element.append(sample);
        const overflow = getComputedStyle(element).overflowY;
        const height = element.clientHeight;
        element.scrollTop = element.scrollHeight;
        const top = element.scrollTop;
        sample.remove();
        element.scrollTop = 0;
        return { overflow, height, top };
      });
      assert.match(result.overflow, /^(auto|scroll)$/u);
      assert(result.height > 0 && result.top > 0, 'Long content must scroll inside the panel');
    };

    await launcher.waitFor();
    await composer.fill('Набранный в Telegram черновик');
    const desktop = await layout();
    const opening = await launcher.evaluate((control) => {
      const panel = control.getRootNode().getElementById('panel');
      control.click();
      return {
        compositor: panel.getAnimations().map((animation) => animation.transitionProperty).filter(Boolean),
        telegramAnimations: document.getElementById('Main').getAnimations().length,
        expanded: control.getAttribute('aria-expanded')
      };
    });
    assert.equal(opening.expanded, 'true');
    assert.equal(opening.telegramAnimations, 0);
    assert.deepEqual(await layout(), desktop, 'Desktop chat must not change during opening');
    if (reducedMotion === 'reduce') assert.deepEqual(opening.compositor, []);
    else assert(opening.compositor.includes('transform') && opening.compositor.includes('opacity'));

    await settle();
    await checkBounds(336);
    assert(await panel.getByRole('button', { name: 'Войти', exact: true }).isVisible());
    assert.equal(await panel.locator('#suggestion').isVisible(), false);
    assert.equal(await panel.getByRole('tab').count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Разобрать сообщение' }).count(), 0);

    const reversal = await close.evaluate(async (close) => {
      const root = close.getRootNode();
      const panel = root.getElementById('panel');
      const open = root.getElementById('open');
      close.click();
      const closing = { inert: panel.inert, focus: root.activeElement === open,
        telegramAnimations: document.getElementById('Main').getAnimations().length };
      await new Promise(requestAnimationFrame);
      open.click();
      return { closing, reopened: !panel.inert && !panel.hidden && close === root.activeElement };
    });
    assert.deepEqual(reversal, { closing: { inert: true, focus: true, telegramAnimations: 0 }, reopened: true });
    await settle();
    assert.deepEqual(await layout(), desktop, 'Desktop chat must not change after reversing the transition');

    await signIn(env);
    await panel.locator('#knowledge-gate-title').filter({ hasText: /баз/iu }).waitFor();
    assert.equal(await panel.locator('#suggestion').isVisible(), false);
    await checkBounds(336);
    await checkScroll();
    assert.deepEqual(await layout(), desktop);
    await closeWithEscape(desktop);

    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await layout();
    await launcher.focus();
    await page.keyboard.press('Enter');
    await close.waitFor();
    assert(await close.evaluate((element) => element.matches(':focus')));
    await settle();
    await checkBounds(374);
    await checkScroll();
    assert.deepEqual(await layout(), narrow, 'Narrow chat and composer must not move');
    await composer.click();
    assert(await composer.evaluate((element) => element.matches(':focus')));
    await page.screenshot({ path: join(evidence, 'motion-mobile-' + reducedMotion + '.png') });
    await closeWithEscape(narrow);
    results.push({ reducedMotion, compositor: opening.compositor, unchangedChat: true,
      internalScroll: true, fits390px: true, escapeRestoresFocus: true });
  } finally {
    await env.close();
  }
}
const proof = { checkedAt: new Date().toISOString(), environment: 'Chromium with local synthetic chat', results };
await writeFile(join(evidence, 'panel-motion.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify(proof));
