import assert from 'node:assert/strict';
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
        read: async () => states.get(id),
        async write(data, etag) {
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
    const { id: org } = session.organizations[0];
    const context = { org, chat: digest('demo-telegram-chat') };

    const { card } = await json('/api/v1/analyze', { ...context, targetId: 'message-1',
      messages: [{ id: 'message-1', text: session.testExample }] }, first.token);
    assert.equal(card.snapshot.amountMinor, 1990);
    const confirm = { ...context, orderId: card.id, version: card.version, approval: card.approval };
    const orderPath = '/api/v1/orders/' + card.id + '?' + new URLSearchParams(context);
    const otherOrder = await call(orderPath, undefined, second.token);
    assert.equal(otherOrder.status, 404);
    await otherOrder.text();
    const pending = await json('/api/v1/confirm', confirm, first.token);
    assert.equal(pending.status, 'pending');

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
    assert.equal((await json(orderPath, undefined, first.token)).status, 'succeeded');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
