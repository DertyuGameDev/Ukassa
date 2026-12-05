import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { AppError } from './errors.mjs';
import { makeApplication } from './http.mjs';

const database = 'otmetka.sqlite';
const stateless = new Set(['/openapi.json', '/api/session', '/api/v1/session']);

function requestedUrl(request) {
  const url = new URL(request.url, 'https://request.invalid');
  const route = url.searchParams.get('__otmetka_path');
  if (route && url.pathname === '/api/index') {
    url.searchParams.delete('__otmetka_path');
    return route + url.search;
  }
  return request.url;
}

async function requestBody(request) {
  if (request.method !== 'POST') return Buffer.alloc(0);
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 12_000) {
      request.resume();
      throw new AppError(413, 'request_size', 'Слишком большой запрос.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function bufferResponse() {
  return {
    headers: {}, statusCode: 200, body: '', writableEnded: false,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers); },
    end(body = '') { this.body = body; this.writableEnded = true; }
  };
}

function failure(output, error) {
  if (!(error instanceof AppError)) console.error(JSON.stringify({ event: 'hosted_request', kind: error.name }));
  output.writeHead(error instanceof AppError ? error.status : 503, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
  });
  output.end(JSON.stringify(error instanceof AppError ? { code: error.code, message: error.message } : {
    code: 'storage', message: 'Хранилище тестового стенда недоступно. Повторите запрос.'
  }));
}

export function createHostedHandler(settings, state) {
  if (settings.mode !== 'fixture' || !settings.publicOrigin) throw new Error('Vercel requires a separate public fixture instance');
  const budgets = new Map();
  return async (request, output) => {
    try {
      const url = requestedUrl(request);
      const raw = await requestBody(request);
      const path = url.split('?')[0];
      const useSnapshot = !stateless.has(path);
      for (let attempt = 0; attempt < 4; attempt++) {
        const previous = useSnapshot ? await state.read() : null;
        const dir = await mkdtemp(join(tmpdir(), 'otmetka-hosted-'));
        const file = join(dir, database);
        let app;
        let next;
        const response = bufferResponse();
        try {
          if (previous) await writeFile(file, previous.data, { mode: 0o600 });
          app = makeApplication({ ...settings, dataDir: dir, origin: settings.publicOrigin,
            hostedCheckout: true, recheckInContext: true }, { budgets, embeddedFixture: true });
          const before = app.store.get('SELECT total_changes() AS count').count;
          const copy = Object.assign(Readable.from([raw]), { url, method: request.method, headers: request.headers,
            socket: request.socket });
          await app.handlePublic(copy, response);
          const changed = useSnapshot && app.store.get('SELECT total_changes() AS count').count !== before;
          if (changed) {
            app.store.cleanup(settings.retention);
            app.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
            next = await readFile(file);
          }
        } finally {
          app?.store.db.close();
          await rm(dir, { recursive: true, force: true });
        }
        // The MCP fixture changes only this SQLite snapshot, so a failed compare-and-swap is safe to retry.
        if (next && !await state.write(next, previous?.etag)) {
          await pause(20 * (attempt + 1));
          continue;
        }
        output.writeHead(response.statusCode, response.headers);
        return output.end(response.body);
      }
      throw new AppError(503, 'storage_busy', 'Стенд выполняет другой запрос. Повторите через несколько секунд.');
    } catch (error) { failure(output, error); }
  };
}
