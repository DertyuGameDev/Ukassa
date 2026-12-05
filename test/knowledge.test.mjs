import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Knowledge, KB_CHUNK_BYTES } from '../server/knowledge.mjs';
import { Store } from '../server/store.mjs';

test('company files, index and payment automation belong to the registered Shop ID', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-knowledge-test-'));
  const settings = { mode:'live', model:{ provider:'fixture' }, dataDir };
  const store = new Store(settings);
  const kb = new Knowledge(store, settings);
  const a = { id:'kurs', storeRef:'111111' };
  const b = { id:'studio', storeRef:'222222' };
  try {
    assert.equal(kb.status(a).ready, false);
    assert.throws(() => kb.register(a, b.storeRef), { code:'shop_scope' });
    kb.register(a, a.storeRef);
    kb.register(b, b.storeRef);
    const docs = Buffer.from('Правила переноса занятий. Запись переносится за сутки.');
    const doc = { id:randomUUID(), name:'Правила.txt', mime:'text/plain', size:docs.length, offset:0, data:docs.toString('base64') };
    assert.deepEqual(await kb.upload(a, doc), { received:docs.length, complete:true });
    assert.equal(kb.status(a).ready, true);
    assert.equal(kb.status(b).ready, false);
    assert.deepEqual(kb.sources(b, 'перенос занятий'), []);
    assert.match(kb.sources(a, 'перенос занятий')[0].excerpt, /за сутки/);
    assert.match((await kb.compile(a)).guide, /Правила/);
    assert.equal(kb.update(a, { autoDraft:true, autoPay:true }).autoPay, true);
    assert.equal(kb.status(b).autoPay, false);

    const binary = Buffer.alloc(KB_CHUNK_BYTES + 42, 17);
    const upload = { id:randomUUID(), name:'backup.unrecognized', mime:'application/octet-stream', size:binary.length };
    const first = { ...upload, offset:0, data:binary.subarray(0, KB_CHUNK_BYTES).toString('base64') };
    const last = { ...upload, offset:KB_CHUNK_BYTES, data:binary.subarray(KB_CHUNK_BYTES).toString('base64') };
    await assert.rejects(kb.upload(a, last), { code:'file_offset' });
    assert.equal((await kb.upload(a, first)).complete, false);
    assert.equal((await kb.upload(a, first)).received, KB_CHUNK_BYTES);
    assert.equal((await kb.upload(a, last)).complete, true);
    const persisted = await readFile(join(dataDir, 'knowledge', a.storeRef, upload.id, String(KB_CHUNK_BYTES)));
    assert.deepEqual(persisted, binary.subarray(KB_CHUNK_BYTES));
    assert.equal(kb.details(a).files.find(({ id }) => id === upload.id).indexed, 0);
    assert.equal(kb.details(b).files.length, 0);
  } finally {
    store.db.close();
    await rm(dataDir, { recursive:true, force:true });
  }
});
