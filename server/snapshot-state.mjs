import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { AppError } from './errors.mjs';

export function snapshotBusy(stage) {
  console.warn(JSON.stringify({ event: 'hosted_storage_busy', stage }));
  return new AppError(503, 'storage_busy', 'Стенд выполняет другой запрос. Повторите через несколько секунд.');
}

export function snapshotState(mode, read, write) {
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
        if (lease.until <= Date.now()) throw snapshotBusy('lease_expired');
        const tag = await write(next ?? data, etag, hold);
        if (!tag) throw snapshotBusy('lease_write');
        etag = tag;
        data = next ?? data;
      }

      return { data, checkpoint: (next) => persist(next, lease), finish: (next) => persist(next, null) };
    }
    throw snapshotBusy('lease_acquire');
  }

  return { read, write, ...(mode === 'live' && { acquire }) };
}
