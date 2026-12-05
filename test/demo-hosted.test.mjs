import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { digest, readSettings } from '../server/config.mjs';
import { createDemoHandler } from '../server/demo-hosted.mjs';

test('Demo login creates isolated fixture sessions and completes a simulated checkout', async () => {
  const safariOrigin = 'safari-web-extension://ab111111-2222-4333-8444-555555555555';
  const reloadedSafari = 'safari-web-extension://CB222222-3333-4444-8555-666666666666';
  const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture',
    APP_ALLOWED_ORIGINS: safariOrigin.replace('ab', 'AB') });
  const states = new Map();
  let stateReads = 0;
  let stateWrites = 0;
  let demo;
  const server = createServer((req, res) => {
    demo(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    }).catch(() => res.writeHead(500).end());
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  demo = createDemoHandler({ ...settings, publicOrigin: origin }, {
    secret: 'fixture-demo-signature-test-secret-2026',
    stateFor(id) {
      return {
        async read() {
          stateReads++;
          return states.get(id);
        },
        async write(data, etag) {
          stateWrites++;
          if (states.get(id)?.etag !== etag) return false;
          states.set(id, { data, etag: String(Number(etag || 0) + 1) });
          return true;
        }
      };
    }
  });
  const call = (path, body, token, browserOrigin) => fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(browserOrigin && { origin: browserOrigin }),
      ...(token && { authorization: 'Bearer ' + token }),
      ...(body && { 'content-type': body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json' })
    },
    ...(body && { body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
    redirect: 'manual'
  });
  async function json(path, body, token) {
    const response = await call(path, body, token);
    assert.equal(response.status, 200, path);
    return response.json();
  }

  try {
    assert.deepEqual(await json('/api/demo/config'), { enabled: true });
    const vercelRoute = (path) => '/api/index?' + new URLSearchParams({ __otmetka_path: path });
    assert.deepEqual(await json(vercelRoute('/api/v1/demo/config')), { enabled: true });
    const safariLogin = await call('/api/demo/login', {}, undefined, safariOrigin);
    assert.equal(safariLogin.status, 200);
    assert.equal(safariLogin.headers.get('access-control-allow-origin'), safariOrigin);
    const first = await safariLogin.json();
    const reloadedLogin = await call(vercelRoute('/api/v1/demo/login'), {}, undefined, reloadedSafari);
    assert.equal(reloadedLogin.status, 200);
    assert.equal(reloadedLogin.headers.get('access-control-allow-origin'), reloadedSafari);
    const second = await reloadedLogin.json();
    assert.notEqual(first.token, second.token);
    const preflight = await fetch(origin + vercelRoute('/api/v1/session'), { method: 'OPTIONS', headers: {
      origin: reloadedSafari, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization'
    } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), reloadedSafari);
    const reloadedSession = await call('/api/v1/session', undefined, second.token, reloadedSafari);
    assert.equal(reloadedSession.status, 200);
    assert.equal(reloadedSession.headers.get('access-control-allow-origin'), reloadedSafari);
    assert.equal((await reloadedSession.json()).profile.provider, 'demo');
    const unrecognizedOrigin = await call('/api/demo/login', {}, undefined, 'https://other.example');
    assert.equal(unrecognizedOrigin.status, 403);
    const regularKey = await call('/api/v1/session', undefined, 'staff-token', reloadedSafari);
    assert.equal(regularKey.status, 404); // Only the regular hosted handler can process this request.
    const session = await json('/api/v1/session', undefined, first.token);
    assert.equal(session.mode, 'fixture');
    const { id: org, shopId } = session.organizations[0];
    const context = { org, chat: digest('demo-telegram-chat') };

    await json('/api/v1/knowledge/register', { org, shopId }, first.token);
    const source = Buffer.from('Учебное занятие по акварели длится 47 минут.');
    const sourceId = randomUUID();
    await json('/api/v1/knowledge/file', { org, shopId, id: sourceId, name: 'Акварель.txt',
      mime: 'text/plain', size: source.length, offset: 0, data: source.toString('base64') }, first.token);
    const text = 'Уточните продолжительность занятия.';
    const attachment = { ...context, attachment: { type: 'text', text } };
    const gated = { ...attachment, knowledgeRequired: true };
    const beforeAttachment = { reads: stateReads, writes: stateWrites };
    for (const path of ['/api/attachment', vercelRoute('/api/v1/attachment')]) {
      assert.equal((await json(path, gated, first.token)).text, text);
    }
    assert.equal(stateReads, beforeAttachment.reads + 2);
    assert.equal(stateWrites, beforeAttachment.writes);
    const otherAttachment = await call('/api/v1/attachment', gated, second.token);
    assert.equal(otherAttachment.status, 409);
    assert.equal((await otherAttachment.json()).code, 'knowledge_missing');

    await json('/api/v1/knowledge/manage', { org, sourceId, action: 'disable' }, first.token);
    const disabledAttachment = await call('/api/v1/attachment', gated, first.token);
    assert.equal(disabledAttachment.status, 409);
    assert.equal((await disabledAttachment.json()).code, 'knowledge_missing');
    const readsWithoutKnowledge = stateReads;
    assert.equal((await json('/api/v1/attachment', attachment, first.token)).text, text);
    assert.equal((await json('/api/v1/attachment', { ...attachment, knowledgeRequired: false }, first.token)).text, text);
    assert.equal(stateReads, readsWithoutKnowledge);

    const { card } = await json('/api/v1/analyze', { ...context, targetId: 'message-1',
      messages: [{ id: 'message-1', text: session.testExample }] }, first.token);
    assert.equal(card.snapshot.amountMinor, 1990);
    assert.equal(card.addOn, undefined);
    const confirm = { ...context, orderId: card.id, version: card.version, approval: card.approval };
    const orderPath = '/api/v1/orders/' + card.id + '?' + new URLSearchParams(context);
    const otherOrder = await call(orderPath, undefined, second.token);
    assert.equal(otherOrder.status, 404);
    await otherOrder.text();
    const pending = await json('/api/v1/confirm', confirm, first.token);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.addOn, undefined);

    const checkout = new URL(pending.payment.url);
    assert.equal(checkout.origin, origin);
    assert.match(checkout.pathname, /^\/demo\/pay\/fixture-/);
    const paid = await call(checkout.pathname, new URLSearchParams({ result: 'succeeded' }));
    assert.equal(paid.status, 303);
    await paid.text();
    const completed = await json('/api/v1/check', { ...context, orderId: card.id }, first.token);
    assert.equal(completed.status, 'succeeded');
    assert.equal(completed.payment.id, pending.payment.id);
    assert(completed.payment.completion);
    assert.deepEqual(completed.snapshot, pending.snapshot);
    assert.equal(completed.addOn.name, 'Практический сборник');
    assert.equal(completed.addOn.unitMinor, 990);
    assert.equal(completed.addOn.unitCostMinor, undefined);
    const restoredOrder = await json(orderPath, undefined, first.token);
    assert.equal(restoredOrder.status, 'succeeded');
    assert.deepEqual(restoredOrder.addOn, completed.addOn);
    const restoredContext = await json('/api/v1/context', context, first.token);
    assert.deepEqual(restoredContext.card.addOn, completed.addOn);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
