import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { createHostedHandler } from '../server/hosted.mjs';

const origin = 'https://otmetka.example';

test('Hosted service persists isolated MCP transactions across handlers and retries simultaneous writes', async () => {
  let latest;
  let revision = 0;
  let conflicts = 0;
  const state = {
    read: async () => latest,
    async write(data, etag) {
      await pause(15);
      if (latest?.etag !== etag) { conflicts += 1; return false; }
      latest = { data, etag: String(++revision) };
      return true;
    }
  };
  const localSettings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture' });
  const settings = { ...localSettings, publicOrigin: origin };
  let handler = createHostedHandler(settings, state);
  const server = createServer((req, res) => void handler(req, res));
  await promisify(server.listen.bind(server))(0, '127.0.0.1');
  const address = 'http://127.0.0.1:' + server.address().port;

  function call(path, body, { key = fixtureKeys.crm, replay } = {}) {
    const form = body instanceof URLSearchParams;
    const data = body && (form ? body.toString() : JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const req = request(address + path, { method: body ? 'POST' : 'GET', headers: {
        host: new URL(origin).host, ...(key && { authorization: 'Bearer ' + key }),
        ...(data && { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }),
        ...(replay && { 'idempotency-key': replay })
      } }, async (res) => {
        try {
          const parts = [];
          for await (const part of res) parts.push(part);
          const response = Buffer.concat(parts).toString();
          resolve({ status: res.statusCode, data: res.headers['content-type']?.startsWith('application/json') ? JSON.parse(response) : response });
        } catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(data);
    });
  }

  try {
    assert.equal((await call('/api/index?__otmetka_path=/healthz', undefined, { key: '' })).status, 200);
    assert.equal((await call('/api/v1/session')).data.checkout, 'hosted');
    assert.equal((await call('/fixture/mcp/fixture-kurs', {})).status, 404);
    const context = { org: 'kurs', chat: digest('hosted-case') };
    const analysis = { ...context, targetId: 'm1', messages: [{ id: 'm1', text: 'Берём Стандарт на двоих, пришлите ссылку.' }] };
    const offers = await Promise.all([call('/api/v1/analyze', analysis, { replay: 'analyze1' }),
      call('/api/v1/analyze', analysis, { replay: 'analyze1' })]);
    assert(offers.every(({ status }) => status === 200));
    const [{ data: { card } }] = offers;
    assert.equal(card.id, offers[1].data.card.id);
    assert.equal(card.snapshot.amountMinor, 398000);

    const confirm = { ...context, orderId: card.id, approval: card.approval, version: card.version };
    const payments = await Promise.all([call('/api/v1/confirm', confirm, { replay: 'confirm1' }),
      call('/api/v1/confirm', confirm, { replay: 'confirm1' })]);
    assert(payments.every(({ status }) => status === 200));
    const [{ data: { payment } }] = payments;
    assert.equal(payment.id, payments[1].data.payment.id);
    const checkout = new URL(payment.url);
    assert.equal(checkout.origin, origin);

    const neighbor = { org: context.org, chat: digest('hosted-neighbor') };
    const neighborOffer = await call('/api/v1/analyze', { ...analysis, ...neighbor }, { replay: 'analyze2' });
    assert.equal(neighborOffer.status, 200);
    const neighborCard = neighborOffer.data.card;
    assert.notEqual(neighborCard.id, card.id);
    assert.equal((await call('/api/v1/confirm', { ...confirm, ...neighbor })).status, 404);
    const neighborConfirmation = await call('/api/v1/confirm', {
      ...neighbor, orderId: neighborCard.id, approval: neighborCard.approval, version: neighborCard.version
    }, { replay: 'confirm2' });
    assert.equal(neighborConfirmation.status, 200);
    assert.notEqual(neighborConfirmation.data.payment.id, payment.id);

    assert.equal((await call(checkout.pathname, new URLSearchParams({ result: 'succeeded' }), { key: '' })).status, 303);
    handler = createHostedHandler(settings, state);
    const checked = (await call('/api/v1/check', { ...context, orderId: card.id })).data;
    assert.equal(checked.status, 'succeeded');
    assert.equal(checked.payment.id, payment.id);
    assert(checked.payment.completion);
    const neighborStatus = await call('/api/v1/check', { ...neighbor, orderId: neighborCard.id });
    assert.equal(neighborStatus.data.status, 'pending');
    assert.equal(neighborStatus.data.payment.id, neighborConfirmation.data.payment.id);
    const resend = await call('/api/v1/analyze', {
      ...neighbor, targetId: 'm2', messages: [{ id: 'm2', text: 'Скиньте ссылку ещё раз.' }]
    });
    assert.equal(resend.data.action, 'reuse_link');
    assert.equal(resend.data.card.payment.url, neighborConfirmation.data.payment.url);
    assert.equal((await call('/api/v1/usage?org=kurs&__otmetka_path=/api/v1/usage')).data.estimatedMinor, 550);
    assert.equal((await call('/api/index?__otmetka_path=/api/usage&org=kurs')).data.estimatedMinor, 550);
    assert.equal((await call('/api/index?__otmetka_path=/api/usage&org=kurs&unknown=1')).status, 400);
    assert(conflicts >= 1);
  } finally { await promisify(server.close.bind(server))(); }
});
