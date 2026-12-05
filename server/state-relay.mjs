import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { link, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from './errors.mjs';
import { KB_CHUNK_BYTES, KB_MAX_FILE } from './knowledge.mjs';

const snapshotMaxBytes = 32 * 1024 * 1024;
const snapshotBase64Max = Math.ceil(snapshotMaxBytes / 3) * 4;
export const STATE_SNAPSHOT_REQUEST_BYTES = snapshotBase64Max + 1024;
export const STATE_CHUNK_REQUEST_BYTES = KB_CHUNK_BYTES;

const shopPattern = '[1-9][0-9]{0,14}';
const uuidPattern = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const offsetPattern = '0|[1-9][0-9]{0,7}';
export const STATE_CHUNK_PATH = new RegExp(
  `^/private/state/knowledge/(${shopPattern})/(${uuidPattern})/(${offsetPattern})$`
);
const shopId = new RegExp(`^${shopPattern}$`);
const chunkId = z.uuid();
const snapshotInput = z.strictObject({
  data: z.string().max(snapshotBase64Max).nullable(),
  lease: z.strictObject({ id: z.uuid(), until: z.number().int().positive() }).nullable(),
  etag: z.string().min(1).max(128).optional()
});

function invalidState() {
  return new AppError(400, 'state_input', 'Проверьте параметры снимка хранилища.');
}

function invalidChunk() {
  return new AppError(400, 'file_chunk', 'Проверьте параметры части файла.');
}

async function syncDirectory(directory) {
  const descriptor = await open(directory, 'r');
  try {
    await descriptor.sync();
  } finally {
    await descriptor.close();
  }
}

export class StateRelay {
  constructor(dataDir) {
    this.dataDir = resolve(dataDir);
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    chmodSync(this.dataDir, 0o700);
    const databasePath = join(this.dataDir, 'relay.sqlite');
    this.db = new DatabaseSync(databasePath);
    try {
      chmodSync(databasePath, 0o600);
      this.db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS snapshot (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data BLOB, lease TEXT, etag TEXT NOT NULL
        ) STRICT;`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  async read() {
    const row = this.db.prepare('SELECT data, lease, etag FROM snapshot WHERE id = 1').get();
    if (!row) return null;
    return {
      data: row.data === null ? null : Buffer.from(row.data).toString('base64'),
      lease: row.lease === null ? null : JSON.parse(row.lease),
      etag: row.etag
    };
  }

  async write(input) {
    const parsed = snapshotInput.safeParse(input);
    if (!parsed.success) throw invalidState();
    const { data, lease, etag } = parsed.data;
    const bytes = data === null ? null : Buffer.from(data, 'base64');
    if (bytes && (bytes.length > snapshotMaxBytes || bytes.toString('base64') !== data)) throw invalidState();
    const nextTag = randomUUID();
    const leaseValue = lease === null ? null : JSON.stringify(lease);
    const result = etag === undefined
      ? this.db.prepare('INSERT INTO snapshot VALUES (1, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
        .run(bytes, leaseValue, nextTag)
      : this.db.prepare('UPDATE snapshot SET data = ?, lease = ?, etag = ? WHERE id = 1 AND etag = ?')
        .run(bytes, leaseValue, nextTag, etag);
    if (!result.changes) throw new AppError(412, 'state_conflict', 'Снимок хранилища уже изменился.');
    return { etag: nextTag };
  }

  chunkPath(shop, id, offset) {
    if (typeof shop !== 'string' || !shopId.test(shop) || !chunkId.safeParse(id).success ||
        !Number.isInteger(offset) || offset < 0 || offset >= KB_MAX_FILE || offset % KB_CHUNK_BYTES) {
      throw invalidChunk();
    }
    // UUIDs differing only by case remain separate on case-insensitive volumes.
    const directoryId = Buffer.from(id, 'ascii').toString('hex');
    return join(this.dataDir, 'knowledge', shop, directoryId, String(offset));
  }

  async loadChunk(shop, id, offset) {
    const path = this.chunkPath(shop, id, offset);
    try {
      return await readFile(path);
    } catch (error) {
      if (error.code === 'ENOENT') throw new AppError(404, 'file_missing', 'Часть файла не найдена.');
      throw error;
    }
  }

  async saveChunk(shop, id, offset, bytes) {
    const path = this.chunkPath(shop, id, offset);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > STATE_CHUNK_REQUEST_BYTES) throw invalidChunk();
    const directory = dirname(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID();
    const descriptor = await open(temporary, 'wx', 0o600);
    try {
      try {
        await descriptor.writeFile(bytes);
        await descriptor.sync();
      } finally {
        await descriptor.close();
      }
      try {
        await link(temporary, path);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!(await readFile(path)).equals(bytes)) {
          throw new AppError(409, 'file_chunk_conflict', 'Часть файла уже сохранена с другим содержимым.');
        }
      }
      for (let parent = directory; parent !== this.dataDir; parent = dirname(parent)) {
        await syncDirectory(parent);
      }
      await syncDirectory(this.dataDir);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
