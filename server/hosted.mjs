import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { AppError } from './errors.mjs';
import { makeApplication } from './http.mjs';
import { digest, telegramBridgePath, tokenPattern, yooKassaCallbackPath } from './config.mjs';
import { attachmentBodyLimit, conversationBodyLimit, historyBodyLimit } from './assistant.mjs';
import { KB_REQUEST_BYTES, KB_STYLE_REQUEST_BYTES, snapshotKnowledgeRevision } from './knowledge.mjs';
import { validOAuthBearer, validOAuthState } from './oauth.mjs';

const database = 'otmetka.sqlite';
const styleApiRoutes = ['/api/style/profile', '/api/style/rewrite'];
const stateless = new Set(['/', '/docs', '/docs.css', '/openapi.json', '/api/session', '/api/v1/session',
  '/api/attachment', '/api/v1/attachment', '/api/oauth/config', '/api/v1/oauth/config',
  yooKassaCallbackPath, '/auth/yookassa/complete', telegramBridgePath,
  ...styleApiRoutes, ...styleApiRoutes.map((path) => path.replace('/api/', '/api/v1/'))]);
const readOnlyPosts = new Set(['/api/recommendations', '/api/v1/recommendations', '/api/knowledge', '/api/v1/knowledge',
  '/api/knowledge/download', '/api/v1/knowledge/download', '/api/outreach', '/api/v1/outreach', '/api/conversation', '/api/v1/conversation',
  '/api/telegram/history', '/api/v1/telegram/history']);

