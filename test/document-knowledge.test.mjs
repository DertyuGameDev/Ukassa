import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixtureKeys, readSettings } from '../server/config.mjs';
import { documentKind, portableDocumentText } from '../server/document-text.mjs';
import { makeApplication } from '../server/http.mjs';
import { KB_CHUNK_BYTES, Knowledge } from '../server/knowledge.mjs';
import { salesEvidence } from '../server/sales-evidence.mjs';

const sqlDump = Buffer.from(`-- Синтетический экспорт.
  CREATE TABLE "Тарифы" ("Продукт" TEXT PRIMARY KEY, "Цена, ₽" INTEGER, "Срок, дней" INTEGER);
  INSERT INTO "Тарифы" VALUES ('Курс ''Речь''; вечерний',1500,30), ('Курс Искра',2000,45);
  CREATE TRIGGER t AFTER UPDATE ON "Тарифы" BEGIN
    INSERT INTO "Тарифы" VALUES ('Триггер не источник',888,5);
    INSERT INTO "Тарифы" VALUES ('Триггер тоже не источник',999,6);
  END;
  INSERT INTO "Тарифы" VALUES ('Курс Расписание',900,14);
  CREATE VIEW testView AS SELECT 'VIEW_SQL';
  DROP TABLE "Тарифы";`);

