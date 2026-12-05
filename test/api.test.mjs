import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';

const dialogue = { org: 'kurs', chat: digest('crm:api-test'), targetId: 'target',
  messages: [{ id: 'target', text: 'Берём «Стандарт» на двоих, пришлите ссылку.' }] };
function client(origin, defaults = {}) {
  return async (path, body, token, idempotencyKey, overrides) => {
    const response = await fetch(origin + path, { method: body ? 'POST' : 'GET',
      headers: { ...defaults, ...(body && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: 'Bearer ' + token }),
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }), ...overrides },
      ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
}

function ingressRequest(address, host, path, { method = 'GET', token, origin } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(address + path, { method, headers: {
      Host: host, ...(token && { Authorization: 'Bearer ' + token }), ...(origin && { Origin: origin })
    } }, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString();
        resolve({ status: response.statusCode, headers: response.headers, ...(body && { data: JSON.parse(body) }) });
      } catch (error) { reject(error); }
    });
    request.on('error', reject);
    request.end();
  });
}

test('External v1 client verifies scopes, replay conflicts, completed event and usage', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'otmetka-api-'));
  const app = makeApplication(await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: temp }));
  try {
    const origin = await app.start({ port: 0, worker: false });
    const request = client(origin);
    const schema = await request('/openapi.json');
    assert.equal(schema.data.openapi, '3.1.1');
    assert.deepEqual(schema.data.servers, [{ url: origin }]);
    assert(schema.data.paths['/api/v1/confirm'].post.parameters.some((param) => param.name === 'Idempotency-Key'));
    const validator = addFormats(new Ajv2020({ strictSchema: false }));
    function conforms(component, data) {
      const validate = validator.compile({ components: schema.data.components, $ref: '#/components/schemas/' + component });
      assert(validate(data), component + ': ' + validator.errorsText(validate.errors));
    }

    assert.equal((await request('/api/v1/session')).status, 401);
    const ro = await request('/api/v1/session', undefined, fixtureKeys.reader);
    assert.deepEqual(ro.data.organizations[0].permissions, ['read']);
    conforms('Session', ro.data);
    assert.equal((await request('/api/v1/analyze', dialogue, fixtureKeys.reader)).data.code, 'scope');
    const proposal = (await request('/api/v1/analyze', dialogue, fixtureKeys.crm, 'analysis')).data;
    conforms('Analysis', proposal);
    const offer = proposal.card;
    assert.equal(offer.snapshot.amountMinor, 398000);
    assert.equal((await request('/api/v1/analyze', dialogue, fixtureKeys.crm, 'analysis')).data.card.approval, offer.approval);
    assert.equal((await request('/api/v1/analyze', { ...dialogue, separate: true }, fixtureKeys.crm, 'analysis')).data.code, 'idempotency_conflict');
    assert.equal((await request('/api/v1/context', { chat: dialogue.chat, org: 'ateliye' }, fixtureKeys.crm)).data.code, 'organization_access');

    const confirmInput = { org: dialogue.org, chat: dialogue.chat, orderId: offer.id, version: offer.version, approval: offer.approval };
    assert.equal((await request('/api/v1/confirm', confirmInput, fixtureKeys.reader)).data.code, 'scope');
    const race = await Promise.all(Array.from({ length: 4 }, () =>
      request('/api/v1/confirm', confirmInput, fixtureKeys.crm, 'approval')));
    assert(race.every(({ status, data }) => status === 200 || data.code === 'idempotency_pending'));
    const first = race.find(({ status }) => status === 200).data;
    conforms('Card', first);
    const second = (await request('/api/v1/confirm', confirmInput, fixtureKeys.crm, 'approval')).data;
    assert.equal(second.payment.url, first.payment.url);
    assert.equal((await request('/api/v1/confirm', { ...confirmInput, version: 2 }, fixtureKeys.crm, 'approval')).data.code, 'idempotency_conflict');
    assert.equal(app.store.all('SELECT id FROM fixture_payments').length, 1);
    assert.equal((await request('/api/v1/usage?org=kurs', undefined, fixtureKeys.reader)).data.processingCount, 0);

    const checkout = await fetch(first.payment.url, { method: 'POST', body: new URLSearchParams({ result: 'succeeded' }) });
    assert(checkout.ok);
    const context = { org: dialogue.org, chat: dialogue.chat, orderId: offer.id };
    const status = (await request('/api/v1/check', context, fixtureKeys.reader)).data;
    assert.equal(status.status, 'succeeded');
    assert(status.payment.completion);
    const repeated = (await request('/api/v1/check', context, fixtureKeys.crm)).data;
    assert.equal(repeated.payment.completion, status.payment.completion);
    const usage = (await request('/api/v1/usage?org=kurs', undefined, fixtureKeys.reader)).data;
    assert.deepEqual([usage.processingCount, usage.estimatedMinor, usage.verification], [1, 550, 'mcp-fixture']);
    conforms('Usage', usage);
  } finally {
    await app.stop();
    await rm(temp, { recursive: true, force: true });
  }
});

