import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { digest, fixtureKeys, readSettings, root } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { McpPayments } from '../server/mcp.mjs';

let temp, settings, app, origin;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'otmetka-tests-'));
  await cp(join(root, 'config'), join(temp, 'config'), { recursive: true, filter: (path) => !path.endsWith('local.json') });
  settings = await readSettings({ MODEL_PROVIDER: 'fixture', DATA_DIR: join(temp, 'db'), CONFIG_DIR: join(temp, 'config'),
    POLL_INTERVAL_MS: '1000', MCP_TIMEOUT_MS: '1400' });
  app = makeApplication(settings);
  origin = await app.start({ port: 0, worker: false });
});
after(async () => {
  await app?.stop();
  if (temp) await rm(temp, { recursive: true, force: true });
});

const context = (label, org = 'kurs') => ({ chat: digest(label), org });
const text = 'Берём «Стандарт» на двоих, пришлите ссылку.';
async function request(path, body, key = fixtureKeys.lead) {
  const res = await fetch(origin + '/api/' + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() };
}

function analyze(scope, message = text, id = 'm1') {
  return request('analyze', { ...scope, messages: [{ id, text: message }], targetId: id });
}
function confirm(scope, { id, version, approval }, extra = {}, key) {
  return request('confirm', { ...scope, orderId: id, version, approval, ...extra }, key);
}
const read = (scope, orderId) => request('context', { ...scope, orderId });

test('MCP tool discovery and isolation of staff, dialogue, and administrator role', async () => {
  const a = context('scope-a');
  const b = { ...a, org: 'ateliye' };
  const proposal = (await analyze(a)).data.card;
  const setup = await request('setup', { org: a.org });
  assert.equal(setup.status, 200);
  assert.deepEqual(setup.data.tools.create_payment.required, ['amount']);
  assert.deepEqual(setup.data.tools.get_payment.required, ['id']);
  assert.equal((await request('setup', { org: a.org }, fixtureKeys.kurs)).status, 403);
  assert.equal((await request('context', b, fixtureKeys.kurs)).status, 403);
  assert.equal((await read(b, proposal.id)).status, 404);
  assert.equal((await read(context('different-chat'), proposal.id)).status, 404);
  assert.equal((await request('context', a, 'invalid')).status, 401);
  assert.equal((await confirm(a, proposal, {}, fixtureKeys.kurs)).status, 409);
  assert.equal((await confirm(a, proposal, { amountMinor: 5 })).status, 400);
});

test('same checkout across parallel confirmations and resale request, then saved completion', async () => {
  const scope = context('end-to-end');
  const offer = (await analyze(scope)).data;
  assert.equal(offer.action, 'approve');
  assert.equal(offer.card.snapshot.amountMinor, 398000);
  const responses = await Promise.all(Array.from({ length: 5 }, () => confirm(scope, offer.card)));
  assert(responses.every((response) => response.status === 200));
  const pending = (await read(scope, offer.card.id)).data.card;
  assert.equal(pending.status, 'pending');
  assert(pending.payment.url);
  assert.equal(app.store.all('SELECT id FROM fixture_payments').length, 1);
  const repeated = (await analyze(scope, 'Скиньте ссылку ещё раз', 'm2')).data;
  assert.equal(repeated.action, 'reuse_link');
  assert.equal(repeated.card.payment.id, pending.payment.id);
  assert.equal(repeated.card.payment.url, pending.payment.url);
  const claimed = (await analyze(scope, 'Я уже оплатила', 'm3')).data;
  assert.equal(claimed.card.status, 'pending');
  assert.equal(claimed.card.payment.completion, null);

  const checkout = await fetch(pending.payment.url, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'result=succeeded' });
  assert.match(await checkout.text(), /Оплачено на стенде/);
  await delay(1230);
  const first = (await request('check', { ...scope, orderId: offer.card.id })).data;
  const second = (await request('check', { ...scope, orderId: offer.card.id })).data;
  assert.equal(first.status, 'succeeded');
  assert(first.payment.completion);
  assert.equal(first.payment.completion, second.payment.completion);
  assert.equal(first.journal.filter((entry) => entry.tool === 'deal_completed').length, 1);
  assert(first.journal.some((entry) => entry.tool === 'get_payment' && entry.result === 'succeeded'));
});

test('purchase facts, price conflict, old offer, and catalog version', async () => {
  const scope = context('version');
  const offer = (await analyze(scope, 'Берём «Стандарт» на двоих. Вы обещали 1 800 ₽ за место. Пришлите ссылку.')).data;
  assert.equal(offer.action, 'price_conflict');
  assert.equal(offer.card.snapshot.conflicts[0].amountMinor, 180000);
  assert.equal((await confirm(scope, offer.card)).data.code, 'conflict_unresolved');
  const filename = join(settings.dataDir, '../config/catalog-kurs.json');
  const original = await readFile(filename, 'utf8');
  const catalog = JSON.parse(original);
  catalog.version += '-changed';
  catalog.items[0].unitMinor = 210000;
  try {
    await writeFile(filename, JSON.stringify(catalog));
    assert.equal((await confirm(scope, offer.card, { accepted: true })).data.code, 'stale_order');
    const changed = (await analyze(scope, 'Берём «Стандарт» на двоих. Вы обещали 1 800 ₽ за место. Пришлите ссылку.')).data.card;
    assert.equal(changed.id, offer.card.id);
    assert.equal(changed.version, offer.card.version + 1);
    assert.equal(changed.snapshot.amountMinor, 420000);
    assert.equal((await confirm(scope, changed, { accepted: true })).data.status, 'pending');
  } finally { await writeFile(filename, original); }
});

