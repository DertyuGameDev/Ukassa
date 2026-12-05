import { setTimeout as pause } from 'node:timers/promises';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { snapshotBusy, snapshotState } from './snapshot-state.mjs';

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
    throw snapshotBusy('snapshot');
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

  return snapshotState(mode, read, write);
}
