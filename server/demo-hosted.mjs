import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserOriginKey, digest, isSafariExtensionOrigin, root, tokenPattern } from './config.mjs';
import { AppError } from './errors.mjs';
import { readBody } from './http.mjs';
import { createHostedHandler, requestedUrl } from './hosted.mjs';

const demoOrg = 'watson-demo';
const demoMessage = 'Хочу купить одно пробное занятие. Пришлите ссылку для оплаты.';
const catalogPath = join(root, 'config', 'catalog-kurs-official-test.json');
const checkoutCss = '/demo/demo.css';
const checkoutPath = /^\/demo\/pay\/fixture-([a-f0-9]{32})\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const entryMethods = new Map([['/api/demo/config', 'GET'], ['/api/demo/login', 'POST']]);
const bearerPrefix = 'wd1.';
const demoBearer = /^wd1\.([a-f0-9]{32})\.([1-9]\d{12})\.([A-Za-z0-9_-]{43})$/;
const lifetime = 7 * 24 * 60 * 60_000;

const privateHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'
};

function json(response, status, data, headers) {
  response.writeHead(status, { ...privateHeaders, 'Content-Type': 'application/json; charset=utf-8', ...headers });
  response.end(JSON.stringify(data));
  return true;
}

export function createDemoHandler(baseSettings, { secret, stateFor } = {}) {
  const enabled = secret !== undefined;
  if (enabled && (typeof secret !== 'string' || secret.length < 32 || !tokenPattern.test(secret) || typeof stateFor !== 'function')) {
    throw new Error('Demo session configuration is incomplete');
  }
  const { publicOrigin, publicOrigins, mcpTimeout, pollInterval, pollMax, retention } = baseSettings;
  const conversationModel = baseSettings.model?.provider === 'codex' && baseSettings.model.codexUrl
    ? { ...baseSettings.model, timeout: Math.min(baseSettings.model.timeout, 20_000) } : undefined;
  const host = new URL(publicOrigin).host;
  const budgets = new Map();
  const knowledgeContexts = new Map();
  const loginBudgets = new Map();
  let nextLoginCleanup = 0;

  function sign(sid, expires) {
    return createHmac('sha256', secret).update('watson-demo-session-v1.' + sid + '.' + expires).digest('base64url');
  }

  function activeSid(token) {
    const match = demoBearer.exec(token);
    if (!match) return null;
    const [, sid, expires, signature] = match;
    if (Number(expires) <= Date.now()) return null;
    return timingSafeEqual(Buffer.from(signature), Buffer.from(sign(sid, expires))) ? sid : null;
  }

  function newSession() {
    const sid = randomBytes(16).toString('hex');
    const expiresAt = Date.now() + lifetime;
    const token = bearerPrefix + sid + '.' + expiresAt + '.' + sign(sid, expiresAt);
    return { token, expiresAt };
  }

  function limitLogin(source) {
    const now = Date.now();
    if (now >= nextLoginCleanup) {
      for (const [key, bucket] of loginBudgets) if (bucket.until <= now) loginBudgets.delete(key);
      nextLoginCleanup = now + 60_000;
    }
    const previous = loginBudgets.get(source);
    const bucket = previous?.until > now ? previous : { until: now + 60_000, uses: 0 };
    if (++bucket.uses > 40) throw new AppError(429, 'rate_limit', 'Подождите минуту и попробуйте снова.');
    loginBudgets.set(source, bucket);
  }

  function allowExtension(request, response, safariDemo) {
    const origin = request.headers.origin;
    if (!origin) return;
    if (!safariDemo && !publicOrigins.has(browserOriginKey(origin))) {
      throw new AppError(403, 'origin', 'Этот источник не входит в список доступа к API.');
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
  }

  async function handleSession(request, response, sid, token) {
    const state = stateFor(sid);
    const credentials = new Map();
    if (token) credentials.set(digest(token), { id: 'demo:' + sid, name: 'Демо Watson.ai',
      memberships: { [demoOrg]: { role: 'admin', chats: '*' } } });
    const orgs = new Map([[demoOrg, { id: demoOrg, name: 'Линия курса', catalogPath,
      storeRef: 'fixture-' + sid, environment: 'test' }]]);
    const origin = request.headers.origin;
    const sessionOrigins = token && isSafariExtensionOrigin(origin)
      ? new Set([...publicOrigins, browserOriginKey(origin)]) : publicOrigins;
    const settings = { mode: 'fixture', publicOrigin, publicOrigins: sessionOrigins, mcpTimeout, pollInterval, pollMax, retention,
      orgs, credentials, demoProfile: true, demoMessage, oauth: null, model: { provider: 'fixture' }, conversationModel,
      loadKnowledgeChunk: state.loadKnowledgeChunk, saveKnowledgeChunk: state.saveKnowledgeChunk };
    await createHostedHandler(settings, state, { budgets, knowledgeContexts })(request, response);
    return true;
  }

  return async (request, response) => {
    const path = requestedUrl(request).split('?')[0].replace(/^\/api\/v1\//, '/api/');
    const entryMethod = entryMethods.get(path);
    const checkout = enabled && checkoutPath.exec(path);
    const source = enabled && path === checkoutCss && request.method === 'GET' && URL.parse(request.headers.referer || '');
    const styles = source?.origin === publicOrigin && checkoutPath.test(source.pathname);
    const authorization = request.headers.authorization || '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    const api = path.startsWith('/api/');
    const demoApi = enabled && api && token.startsWith(bearerPrefix);
    const safariDemo = enabled && isSafariExtensionOrigin(request.headers.origin);
    // Preflight names the Authorization header but cannot include the demo token itself.
    const requestMethod = request.headers['access-control-request-method'];
    const requestedHeaders = (request.headers['access-control-request-headers'] || '').toLowerCase().split(/\s*,\s*/);
    const safariPreflight = safariDemo && api && !entryMethod && request.method === 'OPTIONS' &&
      ['GET', 'POST'].includes(requestMethod) && requestedHeaders.includes('authorization');
    if (!entryMethod && !checkout && !styles && !demoApi && !safariPreflight) return false;

    try {
      if (request.headers.host !== host) throw new AppError(421, 'host', 'Адрес не совпадает с адресом стенда.');
      if (styles) {
        const css = await readFile(join(root, 'demo', 'demo.css'));
        response.writeHead(200, { ...privateHeaders, 'Content-Type': 'text/css; charset=utf-8' });
        response.end(css);
        return true;
      }
      if (checkout) {
        if (!['GET', 'POST'].includes(request.method)) {
          return json(response, 405, { code: 'method', message: 'Метод недоступен.' }, { Allow: 'GET, POST' });
        }
        return await handleSession(request, response, checkout[1]);
      }

      allowExtension(request, response, safariDemo);
      if (safariPreflight) {
        response.writeHead(204, { ...privateHeaders, 'Access-Control-Allow-Methods': requestMethod,
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key', 'Access-Control-Max-Age': '300' });
        response.end();
        return true;
      }
      if (entryMethod) {
        if (request.method === 'OPTIONS') {
          response.writeHead(204, { ...privateHeaders, 'Access-Control-Allow-Methods': entryMethod + ', OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '300' });
          response.end();
          return true;
        }
        if (request.method !== entryMethod) {
          return json(response, 405, { code: 'method', message: 'Метод недоступен.' }, { Allow: entryMethod + ', OPTIONS' });
        }
        if (entryMethod === 'GET') return json(response, 200, { enabled });
        if (!enabled) return json(response, 404, { code: 'demo_unavailable', message: 'Демо-вход сейчас недоступен.' });
        const input = await readBody(request, 'json', 1024);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
          throw new AppError(400, 'invalid_input', 'Ожидается пустой JSON-объект.');
        }
        limitLogin(request.socket?.remoteAddress || 'unknown');
        return json(response, 200, newSession());
      }
      const sid = activeSid(token);
      if (!sid) throw new AppError(401, 'access_key', 'Откройте демо-вход заново.');
      return await handleSession(request, response, sid, token);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return json(response, error.status, { code: error.code, message: error.message },
        error.code === 'rate_limit' ? { 'Retry-After': '60' } : undefined);
    }
  };
}
