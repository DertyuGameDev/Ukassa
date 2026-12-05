import { createHash } from 'node:crypto';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const replayPattern = /^[A-Za-z0-9._:-]{1,128}$/;

export class OtmetkaApiError extends Error {
  constructor(status, code, message, retryAfterSeconds = null) {
    super(message);
    this.name = 'OtmetkaApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createChatId(channel, externalId) {
  if (typeof channel !== 'string' || !channel.trim() || channel.includes(':') ||
      typeof externalId !== 'string' || !externalId.trim()) {
    throw new TypeError('Pass a channel without colons and a non-empty external ID.');
  }
  return createHash('sha256').update(channel + ':' + externalId, 'utf8').digest('hex');
}

function originFrom(value) {
  const url = new URL(value);
  const supported = url.protocol === 'https:' || (url.protocol === 'http:' && localHosts.has(url.hostname));
  if (!supported || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('baseUrl must be an HTTPS origin or a local HTTP origin.');
  }
  return url.origin;
}

function retryAfter(header) {
  if (header === null) return null;
  if (/^\d+$/.test(header)) {
    const seconds = Number(header);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }
  const time = Date.parse(header);
  return Number.isFinite(time) ? Math.max(0, Math.ceil((time - Date.now()) / 1000)) : null;
}

export class OtmetkaClient {
  #origin;
  #apiKey;
  #timeout;
  #fetch;

  constructor({ baseUrl, apiKey, timeoutMs = 65_000, fetch: fetchImpl = globalThis.fetch }) {
    this.#origin = originFrom(baseUrl);
    if (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[A-Za-z0-9._-]{16,200}$/.test(apiKey))) {
      throw new TypeError('apiKey must be an Otmetka application access key.');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
      throw new RangeError('timeoutMs must be between 1 and 300000.');
    }
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch must be a function.');
    this.#apiKey = apiKey;
    this.#timeout = timeoutMs;
    this.#fetch = fetchImpl;
  }

  health(options) { return this.#request('/healthz', options); }
  openapi(options) { return this.#request('/openapi.json', options); }
  session(options) { return this.#request('/api/v1/session', options); }
  context(body, options) { return this.#post('/api/v1/context', body, options); }
  conversation(body, options) { return this.#post('/api/v1/conversation', body, options); }
  createWritingStyle(body, options) { return this.#post('/api/v1/style/profile', body, options); }
  rewriteInStyle(body, options) { return this.#post('/api/v1/style/rewrite', body, options); }
  knowledge(body, options) { return this.#post('/api/v1/knowledge', body, options); }
  updateWritingStyle(body, options) { return this.#post('/api/v1/knowledge/style', body, options); }
  registerKnowledge(body, options) { return this.#post('/api/v1/knowledge/register', body, options); }
  uploadKnowledgeChunk(body, options) { return this.#post('/api/v1/knowledge/file', body, options); }
  analyze(body, options) { return this.#post('/api/v1/analyze', body, options, true); }
  confirm(body, options) { return this.#post('/api/v1/confirm', body, options, true); }
  check(body, options) { return this.#post('/api/v1/check', body, options); }

  getOrder({ org, chat, orderId }, options) {
    const query = new URLSearchParams({ org, chat });
    return this.#request('/api/v1/orders/' + encodeURIComponent(orderId) + '?' + query, options);
  }

  usage({ org, month }, options) {
    const query = new URLSearchParams({ org });
    if (month !== undefined) query.set('month', month);
    return this.#request('/api/v1/usage?' + query, options);
  }

  async #post(path, body, options, replayable = false) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('A request body object is required.');
    }
    return this.#request(path, options, body, replayable);
  }

  async #request(path, { signal, idempotencyKey } = {}, body, replayable = false) {
    const headers = { accept: 'application/json' };
    if (this.#apiKey && path.startsWith('/api/v1/')) headers.authorization = 'Bearer ' + this.#apiKey;
    if (idempotencyKey !== undefined) {
      if (!replayable || typeof idempotencyKey !== 'string' || !replayPattern.test(idempotencyKey)) {
        throw new TypeError('Use a valid idempotencyKey with analyze or confirm.');
      }
      headers['idempotency-key'] = idempotencyKey;
    }
    const deadline = AbortSignal.timeout(this.#timeout);
    const options = { method: 'GET', headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      options.method = 'POST';
      options.body = JSON.stringify(body);
    }
    const response = await this.#fetch(new URL(path, this.#origin), options);
    const data = await response.json().catch((error) => {
      if (options.signal.aborted) throw options.signal.reason;
      if (response.ok) throw new OtmetkaApiError(response.status, 'invalid_response', 'Отметка вернула некорректный JSON.');
      return null;
    });
    if (!response.ok) {
      throw new OtmetkaApiError(response.status, typeof data?.code === 'string' ? data.code : 'http_error',
        typeof data?.message === 'string' ? data.message : 'Запрос к Отметке завершился ошибкой.',
        retryAfter(response.headers.get('retry-after')));
    }
    return data;
  }
}
