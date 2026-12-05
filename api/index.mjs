import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { readSettings } from '../server/config.mjs';
import { createHostedHandler } from '../server/hosted.mjs';

const statePath = 'fixture/otmetka.sqlite';
const blobOptions = { access: 'private' };
const state = {
  async read() {
    const blob = await get(statePath, { ...blobOptions, useCache: false, abortSignal: AbortSignal.timeout(6000) });
    if (!blob) return null;
    if (!blob.stream || !blob.blob?.etag) throw new Error('Missing fixture snapshot metadata');
    const data = Buffer.from(await new Response(blob.stream).arrayBuffer());
    return { data, etag: blob.blob.etag };
  },
  async write(data, etag) {
    try {
      await put(statePath, data, { ...blobOptions, allowOverwrite: !!etag, ...(etag && { ifMatch: etag }),
        contentType: 'application/vnd.sqlite3', abortSignal: AbortSignal.timeout(7000) });
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError || (!etag && (await this.read()))) return false;
      throw error;
    }
  }
};

let application;
export default async function handle(request, response) {
  try {
    application ||= (async () => {
      const environment = { ...process.env };
      if (environment.MODEL_URL === 'https://ai-gateway.vercel.sh/v1') {
        environment.MODEL_API_KEY ||= process.env.VERCEL_OIDC_TOKEN;
      }
      return createHostedHandler(await readSettings(environment), state);
    })();
    const run = await application;
    await run(request, response);
  } catch (error) {
    console.error(JSON.stringify({ event: 'hosted_startup', kind: error.name,
      gatewayAuth: Boolean(process.env.VERCEL_OIDC_TOKEN), storageConfigured: Boolean(process.env.BLOB_READ_WRITE_TOKEN) }));
    response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ code: 'hosted_config', message: 'Проверьте конфигурацию HTTPS-стенда.' }));
  }
}