test('Public ingress uses distinct keys and exposes neither checkout nor MCP simulator routes', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'otmetka-ingress-'));
  const token = randomBytes(32).toString('hex');
  const publicOrigin = 'https://api.example.test';
  const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
  const safariOrigin = 'safari-web-extension://ab111111-2222-4333-8444-555555555555';
  await writeFile(join(temp, 'businesses.json'), JSON.stringify({
    organizations: [{ id: 'kurs', name: 'Тест', catalog: 'catalog-kurs.json', storeRef: 'sandbox', environment: 'test', tokenEnv: 'SHOP_TEST' }],
    staff: [{ id: 'admin', name: 'Тест', tokenEnv: 'PUBLIC_STAFF', memberships: { kurs: { role: 'admin', chats: '*' } } }]
  }));
  const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: join(temp, 'data'),
    APP_PUBLIC_ORIGIN: publicOrigin, APP_ALLOWED_ORIGINS: [extensionOrigin, safariOrigin.replace('ab', 'AB')].join(','),
    APP_BUSINESSES_FILE: join(temp, 'businesses.json'), PUBLIC_STAFF: token });
  settings.publicPort = 0;
  const app = makeApplication(settings);
  try {
    await app.start({ port: 0, worker: false });
    const address = 'http://127.0.0.1:' + app.ingressPort;
    const request = (path, options) => ingressRequest(address, new URL(publicOrigin).host, path, options);
    assert.deepEqual((await request('/healthz')).data, { status: 'ready', mode: 'fixture' });
    assert.equal((await client(address)('/healthz')).status, 421);
    assert.equal((await request('/demo/')).status, 404);
    assert.equal((await request('/fixture/mcp/fixture-kurs', { method: 'POST', token: fixtureKeys.lead })).status, 404);
    assert.equal((await request('/api/v1/session', { token: fixtureKeys.lead })).status, 401);
    assert.equal((await request('/api/v1/session', { token, origin: 'https://unknown.example' })).status, 403);
    const cors = await request('/api/v1/analyze', { method: 'OPTIONS', origin: extensionOrigin });
    assert.equal(cors.status, 204);
    assert.equal(cors.headers['access-control-allow-origin'], extensionOrigin);
    const safariCors = await request('/api/v1/analyze', { method: 'OPTIONS', origin: safariOrigin });
    assert.equal(safariCors.status, 204);
    assert.equal(safariCors.headers['access-control-allow-origin'], safariOrigin);
    assert.equal((await request('/api/v1/session', { token, origin: safariOrigin })).status, 200);
    const upperSafari = safariOrigin.replace('ab', 'AB');
    const upperCors = await request('/api/v1/session', { token, origin: upperSafari });
    assert.equal(upperCors.status, 200);
    assert.equal(upperCors.headers['access-control-allow-origin'], upperSafari);
    const otherSafari = 'safari-web-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    assert.equal((await request('/api/v1/session', { token, origin: otherSafari })).status, 403);
    assert.equal((await request('/api/v1/session', { token })).status, 200);
  } finally {
    await app.stop();
    await rm(temp, { recursive: true, force: true });
  }
});
