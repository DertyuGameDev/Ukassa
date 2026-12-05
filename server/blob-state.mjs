import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { AppError } from './errors.mjs';

const bareTag = (tag) => tag?.replace(/^W\//, '').replace(/^"|"$/g, '');

export function blobState(mode) {
  const live = mode === 'live';
  const path = live ? 'official-test/state.json' : 'fixture/otmetka.sqlite';
  const credentials = process.env.BLOB_READ_WRITE_TOKEN ? { token:process.env.BLOB_READ_WRITE_TOKEN } : {};
  const options = { ...credentials, access: 'private' };

  async function read() {
    for (let attempt = 0; attempt < 3; attempt++) {
      let metadata;
      try { metadata = await head(path, { ...credentials, abortSignal: AbortSignal.timeout(6000) }); }
      catch (error) {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
      let blob;
      try {
        blob = await get(metadata.url, { ...options, useCache: false, abortSignal: AbortSignal.timeout(6000) });
      } catch (error) {
        if (attempt === 2 || !/Failed to fetch blob: (429|50[0234])\b/.test(error.message || '')) throw error;
        await pause(150 * (attempt + 1));
        continue;
      }
      const { etag } = metadata;
      if (!etag || !blob?.stream || bareTag(etag) !== bareTag(blob.blob?.etag)) {
        await blob?.stream?.cancel();
        await pause(120);
        continue;
      }
      const body = await new Response(blob.stream).arrayBuffer();
      if (!live) return { data: Buffer.from(body), etag };
      const { data, lease } = JSON.parse(Buffer.from(body).toString());
      return { data: data && Buffer.from(data, 'base64'), lease, etag };
    }
    throw busy('snapshot');
  }

  async function write(data, etag, lease = null) {
    const body = live ? JSON.stringify({ data: data?.toString('base64') || null, lease }) : data;
    try {
      const saved = await put(path, body, { ...options, allowOverwrite: !!etag, ...(etag && { ifMatch: etag }),
        contentType: live ? 'application/json' : 'application/vnd.sqlite3', abortSignal: AbortSignal.timeout(7000) });
      if (!saved.etag) throw new Error('Missing updated snapshot tag');
      return saved.etag;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError || (!etag && (await read()))) return null;
      throw error;
    }
  }

  function busy(stage) {
    console.warn(JSON.stringify({ event: 'hosted_storage_busy', stage }));
    return new AppError(503, 'storage_busy', 'Стенд выполняет другой запрос. Повторите через несколько секунд.');
  }

  async function acquire() {
    for (let attempt = 0; attempt < 6; attempt++) {
      const prior = await read();
      if (prior?.lease?.until > Date.now()) {
        await pause(180);
        continue;
      }
      const lease = { id: randomUUID(), until: Date.now() + 90_000 };
      let data = prior?.data;
      let etag = await write(data, prior?.etag, lease);
      if (!etag) {
        await pause(180);
        continue;
      }

      async function persist(next, hold) {
        if (lease.until <= Date.now()) throw busy('lease_expired');
        const tag = await write(next ?? data, etag, hold);
        if (!tag) throw busy('lease_write');
        etag = tag;
        data = next ?? data;
      }

      return { data, checkpoint: (next) => persist(next, lease), finish: (next) => persist(next, null) };
    }
    throw busy('lease_acquire');
  }

  return { read, write, ...(live && { acquire }) };
}
