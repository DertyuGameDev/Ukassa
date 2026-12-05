import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { BlobPreconditionFailedError, get, put } from '@vercel/blob';
import { AppError } from './errors.mjs';

const options = { access: 'private' };

export function blobState(mode) {
  const live = mode === 'live';
  const path = live ? 'official-test/state.json' : 'fixture/otmetka.sqlite';

  async function read() {
    const blob = await get(path, { ...options, useCache: false, abortSignal: AbortSignal.timeout(6000) });
    if (!blob) return null;
    if (!blob.stream || !blob.blob?.etag) throw new Error('Missing stand snapshot metadata');
    const body = await new Response(blob.stream).arrayBuffer();
    if (!live) return { data: Buffer.from(body), etag: blob.blob.etag };
    const { data, lease } = JSON.parse(Buffer.from(body).toString());
    return { data: data && Buffer.from(data, 'base64'), lease, etag: blob.blob.etag };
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

  const busy = () => new AppError(503, 'storage_busy', 'Стенд выполняет другой запрос. Повторите через несколько секунд.');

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
      if (!etag) continue;

      async function persist(next, hold) {
        if (lease.until <= Date.now()) throw busy();
        const tag = await write(next ?? data, etag, hold);
        if (!tag) throw busy();
        etag = tag;
        data = next ?? data;
      }

      return { data, checkpoint: (next) => persist(next, lease), finish: (next) => persist(next, null) };
    }
    throw busy();
  }

  return { read, write, ...(live && { acquire }) };
}
