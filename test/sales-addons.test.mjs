import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCatalog } from '../server/catalog.mjs';
import { suggestAddOn } from '../server/sales-addons.mjs';

const demoPath = fileURLToPath(new URL('../config/catalog-watson-demo.json', import.meta.url));
const officialPath = fileURLToPath(new URL('../config/catalog-kurs-official-test.json', import.meta.url));
const benefit = 'Дополнительные задания по теме курса.';
const receipt = (status, ...ids) => ({ status, snapshot: { items: ids.map((id) => ({ id, quantity: 1 })) } });

test('only a verified purchase unlocks the compatible add-on in the demo catalog', async () => {
  const catalog = await readCatalog({ catalogPath: demoPath });
  const official = await readCatalog({ catalogPath: officialPath });
  assert.equal(catalog.byId.get('trial').unitMinor, official.byId.get('trial').unitMinor);
  for (const status of ['draft', 'pending', 'waiting_for_capture', 'verifying', 'canceled']) {
    assert.equal(suggestAddOn({ card: receipt(status, 'trial'), catalog }), null);
  }
  const card = receipt('succeeded', 'trial');
  assert.deepEqual(suggestAddOn({ card, catalog }), {
    itemId: 'practice-pack', forItemId: 'trial', name: 'Практический сборник', unitMinor: 990, currency: 'RUB',
    benefit: 'Пять упражнений для закрепления тем пробного занятия.', source: 'Демо-каталог «Линия курса»'
  });
  assert.equal(suggestAddOn({ card, catalog: official }), null);
  assert.equal(suggestAddOn({ card: receipt('succeeded', 'trial', 'practice-pack'), catalog }), null);
  assert.equal(suggestAddOn({ card: receipt('succeeded', 'practice-pack'), catalog }), null);
  assert.deepEqual(card, receipt('succeeded', 'trial'));
});

function item(id, unitMinor, fields) {
  return { id, name: id, aliases: [], unitMinor, currency: 'RUB', available: true, terms: benefit, ...fields };
}

async function withCatalog(items, check) {
  const directory = await mkdtemp(join(tmpdir(), 'watson-addons-'));
  try {
    const catalogPath = join(directory, 'catalog.json');
    await writeFile(catalogPath, JSON.stringify({ version: 'test', updatedAt: '2026-01-01T00:00:00Z', source: 'Каталог', items }));
    await check({ catalogPath });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('selects the highest positive contribution supported by the active source', async () => {
  const source = 'Программа курса.txt';
  const offers = [
    item('unknown-first', 100_000), item('unknown-second', 99_000),
    item('unavailable', 100_000, { available: false, unitCostMinor: 0 }), item('already-paid', 60_000, { unitCostMinor: 0 }),
    item('loss', 4000, { unitCostMinor: 5000 }), item('no-contribution', 9000, { unitCostMinor: 9000 }),
    item('basic', 5000, { unitCostMinor: 1000 }), item('documented', 9000, { unitCostMinor: 2000 }),
    item('same-contribution', 7000, { unitCostMinor: 0 })
  ];
  const main = item('course', 150_000, { addOns: offers.map(({ id }) => ({ id, benefit,
    ...(['documented', 'same-contribution'].includes(id) && { source }) })) });
  await withCatalog([main, ...offers], async (settings) => {
    const catalog = await readCatalog(settings);
    const select = (card, sources) => suggestAddOn({ card, catalog, sources });
    const paid = receipt('succeeded', 'course', 'already-paid');
    const active = [{ name: source, excerpt: 'Материалы курса. ' + benefit }];
    assert.deepEqual(select(paid, active), {
      itemId: 'documented', forItemId: 'course', name: 'documented', unitMinor: 9000, currency: 'RUB', benefit, source
    });
    assert.equal(select(paid, []).itemId, 'basic');
    assert.equal(select(paid, [{ name: source, excerpt: 'Текст обновлён.' }]).itemId, 'basic');
    const fallback = select(receipt('succeeded', 'course', 'already-paid', 'basic'), []);
    assert.equal(fallback.itemId, 'unknown-first');
    assert.equal(fallback.source, 'Каталог');
    assert.equal(select(receipt('succeeded', 'course', 'already-paid', 'basic', 'unknown-first'), []).itemId, 'unknown-second');
    assert.equal(select(receipt('succeeded', 'course', 'already-paid', 'basic', 'unknown-first', 'unknown-second'), []), null);
  });
});

test('rejects invalid add-on references and variable costs in the catalog', async () => {
  for (const references of [['missing'], ['course'], ['extra', 'extra']]) {
    const main = item('course', 150_000, { addOns: references.map((id) => ({ id, benefit })) });
    await withCatalog([main, item('extra', 5000)], async (settings) => {
      await assert.rejects(readCatalog(settings), { code: 'catalog_unavailable' });
    });
  }
  await withCatalog([item('course', 5000, { unitCostMinor: -1 })], async (settings) => {
    await assert.rejects(readCatalog(settings), { code: 'catalog_unavailable' });
  });
});
