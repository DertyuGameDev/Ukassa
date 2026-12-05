import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { Payments } from './payments.mjs';
import { Agent } from './agent.mjs';
import { Fixture } from './fixture.mjs';
import { readCatalog } from './catalog.mjs';
import { browserOriginKey, isSafariExtensionOrigin, root, digest, telegramBridgePath, tokenPattern, yooKassaCallbackPath } from './config.mjs';
import { AppError, requireInput } from './errors.mjs';
import { openApiDocument, orderReadId, orderReadQuery, routes, telegramBridgeInput, usageQuery } from './contract.mjs';
import { assistantTask, attachmentBodyLimit, conversationBodyLimit, conversationChecks, conversationEvidence, historyBodyLimit, outreachDraft } from './assistant.mjs';
import { codexExtract } from './model.mjs';
import { buyerRequest, salesDialogue, salesFactTarget } from './sales-dialogue.mjs';
import { relayChallenge, relayIdentityPath, relayProof } from './relay-location.mjs';
import { suggestAddOn } from './sales-addons.mjs';
import { generateWritingStyle, Knowledge, KB_REQUEST_BYTES, KB_STYLE_REQUEST_BYTES } from './knowledge.mjs';
import { YooKassaOAuth } from './oauth.mjs';
import { closeTelegramHistory, hasTelegramHistory, readTelegramHistory } from './telegram-mcp.mjs';
import { StateRelay, STATE_SNAPSHOT_REQUEST_BYTES, STATE_CHUNK_REQUEST_BYTES, STATE_CHUNK_PATH,
  STATE_DEMO_REQUEST_BYTES, STATE_DEMO_PATH } from './state-relay.mjs';

function respond(res, status, data, type = 'application/json; charset=utf-8') {
  res.statusCode = status;
  res.setHeader('content-type', type);
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}
const json = (res, value) => respond(res, 200, value);
const paymentRequest = /(?<![\p{L}\p{N}])(?:беру|бер[её]м|покупаю|покупаем|готов[аы]? оплатить|пришлите ссылку|скиньте ссылку|хочу купить)(?![\p{L}\p{N}])/iu;
const oauthCompletePath = '/auth/yookassa/complete';
const oauthCompletePage = `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Watson.ai · ЮKassa</title>
<h1>Вернитесь в Watson.ai</h1>
<p>Результат подключения появится в настройках расширения. Эту вкладку можно закрыть.</p></html>`;

