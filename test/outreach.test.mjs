import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';

test('outreach requires readable active sources in the authenticated shop', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-outreach-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    const shop = settings.orgs.get('kurs');
    const otherShop = settings.orgs.get('ateliye');
    knowledge.register(shop, shop.storeRef);
    knowledge.register(otherShop, otherShop.storeRef);

    async function outreach(org, key = fixtureKeys.kurs, includeEvidence) {
      const response = await fetch(origin + '/api/v1/outreach', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ org, chat: digest('outreach-empty-chat'), includeEvidence })
      });
      return { status: response.status, data: await response.json() };
    }

    async function upload(org, name, content, replace) {
      const id = randomUUID();
      const bytes = Buffer.from(content);
      const mime = name.endsWith('.txt') ? 'text/plain' : 'application/octet-stream';
      await knowledge.upload(org, { id, name, mime, size: bytes.length, offset: 0, data: bytes.toString('base64'), replace });
      return id;
    }

    const empty = await outreach(shop.id);
    assert.deepEqual([empty.status, empty.data.code], [409, 'knowledge_missing']);

    await upload(otherShop, 'Программа ателье.txt', 'Ателье проводит мастер-классы по шитью для начинающих.');
    const crossShop = await outreach(otherShop.id);
    assert.deepEqual([crossShop.status, crossShop.data.code], [403, 'organization_access']);
    const ownStillEmpty = await outreach(shop.id);
    assert.deepEqual([ownStillEmpty.status, ownStillEmpty.data.code], [409, 'knowledge_missing']);

    const old = await upload(shop, 'Старая программа.txt', 'Вводное занятие по акварели длится 30 минут.');
    const currentName = 'Программа вводного занятия.txt';
    await upload(shop, currentName, 'Школа проводит занятия по акварели для начинающих. Вводное занятие длится 45 минут.', old);
    const disabled = await upload(shop, 'Отключённый курс.txt', 'Школа проводит занятия по рисованию тушью.');
    knowledge.manage(shop, { sourceId: disabled, action: 'disable' });
    await upload(shop, 'Архив.bin', [0, 1, 2, 3]);

    const readOnly = await outreach(shop.id, fixtureKeys.reader);
    assert.deepEqual([readOnly.status, readOnly.data.code], [403, 'scope']);
    const allowed = await outreach(shop.id, fixtureKeys.crm);
    assert.equal(allowed.status, 200);
    assert.deepEqual(Object.keys(allowed.data).sort(), ['callOpening', 'draft', 'sources']);
    assert.equal(typeof allowed.data.draft, 'string');
    assert.equal(typeof allowed.data.callOpening, 'string');
    assert.match(allowed.data.draft, /акварели для начинающих/u);
    assert.ok(allowed.data.callOpening.trim());
    assert.deepEqual(allowed.data.sources, [currentName]);
    const cited = await outreach(shop.id, fixtureKeys.crm, true);
    assert.deepEqual(cited.data.evidence, [{ source: currentName, quote: 'Школа проводит занятия по акварели для начинающих.' }]);

    knowledge.manage(shop, { sourceId: old, action: 'disable' });
    const noActive = await outreach(shop.id);
    assert.deepEqual([noActive.status, noActive.data.code], [409, 'knowledge_missing']);
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});