async function sqliteFixture(directory) {
  const path = join(directory, 'synthetic.sqlite3');
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE "Учебные ""тарифы""" ("Продукт" TEXT, "Покрытие" TEXT, "Цена, ₽" INTEGER,
      "Расчёт" TEXT AS ('ВЫЧИСЛЕНИЕ') VIRTUAL, "Вложения" BLOB);
      CREATE VIEW v AS SELECT 'ВИРТУАЛЬНОЕ ПРЕДСТАВЛЕНИЕ' AS "Описание";`);
    db.prepare(`INSERT INTO "Учебные ""тарифы""" ("Продукт", "Покрытие", "Цена, ₽", "Вложения") VALUES (?,?,?,?)`)
      .run('Групповой урок', 'Перенос записи возможен за сутки.', 900, Buffer.from('БИНАРНОЕ ВЛОЖЕНИЕ'));
    if (db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get().enabled) {
      db.exec("CREATE VIRTUAL TABLE индекс USING fts5(описание); INSERT INTO индекс VALUES ('ВИРТУАЛЬНАЯ ТАБЛИЦА');");
    }
    db.exec('CREATE TABLE Записи (Описание TEXT)');
    const add = db.prepare('INSERT INTO Записи VALUES (?)');
    for (let index = 0; index < 85; index++) add.run('Самостоятельная запись ' + index);
  } finally {
    db.close();
  }
  return readFile(path);
}

test('uploads render SQL and SQLite records, and reindex leaves file versions and enabled state intact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-database-knowledge-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: directory });
    const shop = settings.orgs.get('kurs');
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    const knowledge = new Knowledge(app.store, settings);
    knowledge.register(shop, shop.storeRef);

    async function call(path, body) {
      const response = await fetch(origin + '/api/v1/knowledge' + path, { method: 'POST',
        headers: { authorization: 'Bearer ' + fixtureKeys.lead, 'content-type': 'application/json' },
        body: JSON.stringify({ org: shop.id, ...body }) });
      const data = await response.json();
      assert.equal(response.status, 200, path + ' · ' + (data.code || ''));
      return data;
    }

    async function upload(name, bytes, replace) {
      const id = randomUUID();
      for (let offset = 0; offset < bytes.length; offset += KB_CHUNK_BYTES) {
        await call('/file', { id, name, mime: 'application/octet-stream', size: bytes.length,
          offset, data: bytes.subarray(offset, offset + KB_CHUNK_BYTES).toString('base64'), replace });
      }
      return id;
    }

    const database = await sqliteFixture(directory);
    assert.equal(documentKind('Тарифы.data', 'application/octet-stream', database), 'sqlite');
    const renamed = await upload('Тарифы.data', database);
    const original = await upload('01-Тарифы.sql', sqlDump);
    await upload('04-Проверки.xlsx', await readFile(new URL('./fixtures/demo-sports-policy.xlsx', import.meta.url)));
    await upload('Rates.sql', Buffer.from("CREATE TABLE Rates (course TEXT, duration TEXT); INSERT INTO Rates VALUES ('Курс по акварели', 'Пробный урок длится 47 минут.');"));
    await upload('Пустой архив.bin', Buffer.from([1, 0, 3]));
    const details = await call('');
    assert.match(details.context.markdown, /Тарифы\.data · таблица/u);
    assert.match(details.context.markdown, /01-Тарифы\.sql · таблица/u);
    assert.match(details.context.markdown, /04-Проверки\.xlsx/u);
    assert.match(details.context.markdown, /Курс Расписание[\s\S]*01-Тарифы\.sql/u);
    assert.doesNotMatch(details.context.markdown, /Таблица SQLite:|Перенос записи|Курс Расписание\t900|архив\.bin/u);
    assert.equal(details.context.truncated, true);
    const sources = knowledge.sources(shop, '', true);
    const excerpts = sources.map(({ excerpt }) => excerpt).join('\n');
    assert.match(excerpts, /Таблица SQLite: Учебные "тарифы"[\s\S]*Перенос записи возможен за сутки\./u);
    assert.match(excerpts, /Курс 'Речь'; вечерний\t1500\t30/u);
    assert.match(excerpts, /Курс Расписание\t900\t14/u);
    assert.doesNotMatch(excerpts, /ВИРТУАЛЬНОЕ|ВИРТУАЛЬНАЯ|ВЫЧИСЛЕНИЕ|БИНАРНОЕ ВЛОЖЕНИЕ|Самостоятельная запись 84|Триггер|VIEW_SQL|DROP TABLE/u);
    const quotes = salesEvidence(sources).map(({ quote }) => quote);
    assert(quotes.includes('Перенос записи возможен за сутки.'));
    assert(quotes.some((quote) => quote.includes("Курс 'Речь'; вечерний")));
    assert(quotes.includes('Пробный урок длится 47 минут.'));
    assert(!quotes.some((quote) => quote.includes('любительских тренировках')));
    const corrupt = await portableDocumentText('sqlite', database.subarray(0, 100), 2000);
    assert.equal(corrupt.text, '');

    const replacement = await upload('Тарифы новой версии.txt', Buffer.from('Тариф действует до конца декабря.'), original);
    app.store.run("UPDATE knowledge_files SET excerpt = '' WHERE shop_ref = ? AND id IN (?, ?)", shop.storeRef, original, renamed);
    await call('/manage', { sourceId: original, action: 'disable' });
    assert.deepEqual(await call('/index', { id: original }), { indexed: true });
    assert.deepEqual(await call('/index', { id: renamed }), { indexed: true });
    const restored = await call('');
    const source = restored.sources.find(({ id }) => id === original);
    assert.equal(source.activeId, replacement);
    assert.equal(source.enabled, false);
    assert.equal(source.versions.find(({ id }) => id === original).indexed, 1);
    assert.doesNotMatch(restored.context.markdown, /Курс 'Речь'|Тариф действует до конца декабря/u);
    assert.deepEqual(Buffer.from((await call('/download', { id: original, offset: 0 })).data, 'base64'), sqlDump);
    assert.deepEqual(Buffer.from((await call('/download', { id: renamed, offset: 0 })).data, 'base64'), database);
  } finally {
    await app?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('uploading a compatible JPEG indexes model-readable text automatically', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-image-knowledge-'));
  let app;
  const calls = [];
  const model = createServer(async (req, res) => {
    calls.push(JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString()));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'Открытый урок по средам.', summary: '' }));
  });
  try {
    await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: directory });
    settings.conversationModel = { provider: 'codex', codexUrl: 'http://127.0.0.1:' + model.address().port,
      timeout: 5000, key: 'synthetic' };
    const shop = settings.orgs.get('kurs');
    app = makeApplication(settings);
    const knowledge = new Knowledge(app.store, settings);
    knowledge.register(shop, shop.storeRef);
    const marker = Buffer.from('ffd8ffe00002ffd9', 'hex');
    await knowledge.upload(shop, { id: randomUUID(), name: 'Картинка.data', mime: 'application/octet-stream',
      size: marker.length, offset: 0, data: marker.toString('base64') });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { task: 'attachment', input: { type: 'visual', images: [marker.toString('base64')] } });
    assert.match(knowledge.details(shop).context.markdown, /Открытый урок по средам\./u);
  } finally {
    await app?.stop();
    if (model.listening) await new Promise((resolve) => model.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
