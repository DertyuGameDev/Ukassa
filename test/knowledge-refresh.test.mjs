import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { createHostedHandler } from '../server/hosted.mjs';

const origin = 'https://watson-fixture.example';
const context = { org: 'kurs', chat: digest('knowledge-refresh') };
const duration = 'Вводное занятие по акварели длится 45 минут.';
const cost = 'Вводное занятие по акварели стоит 760 ₽.';

test('settings refresh reuses hosted context by active revision and guards a stale model response and OCR', async () => {
  const prompts = [];
  const contexts = new Map();
  const chunks = new Map();
  let latest;
  let reader;
  let writer;
  let blockedReply;
  let blockedOcr;
  const state = { read: async () => latest,
    write: async (data, etag) => {
      if (latest?.etag !== etag) return false;
      latest = { data, etag: randomUUID() };
      return true;
    } };
  const chunkKey = (shop, id, offset) => JSON.stringify([shop, id, offset]);
  const image = (value) => Buffer.from([255, 216, 255, value]).toString('base64');
  const ocrOld = 'Старая подпись на изображении.';
  const ocrNew = 'Обновлённая подпись на изображении.';
  const model = createServer(async (req, res) => {
    const { task, input } = JSON.parse(Buffer.concat(await Array.fromAsync(req)));
    if (task === 'attachment') {
      if (input.images[0] === image(1) && blockedOcr) {
        blockedOcr.started.resolve();
        await blockedOcr.finish.promise;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        text: input.images[0] === image(1) ? ocrOld : ocrNew, summary: ''
      }));
      return;
    }
    prompts.push(input.contextMarkdown);
    if (blockedReply) {
      const current = blockedReply;
      blockedReply = null;
      current.started.resolve();
      await current.finish.promise;
    }
    const evidence = [duration, cost].flatMap((quote) => {
      const sourceIndex = input.sources.findIndex(({ excerpt }) => excerpt.includes(quote));
      return sourceIndex < 0 ? [] : [{ quote, sourceIndex }];
    });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      summary: 'Вопрос об акварели.', recommendation: 'Сверьте условия.', orderRequested: false, callOpening: '',
      draft: evidence.map(({ quote }) => quote).join(' '), evidence
    }));
  });
  const service = createServer((req, res) => void (req.headers['x-fixture-writer'] ? writer : reader)(req, res));

  function call(path, body, other = false) {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: service.address().port, path: '/api/v1/' + path, method: 'POST',
        headers: { host: new URL(origin).host, 'content-type': 'application/json', authorization: 'Bearer ' + fixtureKeys.lead,
          ...(other && { 'x-fixture-writer': '1' }) } }, async (res) => {
        try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(await Array.fromAsync(res))) }); }
        catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(JSON.stringify({ org: context.org, ...body }));
    });
  }
  async function ok(path, body, other) {
    const response = await call(path, body, other);
    assert.equal(response.status, 200, path + ' · ' + (response.data.code || ''));
    return response.data;
  }
  async function upload(name, content, replace) {
    const id = randomUUID();
    const bytes = Buffer.from(content);
    await ok('knowledge/file', { id, name, replace, mime: 'application/octet-stream',
      size: bytes.length, offset: 0, data: bytes.toString('base64') }, true);
    return id;
  }
  const refresh = () => ok('context', { ...context, refreshKnowledge: true });
  const conversation = () => call('conversation', { ...context, phase: 'reply', includeEvidence: true,
    messages: [{ role: 'buyer', text: 'Сколько длится вводное занятие по акварели и сколько оно стоит?' }],
    summaries: [], complete: true });

  let pendingReply;
  let pendingOcr;
  let releaseReply;
  try {
    await once(model.listen(0, '127.0.0.1'), 'listening');
    const settings = { ...await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture' }), publicOrigin: origin,
      conversationModel: { provider: 'codex', codexUrl: 'http://127.0.0.1:' + model.address().port, timeout: 5000, key: 'synthetic' },
      saveKnowledgeChunk: async (shop, id, offset, bytes) => chunks.set(chunkKey(shop, id, offset), bytes),
      loadKnowledgeChunk: async (shop, id, offset) => chunks.get(chunkKey(shop, id, offset)) };
    reader = createHostedHandler(settings, state, { knowledgeContexts: contexts });
    writer = createHostedHandler(settings, state);
    await once(service.listen(0, '127.0.0.1'), 'listening');
    await ok('knowledge/register', { shopId: settings.orgs.get(context.org).storeRef }, true);
    const first = await upload('Длительность.txt', duration);
    const before = (await ok('context', context)).knowledge.revision;
    assert.equal(contexts.size, 0);
    assert.equal((await refresh()).knowledge.revision, before);
    const warmed = [...contexts.values()][0];
    assert(warmed.markdown.includes(duration));
    const sameState = latest.etag;
    assert.equal((await refresh()).knowledge.revision, before);
    assert.equal(latest.etag, sameState);
    assert.equal([...contexts.values()][0], warmed);

    const second = await upload('Цена.txt', cost);
    const changed = (await refresh()).knowledge.revision;
    assert.notEqual(changed, before);
    const modelContext = [...contexts.values()].find(({ revision }) => revision === changed);
    assert(modelContext.markdown.includes(duration) && modelContext.markdown.includes(cost));
    const response = await conversation();
    assert.equal(response.status, 200);
    assert.match(response.data.draft, /45 минут[\s\S]*760 ₽/u);
    assert.equal(prompts.at(-1), modelContext.markdown);
    assert.equal([...contexts.values()].at(-1), modelContext);

    blockedReply = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
    const sameRevision = blockedReply;
    releaseReply = sameRevision.finish.resolve;
    pendingReply = conversation();
    await Promise.race([sameRevision.started.promise, pendingReply.then(() => assert.fail('Model call did not start'))]);
    const startTag = latest.etag;
    await ok('knowledge/settings', { autoDraft: true, autoPay: false }, true);
    assert.notEqual(latest.etag, startTag);
    releaseReply();
    assert.equal((await pendingReply).status, 200);
    assert.equal((await refresh()).knowledge.revision, changed);
    assert.equal([...contexts.values()].at(-1), modelContext);

    blockedReply = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
    const current = blockedReply;
    releaseReply = current.finish.resolve;
    pendingReply = conversation();
    await Promise.race([current.started.promise, pendingReply.then(() => assert.fail('Model call did not start'))]);
    await ok('knowledge/manage', { sourceId: second, action: 'disable' }, true);
    releaseReply();
    const stale = await pendingReply;
    assert.deepEqual([stale.status, stale.data.code], [409, 'knowledge_changed']);
    const replacement = 'Вводное занятие по акварели длится 30 минут.';
    await upload('Длительность новая.txt', replacement, first);
    const updated = (await refresh()).knowledge.revision;
    assert.notEqual(updated, changed);
    const active = [...contexts.values()].find(({ revision }) => revision === updated).markdown;
    assert(active.includes(replacement));
    assert(!active.includes(duration) && !active.includes(cost));

    const imageId = await upload('Фото.data', Buffer.from([1, 0, 3]));
    const imageVersion = (await refresh()).knowledge.revision;
    assert.equal(imageVersion, updated);
    blockedOcr = { started: Promise.withResolvers(), finish: Promise.withResolvers() };
    pendingOcr = call('knowledge/index', { id: imageId, attachment: { type: 'visual', images: [image(1)] } });
    await Promise.race([blockedOcr.started.promise, pendingOcr.then(() => assert.fail('OCR call did not start'))]);
    assert.equal((await refresh()).knowledge.revision, updated);
    await ok('knowledge/index', { id: imageId, attachment: { type: 'visual', images: [image(2)] } }, true);
    const afterOcr = (await refresh()).knowledge.revision;
    assert.notEqual(afterOcr, updated);
    blockedOcr.finish.resolve();
    assert.equal((await pendingOcr).status, 200);
    assert.equal((await refresh()).knowledge.revision, afterOcr);
    const withOcr = [...contexts.values()].find(({ revision }) => revision === afterOcr).markdown;
    assert(withOcr.includes(ocrNew) && !withOcr.includes(ocrOld));
  } finally {
    releaseReply?.();
    blockedOcr?.finish.resolve();
    await Promise.allSettled([pendingReply, pendingOcr]);
    if (service.listening) await new Promise((resolve) => service.close(resolve));
    if (model.listening) await new Promise((resolve) => model.close(resolve));
  }
});
