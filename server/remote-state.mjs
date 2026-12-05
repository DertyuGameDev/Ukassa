import { tokenPattern } from './config.mjs';
import { AppError } from './errors.mjs';
import { snapshotState } from './snapshot-state.mjs';

const octets = 'application/octet-stream';
const timeout = 8_000;

function remoteError(code) {
  return Object.assign(new Error('Remote state request failed'), { code });
}

function knowledgePath(shop, file, offset, demo) {
  const allowedShop = demo === undefined ? /^[1-9]\d{0,14}$/.test(shop) : shop === 'fixture-' + demo;
  if (!allowedShop || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(file) ||
      !Number.isSafeInteger(offset) || offset < 0) throw remoteError('REMOTE_STATE_CHUNK_PATH');
  return '/private/state/knowledge/' + shop + '/' + file + '/' + offset;
}

function hasTag(reply) { return typeof reply?.etag === 'string' && reply.etag.length > 0; }

async function decode(response) {
  try { return await response.json(); }
  catch { throw remoteError('REMOTE_STATE_INVALID_RESPONSE'); }
}

export function remoteState(base, key, mode, { demo } = {}) {
  const url = URL.parse(base);
  const loopback = url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !loopback) || url.username || url.password || url.search || url.hash ||
      typeof key !== 'string' || key.length < 32 || !tokenPattern.test(key)) {
    throw new Error('Remote snapshot storage requires an authenticated HTTPS endpoint');
  }
  if (demo !== undefined && (mode !== 'fixture' || typeof demo !== 'string' || !/^[a-f0-9]{32}$/.test(demo))) {
    throw remoteError('REMOTE_STATE_DEMO_PATH');
  }
  const endpoint = url.href.replace(/\/+$/, '');
  const snapshotPath = demo === undefined ? '/private/state/snapshot' : '/private/state/demo/' + demo;

  async function send(path, method, alternate, body, type) {
    let response;
    try {
      response = await fetch(endpoint + path, {
        method, body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
        headers: { Authorization: 'Bearer ' + key, ...(type && { 'Content-Type': type }) }
      });
    } catch (error) {
      throw remoteError(error.name === 'TimeoutError' ? 'REMOTE_STATE_TIMEOUT' : 'REMOTE_STATE_CONNECTION');
    }
    if (response.ok || response.status === alternate) return response;
    await response.body?.cancel().catch(() => {});
    throw remoteError('REMOTE_STATE_HTTP_' + response.status);
  }

  async function read() {
    const response = await send(snapshotPath, 'GET', 404);
    if (response.status === 404) {
      if (/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
        const problem = await decode(response).catch(() => null);
        if (problem?.code === 'snapshot_missing') return null;
      } else {
        await response.body?.cancel().catch(() => {});
      }
      throw remoteError('REMOTE_STATE_HTTP_404');
    }
    const value = await decode(response);
    if (!hasTag(value)) throw remoteError('REMOTE_STATE_INVALID_RESPONSE');
    const { data, lease, etag } = value;
    if ((data !== null && (typeof data !== 'string' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))) ||
        (lease !== null && (typeof lease?.id !== 'string' || !Number.isSafeInteger(lease.until)))) {
      throw remoteError('REMOTE_STATE_INVALID_RESPONSE');
    }
    return { data: data === null ? null : Buffer.from(data, 'base64'), lease, etag };
  }

  async function write(data, etag, lease = null) {
    const body = JSON.stringify({ data: data?.toString('base64') ?? null, lease, ...(etag && { etag }) });
    const response = await send(snapshotPath, 'PUT', 412, body, 'application/json');
    if (response.status === 412) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const result = await decode(response);
    if (!hasTag(result)) throw remoteError('REMOTE_STATE_INVALID_RESPONSE');
    return result.etag;
  }

  async function loadKnowledgeChunk(shop, file, offset) {
    const response = await send(knowledgePath(shop, file, offset, demo), 'GET', 404);
    if (response.status !== 404) return Buffer.from(await response.arrayBuffer());
    await response.body?.cancel().catch(() => {});
    return null;
  }

  async function saveKnowledgeChunk(shop, file, offset, bytes) {
    const response = await send(knowledgePath(shop, file, offset, demo), 'PUT', 409, bytes, octets);
    if (response.status === 409) {
      const error = await decode(response).catch(() => null);
      if (demo !== undefined && ['demo_storage_limit', 'demo_file_limit', 'demo_session_missing'].includes(error?.code)) {
        throw new AppError(409, error.code, error.message);
      }
      throw new AppError(409, 'file_offset', 'Начните загрузку файла заново.');
    }
    await response.body?.cancel().catch(() => {});
  }

  const state = snapshotState(mode, read, write);
  return { ...state, loadKnowledgeChunk, saveKnowledgeChunk };
}
