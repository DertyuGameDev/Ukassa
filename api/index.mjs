import { getVercelOidcToken } from '@vercel/oidc';
import { get, put } from '@vercel/blob';
import { getCache } from '@vercel/functions';
import { digest, readSettings } from '../server/config.mjs';
import { createHostedHandler, requestedUrl } from '../server/hosted.mjs';
import { blobState } from '../server/blob-state.mjs';
import { createDemoHandler } from '../server/demo-hosted.mjs';
import { remoteState } from '../server/remote-state.mjs';
import { AppError } from '../server/errors.mjs';
import { readBody } from '../server/http.mjs';
import { createRelayLocation, relayProof, relayRegistrationPath } from '../server/relay-location.mjs';

let application;
const knowledgePath = (shop, file, offset) => `watson/knowledge/${shop}/${file}/${offset}`;
const privateBlob = { access:'private', ...(process.env.BLOB_READ_WRITE_TOKEN && { token:process.env.BLOB_READ_WRITE_TOKEN }) };

async function loadKnowledgeChunk(shop, file, offset) {
  const blob = await get(knowledgePath(shop, file, offset), { ...privateBlob, useCache:false,
    abortSignal:AbortSignal.timeout(8000) });
  return blob?.stream ? Buffer.from(await new Response(blob.stream).arrayBuffer()) : null;
}

async function saveKnowledgeChunk(shop, file, offset, bytes) {
  try {
    await put(knowledgePath(shop, file, offset), bytes, { ...privateBlob, allowOverwrite:false,
      contentType:'application/octet-stream', abortSignal:AbortSignal.timeout(8000) });
  } catch (error) {
    const stored = await loadKnowledgeChunk(shop, file, offset).catch(() => null);
    if (!stored?.equals(bytes)) throw error;
  }
}

function relayLocation(stateUrl, key, publicOrigin) {
  if (process.env.WATSON_RELAY_DISCOVERY !== '1') return;
  const cache = getCache({ namespace: 'watson-relay-v1', keyHashFunction: (key) => key });
  const cacheKey = relayProof(digest(key), publicOrigin, 'published-address');
  return createRelayLocation({
    key, fallback: new URL(stateUrl).origin,
    read: () => cache.get(cacheKey),
    async write(origin) {
      await cache.set(cacheKey, origin, { ttl: 3_600, name: 'Watson relay address' });
      if (await cache.get(cacheKey) !== origin) throw new Error('Relay location was not stored');
    }
  });
}

async function updateRelay(request, response, relay, publicOrigin) {
  try {
    if (request.headers.host !== new URL(publicOrigin).host || request.headers.origin || request.method !== 'PUT') {
      throw new AppError(404, 'route_missing', 'Операция недоступна.');
    }
    relay.authorize(request.headers.authorization);
    await relay.publish(await readBody(request, 'json', 320));
    response.writeHead(204, { 'Cache-Control': 'no-store' });
    response.end();
  } catch (error) {
    const known = error instanceof AppError;
    response.writeHead(known ? error.status : 503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ code: known ? error.code : 'relay_registry' }));
  }
}

function applicationFor(base, stateUrl, stateKey, discoveredOrigin) {
  const originalOrigin = stateUrl && new URL(stateUrl).origin;
  const relayUrl = (value) => discoveredOrigin && value && new URL(value).origin === originalOrigin
    ? new URL(value).href.replace(originalOrigin, discoveredOrigin) : value;
  const telegram = base.telegramHistory;
  const settings = { ...base, model: { ...base.model, codexUrl: relayUrl(base.model.codexUrl) },
    telegramHistory: telegram?.remote
      ? { ...telegram, remote: { ...telegram.remote, url: relayUrl(telegram.remote.url) } } : telegram };
  const endpoint = relayUrl(stateUrl);
  const state = endpoint ? remoteState(endpoint, stateKey, settings.mode) : blobState(settings.mode);
  settings.saveKnowledgeChunk = state.saveKnowledgeChunk || saveKnowledgeChunk;
  settings.loadKnowledgeChunk = state.loadKnowledgeChunk || loadKnowledgeChunk;
  const hosted = createHostedHandler(settings, state);
  const demo = createDemoHandler(settings, process.env.APP_DEMO_SECRET && endpoint ? {
    secret: process.env.APP_DEMO_SECRET,
    stateFor: (sid) => remoteState(endpoint, stateKey, 'fixture', { demo: sid })
  } : undefined);
  return async (request, response) => {
    if (!await demo(request, response)) await hosted(request, response);
  };
}

export default async function handle(request, response) {
  try {
    application ||= (async () => {
      const key = process.env.MODEL_URL === 'https://ai-gateway.vercel.sh/v1' ? getVercelOidcToken : undefined;
      const configuration = process.env.APP_BUSINESSES_JSON ? JSON.parse(process.env.APP_BUSINESSES_JSON) : undefined;
      const settings = await readSettings(process.env, { modelKey: key, configuration });
      const { WATSON_STATE_URL: stateUrl, WATSON_STATE_BRIDGE_KEY: stateKey } = process.env;
      const relay = relayLocation(stateUrl, stateKey, settings.publicOrigin);
      if (!relay) return applicationFor(settings, stateUrl, stateKey);
      let activeOrigin;
      let run;
      return async (req, res) => {
        if (requestedUrl(req) === relayRegistrationPath) return updateRelay(req, res, relay, settings.publicOrigin);
        const origin = await relay.current();
        if (!run || activeOrigin !== origin) {
          run = applicationFor(settings, stateUrl, stateKey, origin);
          activeOrigin = origin;
        }
        await run(req, res);
      };
    })();
    const run = await application;
    await run(request, response);
  } catch (error) {
    console.error(JSON.stringify({ event: 'hosted_startup', kind: error.name, code: error.code,
      storageConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN) }));
    response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ code: 'hosted_config', message: 'Проверьте конфигурацию HTTPS-стенда.' }));
  }
}