test('interrupted create is linked via exact reconciliation with no duplicate payment', async () => {
  const scope = context('timeout');
  const before = app.store.all('SELECT id FROM fixture_payments').length;
  const proposal = (await analyze(scope)).data.card;
  app.fixture.hooks.afterCreate = async () => { await delay(settings.mcpTimeout + 150); };
  let unsettled;
  try { unsettled = (await confirm(scope, proposal)).data; }
  finally { delete app.fixture.hooks.afterCreate; }
  assert.equal(unsettled.status, 'unknown');
  assert.equal(unsettled.payment.reason, 'mcp_timeout');
  assert.equal((await confirm(scope, proposal)).data.status, 'unknown');
  const recovered = (await request('check', { ...scope, orderId: proposal.id })).data;
  assert.equal(recovered.status, 'pending');
  assert.equal(app.store.all('SELECT id FROM fixture_payments').length, before + 1);
  assert(recovered.journal.some((entry) => entry.tool === 'get_payments_list' && entry.result === 'pending'));
});

test('reconciliation accepts the payment list tool advertised by the test shop', async () => {
  const mcp = new McpPayments({ mode: 'live', mcpTimeout: 1000 });
  const attempt = {
    started: Date.now(), description: 'Отметка № 1551431', amount_minor: 398000, currency: 'RUB', store_ref: '1551431'
  };
  const payment = {
    id: 'test-payment-01', description: attempt.description,
    amount: { value: '3980.00', currency: 'RUB' }, status: 'succeeded'
  };
  const calls = [];
  mcp.withClient = async (_org, use) => use({
    schemas: new Map([['get_payments', {}], ['get_payment', {}]]),
    async call(name, args) {
      calls.push(name);
      if (name === 'get_payments') {
        assert(args.created_at_gte);
        assert(args.created_at_lte);
        return { items: [payment] };
      }
      assert.deepEqual(args, { id: payment.id });
      return payment;
    }
  });

  assert.deepEqual(await mcp.reconcile({}, attempt), {
    payment: { id: payment.id, status: 'succeeded', url: null }
  });
  assert.deepEqual(calls, ['get_payments', 'get_payment']);
});

test('a checkout from another business uses a distinct catalog and store', async () => {
  const scope = context('end-to-end', 'ateliye');
  const pre = (await analyze(scope)).data.card;
  assert.equal(pre.snapshot.amountMinor, 330000);
  const opened = (await confirm(scope, pre)).data;
  assert.match(opened.payment.url, /fixture-ateliye/);
  const incorrect = opened.payment.url.replace('fixture-ateliye', 'fixture-kurs');
  assert.equal((await fetch(incorrect)).status, 404);
  assert.equal((await request('check', { ...scope, orderId: pre.id }, fixtureKeys.kurs)).status, 403);
  await fetch(opened.payment.url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'result=canceled' });
  await delay(1230);
  const canceled = (await request('check', { ...scope, orderId: pre.id })).data;
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.payment.completion, null);
  const renewal = (await analyze(scope)).data.card;
  assert.equal(renewal.version, pre.version + 1);
  assert.ok(renewal.approval);
  const fresh = (await confirm(scope, renewal)).data;
  assert.notEqual(fresh.payment.id, opened.payment.id);
});

test('ambiguous orders, missing quantities, and unexpected amounts require intervention', async () => {
  const scope = context('ambiguous');
  assert.equal((await analyze(scope, 'Берём «Стандарт», пришлите ссылку.')).data.action, 'clarify');
  assert.equal((await analyze(scope, 'Что входит в тариф «Плюс»?')).data.action, 'quote');
  assert.equal((await analyze(scope, 'Верните деньги за курс.')).data.intent, 'handoff');
  const first = (await analyze(scope)).data.card;
  const second = (await request('analyze', { ...scope, separate: true,
    messages: [{ id: 'm2', text: 'Оформите два места на тариф «Плюс».' }], targetId: 'm2' })).data.card;
  assert.notEqual(first.id, second.id);
  assert.equal((await analyze(scope, 'Я уже оплатила', 'm3')).data.action, 'choose_order');
  const active = (await confirm(scope, first)).data;
  await delay(1230);
  app.fixture.hooks.beforeRead = (row) => ({ ...app.fixture.result(row), amount: { value: '10.00', currency: 'RUB' } });
  try {
    const changed = (await request('check', { ...scope, orderId: active.id })).data;
    assert.equal(changed.status, 'review');
    assert.equal(changed.payment.reason, 'payment_mismatch');
    assert.equal(changed.payment.completion, null);
  } finally { delete app.fixture.hooks.beforeRead; }
});

test('a completed deal and its event survive an application restart on the same database', async () => {
  const scope = context('persist-after-restart');
  const offer = (await analyze(scope)).data.card;
  const opened = (await confirm(scope, offer)).data;
  await fetch(opened.payment.url, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'result=succeeded' });
  const original = (await request('check', { ...scope, orderId: offer.id })).data;
  assert.equal(original.status, 'succeeded');
  assert(original.payment.completion);

  await app.stop();
  app = makeApplication(settings);
  origin = await app.start({ port: 0, worker: false });
  const reread = (await read(scope, offer.id)).data.card;
  assert.equal(reread.status, 'succeeded');
  assert.equal(reread.payment.id, original.payment.id);
  assert.equal(reread.payment.completion, original.payment.completion);
  assert.equal(reread.journal.filter((entry) => entry.tool === 'deal_completed').length, 1);
});