async function readBytes(req, sizeLimit, accepted) {
  if (!req.headers['content-type']?.startsWith(accepted)) throw new AppError(415, 'content_type', 'Неподдерживаемый тип запроса.');
  if (Number(req.headers['content-length'] || 0) > sizeLimit) throw new AppError(413, 'request_size', 'Слишком большой запрос.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > sizeLimit) { req.resume(); throw new AppError(413, 'request_size', 'Слишком большой запрос.'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readBody(req, format = 'json', sizeLimit = 12_000) {
  const accepted = format === 'json' ? 'application/json' : 'application/x-www-form-urlencoded';
  const raw = (await readBytes(req, sizeLimit, accepted)).toString('utf8');
  if (format === 'form') return new URLSearchParams(raw);
  try { return JSON.parse(raw); } catch { throw new AppError(400, 'invalid_json', 'Проверьте параметры запроса.'); }
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function authenticated(req, settings, oauth) {
  const token = bearerToken(req);
  const actor = tokenPattern.test(token) && (settings.credentials.get(digest(token)) || oauth.actor(token));
  if (!actor) throw new AppError(401, 'access_key', 'Требуется действующий вход или ключ доступа.');
  return actor;
}

function allowedOrganization(actor, settings, id, chat) {
  const membership = Object.hasOwn(actor.memberships, id) && actor.memberships[id];
  const org = settings.orgs.get(id);
  if (!org || !membership || (chat && membership.chats !== '*' && !membership.chats.includes(chat))) {
    throw new AppError(403, 'organization_access', 'У вас нет доступа к этому бизнесу или диалогу.');
  }
  return { org, membership };
}

const imageAssets = new Map([
  ['/demo/', ['index.html', 'text/html; charset=utf-8']],
  ['/demo/demo.css', ['demo.css', 'text/css; charset=utf-8']],
  ['/demo/demo.js', ['demo.js', 'text/javascript; charset=utf-8']]
]);
const documentation = new Map([
  ['/', ['api.html', 'text/html; charset=utf-8']],
  ['/docs', ['api.html', 'text/html; charset=utf-8']],
  ['/docs.css', ['docs.css', 'text/css; charset=utf-8']]
]);

export function makeApplication(settings, { budgets = new Map(), embeddedFixture = false,
  knowledgeContexts, verifyKnowledgeRevision, knowledgeIndexAttempt, knowledgeStyleAttempt } = {}) {
  const store = new Store(settings);
  const fixture = settings.mode === 'fixture' ? new Fixture(store, settings) : null;
  if (embeddedFixture && fixture) settings.embeddedMcp = (org) => fixture.localTransport(org);
  const payments = new Payments(store, settings);
  const agent = new Agent(store, payments, settings);
  const knowledge = new Knowledge(store, settings, { contexts: knowledgeContexts,
    indexAttempt: knowledgeIndexAttempt, styleAttempt: knowledgeStyleAttempt });
  const oauth = new YooKassaOAuth(store, settings);
  const stateRelay = settings.stateRelay && new StateRelay(settings.stateRelay.directory);

  function requireReadableSources(sources) {
    if (!sources.length) {
      throw new AppError(409, 'knowledge_missing', 'Добавьте в базу активный читаемый источник магазина.');
    }
    return sources;
  }

  async function withAddOn(card, org) {
    if (card?.status !== 'succeeded') return card;
    try {
      const catalog = await readCatalog(org);
      const configured = card.snapshot.items.flatMap(({ id }) => catalog.byId.get(id)?.addOns || []);
      if (!configured.length) return card;
      const sourceNames = configured.flatMap(({ source }) => source ? [source] : []);
      const sources = sourceNames.length ? knowledge.sources(org, sourceNames.join(' '), true) : [];
      const addOn = suggestAddOn({ card, catalog, sources });
      return addOn ? { ...card, addOn } : card;
    } catch (error) {
      if (error.code !== 'catalog_unavailable') throw error;
      return card;
    }
  }

  async function checkKnowledgeRevision(org, revision, message, checkSnapshot = true) {
    if (knowledge.status(org).revision !== revision ||
      (checkSnapshot && verifyKnowledgeRevision && !await verifyKnowledgeRevision(org, revision))) {
      throw new AppError(409, 'knowledge_changed', message);
    }
  }

  const fastReplyModel = { provider: 'fixture' };

  async function salesReply(run, fast = false) {
    if (fast) return run(fastReplyModel);
    if (!settings.conversationModel) return run(settings.model);
    try {
      limit('demo-codex-conversation', 12);
      return await run(settings.conversationModel);
    } catch (error) {
      if (!['rate_limit', 'model_timeout', 'codex_unavailable', 'codex_output'].includes(error.code)) throw error;
      return run(settings.model);
    }
  }

  function canReadTelegram(org, actor) {
    return hasTelegramHistory(settings.telegramHistory, org.id, actor.id) &&
      (!actor.permissions || actor.permissions.includes('analyze'));
  }

  function limit(key, ceiling) {
    const now = Date.now();
    const previous = budgets.get(key);
    const budget = previous && previous.until > now ? previous : { until: now + 60_000, uses: 0 };
    if (++budget.uses > ceiling) throw new AppError(429, 'rate_limit', 'Подождите минуту и попробуйте снова.');
    budgets.set(key, budget);
  }

  async function handleFixture(req, res, path, checkoutOnly) {
    if (!fixture) return false;
    const asset = imageAssets.get(path);
    if (asset && req.method === 'GET' && (!checkoutOnly || path === '/demo/demo.css')) {
      respond(res, 200, await readFile(join(root, 'demo', asset[0])), asset[1]);
      return true;
    }
    const match = path.match(/^\/demo\/pay\/(fixture-[a-z0-9-]+)\/([a-f0-9-]{36})$/);
    if (match && ['GET', 'POST'].includes(req.method)) {
      const [, shop, id] = match;
      if (req.method === 'POST') {
        if (req.headers.origin && req.headers.origin !== settings.origin) throw new AppError(403, 'origin', 'Откройте страницу стенда.');
        const form = await readBody(req, 'form');
        if (!fixture.settle(shop, id, form.get('result'))) throw new AppError(404, 'fixture_payment', 'Тестовый платёж не найден.');
        res.writeHead(303, { location: path });
        res.end();
      } else {
        const row = fixture.get(shop, id);
        if (!row) throw new AppError(404, 'fixture_payment', 'Тестовый платёж не найден.');
        res.setHeader('Referrer-Policy', 'same-origin');
        respond(res, 200, fixture.checkout(row), 'text/html; charset=utf-8');
      }
      return true;
    }
    if (checkoutOnly) return false;
    const mcpRoute = path.match(/^\/fixture\/mcp\/(fixture-[a-z0-9-]+)$/);
    if (mcpRoute) {
      const org = [...settings.orgs.values()].find((item) => item.storeRef === mcpRoute[1]);
      if (!org || req.headers.authorization !== 'Bearer ' + org.token) {
        throw new AppError(401, 'fixture_auth', 'Требуется ключ тестового магазина.');
      }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end(); return true; }
      await fixture.serveMcp(req, res, await readBody(req), org);
      return true;
    }
    return false;
  }

  async function idempotent(req, { org, actor, path, input }, execute) {
    const key = req.headers['idempotency-key'];
    if (key === undefined) return { status: 200, body: await execute() };
    requireInput(/^[A-Za-z0-9._:-]{1,128}$/.test(key), 'Проверьте формат Idempotency-Key.');
    const claim = store.claimRequest({ org: org.id, actor: actor.id, operation: path,
      key, fingerprint: digest(JSON.stringify(input)) });
    if (claim.response) return claim.response;
    try {
      const response = { status: 200, body: await execute() };
      store.finishRequest(claim, response);
      return response;
    } catch (error) {
      const response = error instanceof AppError && error.status < 500 && error.status !== 429
        ? { status: error.status, body: { code: error.code, message: error.message } } : null;
      store.finishRequest(claim, response);
      if (response) return response;
      throw error;
    }
  }

  function authorizeBridge(req, hash) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!tokenPattern.test(token) || !timingSafeEqual(Buffer.from(digest(token)), Buffer.from(hash))) {
      throw new AppError(401, 'access_key', 'Требуется ключ сервиса.');
    }
  }

  async function bridgeCodex(req, res) {
    authorizeBridge(req, settings.modelBridgeHash);
    limit('codex-model-bridge', 25);
    const data = await readBody(req, 'json', attachmentBodyLimit);
    requireInput(data && ['extract', 'attachment', 'history', 'knowledge', 'outreach', 'conversationDigest', 'conversationReply',
      'writingStyle', 'styleRewrite'].includes(data.task));
    const model = { ...settings.model, provider: 'codex', codexUrl: undefined, timeout: 47_000 };
    const result = await (data.task === 'extract' ? codexExtract(model, data.input) : assistantTask(model, data.task, data.input));
    return json(res, result);
  }

  async function bridgeTelegram(req, res) {
    authorizeBridge(req, settings.telegramHistory.bridgeHash);
    const decoded = telegramBridgeInput.safeParse(await readBody(req, 'json', 1024));
    requireInput(decoded.success);
    return json(res, await readTelegramHistory(settings.telegramHistory, decoded.data,
      () => limit('telegram-bridge:' + decoded.data.actor, 24)));
  }

  async function bridgeModel(req, res) {
    authorizeBridge(req, settings.modelBridgeHash);
    limit('model-bridge', 35);
    const input = await readBody(req);
    requireInput(input?.model === settings.model.name && input.stream === false && Array.isArray(input.messages) &&
      input.messages.length === 2 && input.messages[0]?.role === 'system' && input.messages[1]?.role === 'user' &&
      input.messages.every(({ content }) => typeof content === 'string'));
    try {
      const upstream = await fetch(settings.model.url + '/api/chat', { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(settings.model.timeout), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: settings.model.name, stream: false, think: false,
          messages: input.messages.map(({ role, content }) => ({ role, content })), format: input.format,
          options: { temperature: 0, num_ctx: 4096, num_predict: 650 } }) });
      if (!upstream.ok) throw new Error('Model bridge upstream');
      const data = await upstream.json();
      requireInput(typeof data.message?.content === 'string' && data.message.content.length <= 10_000);
      return json(res, { message: { content: data.message.content } });
    } catch (error) {
      console.error(JSON.stringify({ event: 'model_bridge', kind: error.name }));
      throw new AppError(503, 'model_unavailable', 'Модель стенда временно недоступна.');
    }
  }

  async function bridgeState(req, res, path) {
    authorizeBridge(req, settings.stateRelay.hash);
    limit('state-relay', 1200);
    if (path === '/private/state/snapshot' && req.method === 'GET') {
      const state = await stateRelay.read();
      return state ? json(res, state) : respond(res, 404, { code:'snapshot_missing' });
    }
    if (path === '/private/state/snapshot' && req.method === 'PUT') {
      const state = await readBody(req, 'json', STATE_SNAPSHOT_REQUEST_BYTES);
      return json(res, await stateRelay.write(state));
    }
    const demo = STATE_DEMO_PATH.exec(path);
    if (demo && req.method === 'GET') {
      const state = await stateRelay.readDemo(demo[1]);
      return state ? json(res, state) : respond(res, 404, { code:'snapshot_missing' });
    }
    if (demo && req.method === 'PUT') {
      const state = await readBody(req, 'json', STATE_DEMO_REQUEST_BYTES);
      return json(res, await stateRelay.writeDemo(demo[1], state));
    }
    const chunk = STATE_CHUNK_PATH.exec(path);
    if (chunk) {
      const [, shop, file, offset] = chunk;
      if (req.method === 'GET') return respond(res, 200, await stateRelay.loadChunk(shop, file, Number(offset)), 'application/octet-stream');
      if (req.method === 'PUT') {
        const bytes = await readBytes(req, STATE_CHUNK_REQUEST_BYTES, 'application/octet-stream');
        await stateRelay.saveChunk(shop, file, Number(offset), bytes);
        res.writeHead(204);
        return res.end();
      }
    }
    throw new AppError(404, 'route_missing', 'Операция недоступна.');
  }

  function allowOrigin(req, res, external) {
    const origin = req.headers.origin;
    if (!origin) return;
    const localSafari = !external && settings.mode === 'fixture' && settings.localSafari === true && isSafariExtensionOrigin(origin);
    if (!(external ? settings.publicOrigins.has(browserOriginKey(origin)) : localSafari || /^chrome-extension:\/\/[a-p]{32}$/.test(origin))) {
      throw new AppError(403, 'origin', 'Этот источник не входит в список доступа к API.');
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }

  async function handle(req, res, external) {
    const origin = external ? settings.publicOrigin : settings.origin;
    if (req.headers.host !== new URL(origin).host) throw new AppError(421, 'host', 'Адрес не совпадает с адресом стенда.');
    if (String(req.url).length > 512 || !req.url?.startsWith('/') || req.url.startsWith('//')) {
      throw new AppError(400, 'invalid_path', 'Неверный адрес.');
    }
    const url = new URL(req.url, origin);
    const path = url.pathname.replace(/^\/api\/v1\//, '/api/');
    if (external && stateRelay && path === relayIdentityPath && req.method === 'GET') {
      const challenge = url.searchParams.get('challenge');
      requireInput(typeof challenge === 'string' && relayChallenge.test(challenge));
      limit('relay-identity', 30);
      return json(res, { proof: relayProof(settings.stateRelay.hash, origin, challenge) });
    }
    if (external && stateRelay && path.startsWith('/private/state/')) return bridgeState(req, res, path);
    if (external && path === telegramBridgePath && req.method === 'POST' &&
        settings.telegramHistory?.local && settings.telegramHistory.bridgeHash) return bridgeTelegram(req, res);
    const doc = req.method === 'GET' && documentation.get(path);
    if (doc) return respond(res, 200, await readFile(join(root, 'demo', doc[0])), doc[1]);
    if (external && settings.modelBridgeHash && req.method === 'POST' && path === '/private/model/api/chat') {
      return bridgeModel(req, res);
    }
    if (external && settings.codexBridge && req.method === 'POST' && path === '/private/model/api/codex') {
      return bridgeCodex(req, res);
    }
    if (req.method === 'GET' && path === '/healthz') {
      store.get('SELECT 1');
      return json(res, { status: 'ready', mode: settings.mode, ...(!external && { model: settings.model.provider }) });
    }
    if (req.method === 'GET' && path === '/openapi.json') return json(res, openApiDocument(origin));
    if (req.method === 'GET' && path === yooKassaCallbackPath && oauth.enabled &&
        url.origin + path === settings.oauth.callback) {
      await oauth.callback(url.searchParams);
      res.writeHead(303, { Location: oauthCompletePath });
      return res.end();
    }
    if (req.method === 'GET' && path === oauthCompletePath) {
      return respond(res, 200, oauthCompletePage, 'text/html; charset=utf-8');
    }
    if ((!external || settings.hostedCheckout) && await handleFixture(req, res, path, external)) return;
    if (!path.startsWith('/api/')) throw new AppError(404, 'route_missing', 'Страница не найдена.');
    const orderRead = /^\/api\/orders\/([^/]+)$/.exec(path);
    allowOrigin(req, res, external);
    if (req.method === 'OPTIONS' && req.headers.origin &&
        (orderRead || Object.hasOwn(routes, path) || ['/api/session', '/api/usage', '/api/oauth/config', '/api/oauth/logout'].includes(path))) {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key',
        'Access-Control-Max-Age': '300' });
      res.end();
      return;
    }
    limit((external ? 'ingress:' : 'source:') + req.socket.remoteAddress, external ? 1200 : 3600);
    if (req.method === 'GET' && path === '/api/oauth/config') return json(res, { enabled: oauth.enabled });
    if (req.method === 'POST' && ['/api/oauth/start', '/api/oauth/claim'].includes(path)) {
      const decoded = routes[path].safeParse(await readBody(req, 'json', 1024));
      requireInput(decoded.success);
      if (path === '/api/oauth/claim') {
        const result = oauth.claim(decoded.data.state, decoded.data.verifier);
        const connected = result.status === 'ready' && settings.orgs.get(result.org);
        if (connected && !knowledge.current(connected)) knowledge.register(connected, connected.storeRef);
        return json(res, result);
      }
      limit('oauth-start:' + req.socket.remoteAddress, 30);
      const token = req.headers.authorization === undefined ? undefined : bearerToken(req);
      return json(res, oauth.start(decoded.data.challenge, token));
    }
    if (req.method === 'POST' && path === '/api/oauth/logout') return json(res, oauth.logout(bearerToken(req)));
    const actor = authenticated(req, settings, oauth);
    const needsModel = ['/api/analyze', '/api/attachment', '/api/recommendations', '/api/outreach',
      '/api/conversation', '/api/telegram/history', '/api/style/profile', '/api/style/rewrite'].includes(path);
    const permission = needsModel ? 'analyze' : path === '/api/confirm' ? 'confirm' : 'read';
    if (actor.permissions && !actor.permissions.includes(permission)) {
      throw new AppError(403, 'scope', 'Ключ интеграции не разрешает эту операцию.');
    }
    if (req.method === 'GET' && path === '/api/session') {
      return json(res, {
        id: actor.id, name: actor.name, mode: settings.mode, model: settings.model.provider,
        ...(['codex', 'fixture'].includes(settings.model.provider) && { assistant: true }),
        ...(settings.hostedCheckout && { checkout: 'hosted' }),
        ...(settings.demoMessage && { testExample: settings.demoMessage }),
        ...(actor.oauthSession && { profile: { provider: 'yookassa', name: actor.name } }),
        ...(settings.demoProfile && { profile: { provider: 'demo', name: actor.name } }),
        organizations: Object.entries(actor.memberships).map(([id, member]) => ({
          id, name: settings.orgs.get(id).name, role: member.role,
          ...((settings.mode === 'live' || settings.demoProfile || (!external && member.role === 'admin')) &&
            { shopId: settings.orgs.get(id).storeRef }),
          ...(actor.permissions && { permissions: actor.permissions })
        }))
      });
    }
    if (req.method === 'GET' && path === '/api/usage') {
      const decoded = usageQuery.safeParse(Object.fromEntries(url.searchParams));
      requireInput(decoded.success);
      const { org } = allowedOrganization(actor, settings, decoded.data.org);
      const month = decoded.data.month || new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7);
      return json(res, store.usage(org.id, month));
    }
    if (req.method === 'GET' && orderRead) {
      const query = orderReadQuery.safeParse(Object.fromEntries(url.searchParams));
      const orderId = orderReadId.safeParse(orderRead[1]);
      requireInput(query.success && orderId.success);
      const { org } = allowedOrganization(actor, settings, query.data.org, query.data.chat);
      const chat = store.mac('dialog', org.id, query.data.chat);
      const order = store.scopedOrder(orderId.data, org.id, chat);
      return json(res, await withAddOn(agent.card(order, actor.id), org));
    }
    const schema = Object.hasOwn(routes, path) && routes[path];
    if (!schema || req.method !== 'POST') throw new AppError(404, 'route_missing', 'Операция недоступна.');
    const bodyLimit = ['/api/attachment', '/api/knowledge/index'].includes(path) ? attachmentBodyLimit
      : path === '/api/recommendations' ? historyBodyLimit : ['/api/conversation', '/api/analyze'].includes(path) ? conversationBodyLimit
      : path === '/api/knowledge/file' ? KB_REQUEST_BYTES
        : ['/api/style/profile', '/api/style/rewrite', '/api/knowledge/style'].includes(path) ? KB_STYLE_REQUEST_BYTES : undefined;
    const decoded = schema.safeParse(await readBody(req, 'json', bodyLimit));
    requireInput(decoded.success);
    const input = decoded.data;
    const { org, membership } = allowedOrganization(actor, settings, input.org, input.chat);
    if (path === '/api/style/profile') {
      limit('style-profile:' + actor.id, 6);
      return json(res, { writingStyle: await generateWritingStyle(settings.conversationModel || settings.model, input.samples) });
    }
    if (path === '/api/style/rewrite') {
      limit('style-rewrite:' + actor.id, 20);
      const { text, writingStyle } = input;
      return json(res, await assistantTask(settings.conversationModel || settings.model, 'styleRewrite', { text, writingStyle }));
    }
    if (input.knowledgeRequired) requireReadableSources(knowledge.sources(org));
    if (path === '/api/telegram/history') {
      return json(res, await readTelegramHistory(settings.telegramHistory, { ...input, actor: actor.id }, () => {
        requireReadableSources(knowledge.sources(org));
        limit('telegram-history:' + actor.id, 24);
      }));
    }
    if (path === '/api/conversation') {
      const { phase, messages, summaries, complete } = input;
      const isDigest = phase === 'digest';
      const fast = input.latency === 'fast';
      const requestKind = fast && !isDigest ? 'quick-reply' : phase;
      limit('conversation:' + requestKind + ':' + actor.id, isDigest ? 24 : 12);
      const knowledgeStatus = knowledge.status(org);
      const currentBuyer = messages.findLastIndex(({ role }) => role === 'buyer');
      const previous = currentBuyer >= 0 ? messages.slice(0, currentBuyer) : messages;
      const question = buyerRequest(messages, currentBuyer) || summaries.at(-1) || '';
      const priorSeller = previous.findLast(({ role }) => role === 'staff')?.text;
      const priorBuyers = previous.filter(({ role }) => role === 'buyer').slice(-2).map(({ text }) => text);
      const previousContext = [priorSeller, ...priorBuyers, summaries.at(-1)].filter(Boolean).join(' ').slice(0, 1500);
      const batch = { messages, summaries, complete };
      const dialogue = isDigest ? undefined : salesDialogue(batch);
      const target = dialogue && salesFactTarget(dialogue);
      const material = isDigest ? { sources: knowledge.sources(org) } : knowledge.conversationMaterial(org, knowledgeStatus,
        { dialogue, question, previousContext, target: target || new Set(), fast });
      const sources = requireReadableSources(material.sources);
      const writingStyle = isDigest ? undefined : knowledge.writingStyle(org) || undefined;
      const result = isDigest ? await assistantTask(fast ? fastReplyModel : settings.model, 'conversationDigest', batch)
        : await salesReply((model) => assistantTask(model, 'conversationReply', {
          ...batch, business: org.name, ...material, writingStyle
        }), fast);
      await checkKnowledgeRevision(org, knowledgeStatus.revision, 'База обновилась. Повторите разбор переписки.', !isDigest);
      if (isDigest) return json(res, result);
      const { evidence, callOpening, ...reply } = result;
      if (!input.includeEvidence) return json(res, reply);
      const verifiedEvidence = conversationEvidence(sources, evidence, material.knowledge);
      const checks = conversationChecks(sources, batch, verifiedEvidence, material.knowledge);
      const correctedText = currentBuyer >= 0 && question !== messages[currentBuyer].text ? question : undefined;
      const visibleLocations = (records) => input.includeLocators ? records : records.map(({ locator, ...record }) => record);
      return json(res, { ...reply, callOpening, correctedText, evidence: visibleLocations(verifiedEvidence), checks: visibleLocations(checks) });
    }
    if (path === '/api/outreach') {
      limit('outreach:' + actor.id, 12);
      const knowledgeStatus = knowledge.status(org);
      const activeSources = knowledge.modelSources(org, '', true);
      const fast = input.latency === 'fast';
      const contextMarkdown = fast ? undefined : knowledge.context(org, knowledgeStatus)?.markdown;
      const writingStyle = knowledge.writingStyle(org) || undefined;
      const draft = await salesReply((model) => outreachDraft(model, org.name, activeSources, input.includeEvidence,
        contextMarkdown, writingStyle), fast);
      await checkKnowledgeRevision(org, knowledgeStatus.revision, 'База обновилась. Подготовьте новый черновик.');
      return json(res, draft);
    }
    if (path === '/api/knowledge' || path.startsWith('/api/knowledge/')) {
      if (membership.role !== 'admin') throw new AppError(403, 'admin_only', 'Настройки базы доступны администратору магазина.');
      if (path === '/api/knowledge') return json(res, knowledge.details(org));
      if (path === '/api/knowledge/style') {
        if (input.action === 'generate') limit('style-profile:' + actor.id, 6);
        else limit('style-reset:' + actor.id, 12);
        return json(res, await knowledge.updateWritingStyle(org, input));
      }
      if (path === '/api/knowledge/manage') {
        limit('knowledge-manage:' + actor.id, 40);
        return json(res, knowledge.manage(org, input));
      }
      if (path === '/api/knowledge/download') {
        limit('knowledge-download:' + actor.id, 140);
        return json(res, await knowledge.download(org, input));
      }
      if (path === '/api/knowledge/file') {
        limit('knowledge-upload:' + actor.id, 140);
        return json(res, await knowledge.upload(org, input));
      }
      if (path === '/api/knowledge/settings') return json(res, knowledge.update(org, input));
      if (path === '/api/knowledge/index') {
        limit('knowledge-index:' + actor.id, 12);
        return json(res, await knowledge.index(org, input));
      }
      if (path === '/api/knowledge/guide') {
        limit('knowledge-guide:' + actor.id, 4);
        return json(res, await knowledge.compile(org));
      }
      if (org.storeRef !== input.shopId) throw new AppError(403, 'shop_scope', 'Shop ID не совпадает с подключённым магазином.');
      limit('knowledge-register:' + actor.id, 6);
      await payments.mcp.smoke(org);
      return json(res, knowledge.register(org, input.shopId));
    }
    if (path === '/api/attachment' || path === '/api/recommendations') {
      limit(path + ':' + actor.id, 12);
      const attachment = path === '/api/attachment';
      if (attachment) return json(res, await assistantTask(settings.model, 'attachment', input.attachment));
      const guide = knowledge.current(org)?.guide;
      const status = knowledge.status(org);
      const result = await assistantTask(settings.model, 'history', { messages:input.messages,
        sources:knowledge.modelSources(org, input.messages.at(-1).text), contextMarkdown: knowledge.context(org, status)?.markdown,
        writingStyle: knowledge.writingStyle(org) || undefined,
        ...(guide && { guide }) });
      await checkKnowledgeRevision(org, status.revision, 'База обновилась. Повторите разбор переписки.');
      return json(res, result);
    }
    if (path === '/api/setup') {
      if (membership.role !== 'admin') throw new AppError(403, 'admin_only', 'Настройки доступны администратору.');
      const catalog = await readCatalog(org);
      try {
        limit('setup:' + actor.id, 6);
        return json(res, { version: catalog.version, source: catalog.source, storeRef: org.storeRef,
          tools: await payments.mcp.smoke(org) });
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(503, 'mcp_setup', 'Не удалось получить инструменты MCP. Проверьте подключение тестового магазина.');
      }
    }
    const chat = store.mac('dialog', org.id, input.chat);
    if (path === '/api/context') {
      const orders = store.byContext(org.id, chat);
      const selected = input.orderId ? store.scopedOrder(input.orderId, org.id, chat) : (orders.length === 1 ? orders[0] : null);
      if (settings.recheckInContext && selected) await payments.verify(selected, org, true);
      const knowledgeStatus = knowledge.status(org);
      if (input.refreshKnowledge) {
        knowledge.context(org, knowledgeStatus);
        await checkKnowledgeRevision(org, knowledgeStatus.revision, 'База обновилась. Повторите проверку.');
      }
      return json(res, {
        orders: orders.map((order) => {
          const attempt = store.attempt(order.id, order.version);
          return { id: order.id, number: '№ ' + order.id.slice(0, 8).toUpperCase(),
            title: order.snapshot.items.map(({ name }) => name).join(', '),
            amountMinor: order.snapshot.amountMinor, status: attempt?.provider_status || attempt?.state || 'draft' };
        }),
        card: selected && await withAddOn(agent.card(selected, actor.id), org), knowledge: knowledgeStatus,
        ...(canReadTelegram(org, actor) && knowledgeStatus.sourceNames.length && { telegramHistory: true })
      });
    }
    if (path === '/api/analyze' || path === '/api/confirm') {
      const response = await idempotent(req, { org, actor, path, input }, async () => {
        if (path === '/api/analyze') {
          limit('analyze:' + actor.id, 30);
          requireInput(new Set(input.messages.map(({ id }) => id)).size === input.messages.length &&
            input.messages.some(({ id }) => id === input.targetId) && !(input.separate && input.orderId));
          const policy = input.auto && knowledge.status(org);
          if (input.auto && (!policy.ready || !policy.autoDraft)) {
            throw new AppError(403, 'auto_disabled', 'Включите автоматические черновики для подключённой базы.');
          }
          const result = await agent.analyze({ ...input, org, chat, actor: actor.id });
          if (result.card?.status === 'succeeded') return { ...result, card: await withAddOn(result.card, org) };
          if (!policy?.autoPay || settings.mode !== 'live' || result.action !== 'approve' || !result.card?.approval ||
              result.card.snapshot.conflicts.length || actor.permissions && !actor.permissions.includes('confirm') ||
              !paymentRequest.test(input.messages.find(({ id }) => id === input.targetId).text)) return result;
          const { id: orderId, version, approval } = result.card;
          const order = await payments.confirm({ org, chat, actor: actor.id, orderId, version, approval });
          return { ...result, card: agent.card(order, actor.id) };
        }
        limit('confirm:' + actor.id, 25);
        const order = await payments.confirm({ ...input, org, chat, actor: actor.id });
        return agent.card(order, actor.id);
      });
      return respond(res, response.status, response.body);
    }
    limit('check:' + actor.id, 25);
    const order = store.scopedOrder(input.orderId, org.id, chat);
    await payments.verify(order, org);
    return json(res, await withAddOn(agent.card(order, actor.id), org));
  }

  async function incoming(req, res, external) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    try { await handle(req, res, external); }
    catch (error) {
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) { res.end(); return; }
      if (error instanceof AppError) {
        if (['rate_limit', 'idempotency_pending'].includes(error.code)) res.setHeader('Retry-After', error.code === 'rate_limit' ? '60' : '2');
        return respond(res, error.status, { code: error.code, message: error.message });
      }
      console.error(JSON.stringify({ event: 'request_error', kind: error.name }));
      respond(res, 500, { code: 'server_error', message: 'Сервер не завершил операцию. Обновите карточку заказа.' });
    }
  }

  function listener(external = false) {
    return createServer({ headersTimeout: 8000, requestTimeout: 110_000 }, (req, res) => {
      void incoming(req, res, external);
    });
  }

  const server = listener();
  const ingress = settings.publicOrigin ? listener(true) : null;
  const listen = (target, port) => new Promise((resolve, reject) => {
    target.once('error', reject);
    target.listen(port, '127.0.0.1', () => { target.off('error', reject); resolve(); });
  });
  const close = (target) => new Promise((resolve) => target.close(resolve));

  let polling;
  let timer;
  let lastCleanup = 0;
  async function tick() {
    if (polling) return;
    polling = (async () => {
      await payments.poll();
      const now = Date.now();
      if (now - lastCleanup > 60 * 60_000) {
        store.cleanup(settings.retention);
        for (const [key, budget] of budgets) if (budget.until < now) budgets.delete(key);
        lastCleanup = now;
      }
    })();
    try { await polling; } catch (error) {
      console.error(JSON.stringify({ event: 'poll_error', kind: error.name }));
    } finally { polling = null; }
  }

  return {
    store, payments, agent, fixture,
    handlePublic: (req, res) => incoming(req, res, true),
    get ingressPort() { return ingress?.address()?.port; },
    async start({ port = settings.port, worker = true } = {}) {
      await listen(server, port);
      settings.origin = 'http://127.0.0.1:' + server.address().port;
      if (ingress) {
        try {
          await listen(ingress, settings.publicPort);
        } catch (error) {
          await close(server);
          throw error;
        }
      }
      if (worker) {
        timer = setInterval(tick, settings.pollInterval);
        void tick();
      }
      return settings.origin;
    },
    async stop() {
      clearInterval(timer);
      await polling?.catch(() => {});
      await Promise.all([close(server), ...(ingress ? [close(ingress)] : [])]);
      await closeTelegramHistory(settings.telegramHistory);
      store.db.close();
    }
  };
}
