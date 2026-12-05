import { getVercelOidcToken } from '@vercel/oidc';
import { get, put } from '@vercel/blob';
import { readSettings } from '../server/config.mjs';
import { createHostedHandler } from '../server/hosted.mjs';
import { blobState } from '../server/blob-state.mjs';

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

export default async function handle(request, response) {
  try {
    application ||= (async () => {
      const key = process.env.MODEL_URL === 'https://ai-gateway.vercel.sh/v1' ? getVercelOidcToken : undefined;
      const configuration = process.env.APP_BUSINESSES_JSON ? JSON.parse(process.env.APP_BUSINESSES_JSON) : undefined;
      const settings = await readSettings(process.env, { modelKey: key, configuration });
      settings.saveKnowledgeChunk = saveKnowledgeChunk;
      settings.loadKnowledgeChunk = loadKnowledgeChunk;
      return createHostedHandler(settings, blobState(settings.mode));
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
