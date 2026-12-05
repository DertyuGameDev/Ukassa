import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OtmetkaApiError, OtmetkaClient, createChatId } from '../sdk/index.js';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';

test('SDK completes a fixture checkout and exposes structured HTTP errors', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'otmetka-sdk-'));
  let app;
  try {
    app = makeApplication(await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir }));
    const baseUrl = await app.start({ port: 0, worker: false });
    const publicClient = new OtmetkaClient({ baseUrl });
    const client = new OtmetkaClient({ baseUrl, apiKey: fixtureKeys.crm });
    assert.equal((await publicClient.health()).mode, 'fixture');
    const schema = await publicClient.openapi();
    assert.equal(schema.openapi, '3.1.1');
    assert(schema.paths['/api/v1/orders/{orderId}'].get);
    assert(schema.paths['/api/v1/style/profile'].post);
    await assert.rejects(publicClient.session(), (error) =>
      error instanceof OtmetkaApiError && error.status === 401 && error.code === 'access_key');
    assert.deepEqual((await client.session()).organizations[0].permissions, ['read', 'analyze', 'confirm']);

    const admin = new OtmetkaClient({ baseUrl, apiKey: fixtureKeys.lead });
    const org = 'kurs';
    const shopId = 'fixture-kurs';
    const samples = ['Привет! Ты выбрал время?', 'Если удобно, напиши. Я пришлю тебе расписание.'];
    const { writingStyle } = await client.createWritingStyle({ org, samples });
    assert.equal(writingStyle.address, 'informal');
    assert.deepEqual(await client.rewriteInStyle({ org, writingStyle, text: 'Здравствуйте! Заказ будет готов в 15:00.' }), {
      text: 'Привет! Заказ будет готов в 15:00.'
    });
    await assert.rejects(client.knowledge({ org }), (error) => error.status === 403 && error.code === 'admin_only');
    assert.equal((await admin.registerKnowledge({ org, shopId })).registered, true);
    const quote = 'Пробное занятие «Акварель» длится 47 минут.';
    const bytes = Buffer.from('# Занятия\n\n' + quote);
    assert.deepEqual(await admin.uploadKnowledgeChunk({ org, shopId, id: randomUUID(), name: 'Занятия.md',
      mime: 'text/markdown', size: bytes.length, offset: 0, data: bytes.toString('base64') }),
    { complete: true, received: bytes.length });
    assert.match((await admin.knowledge({ org })).context.markdown, /### Занятия[\s\S]*47 минут/u);
    const externalConversation = { org, chat: createChatId('max', 'sdk-regression'), complete: true, summaries: [],
      messages: [{ role: 'buyer', text: 'Сколько длится занятие «Акварель»?' }] };
    assert.match((await client.conversation({ ...externalConversation, phase: 'digest' })).summary, /Акварель/u);
    const reply = await client.conversation({ ...externalConversation, phase: 'reply', includeEvidence: true });
    assert.match(reply.draft, /47 минут/u);
    assert.deepEqual(reply.evidence, [{ source: 'Занятия.md', quote }]);

    const chat = await createChatId('crm', 'sdk-regression');
    assert.equal(chat, digest('crm:sdk-regression'));
    const context = { org: 'kurs', chat };
    const analysis = await client.analyze({ ...context, targetId: 'message-1',
      messages: [{ id: 'message-1', text: 'Берём «Стандарт» на двоих, пришлите ссылку.' }] },
    { idempotencyKey: 'sdk-analysis' });
    assert.equal(analysis.card.snapshot.amountMinor, 398000);

    const { id: orderId, version, approval } = analysis.card;
    const confirmation = { ...context, orderId, version, approval };
    const replayOptions = { idempotencyKey: 'sdk-confirmation' };
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    app.fixture.hooks.afterCreate = async () => {
      entered.resolve();
      await release.promise;
    };
    const firstConfirmation = client.confirm(confirmation, replayOptions);
    let pending;
    try {
      await Promise.race([entered.promise, firstConfirmation]);
      await assert.rejects(client.confirm(confirmation, replayOptions), (error) =>
        error instanceof OtmetkaApiError && error.status === 409 && error.code === 'idempotency_pending' &&
        error.retryAfterSeconds === 2);
    } finally {
      release.resolve();
      delete app.fixture.hooks.afterCreate;
      pending = await firstConfirmation;
    }
    assert.equal(pending.status, 'pending');
    const repeated = await client.confirm(confirmation, replayOptions);
    assert.equal(repeated.payment.id, pending.payment.id);
    assert.equal(repeated.payment.url, pending.payment.url);
    await assert.rejects(client.confirm({ ...confirmation, version: version + 1 }, replayOptions), (error) =>
      error instanceof OtmetkaApiError && error.status === 409 && error.code === 'idempotency_conflict');
    assert.equal(app.store.all('SELECT id FROM fixture_payments').length, 1);

    assert.equal(new URL(pending.payment.url).origin, baseUrl);
    const checkout = await fetch(pending.payment.url, { method: 'POST', body: new URLSearchParams({ result: 'succeeded' }) });
    assert(checkout.ok);
    const order = { ...context, orderId };
    const saved = await client.getOrder(order);
    assert.equal(saved.id, orderId);
    assert.equal(saved.status, 'pending');
    assert.equal(saved.payment.completion, null);
    await assert.rejects(client.getOrder({ ...order, chat: createChatId('crm', 'another-dialogue') }), (error) =>
      error instanceof OtmetkaApiError && error.status === 404 && error.code === 'order_missing');

    const paid = await client.check(order);
    assert.equal(paid.status, 'succeeded');
    assert(paid.payment.completion);
    const paidOrder = await client.getOrder(order);
    assert.equal(paidOrder.status, 'succeeded');
    assert.equal(paidOrder.payment.completion, paid.payment.completion);
    assert.equal((await client.context(order)).card.payment.completion, paid.payment.completion);
    const usage = await client.usage({ org: context.org });
    assert.deepEqual([usage.processingCount, usage.estimatedMinor, usage.verification], [1, 550, 'mcp-fixture']);
  } finally {
    await app?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});
