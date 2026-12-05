import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assistantTask, attachmentInput, extractDocumentText } from './assistant.mjs';
import { salesEvidence } from './sales-evidence.mjs';
import { digest } from './config.mjs';
import { AppError } from './errors.mjs';

export const KB_CHUNK_BYTES = 640_000;
export const KB_REQUEST_BYTES = 870_000;
export const KB_MAX_FILE = 48_000_000;
const shop = z.string().regex(/^(?:[1-9]\d{0,14}|fixture-[a-f0-9]{32})$/);
const org = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const chunkOffset = z.number().int().min(0).max(KB_MAX_FILE);
const demoFileLimit = 128 * 1024;
const demoVersionLimit = 6;

export const knowledgeRoutes = {
  '/api/knowledge': z.strictObject({ org }),
  '/api/knowledge/register': z.strictObject({ org, shopId: shop }),
  '/api/knowledge/file': z.strictObject({ org, id: z.uuid(), name: z.string().trim().min(1).max(190),
    mime: z.string().max(110), size: z.number().int().min(1).max(KB_MAX_FILE), replace: z.uuid().optional(),
    offset: chunkOffset, data: z.string().max(Math.ceil(KB_CHUNK_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  '/api/knowledge/manage': z.strictObject({ org, sourceId: z.uuid(),
    action: z.enum(['enable', 'disable', 'delete', 'restore', 'activate']), version: z.uuid().optional() }),
  '/api/knowledge/download': z.strictObject({ org, id: z.uuid(), offset: chunkOffset }),
  '/api/knowledge/settings': z.strictObject({ org, autoDraft: z.boolean(), autoPay: z.boolean() }),
  '/api/knowledge/index': z.strictObject({ org, id:z.uuid(), attachment:attachmentInput }),
  '/api/knowledge/guide': z.strictObject({ org })
};

const versionSchema = `
  CREATE TABLE IF NOT EXISTS knowledge_sources (
    shop_ref TEXT NOT NULL REFERENCES knowledge_shops(shop_ref),
    id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, active_id TEXT,
    PRIMARY KEY (shop_ref, id),
    FOREIGN KEY (shop_ref, active_id) REFERENCES knowledge_files(shop_ref, id)
  );
  CREATE TABLE IF NOT EXISTS knowledge_versions (
    shop_ref TEXT NOT NULL, id TEXT NOT NULL, source_id TEXT NOT NULL,
    PRIMARY KEY (shop_ref, id),
    FOREIGN KEY (shop_ref, id) REFERENCES knowledge_files(shop_ref, id),
    FOREIGN KEY (shop_ref, source_id) REFERENCES knowledge_sources(shop_ref, id)
  );
  INSERT OR IGNORE INTO knowledge_sources (shop_ref, id, active_id)
    SELECT f.shop_ref, f.id, CASE WHEN f.received = f.size THEN f.id END
    FROM knowledge_files f
    WHERE NOT EXISTS (SELECT 1 FROM knowledge_versions v WHERE v.shop_ref = f.shop_ref AND v.id = f.id);
  INSERT OR IGNORE INTO knowledge_versions (shop_ref, id, source_id)
    SELECT f.shop_ref, f.id, f.id FROM knowledge_files f
    WHERE NOT EXISTS (SELECT 1 FROM knowledge_versions v WHERE v.shop_ref = f.shop_ref AND v.id = f.id);
`;

const usableSources = `FROM knowledge_sources s JOIN knowledge_files f
  ON f.shop_ref = s.shop_ref AND f.id = s.active_id
  WHERE s.shop_ref = ? AND s.enabled = 1 AND s.deleted = 0 AND f.received = f.size AND f.excerpt != ''
  ORDER BY f.updated DESC, f.id`;
const textTypes = new Set(['txt','md','csv','tsv','json','xml','yaml','yml','log','srt','vtt','ini','html']);
const officeTypes = new Set(['pdf','doc','docx','odt','rtf','xlsx','pptx']);
const tokenize = (value) => [...new Set((value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map((word) => word.slice(0, 7)))];

function sourceMissing() {
  return new AppError(404, 'source_missing', 'Источник не найден в базе этого магазина.');
}

function sourceDeleted() {
  return new AppError(409, 'source_deleted', 'Сначала восстановите источник из удалённых.');
}

function conflictingChunk() {
  return new AppError(409, 'file_offset', 'Начните загрузку файла заново.');
}

export class Knowledge {
  constructor(store, settings) {
    this.store = store;
    this.settings = settings;
    this.store.transaction(() => this.store.db.exec(versionSchema));
    if (settings.demoProfile) this.store.db.exec(`CREATE TABLE IF NOT EXISTS demo_files (
      shop_ref TEXT NOT NULL, file_id TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (shop_ref, file_id),
      FOREIGN KEY (shop_ref, file_id) REFERENCES knowledge_files(shop_ref, id)
    ) STRICT`);
  }

  current(org) {
    return this.store.get('SELECT * FROM knowledge_shops WHERE shop_ref = ? AND org = ?', org.storeRef, org.id);
  }

  status(org) {
    const shop = this.current(org);
    const active = shop ? this.store.all('SELECT f.name, f.id, f.updated ' + usableSources, org.storeRef) : [];
    return {
      ready: this.settings.mode === 'fixture' || active.length > 0,
      registered: !!shop,
      autoDraft: !!shop?.auto_draft,
      autoPay: !!shop?.auto_pay,
      sourceNames: active.map(({ name }) => name),
      ...(shop && { revision: digest(JSON.stringify(active.map(({ id, updated }) => [id, updated]))) })
    };
  }

  details(org) {
    const current = this.current(org);
    const sources = new Map();
    const files = [];
    if (current) {
      const rows = this.store.all(`SELECT s.id AS sourceId, s.enabled, s.deleted, s.active_id AS activeId,
        f.id, f.name, f.mime, f.size, f.received, length(f.excerpt) > 0 AS indexed, f.updated
        FROM knowledge_sources s JOIN knowledge_versions v ON v.shop_ref = s.shop_ref AND v.source_id = s.id
        JOIN knowledge_files f ON f.shop_ref = v.shop_ref AND f.id = v.id
        WHERE s.shop_ref = ? ORDER BY v.rowid DESC`, org.storeRef);
      for (const { sourceId, enabled, deleted, activeId, mime, ...version } of rows) {
        if (!sources.has(sourceId)) sources.set(sourceId, {
          id: sourceId, name: version.name, enabled: !!enabled && !deleted, deleted: !!deleted, activeId, versions: []
        });
        const source = sources.get(sourceId);
        source.versions.push(version);
        if (version.id === (activeId || sourceId)) {
          source.name = version.name;
          if (source.enabled) files.push({ ...version, mime });
        }
      }
    }
    files.sort((a, b) => b.updated - a.updated);
    return { ...this.status(org), shopId: current?.shop_ref, guide: current?.guide || '', files,
      sources: [...sources.values()] };
  }

  register(org, shopId) {
    if (org.storeRef !== shopId) throw new AppError(403, 'shop_scope', 'Shop ID должен совпадать с подключённым магазином.');
    this.store.run('INSERT OR IGNORE INTO knowledge_shops (shop_ref, org) VALUES (?, ?)', shopId, org.id);
    const registered = this.current(org);
    if (!registered) throw new AppError(409, 'shop_claimed', 'У этого магазина уже есть база.');
    return this.details(org);
  }

  requireShop(org) {
    if (!this.current(org)) throw new AppError(409, 'knowledge_missing', 'База данных не найдена. Зарегистрируйте магазин в настройках.');
  }

  update(org, { autoDraft, autoPay }) {
    this.requireShop(org);
    if (autoPay && (!autoDraft || this.settings.mode !== 'live')) {
      throw new AppError(400, 'auto_payment_mode', 'Создание ссылки доступно в официальном тестовом режиме с автоответом.');
    }
    this.store.run('UPDATE knowledge_shops SET auto_draft = ?, auto_pay = ? WHERE shop_ref = ? AND org = ?',
      Number(autoDraft), Number(autoPay), org.storeRef, org.id);
    return this.details(org);
  }

  getSource(shopId, id) {
    const source = this.store.get('SELECT * FROM knowledge_sources WHERE shop_ref = ? AND id = ?', shopId, id);
    if (!source) throw sourceMissing();
    return source;
  }

  checkCapacity(shopId) {
    const { total } = this.store.get(`SELECT count(*) AS total FROM knowledge_sources
      WHERE shop_ref = ? AND enabled = 1 AND deleted = 0`, shopId);
    if (total >= 100) throw new AppError(409, 'knowledge_limit', 'В базе уже 100 подключённых источников.');
  }

  clearGuide(org) {
    this.store.run("UPDATE knowledge_shops SET guide = '' WHERE shop_ref = ? AND org = ? AND guide != ''",
      org.storeRef, org.id);
  }

  manage(org, { sourceId, action, version }) {
    this.requireShop(org);
    const shopId = org.storeRef;
    this.store.transaction(() => {
      const source = this.getSource(shopId, sourceId);
      if (source.deleted && action !== 'restore' && action !== 'delete') throw sourceDeleted();
      let { enabled, deleted, active_id: activeId } = source;
      switch (action) {
        case 'enable': enabled = 1; break;
        case 'disable': enabled = 0; break;
        case 'delete': deleted = 1; break;
        case 'restore': deleted = 0; break;
        case 'activate': {
          const complete = version && this.store.get(`SELECT 1 FROM knowledge_versions v
            JOIN knowledge_files f ON f.shop_ref = v.shop_ref AND f.id = v.id
            WHERE v.shop_ref = ? AND v.source_id = ? AND v.id = ? AND f.received = f.size`, shopId, sourceId, version);
          if (!complete) throw new AppError(404, 'version_missing', 'Загруженная версия этого источника не найдена.');
          activeId = version;
          break;
        }
      }
      if (enabled === source.enabled && deleted === source.deleted && activeId === source.active_id) return;
      if (enabled && !deleted && (!source.enabled || source.deleted)) this.checkCapacity(shopId);
      this.store.run('UPDATE knowledge_sources SET enabled = ?, deleted = ?, active_id = ? WHERE shop_ref = ? AND id = ?',
        enabled, deleted, activeId, shopId, sourceId);
      const previousActive = source.enabled && !source.deleted ? source.active_id : null;
      const nextActive = enabled && !deleted ? activeId : null;
      if (previousActive !== nextActive) this.clearGuide(org);
    });
    return this.details(org);
  }

  reserveUpload(shopId, { id, name, mime, size, offset, replace }) {
    return this.store.transaction(() => {
      const row = this.store.get(`SELECT f.*, v.source_id, s.deleted FROM knowledge_files f
        JOIN knowledge_versions v ON v.shop_ref = f.shop_ref AND v.id = f.id
        JOIN knowledge_sources s ON s.shop_ref = v.shop_ref AND s.id = v.source_id
        WHERE f.shop_ref = ? AND f.id = ?`, shopId, id);
      if (row) {
        if (row.size !== size || row.name !== name || row.mime !== mime || row.received < offset ||
            (replace && replace !== row.source_id)) throw conflictingChunk();
        if (row.deleted && row.received === offset) throw sourceDeleted();
        return row;
      }
      if (offset > 0) throw conflictingChunk();
      if (this.settings.demoProfile) {
        if (size > demoFileLimit) throw new AppError(413, 'demo_file_size', 'В демо можно загрузить файл до 128 КБ.');
        const { total } = this.store.get('SELECT count(*) AS total FROM knowledge_files WHERE shop_ref = ?', shopId);
        if (total >= demoVersionLimit) throw new AppError(409, 'demo_file_limit', 'В демо помещается до шести версий файлов.');
      }
      if (replace) {
        if (this.getSource(shopId, replace).deleted) throw sourceDeleted();
      } else {
        this.checkCapacity(shopId);
        this.store.run('INSERT INTO knowledge_sources (shop_ref, id) VALUES (?, ?)', shopId, id);
      }
      const sourceId = replace || id;
      this.store.run(`INSERT INTO knowledge_files (shop_ref,id,name,mime,size,received,excerpt,updated)
        VALUES (?,?,?,?,?,0,'',?)`, shopId, id, name, mime, size, Date.now());
      this.store.run('INSERT INTO knowledge_versions (shop_ref, id, source_id) VALUES (?, ?, ?)', shopId, id, sourceId);
      return { source_id: sourceId, received: 0 };
    });
  }

  async writeChunk(shopId, id, offset, bytes) {
    if (this.settings.demoProfile) {
      this.store.run('INSERT OR IGNORE INTO demo_files VALUES (?, ?, ?)', shopId, id, bytes);
      const { data } = this.store.get('SELECT data FROM demo_files WHERE shop_ref = ? AND file_id = ?', shopId, id);
      if (!bytes.equals(Buffer.from(data))) throw conflictingChunk();
      return;
    }
    if (this.settings.saveKnowledgeChunk) return this.settings.saveKnowledgeChunk(shopId, id, offset, bytes);
    const directory = join(this.settings.dataDir, 'knowledge', shopId, id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const target = join(directory, String(offset));
    const temporary = join(directory, '.' + randomUUID());
    try {
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await link(temporary, target);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (!(await readFile(target)).equals(bytes)) throw conflictingChunk();
      }
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async upload(org, input) {
    this.requireShop(org);
    const { id, name, mime, size, offset, data } = input;
    const bytes = Buffer.from(data, 'base64');
    if (data.length % 4 || data !== bytes.toString('base64') || offset % KB_CHUNK_BYTES ||
        bytes.length !== Math.min(KB_CHUNK_BYTES, size - offset) || !bytes.length) {
      throw new AppError(400, 'file_chunk', 'Часть файла не совпадает с заявленным размером.');
    }
    const shopId = org.storeRef;
    const row = this.reserveUpload(shopId, input);
    if (row.received > offset) return { received: row.received, complete: row.received === size };
    await this.writeChunk(shopId, id, offset, bytes);
    const received = offset + bytes.length;
    const extension = name.split('.').at(-1).toLowerCase();
    let excerpt = row.excerpt || '';
    if (offset === 0 && (textTypes.has(extension) || mime.startsWith('text/'))) {
      const text = bytes.subarray(0, 20_000).toString('utf8').trim();
      if (!text.includes('\0')) excerpt = text.slice(0, 4800);
    } else if (offset === 0 && received === size && officeTypes.has(extension)) {
      if (this.settings.model.codexUrl) {
        const result = await assistantTask(this.settings.model, 'attachment', { type:'document', format:extension, data }).catch(() => null);
        excerpt = result?.text || result?.summary || '';
      } else if (process.platform === 'darwin') excerpt = await extractDocumentText({ format:extension, data });
    }
    return this.store.transaction(() => {
      const source = this.getSource(shopId, row.source_id);
      if (source.deleted) throw sourceDeleted();
      const saved = this.store.run(`UPDATE knowledge_files SET received = ?, excerpt = ?, updated = ?
        WHERE shop_ref = ? AND id = ? AND received = ?`, received, excerpt, Date.now(), shopId, id, offset);
      if (!saved.changes) {
        const latest = this.store.get('SELECT received FROM knowledge_files WHERE shop_ref = ? AND id = ?', shopId, id);
        return { received: latest.received, complete: latest.received === size };
      }
      if (received === size) {
        this.store.run('UPDATE knowledge_sources SET active_id = ? WHERE shop_ref = ? AND id = ?', id, shopId, row.source_id);
        if (source.enabled) this.clearGuide(org);
      }
      return { received, complete: received === size };
    });
  }

  async download(org, { id, offset }) {
    this.requireShop(org);
    const shopId = org.storeRef;
    const file = this.store.get(`SELECT id, name, mime, size FROM knowledge_files
      WHERE shop_ref = ? AND id = ? AND received = size`, shopId, id);
    if (!file) throw new AppError(404, 'file_missing', 'Загруженный файл не найден в базе этого магазина.');
    if (!Number.isInteger(offset) || offset < 0 || offset >= file.size || offset % KB_CHUNK_BYTES) {
      throw new AppError(400, 'file_chunk', 'Запрошена неверная часть файла.');
    }
    let bytes;
    try {
      if (this.settings.demoProfile) {
        bytes = this.store.get('SELECT data FROM demo_files WHERE shop_ref = ? AND file_id = ?', shopId, id)?.data;
      } else {
        bytes = this.settings.loadKnowledgeChunk ? await this.settings.loadKnowledgeChunk(shopId, id, offset)
          : await readFile(join(this.settings.dataDir, 'knowledge', shopId, id, String(offset)));
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (bytes?.length !== Math.min(KB_CHUNK_BYTES, file.size - offset)) {
      throw new AppError(503, 'file_storage', 'Часть файла недоступна. Повторите запрос позже.');
    }
    const received = offset + bytes.length;
    return { ...file, offset, data: Buffer.from(bytes).toString('base64'), received, complete: received === file.size };
  }

  sources(org, question = '', forSales = false) {
    if (!this.current(org)) return [];
    const words = tokenize(question);
    return this.store.all('SELECT f.name, f.excerpt ' + usableSources, org.storeRef)
      .filter(({ excerpt }) => excerpt.trim())
      .map(({name, excerpt}) => {
        const lower = (name + ' ' + excerpt).toLowerCase();
        return { name, excerpt, rank: words.reduce((score, word) => score + Number(lower.includes(word)), 0),
          factual: forSales ? Number(salesEvidence([{ name, excerpt }]).length > 0) : 0 };
      })
      .sort((a,b) => b.factual - a.factual || b.rank - a.rank)
      .slice(0,4)
      .map(({name, excerpt}) => ({ name, excerpt: excerpt.slice(0, forSales ? 4800 : 2200) }));
  }

  async compile(org) {
    this.requireShop(org);
    const sources = this.sources(org);
    if (!sources.length) return this.details(org);
    const { guide } = await assistantTask(this.settings.model, 'knowledge', sources);
    this.store.transaction(() => {
      if (JSON.stringify(this.sources(org)) === JSON.stringify(sources)) {
        this.store.run('UPDATE knowledge_shops SET guide = ? WHERE shop_ref = ? AND org = ?', guide, org.storeRef, org.id);
      }
    });
    return this.details(org);
  }

  async index(org, { id, attachment }) {
    this.requireShop(org);
    const file = this.store.get('SELECT received,size FROM knowledge_files WHERE shop_ref = ? AND id = ?', org.storeRef, id);
    if (!file || file.received !== file.size) throw new AppError(404, 'file_missing', 'Сначала загрузите файл в эту базу.');
    const parsed = await assistantTask(this.settings.model, 'attachment', attachment);
    const excerpt = parsed.text || parsed.summary;
    if (excerpt) this.store.transaction(() => {
      const updated = this.store.run(`UPDATE knowledge_files SET excerpt = ?, updated = ?
        WHERE shop_ref = ? AND id = ? AND excerpt != ?`, excerpt, Date.now(), org.storeRef, id, excerpt);
      const active = updated.changes && this.store.get(`SELECT 1 FROM knowledge_sources
        WHERE shop_ref = ? AND active_id = ? AND enabled = 1 AND deleted = 0`, org.storeRef, id);
      if (active) this.clearGuide(org);
    });
    return { indexed: !!excerpt };
  }
}
