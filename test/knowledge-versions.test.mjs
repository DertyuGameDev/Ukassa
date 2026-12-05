import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Knowledge, KB_CHUNK_BYTES } from '../server/knowledge.mjs';
import { Store } from '../server/store.mjs';

test('legacy knowledge versions remain scoped, downloadable and recoverable', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-knowledge-versions-'));
  const chunks = new Map();
  const key = (shop, version, offset) => [shop, version, offset].join('/');
  const settings = { mode: 'live', model: { provider: 'fixture' }, dataDir,
    saveKnowledgeChunk: async (shop, version, offset, bytes) => {
      chunks.set(key(shop, version, offset), bytes);
    },
    loadKnowledgeChunk: async (shop, version, offset) => chunks.get(key(shop, version, offset)) };
  const org = { id: 'courses', storeRef: '111111' };
  const other = { id: 'studio', storeRef: '222222' };
  const original = randomUUID();
  const replacement = randomUUID();
  const originalBytes = Buffer.from('Запись переносится за сутки.');
  let store = new Store(settings);
  try {
    store.run('INSERT INTO knowledge_shops (shop_ref, org) VALUES (?, ?)', org.storeRef, org.id);
    store.run('INSERT INTO knowledge_files VALUES (?,?,?,?,?,?,?,?)',
      org.storeRef, original, 'Правила.txt', 'text/plain', originalBytes.length, originalBytes.length,
      originalBytes.toString(), Date.now());
    chunks.set(key(org.storeRef, original, 0), originalBytes);

    let knowledge = new Knowledge(store, settings);
    knowledge.register(other, other.storeRef);
    const manage = (action, version) => knowledge.manage(org, { sourceId: original, action, version });
    assert.equal(knowledge.details(org).sources[0].activeId, original);
    assert.deepEqual(knowledge.status(org).sourceNames, ['Правила.txt']);
    assert.ok((await knowledge.compile(org)).guide);

    const newText = Buffer.from('Запись переносится за два дня.');
    const first = Buffer.alloc(KB_CHUNK_BYTES, 32);
    newText.copy(first);
    const last = Buffer.from('Конец');
    const upload = { id: replacement, replace: original, name: 'Правила 2027.txt',
      mime: 'text/plain', size: first.length + last.length, offset: 0, data: first.toString('base64') };
    await assert.rejects(knowledge.upload(other, upload), { code: 'source_missing' });
    await knowledge.upload(org, upload);
    assert.throws(() => manage('activate', replacement), { code: 'version_missing' });
    await assert.rejects(knowledge.download(org, { id: replacement, offset: 0 }), { code: 'file_missing' });
    assert.match(knowledge.sources(org)[0].excerpt, /за сутки/);

    await knowledge.upload(org, { ...upload, offset: KB_CHUNK_BYTES, data: last.toString('base64') });
    assert.equal(knowledge.details(org).guide, '');
    assert.match(knowledge.sources(org)[0].excerpt, /за два дня/);
    const source = knowledge.details(org).sources[0];
    assert.equal(source.activeId, replacement);
    assert.deepEqual(source.versions.map(({ id }) => id), [replacement, original]);
    assert.deepEqual(knowledge.details(org).files.map(({ id }) => id), [replacement]);

    const downloadedFirst = await knowledge.download(org, { id: replacement, offset: 0 });
    const downloadedLast = await knowledge.download(org, { id: replacement, offset: downloadedFirst.received });
    assert.equal(downloadedFirst.complete, false);
    assert.equal(downloadedLast.complete, true);
    assert.deepEqual(Buffer.from(downloadedFirst.data, 'base64'), first);
    assert.deepEqual(Buffer.from(downloadedLast.data, 'base64'), last);
    await assert.rejects(knowledge.download(other, { id: replacement, offset: 0 }), { code: 'file_missing' });
    assert.throws(() => knowledge.manage(other, { sourceId: original, action: 'delete' }), { code: 'source_missing' });

    assert.equal(manage('activate', original).sources[0].activeId, original);
    assert.match(knowledge.sources(org)[0].excerpt, /за сутки/);
    assert.ok((await knowledge.compile(org)).guide);
    const disabled = manage('disable');
    assert.equal(disabled.ready, false);
    assert.equal(disabled.guide, '');
    assert.deepEqual(disabled.files, []);
    assert.deepEqual(knowledge.sources(org), []);
    assert.equal(manage('enable').ready, true);
    assert.equal(manage('delete').sources[0].deleted, true);
    assert.equal(knowledge.status(org).ready, false);
    assert.throws(() => manage('enable'), { code: 'source_deleted' });
    const downloadedOriginal = await knowledge.download(org, { id: original, offset: 0 });
    assert.deepEqual(Buffer.from(downloadedOriginal.data, 'base64'), originalBytes);

    store.db.close();
    store = new Store(settings);
    knowledge = new Knowledge(store, settings);
    assert.equal(knowledge.details(org).sources[0].deleted, true);
    assert.equal(manage('restore').ready, true);
    assert.equal(manage('activate', replacement).sources[0].activeId, replacement);
    assert.deepEqual(knowledge.status(org).sourceNames, ['Правила 2027.txt']);
  } finally {
    store.db.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('concurrent uploads cannot overwrite a version chunk', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-knowledge-chunk-'));
  const settings = { mode: 'live', model: { provider: 'fixture' }, dataDir };
  const store = new Store(settings);
  const knowledge = new Knowledge(store, settings);
  const org = { id: 'courses', storeRef: '111111' };
  try {
    knowledge.register(org, org.storeRef);
    const file = { id: randomUUID(), name: 'catalog.txt', mime: 'text/plain', size: 3, offset: 0 };
    const inputs = ['one', 'two'].map((value) => ({ ...file, data: Buffer.from(value).toString('base64') }));
    const outcomes = await Promise.allSettled(inputs.map((input) => knowledge.upload(org, input)));
    const winner = outcomes.findIndex(({ status }) => status === 'fulfilled');
    assert.notEqual(winner, -1);
    assert.equal(outcomes[1 - winner].reason?.code, 'file_offset');
    const downloaded = await knowledge.download(org, { id: file.id, offset: 0 });
    assert.equal(downloaded.data, inputs[winner].data);
  } finally {
    store.db.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