export function requestedUrl(request) {
  const url = new URL(request.url, 'https://request.invalid');
  const route = url.searchParams.get('__otmetka_path');
  url.searchParams.delete('__otmetka_path');
  const path = route && url.pathname === '/api/index' ? route : url.pathname;
  const capture = url.searchParams.get('path');
  if (capture && '/' + capture.replace(/^\//, '') === path) url.searchParams.delete('path');
  return path + url.search;
}

async function requestBody(request, sizeLimit = 12_000) {
  if (request.method !== 'POST') return Buffer.alloc(0);
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > sizeLimit) {
      request.resume();
      throw new AppError(413, 'request_size', 'Слишком большой запрос.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function attachmentUsesKnowledge(request, raw) {
  if (request.method !== 'POST' || !request.headers['content-type']?.startsWith('application/json')) return false;
  try {
    return JSON.parse(raw.toString('utf8'))?.knowledgeRequired === true;
  } catch {
    return false;
  }
}

function bufferResponse() {
  return {
    headers: {}, statusCode: 200, body: '', writableEnded: false,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(body = '') { this.body = body; this.writableEnded = true; }
  };
}

function failure(output, error, stage) {
  if (!(error instanceof AppError)) {
    const message = String(error.message || '');
    const reason = /SQLite|database|constraint/i.test(message) ? 'database'
      : /Blob|storage/i.test(message) ? 'blob'
        : /permission|forbidden|unauthorized/i.test(message) ? 'access' : undefined;
    const frame = String(error.stack || '').split('\n').slice(1).find((line) => /\/server\/[a-z-]+\.mjs:\d+/.test(line));
    console.error(JSON.stringify({ event:'hosted_request', stage, kind:error.constructor?.name || error.name, reason,
      upstreamStatus:message.match(/Failed to fetch blob: (\d{3})/)?.[1],
      code:/^[A-Z_\d]{1,48}$/.test(error.code || '') ? error.code : undefined,
      detail:typeof error.errcode === 'number' ? error.errcode : undefined,
      frame:frame?.match(/\/server\/[a-z-]+\.mjs:\d+/)?.[0] }));
  }
  output.writeHead(error instanceof AppError ? error.status : 503, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
  });
  output.end(JSON.stringify(error instanceof AppError ? { code: error.code, message: error.message } : {
    code: 'storage', message: 'Хранилище тестового стенда недоступно. Повторите запрос.'
  }));
}

export function createHostedHandler(settings, state, { budgets = new Map(), knowledgeContexts = new Map() } = {}) {
  const official = settings.mode === 'live';
  if (!settings.publicOrigin || (official && !state.acquire)) throw new Error('Hosted store configuration is incomplete');
  return async (request, output) => {
    let stage = 'request';
    try {
      const url = requestedUrl(request);
      const path = url.split('?')[0];
      const route = path.replace(/^\/api\/v1\//, '/api/');
      const api = path.startsWith('/api/');
      const header = request.headers.authorization || '';
      const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
      const oauth = official && settings.oauth;
      const oauthBearer = validOAuthBearer(oauth, bearer);
      const authorized = oauthBearer || tokenPattern.test(bearer) && settings.credentials.has(digest(bearer));
      const oauthPost = request.method === 'POST' && ['/api/oauth/start', '/api/oauth/claim'].includes(route);
      const oauthCallback = request.method === 'GET' && path === yooKassaCallbackPath &&
        validOAuthState(oauth, new URL(url, settings.publicOrigin).searchParams.get('state'));
      const bodyLimit = oauthPost ? 1024
        : authorized && (path.endsWith('/attachment') || path.endsWith('/knowledge/index')) ? attachmentBodyLimit
        : authorized && path.endsWith('/recommendations') ? historyBodyLimit
        : authorized && route === '/api/conversation' ? conversationBodyLimit
        : authorized && path.endsWith('/knowledge/file') ? KB_REQUEST_BYTES
          : authorized && (styleApiRoutes.includes(route) || route === '/api/knowledge/style') ? KB_STYLE_REQUEST_BYTES : undefined;
      const raw = await requestBody(request, bodyLimit);
      const openOAuthWriter = oauthCallback || (oauth && oauthPost);
      const useSnapshot = openOAuthWriter || (oauthBearer && (['/api/session', '/api/attachment'].includes(route) || styleApiRoutes.includes(route))) ||
        (!stateless.has(path) && (!api || authorized)) ||
        (authorized && route === '/api/attachment' && attachmentUsesKnowledge(request, raw));
      const writeApi = api && request.method === 'POST' && !stateless.has(path) && !readOnlyPosts.has(path);
      const knowledgeIndexAttempt = route === '/api/knowledge/index' ? {} : undefined;
      const knowledgeStyleAttempt = route === '/api/knowledge/style' ? {} : undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        const dir = await mkdtemp(join(tmpdir(), 'otmetka-hosted-'));
        const file = join(dir, database);
        let previous;
        let lease;
        let app;
        let next;
        const response = bufferResponse();
        try {
          stage = 'snapshot';
          if (official && useSnapshot && (openOAuthWriter || writeApi)) lease = await state.acquire();
          previous = lease || (useSnapshot ? await state.read() : null);
          if (previous?.data) await writeFile(file, previous.data, { mode: 0o600 });
          async function snapshot() {
            app.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            return readFile(file);
          }
          async function verifyKnowledgeRevision(org, revision) {
            try {
              const latest = await state.read();
              if (latest?.etag === previous?.etag) return true;
              if (!latest?.data) return revision === undefined;
              if (previous?.data && latest.data.equals(previous.data)) return true;
              const latestFile = join(dir, 'knowledge-current.sqlite');
              await writeFile(latestFile, latest.data, { mode: 0o600 });
              const db = new DatabaseSync(latestFile, { readOnly: true });
              try { return snapshotKnowledgeRevision(db, org) === revision; }
              finally { db.close(); }
            } catch (error) {
              console.error(JSON.stringify({ event: 'knowledge_revision_unavailable', kind: error.name }));
              throw new AppError(503, 'storage', 'Не удалось сверить версию базы. Повторите запрос.');
            }
          }
          const oidc = request.headers['x-vercel-oidc-token'];
          const model = settings.model.url === 'https://ai-gateway.vercel.sh/v1' && typeof settings.model.key === 'function' &&
            typeof oidc === 'string' ? { ...settings.model, key: oidc } : settings.model;
          stage = 'application';
          app = makeApplication({ ...settings, dataDir: dir, origin: settings.publicOrigin,
            model, hostedCheckout: !official, recheckInContext: true,
            ...(lease && { beforeMcpCreate: async () => lease.checkpoint(await snapshot()) })
          }, { budgets, embeddedFixture: !official, knowledgeContexts, knowledgeIndexAttempt, knowledgeStyleAttempt,
            ...(useSnapshot && !lease && { verifyKnowledgeRevision }) });
          const before = app.store.get('SELECT total_changes() AS count').count;
          if (lease) app.store.expireSends(Date.now() - settings.mcpTimeout - 10_000);
          const copy = Object.assign(Readable.from([raw]), { url, method: request.method, headers: request.headers,
            socket: request.socket });
          stage = 'handler';
          await app.handlePublic(copy, response);
          stage = 'persist';
          const changed = useSnapshot && app.store.get('SELECT total_changes() AS count').count !== before;
          if (changed) {
            app.store.cleanup(settings.retention);
            next = await snapshot();
          }
          if (lease) {
            await lease.finish(next);
            lease = null;
          }
        } finally {
          app?.store.db.close();
          await rm(dir, { recursive: true, force: true });
          await lease?.finish().catch(() => {});
        }
        // The MCP fixture changes only this SQLite snapshot, so a failed compare-and-swap is safe to retry.
        if (!official && next && !await state.write(next, previous?.etag)) {
          await pause(20 * (attempt + 1));
          continue;
        }
        output.writeHead(response.statusCode, response.headers);
        return output.end(response.body);
      }
      throw new AppError(503, 'storage_busy', 'Стенд выполняет другой запрос. Повторите через несколько секунд.');
    } catch (error) { failure(output, error, stage); }
  };
}
