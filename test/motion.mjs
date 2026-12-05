import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evidence, launchFixture } from './fixture-browser.mjs';

const results = [];
for (const reducedMotion of ['no-preference', 'reduce']) {
  const env = await launchFixture({ reducedMotion });
  const { origin, page } = env;
  try {
    await page.goto(origin + '/demo/');
    const launcher = page.getByRole('button', { name: 'Watson.ai', exact: true });
    const opening = await launcher.evaluate((control) => {
      const panel = control.getRootNode().getElementById('panel');
      const app = document.getElementById('Main');
      const started = app.clientWidth;
      control.click();
      return {
        compositor: panel.getAnimations().map((animation) => animation.transitionProperty),
        dock: app.getAnimations().map(({ effect }) => effect.getTiming().duration),
        panelOpenMs: Number.parseFloat(getComputedStyle(panel).getPropertyValue('--panel-open')),
        expanded: control.getAttribute('aria-expanded'),
        before: started
      };
    });
    assert.equal(opening.expanded, 'true');
    if (reducedMotion === 'reduce') {
      assert.deepEqual(opening.compositor, []);
      assert.deepEqual(opening.dock, []);
    } else {
      assert(opening.compositor.includes('transform') && opening.compositor.includes('opacity'));
      assert(opening.panelOpenMs > 0);
      assert.deepEqual(opening.dock, [opening.panelOpenMs]);
    }
    const transition = await page.locator('#close').evaluate(async (close) => {
      const root = close.getRootNode();
      const panel = root.getElementById('panel');
      const open = root.getElementById('open');
      close.click();
      const closing = { inert: panel.inert, focus: root.activeElement === open };
      await new Promise(requestAnimationFrame);
      open.click();
      return { closing, reopened: !panel.inert && !panel.hidden && close === root.activeElement };
    });
    assert.deepEqual(transition, { closing: { inert: true, focus: true }, reopened: true });
    await page.waitForFunction(() => document.getElementById('Main').getAnimations().length === 0);
    const width = await page.locator('#Main').evaluate((element) => element.clientWidth);
    assert(width < opening.before - 300);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.getElementById('Main').style.width === '');
    const bounds = await page.locator('#panel').boundingBox();
    assert(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844);
    await page.screenshot({ path: join(evidence, 'motion-mobile-' + reducedMotion + '.png') });
    await page.keyboard.press('Escape');
    await launcher.waitFor();
    assert(await launcher.evaluate((element) => element.matches(':focus')));
    results.push({ reducedMotion, opening, dockingAfterReversal: width, fits390px: true, escapeRestoresFocus: true });
  } finally {
    await env.close();
  }
}
const proof = { checkedAt: new Date().toISOString(), environment: 'Chromium with local synthetic chat', results };
await writeFile(join(evidence, 'panel-motion.json'), JSON.stringify(proof, null, 2) + '\n');
console.log(JSON.stringify(proof));
