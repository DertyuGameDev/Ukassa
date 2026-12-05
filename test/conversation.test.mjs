import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { Knowledge } from '../server/knowledge.mjs';

test('conversation digest and reply require authorization and a readable active knowledge source', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-conversation-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    const shop = settings.orgs.get('kurs');
    const messages = [
      { role: 'buyer', text: 'Мне интересно вводное занятие по акварели.' },
      { role: 'buyer', text: 'А сколько оно длится?' }
    ];

    async function conversation(phase, { key = fixtureKeys.crm, org = shop.id, summaries = [], history = messages, includeEvidence } = {}) {
      const response = await fetch(origin + '/api/v1/conversation', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
        body: JSON.stringify({ org, chat: digest('conversation-active-chat'), phase, messages: history, summaries,
          complete: phase === 'reply', includeEvidence })
      });
      return { status: response.status, data: await response.json() };
    }
    function error(response) { return [response.status, response.data.code]; }

    assert.deepEqual(error(await conversation('reply', { key: null })), [401, 'access_key']);
    assert.deepEqual(error(await conversation('reply', { key: fixtureKeys.reader })), [403, 'scope']);
    assert.deepEqual(error(await conversation('reply', { org: 'ateliye' })), [403, 'organization_access']);

    knowledge.register(shop, shop.storeRef);
    for (const phase of ['digest', 'reply']) {
      assert.deepEqual(error(await conversation(phase)), [409, 'knowledge_missing']);
    }

    const id = randomUUID();
    const bytes = Buffer.from('Вводное занятие по керамике длится 60 минут. Вводное занятие по акварели длится 45 минут.');
    await knowledge.upload(shop, { id, name: 'Акварель.txt', mime: 'text/plain',
      size: bytes.length, offset: 0, data: bytes.toString('base64') });

    const digestResponse = await conversation('digest', { history: messages.slice(0, 1) });
    assert.equal(digestResponse.status, 200);
    assert.deepEqual(Object.keys(digestResponse.data), ['summary']);
    assert.equal(typeof digestResponse.data.summary, 'string');
    assert.ok(digestResponse.data.summary.trim());

    const reply = await conversation('reply', { history: messages.slice(1), summaries: [digestResponse.data.summary] });
    assert.equal(reply.status, 200);
    assert.deepEqual(Object.keys(reply.data).sort(), ['draft', 'orderRequested', 'recommendation', 'summary']);
    for (const key of ['draft', 'recommendation', 'summary']) {
      assert.equal(typeof reply.data[key], 'string');
      assert.ok(reply.data[key].trim());
    }
    assert.match(reply.data.summary, /акварел/u);
    assert.match(reply.data.summary, /сколько оно длится/u);
    assert.match(reply.data.draft, /45 минут/u);
    assert.match(reply.data.recommendation, /Акварель\.txt/u);
    assert.equal(reply.data.orderRequested, false);

    const cited = await conversation('reply', {
      history: messages.slice(1), summaries: [digestResponse.data.summary], includeEvidence: true
    });
    assert.equal(cited.status, 200);
    assert.deepEqual(cited.data.evidence, [{ source: 'Акварель.txt', quote: 'Вводное занятие по акварели длится 45 минут.' }]);

    const purchase = await conversation('reply', { history: [
      messages[0], { role: 'buyer', text: 'Берём «Стандарт» на двоих, пришлите ссылку.' }
    ] });
    assert.equal(purchase.status, 200);
    assert.equal(purchase.data.orderRequested, true);

    const unrelatedId = randomUUID();
    const unrelatedFact = 'Вводное занятие по керамике длится 60 минут.';
    const unrelatedBytes = Buffer.from(unrelatedFact);
    await knowledge.upload(shop, { id: unrelatedId, name: 'Керамика.txt', mime: 'text/plain',
      size: unrelatedBytes.length, offset: 0, data: unrelatedBytes.toString('base64') });
    knowledge.manage(shop, { sourceId: id, action: 'disable' });

    const unrelatedReply = await conversation('reply', {
      history: [{ role: 'buyer', text: 'Сколько минут длится вводное занятие по акварели?' }], includeEvidence: true
    });
    assert.equal(unrelatedReply.status, 200);
    assert.deepEqual(unrelatedReply.data.evidence, []);
    assert.doesNotMatch(unrelatedReply.data.draft, /керамике|60 минут/u);

    const unrelatedFollowup = await conversation('reply', {
      history: messages.slice(1), summaries: [digestResponse.data.summary], includeEvidence: true
    });
    assert.equal(unrelatedFollowup.status, 200);
    assert.deepEqual(unrelatedFollowup.data.evidence, []);
    assert.doesNotMatch(unrelatedFollowup.data.draft, /керамике|60 минут/u);

    const generalQuestion = await conversation('reply', {
      history: [{ role: 'buyer', text: 'Сколько минут длится вводное занятие?' }], includeEvidence: true
    });
    assert.equal(generalQuestion.status, 200);
    assert.deepEqual(generalQuestion.data.evidence, [{ source: 'Керамика.txt', quote: unrelatedFact }]);

    knowledge.manage(shop, { sourceId: unrelatedId, action: 'disable' });
    for (const phase of ['digest', 'reply']) {
      assert.deepEqual(error(await conversation(phase)), [409, 'knowledge_missing']);
    }
    assert.equal(app.store.get('SELECT count(*) AS total FROM fixture_payments').total, 0);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});
