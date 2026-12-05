import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { promisify } from 'node:util';
import test from 'node:test';
import { digest, readSettings, yooKassaCallbackPath } from '../server/config.mjs';
import { createHostedHandler } from '../server/hosted.mjs';

const origin = 'https://oauth.example.test';
const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const completePath = '/auth/yookassa/complete';
const route = '/api/v1/oauth/';
const verifier = () => randomBytes(32).toString('base64url');

test('Hosted YooKassa OAuth binds a test-shop grant to the extension and persists scoped sessions', async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const clientSecret = verifier();
  const staffKey = verifier();
  const crmKey = verifier();
  const settings = await readSettings({
    APP_MODE: 'live', APP_PUBLIC_ORIGIN: origin, APP_ALLOWED_ORIGINS: extensionOrigin,
    YOOKASSA_OAUTH_CLIENT_ID: 'test-client-id', YOOKASSA_OAUTH_CLIENT_SECRET: clientSecret,
    YOOKASSA_OAUTH_CALLBACK_URL: origin + yooKassaCallbackPath,
    SHOP_ONE: verifier(), SHOP_TWO: verifier(), STAFF_KEY: staffKey, CRM_KEY: crmKey
  }, { configuration: {
    organizations: [
      { id: 'first', name: 'Первый', catalog: 'catalog-kurs.json', storeRef: '100001', environment: 'test', tokenEnv: 'SHOP_ONE' },
      { id: 'second', name: 'Второй', catalog: 'catalog-ateliye.json', storeRef: '100002', environment: 'test', tokenEnv: 'SHOP_TWO' }
    ],
    staff: [{ id: 'admin', name: 'Администратор', tokenEnv: 'STAFF_KEY', memberships: { first: { role: 'admin', chats: '*' } } }],
    integrations: [{ id: 'crm', name: 'CRM', org: 'first', tokenEnv: 'CRM_KEY', permissions: ['read'] }]
  } });

  const grants = new Map([
    ['code-first', { account_id: '100001', test: true, status: 'enabled' }],
    ['code-second', { account_id: '100002', test: true, status: 'enabled' }],
    ['code-outside', { account_id: '900001', test: true, status: 'enabled' }],
    ['code-production', { account_id: '100001', test: false, status: 'enabled' }],
    ['code-disabled', { account_id: '100001', test: true, status: 'disabled' }]
  ]);
  const upstreamTokens = new Map();
  let tokenRequests = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://yookassa.ru/oauth/v2/token') {
      tokenRequests++;
      assert.equal(options.method, 'POST');
      assert(options.headers.Authorization === 'Basic ' + Buffer.from('test-client-id:' + clientSecret).toString('base64'));
      assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      const code = options.body.get('code');
      if (!grants.has(code)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const token = verifier();
      upstreamTokens.set(token, grants.get(code));
      grants.delete(code);
      return Response.json({ access_token: token });
    }
    assert.equal(url, 'https://api.yookassa.ru/v3/me');
    assert.equal(options.method, 'GET');
    const shop = upstreamTokens.get(options.headers.Authorization?.slice(7));
    assert(shop, 'Shop lookup uses the granted provider bearer');
    return Response.json(shop);
  });

  let snapshot;
  let pending = Promise.resolve();
  const state = {
    async read() { return snapshot && { data: snapshot }; },
    async acquire() {
      const previous = pending;
      let release;
      pending = new Promise((resolve) => { release = resolve; });
      await previous;
      return { data: snapshot, checkpoint: async (next) => { snapshot = next; },
        finish: async (next) => { if (next) snapshot = next; release(); } };
    }
  };
  let handler = createHostedHandler(settings, state);
  const server = createServer((req, res) => void handler(req, res));
  await promisify(server.listen.bind(server))(0, '127.0.0.1');
  t.after(() => promisify(server.close.bind(server))());
  const address = 'http://127.0.0.1:' + server.address().port;

  function call(path, body, token, method = body === undefined ? 'GET' : 'POST') {
    return new Promise((resolve, reject) => {
      const req = request(address + path, { method, headers: {
        Host: new URL(origin).host, Origin: extensionOrigin,
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(body !== undefined && { 'Content-Type': 'application/json' })
      } }, async (response) => {
        try {
          const parts = [];
          for await (const part of response) parts.push(part);
          const content = Buffer.concat(parts).toString();
          const data = response.headers['content-type']?.startsWith('application/json') ? JSON.parse(content) : content;
          resolve({ status: response.statusCode, headers: response.headers, data });
        } catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  async function start(token) {
    const proof = verifier();
    const response = await call(route + 'start', { challenge: digest(proof) }, token);
    assert.equal(response.status, 200);
    const authorize = new URL(response.data.authorizeUrl);
    assert.equal(authorize.origin + authorize.pathname, 'https://yookassa.ru/oauth/v2/authorize');
    assert.equal(authorize.searchParams.get('response_type'), 'code');
    assert.equal(authorize.searchParams.get('client_id'), 'test-client-id');
    assert(authorize.searchParams.get('state') === response.data.state, 'Authorization state matches the pending grant');
    assert.deepEqual([...authorize.searchParams.keys()], ['client_id', 'response_type', 'state']);
    return { state: response.data.state, verifier: proof };
  }
  function callback(flow, codeOrError) {
    const query = new URLSearchParams({ __otmetka_path: yooKassaCallbackPath, state: flow.state, ...codeOrError });
    return call('/api/index?' + query);
  }
  async function claim(flow) {
    const response = await call(route + 'claim', flow);
    assert.equal(response.status, 200);
    return response.data;
  }

  assert.deepEqual((await call(route + 'config')).data, { enabled: true });
  assert.equal((await call(route + 'start', undefined, undefined, 'OPTIONS')).status, 204);
  const first = await start();
  assert.deepEqual(await claim(first), { status: 'pending' });
  assert.deepEqual(await claim({ ...first, verifier: verifier() }), { status: 'unavailable' });
  const callbacks = await Promise.all([callback(first, { code: 'code-first' }), callback(first, { code: 'code-first' })]);
  for (const result of callbacks) {
    assert.equal(result.status, 303);
    assert.equal(result.headers.location, completePath);
    assert.equal(result.headers['referrer-policy'], 'no-referrer');
    assert.equal(result.data, '');
  }
  assert.equal(tokenRequests, 1);
  assert.equal((await call(completePath)).status, 200);
  handler = createHostedHandler(settings, state);
  const connected = await claim(first);
  assert.equal(connected.status, 'ready');
  assert.equal(connected.org, 'first');
  const token = connected.token;
  assert(typeof token === 'string' && token.length > 32);
  assert((await claim(first)).token === token, 'A lost claim response can be replayed with the same proof');
  assert(!snapshot.includes(token), 'Watson.ai bearer is stored by hash');
  assert(!snapshot.includes(first.verifier), 'The verifier stays in the extension');
  assert(!snapshot.includes(first.state), 'OAuth state is stored by hash');
  assert(!snapshot.includes('code-first'), 'The provider code is never persisted');
  assert([...upstreamTokens.keys()].every((value) => !snapshot.includes(value)), 'The provider bearer is never persisted');

  const session = await call('/api/v1/session', undefined, token);
  assert.equal(session.status, 200);
  assert.equal(session.data.profile.provider, 'yookassa');
  assert.deepEqual(session.data.organizations.map(({ id, shopId }) => [id, shopId]), [['first', '100001']]);
  const dialogue = { chat: digest('oauth-scope') };
  assert.equal((await call('/api/v1/context', { ...dialogue, org: 'first' }, token)).status, 200);
  assert.equal((await call('/api/v1/context', { ...dialogue, org: 'second' }, token)).status, 403);
  assert.equal((await call('/api/v1/session', undefined, staffKey)).data.organizations[0].shopId, '100001');
  assert.equal((await call('/api/v1/context', { ...dialogue, org: 'second' }, crmKey)).status, 403);
  assert.equal((await call(route + 'start', { challenge: digest(verifier()) }, crmKey)).status, 401);

  const additional = await start(token);
  assert.equal((await callback(additional, { code: 'code-second' })).status, 303);
  assert.deepEqual(await claim(additional), { status: 'ready', org: 'second' });
  const extended = await call('/api/v1/session', undefined, token);
  assert.equal(extended.data.id, session.data.id);
  assert.deepEqual(extended.data.organizations.map(({ id, shopId }) => [id, shopId]), [['first', '100001'], ['second', '100002']]);
  assert.equal((await call('/api/v1/context', { ...dialogue, org: 'second' }, token)).status, 200);

  for (const code of ['code-outside', 'code-production', 'code-disabled', 'code-failure']) {
    const flow = await start();
    assert.equal((await callback(flow, { code })).status, 303);
    assert.deepEqual(await claim(flow), { status: 'unavailable' });
  }
  const declined = await start();
  await callback(declined, { error: 'access_denied' });
  assert.deepEqual(await claim(declined), { status: 'declined' });

  assert.equal((await call(route + 'logout', undefined, token, 'POST')).status, 200);
  assert.equal((await call('/api/v1/session', undefined, token)).status, 401);
  assert.deepEqual(await claim(first), { status: 'unavailable' });
  assert.deepEqual(await claim(additional), { status: 'unavailable' });

  const expired = await start();
  t.mock.timers.setTime(now + 11 * 60_000);
  const priorRequests = tokenRequests;
  await callback(expired, { code: 'code-first' });
  assert.equal(tokenRequests, priorRequests);
  assert.deepEqual(await claim(expired), { status: 'unavailable' });
});
