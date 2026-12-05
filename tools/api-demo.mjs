import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { digest, root, tokenPattern } from '../server/config.mjs';

const origin = new URL(process.env.BASE_URL || 'http://127.0.0.1:49173');
if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
    (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
  throw new Error('BASE_URL must be an HTTPS origin or the local test service.');
}
const key = process.env.API_TOKEN || '';
if (!tokenPattern.test(key)) throw new Error('Set API_TOKEN to the integration key.');
const options = process.argv.slice(2);
const verifyOrder = options.includes('--verify-order');
if (verifyOrder) {
  assert(!options.includes('--confirm'), '--verify-order demonstrates draft checks without confirming a payment.');
  assert(!process.env.DEMO_CONVERSATION, '--verify-order requires a new synthetic conversation.');
}
const payloadFile = options.find((arg) => !arg.startsWith('-')) || resolve(root, 'config/api-dialogue.json');
const example = JSON.parse(await readFile(payloadFile, 'utf8'));
const org = process.env.DEMO_ORG || example.org;
const runId = randomUUID();
const context = { org, chat: digest(example.channel + ':' + (process.env.DEMO_CONVERSATION || runId)) };
const publish = (name, value) => console.log(JSON.stringify({ operation: name, ...value }));
const evidenceOnly = options.includes('--redact-links');

async function api(path, body, replayKey) {
  const response = await fetch(new URL('/api/v1/' + path, origin), {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: 'Bearer ' + key,
      ...(body && { 'content-type': 'application/json' }),
      ...(replayKey && { 'Idempotency-Key': replayKey })
    },
    redirect: 'error',
    signal: AbortSignal.timeout(105_000),
    ...(body && { body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(path.split('?')[0] + ' returned ' + response.status + ' (' + result.code + ')'), {
      status: response.status, code: result.code
    });
  }
  if (verifyOrder) assert.equal(response.status, 200);
  return result;
}

const session = await api('session');
const business = session.organizations.find((item) => item.id === org);
assert(business, 'The key must have access to the selected business.');
publish('session', { mode: session.mode, model: session.model, business });

const input = { ...context, messages: example.messages, targetId: example.targetId };
const analyzeStarted = performance.now();
const offer = await api('analyze', input, 'analyze-' + runId);
const analyzeMs = Math.round(performance.now() - analyzeStarted);
assert(offer.card?.approval, offer.reason);
if (org === example.org && example.amountMinor !== undefined) assert.equal(offer.card.snapshot.amountMinor, example.amountMinor);
const replay = await api('analyze', input, 'analyze-' + runId);
assert.equal(replay.card.id, offer.card.id);
assert.equal(replay.card.approval, offer.card.approval);
publish('analyze', {
  ...(verifyOrder && { http: 200, model: session.model, milliseconds: analyzeMs, mode: session.mode }),
  order: offer.card.number, version: offer.card.version, amountMinor: offer.card.snapshot.amountMinor,
  currency: offer.card.snapshot.currency, sources: offer.card.snapshot.items.map((item) => item.source), reason: offer.reason
});

if (verifyOrder) {
  const path = 'orders/' + encodeURIComponent(offer.card.id);
  const forChat = (chat) => path + '?' + new URLSearchParams({ org, chat });
  const saved = await api(forChat(context.chat));
  assert.equal(saved.id, offer.card.id);
  assert.equal(saved.version, offer.card.version);
  assert.equal(saved.snapshot.amountMinor, offer.card.snapshot.amountMinor);
  assert.equal(saved.status, 'draft');
  assert.equal(saved.payment, null);
  publish('getOrder', { http: 200, order: saved.number, status: saved.status, amountMinor: saved.snapshot.amountMinor });

  const otherChat = digest(example.channel + ':' + runId + ':neighbor');
  await assert.rejects(api(forChat(otherChat)), { status: 404, code: 'order_missing' });
  publish('getOrderDifferentChat', { http: 404, code: 'order_missing' });
}

if (options.includes('--confirm')) {
  const accept = { ...context, orderId: offer.card.id, version: offer.card.version, approval: offer.card.approval,
    ...(options.includes('--accept-price') && { accepted: true }) };
  const confirmation = await api('confirm', accept, 'confirm-' + runId);
  assert(confirmation.payment?.id, confirmation.next);
  const retry = await api('confirm', accept, 'confirm-' + runId);
  assert.equal(confirmation.payment.id, retry.payment?.id);
  assert.equal(confirmation.payment.url, retry.payment.url);
  publish('confirm', { order: confirmation.number, status: confirmation.status, idempotent: true,
    payment: confirmation.payment.id, ...(confirmation.payment.url && {
      checkout: evidenceOnly ? new URL(confirmation.payment.url).origin : confirmation.payment.url
    }) });

  const settleLocal = options.includes('--settle-fixture');
  const settleHosted = options.includes('--settle-hosted-fixture');
  if (settleLocal || settleHosted) {
    const checkout = new URL(confirmation.payment.url);
    assert.equal(session.mode, 'fixture');
    assert(checkout.pathname.startsWith('/demo/pay/'));
    if (settleHosted) assert(session.checkout === 'hosted' && origin.protocol === 'https:' && checkout.origin === origin.origin);
    else assert(checkout.protocol === 'http:' && checkout.hostname === '127.0.0.1');
    const res = await fetch(checkout, { method: 'POST', body: new URLSearchParams({ result: 'succeeded' }), signal: AbortSignal.timeout(6000) });
    assert(res.ok && (await res.text()).includes('Оплачено на стенде'));
  }
  let card;
  for (let index = 0; index < (options.includes('--wait') ? 30 : 1); index += 1) {
    card = await api('check', { ...context, orderId: offer.card.id });
    if (['succeeded', 'canceled', 'review'].includes(card.status)) break;
    if (options.includes('--wait')) await pause(5000);
  }
  if (settleLocal || settleHosted) assert.equal(card.status, 'succeeded');
  publish('check', { order: card.number, status: card.status, lastChecked: card.payment?.checked,
    completion: card.payment?.completion, tools: card.journal.map(({ tool, result }) => ({ tool, result })) });
  const usage = await api('usage?org=' + encodeURIComponent(org));
  publish('usage', usage);
}
