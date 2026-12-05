import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { createDemoHandler } from '../server/demo-hosted.mjs';
import { createHostedHandler } from '../server/hosted.mjs';

const origin = 'https://watson-fixture.example';
const profile = { tone: 'warm', address: 'formal', length: 'short', rhythm: 'mixed',
  format: 'paragraphs', emoji: 'none', phrases: ['Подскажите'] };
const primaryFact = 'Вводное занятие по акварели длится 45 минут.';
const secondFact = 'Вводное занятие по керамике длится 60 минут.';
const privateSample = 'СИНТЕТИЧЕСКИЙ-ОРИГИНАЛ-771890';

test('portable style has no snapshot writes and a store profile survives only in its scoped revision', async () => {
  const prompts = [];
  let latest;
  let reads = 0;
  let writes = 0;
  let reader;
  let writer;
  let demo;
  const generation = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const reply = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  const state = {
    read: async () => { reads++; return latest; },
    write: async (data, etag) => {
      if (latest?.etag !== etag) return false;
      latest = { data, etag: randomUUID() };
      writes++;
      return true;
    }
  };
  const model = createServer(async (req, res) => {
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)));
    prompts.push(body);
    const { task, input } = body;
    let response;
    if (task === 'writingStyle') {
      const sample = input.samples.join('\n');
      if (sample.includes('задержка генерации')) {
        generation.started.resolve();
        await generation.release.promise;
        response = { ...profile, tone: 'direct' };
      } else if (sample.includes('некорректный профиль')) response = { ...profile, raw: sample };
      else response = profile;
    } else if (task === 'styleRewrite') {
      response = { text: input.text.replace('Привет', 'Здравствуйте') };
    } else if (task === 'outreach') {
      response = { draft: 'Здравствуйте! ' + input.sources[0] + ' Вам это актуально?',
        callOpening: 'Здравствуйте! Удобно сейчас говорить?', evidence: [{ sourceIndex: 0, quote: input.sources[0] }] };
    } else {
      if (input.messages.some(({ text }) => text.includes('Постойте'))) {
        reply.started.resolve();
        await reply.release.promise;
      }
      const quote = input.sources[0].excerpt;
      response = { draft: quote, summary: 'Вопрос о длительности.', recommendation: 'Сверьте условия.',
        orderRequested: false, callOpening: '', evidence: [{ sourceIndex: 0, quote }] };
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
  });
  const service = createServer(async (req, res) => {
    if (!await demo(req, res)) await (req.headers['x-fixture-writer'] ? writer : reader)(req, res);
  });

  function call(path, body, { key = fixtureKeys.lead, other = false } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: service.address().port, path, method: 'POST',
        headers: { host: new URL(origin).host, 'content-type': 'application/json',
          ...(key && { authorization: 'Bearer ' + key }), ...(other && { 'x-fixture-writer': '1' }) } }, async (res) => {
        try { resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(await Array.fromAsync(res))) }); }
        catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(JSON.stringify(path === '/api/v1/demo/login' ? body : { org: 'kurs', ...body }));
    });
  }
  async function ok(path, body, options) {
    const { status, data } = await call('/api/v1/' + path, body, options);
    assert.equal(status, 200, path + ' · ' + (data.code || ''));
    return data;
  }
  const style = (samples) => ({ action: 'generate', samples });
  const transcript = (org, text) => ({ org, chat: digest('style-test:' + org), phase: 'reply', includeEvidence: true,
    messages: [{ role: 'buyer', text }], summaries: [], complete: true });
  async function upload(org, name, text) {
    const bytes = Buffer.from(text);
    await ok('knowledge/file', { org, id: randomUUID(), name, mime: 'text/plain',
      size: bytes.length, offset: 0, data: bytes.toString('base64') }, { other: true });
  }
  const last = (task) => prompts.findLast((entry) => entry.task === task)?.input;

  let pendingGeneration;
  let pendingReply;
  try {
    await once(model.listen(0, '127.0.0.1'), 'listening');
    const settings = { ...await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture' }), publicOrigin: origin,
      conversationModel: { provider: 'codex', codexUrl: 'http://127.0.0.1:' + model.address().port, timeout: 5000, key: 'synthetic' } };
    reader = createHostedHandler(settings, state);
    writer = createHostedHandler(settings, state);
    demo = createDemoHandler(settings, { secret: 'signed-synthetic-style-session-0123456789', stateFor: () => state });
    await once(service.listen(0, '127.0.0.1'), 'listening');

    const example = { samples: 'Подскажите, когда удобно обсудить.' };
    assert.equal((await call('/api/v1/style/profile', example, { key: '' })).status, 401);
    assert.equal((await call('/api/v1/style/profile', example, { key: fixtureKeys.reader })).status, 403);
    assert.equal((await call('/api/v1/style/profile', { ...example, org: 'ateliye' }, { key: fixtureKeys.crm })).status, 403);
    const longText = 'Первый фрагмент. ' + 'Подскажите, когда удобно. '.repeat(1900) + 'Последний фрагмент.';
    assert.deepEqual(await ok('style/profile', { samples: longText }, { key: fixtureKeys.crm }), { writingStyle: profile });
    assert(last('writingStyle').samples.join('').length <= 24_000);
    assert.match(last('writingStyle').samples[0], /^Первый фрагмент/u);
    assert.match(last('writingStyle').samples.at(-1), /Последний фрагмент\.$/u);
    const rewritten = await call('/api/style/rewrite', { text: 'Привет! Цена составляет 760 ₽.', writingStyle: profile }, { key: fixtureKeys.crm });
    assert.deepEqual([rewritten.status, rewritten.data], [200, { text: 'Здравствуйте! Цена составляет 760 ₽.' }]);
    assert.equal((await call('/api/v1/style/rewrite', { text: 'Текст.', writingStyle: { ...profile, raw: 'лишнее поле' } })).status, 400);
    const { token } = await ok('demo/login', {}, { key: '' });
    const demoProfile = await ok('style/profile', { org: 'watson-demo', samples: ['Подскажите, когда вам удобно.'] }, { key: token });
    assert.equal(demoProfile.writingStyle.address, 'formal');
    assert.equal((await call('/api/v1/style/profile', example, { key: token })).status, 403);
    assert.equal(reads, 0);
    assert.equal(writes, 0);

    const stylePath = '/api/v1/knowledge/style';
    assert.equal((await call(stylePath, style(['Пример.']))).data.code, 'knowledge_missing');
    assert.equal((await call(stylePath, style(['Пример.']), { key: fixtureKeys.kurs })).data.code, 'admin_only');
    for (const org of ['kurs', 'ateliye']) {
      const initial = await ok('knowledge/register', { org, shopId: settings.orgs.get(org).storeRef }, { other: true });
      assert.equal(initial.writingStyle, null);
    }
    const emptyRevision = (await ok('knowledge')).revision;
    const generated = await ok('knowledge/style', style([privateSample, 'Подскажите, пожалуйста, когда удобно.']));
    assert.deepEqual(generated.writingStyle, profile);
    assert.notEqual(generated.revision, emptyRevision);
    assert.equal(generated.context, null);
    assert.equal((await call('/api/v1/conversation', transcript('kurs', 'Сколько длится занятие?'))).data.code, 'knowledge_missing');
    assert(!latest.data.includes(Buffer.from(privateSample)));

    await upload('kurs', 'Акварель.txt', primaryFact);
    await upload('ateliye', 'Керамика.txt', secondFact);
    const active = await ok('knowledge');
    assert.equal(active.context.revision, active.revision);
    assert(active.context.markdown.includes(primaryFact));
    assert(!active.context.markdown.includes(privateSample));
    assert.equal((await ok('knowledge', { org: 'ateliye' })).writingStyle, null);
    await ok('conversation', transcript('kurs', 'Сколько длится занятие по акварели?'));
    assert.deepEqual(last('conversationReply').writingStyle, profile);
    await ok('outreach', { chat: digest('style-outreach'), includeEvidence: true });
    assert.deepEqual(last('outreach').writingStyle, profile);
    await ok('conversation', transcript('ateliye', 'Сколько длится занятие по керамике?'));
    assert.equal(last('conversationReply').writingStyle, undefined);

    const rejected = await call(stylePath, style('некорректный профиль'));
    assert.equal(rejected.status, 503);
    assert.equal((await ok('knowledge')).revision, active.revision);
    pendingGeneration = call(stylePath, style('задержка генерации'));
    await Promise.race([generation.started.promise, pendingGeneration.then(() => assert.fail('Generation did not start'))]);
    pendingReply = call('/api/v1/conversation', transcript('kurs', 'Постойте, сколько длится занятие по акварели?'));
    await Promise.race([reply.started.promise, pendingReply.then(() => assert.fail('Reply did not start'))]);
    const reset = await ok('knowledge/style', { action: 'reset' }, { other: true });
    assert.equal(reset.writingStyle, null);
    assert.notEqual(reset.revision, active.revision);
    assert.equal(reset.context.revision, reset.revision);
    assert.equal(reset.context.markdown, active.context.markdown);
    generation.release.resolve();
    reply.release.resolve();
    const [oldGeneration, oldReply] = await Promise.all([pendingGeneration, pendingReply]);
    assert.deepEqual([oldGeneration.status, oldGeneration.data.code], [409, 'style_changed']);
    assert.deepEqual([oldReply.status, oldReply.data.code], [409, 'knowledge_changed']);
    assert.equal((await ok('knowledge')).revision, reset.revision);
  } finally {
    generation.release.resolve();
    reply.release.resolve();
    await Promise.allSettled([pendingGeneration, pendingReply]);
    if (service.listening) await new Promise((resolve) => service.close(resolve));
    if (model.listening) await new Promise((resolve) => model.close(resolve));
  }
});
