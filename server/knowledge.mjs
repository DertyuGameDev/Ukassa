import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assistantTask, attachmentInput, extractDocumentText } from './assistant.mjs';
import { digest } from './config.mjs';
import { archiveKnowledgeParts, focusTableSource, indexKnowledgeSource, knowledgeSourceKind, salesEvidence } from './sales-evidence.mjs';
import { factsForSalesProduct, factsForSalesTopic, salesDialogue, salesFactTopic } from './sales-dialogue.mjs';
import { AppError } from './errors.mjs';
import { worksheetCheckPrefix, worksheetTitlePrefix, xlsxDocumentSource } from './xlsx-source.mjs';
import { decodeText, documentByteLimit, documentKind, packagedDocumentKind, portableDocumentText } from './document-text.mjs';
import { sqlDocumentSource } from './document-sql.mjs';
import { documentArchiveTitle, sqlTablePrefix, sqliteTablePrefix } from './document-tables.mjs';
import { buildKnowledgeContext, formatKnowledgeText, knowledgeRevision } from './knowledge-context.mjs';
import { selectKnowledge } from './knowledge-selection.mjs';
import { zipFiles, zipUploadLimit } from './document-package.mjs';
import { writingStyleMessageLimit, writingStyleProfile, writingStyleStatistics } from './writing-style.mjs';

export const KB_CHUNK_BYTES = 640_000;
export const KB_REQUEST_BYTES = 870_000;
export const KB_STYLE_REQUEST_BYTES = 3_800_000;
export const KB_MAX_FILE = 48_000_000;
export const KB_DEMO_FILE_BYTES = 8_000_000;
export const KB_DEMO_TOTAL_BYTES = 24_000_000;
export const KB_DEMO_VERSIONS = 100;
export const KB_DEMO_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const demoCheckoutReserveBytes = 64 * 1024;
const shop = z.string().regex(/^(?:[1-9]\d{0,14}|fixture-(?:[a-f0-9]{32}|[a-z][a-z0-9-]{0,40}))$/);
const org = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const chunkOffset = z.number().int().min(0).max(KB_MAX_FILE);
const inlineDemoFileBytes = 128 * 1024;
const inlineDemoVersions = 6;
const emptyIndex = { text: '', truncated: false };
const zipName = /\.zip$/iu;
const tablePrefixes = [worksheetTitlePrefix, worksheetCheckPrefix, sqlTablePrefix, sqliteTablePrefix];
const contextCacheLimit = 32;
const sourceIndexCacheLimit = 192;
const sourceIndexes = new Map();
const modelSourceLimit = 6_000;
const styleInputChars = 60_000;
const styleModelChars = 24_000;
const styleModelRows = 32;
const styleSample = z.string().trim().min(1).max(styleInputChars);
export const writingStyleSamples = z.union([styleSample, z.array(styleSample).min(1).max(writingStyleMessageLimit)
  .refine((rows) => rows.reduce((size, row) => size + Buffer.byteLength(row), 0) <= KB_STYLE_REQUEST_BYTES)]);

export const knowledgeRoutes = {
  '/api/knowledge': z.strictObject({ org }),
  '/api/knowledge/register': z.strictObject({ org, shopId: shop }),
  '/api/knowledge/file': z.strictObject({ org, shopId: shop.optional(), id: z.uuid(), name: z.string().trim().min(1).max(190),
    mime: z.string().max(110), size: z.number().int().min(1).max(KB_MAX_FILE), replace: z.uuid().optional(),
    offset: chunkOffset, data: z.string().max(Math.ceil(KB_CHUNK_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  '/api/knowledge/manage': z.strictObject({ org, sourceId: z.uuid(),
    action: z.enum(['enable', 'disable', 'delete', 'restore', 'activate']), version: z.uuid().optional() }),
  '/api/knowledge/download': z.strictObject({ org, id: z.uuid(), offset: chunkOffset }),
  '/api/knowledge/settings': z.strictObject({ org, autoDraft: z.boolean(), autoPay: z.boolean() }),
  '/api/knowledge/index': z.strictObject({ org, id:z.uuid(), attachment:attachmentInput.optional() }),
  '/api/knowledge/style': z.discriminatedUnion('action', [
    z.strictObject({ org, action: z.literal('generate'), samples: writingStyleSamples }),
    z.strictObject({ org, action: z.literal('reset') })
  ]),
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
const tokenize = (value) => [...new Set((value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map((word) => word.slice(0, 7)))];

function versionWithWritingStyle(revision, version) {
  return version ? digest(JSON.stringify([revision, 'writingStyle', version])) : revision;
}

function parseWritingStyle(row) {
  if (!row?.writing_style) return null;
  try { return writingStyleProfile.safeParse(JSON.parse(row.writing_style)).data ?? null; }
  catch { return null; }
}

function styleWindow(text, start, end) {
  return text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '').trim();
}

function representativeStyleSamples(rows) {
  if (rows.length <= styleModelRows && rows.reduce((total, sample) => total + sample.length, 0) <= styleModelChars) return rows;
  if (rows.length === 1) {
    const text = rows[0];
    const width = Math.floor(styleModelChars / 3);
    const middle = Math.floor((text.length - width) / 2);
    return [0, middle, text.length - width].map((start) => styleWindow(text, start, start + width)).filter(Boolean);
  }
  const count = Math.min(rows.length, styleModelRows);
  const width = Math.floor(styleModelChars / count);
  return Array.from({ length: count }, (_, index) => {
    const text = rows[Math.round(index * (rows.length - 1) / (count - 1))];
    if (text.length <= width) return text;
    const half = Math.floor((width - 3) / 2);
    return styleWindow(text, 0, half) + '\n…\n' + styleWindow(text, text.length - half, text.length);
  });
}

export async function generateWritingStyle(model, input) {
  const rows = typeof input === 'string' ? [input] : input;
  const result = await assistantTask(model, 'writingStyle', {
    samples: representativeStyleSamples(rows), statistics: writingStyleStatistics(rows)
  });
  const verified = writingStyleProfile.safeParse(result);
  if (!verified.success) throw new AppError(503, 'codex_output', 'Не удалось создать профиль стиля.');
  return verified.data;
}

export function snapshotKnowledgeRevision(db, org) {
  const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND
    name IN ('knowledge_shops','knowledge_sources','knowledge_files')`).all().map(({ name }) => name);
  if (!tables.includes('knowledge_shops') || !tables.includes('knowledge_files')) return;
  const shop = db.prepare('SELECT * FROM knowledge_shops WHERE shop_ref = ? AND org = ?').get(org.storeRef, org.id);
  if (!shop) return;
  const rows = tables.includes('knowledge_sources') ? db.prepare('SELECT f.id, f.updated ' + usableSources).all(org.storeRef) :
    db.prepare(`SELECT id, updated FROM knowledge_files WHERE shop_ref = ? AND received = size AND excerpt != ''
      ORDER BY updated DESC, id`).all(org.storeRef);
  return versionWithWritingStyle(knowledgeRevision(rows), shop.writing_style_version);
}

function completeRows(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, text.lastIndexOf('\n', limit)));
}

function relevantExcerpt(name, excerpt, rank, limit) {
  if (excerpt.length <= limit) return excerpt;
  if (/\.(?:xlsx|xlsm)$/iu.test(name) || tablePrefixes.some((prefix) => excerpt.startsWith(prefix))) {
    const tables = excerpt.split('\n\n').map((table) => ({ table, points: rank(table.toLowerCase()) }))
      .sort((a, b) => b.points - a.points).map(({ table }) => table).join('\n\n');
    return completeRows(tables, limit);
  }
  if (/\.(?:csv|tsv)$/iu.test(name)) return completeRows(excerpt, limit);
  let bestRank = 0;
  let start = 0;
  for (const match of excerpt.matchAll(/[^\n]+?(?:[.!?](?=\s|$)|(?=\n|$))/gu)) {
    const points = rank(match[0].toLowerCase());
    if (points > bestRank) {
      bestRank = points;
      start = Math.max(0, Math.min(match.index - 500, excerpt.length - limit));
    }
  }
  if (start > 0) {
    const nextLine = excerpt.indexOf('\n', start);
    if (nextLine !== -1 && nextLine - start < 300) start = nextLine + 1;
  }
  return excerpt.slice(start, start + limit);
}

function modelExcerpt(name, excerpt, options, allowArchive = true) {
  const { limit, rank } = options;
  const kind = knowledgeSourceKind(name, excerpt);
  if (kind === 'table') return focusTableSource(name, excerpt, options);
  if (kind === 'sql') return '';
  if (kind === 'text') return relevantExcerpt(name, excerpt, rank, limit);
  if (!allowArchive) return '';

  const files = archiveKnowledgeParts(name, excerpt).map((part) => ({ ...part,
    score: rank((part.name + ' ' + part.content).toLowerCase()) })).sort((a, b) => b.score - a.score).slice(0, 4);
  const sections = [];
  let remaining = limit - documentArchiveTitle.length - 2;
  for (const [index, part] of files.entries()) {
    const heading = '### ' + part.heading + '\n\n';
    const allowance = Math.floor(remaining / (files.length - index)) - heading.length - 2;
    if (allowance <= 0) continue;
    const content = modelExcerpt(part.name, part.content, { ...options, limit: allowance }, false);
    if (!content) continue;
    sections.push(heading + content);
    remaining -= heading.length + content.length + 2;
  }
  return sections.length ? documentArchiveTitle + '\n\n' + sections.join('\n\n') : '';
}

function sourceMissing() {
  return new AppError(404, 'source_missing', 'Источник не найден в базе этого магазина.');
}

function sourceDeleted() {
  return new AppError(409, 'source_deleted', 'Сначала восстановите источник из удалённых.');
}

function conflictingChunk() {
  return new AppError(409, 'file_offset', 'Начните загрузку файла заново.');
}

function versionIndex(settings, org, source) {
  const key = JSON.stringify([settings.mode, settings.publicOrigin, org.id, org.storeRef, source.sourceId, source.id, source.updated]);
  const cached = sourceIndexes.get(key);
  const index = cached || indexKnowledgeSource(source);
  if (cached) sourceIndexes.delete(key);
  sourceIndexes.set(key, index);
  if (sourceIndexes.size > sourceIndexCacheLimit) sourceIndexes.delete(sourceIndexes.keys().next().value);
  return index;
}

export class Knowledge {
  constructor(store, settings, { contexts = new Map(), indexAttempt, styleAttempt } = {}) {
    this.store = store;
    this.settings = settings;
    this.contexts = contexts;
    this.indexAttempt = indexAttempt;
    this.styleAttempt = styleAttempt;
    this.externalDemoChunks = settings.demoProfile && !!(settings.saveKnowledgeChunk && settings.loadKnowledgeChunk);
    this.checkedInlineXlsx = new Set();
    this.store.transaction(() => {
      this.store.db.exec(versionSchema);
      if (!this.store.all('PRAGMA table_info(knowledge_files)').some(({ name }) => name === 'truncated')) {
        this.store.db.exec('ALTER TABLE knowledge_files ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0');
        this.store.run('UPDATE knowledge_files SET truncated = 1 WHERE length(excerpt) >= 4800');
      }
    });
    if (settings.demoProfile) this.store.db.exec(`CREATE TABLE IF NOT EXISTS demo_files (
      shop_ref TEXT NOT NULL, file_id TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (shop_ref, file_id),
      FOREIGN KEY (shop_ref, file_id) REFERENCES knowledge_files(shop_ref, id)
    ) STRICT`);
  }

  current(org) {
    const shop = this.store.get('SELECT * FROM knowledge_shops WHERE shop_ref = ? AND org = ?', org.storeRef, org.id);
    if (shop && this.externalDemoChunks && !this.checkedInlineXlsx.has(org.storeRef)) {
      this.checkedInlineXlsx.add(org.storeRef);
      this.indexLegacyInlineXlsx(org.storeRef);
    }
    return shop;
  }

  indexLegacyInlineXlsx(shopId) {
    const files = this.store.all(`SELECT f.id, d.data FROM knowledge_files f
      JOIN demo_files d ON d.shop_ref = f.shop_ref AND d.file_id = f.id
      WHERE f.shop_ref = ? AND f.received = f.size AND f.size = length(d.data)
        AND f.excerpt = '' AND f.name LIKE '%.xlsx'
      LIMIT ?`, shopId, inlineDemoVersions);
    const indexed = files.map(({ id, data }) => ({ id, ...xlsxDocumentSource(Buffer.from(data), 4800) }))
      .filter(({ text }) => text);
    if (!indexed.length) return;
    try {
      this.store.transaction(() => {
        for (const { id, text, truncated } of indexed) {
          this.store.run("UPDATE knowledge_files SET excerpt = ?, truncated = ? WHERE shop_ref = ? AND id = ? AND excerpt = ''",
            text, Number(truncated), shopId, id);
        }
        this.checkDemoMetadataCapacity();
      });
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'demo_metadata_limit') throw error;
    }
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
      ...(shop && { revision: versionWithWritingStyle(knowledgeRevision(active), shop.writing_style_version) })
    };
  }

  activeIndex(org) {
    const sources = this.store.all('SELECT s.id AS sourceId, f.id, f.updated, f.name, f.excerpt, f.truncated ' + usableSources, org.storeRef);
    return { sources, indexes: sources.map((source) => versionIndex(this.settings, org, source)) };
  }

  context(org, status = this.status(org), active) {
    if (!status.sourceNames.length) return null;
    const key = (revision) => JSON.stringify([this.settings.mode, this.settings.publicOrigin, org.id, org.storeRef, revision]);
    const currentKey = key(status.revision);
    const cached = this.contexts.get(currentKey);
    if (cached) {
      this.contexts.delete(currentKey);
      this.contexts.set(currentKey, cached);
      return cached;
    }
    const { sources, indexes } = active || this.activeIndex(org);
    const built = buildKnowledgeContext(sources, indexes);
    if (!built) return null;
    built.revision = versionWithWritingStyle(built.revision, this.current(org)?.writing_style_version);
    this.contexts.set(key(built.revision), Object.freeze(built));
    if (this.contexts.size > contextCacheLimit) this.contexts.delete(this.contexts.keys().next().value);
    return built;
  }

  details(org) {
    const current = this.current(org);
    const sources = new Map();
    const files = [];
    if (current) {
      const rows = this.store.all(`SELECT s.id AS sourceId, s.enabled, s.deleted, s.active_id AS activeId,
        f.id, f.name, f.mime, f.size, f.received, length(f.excerpt) > 0 AS indexed, f.truncated, f.updated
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
    const status = this.status(org);
    return { ...status, shopId: current?.shop_ref, guide: current?.guide || '', writingStyle: parseWritingStyle(current),
      context: this.context(org, status), files,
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
    const registered = this.current(org);
    if (!registered) throw new AppError(409, 'knowledge_missing', 'База данных не найдена. Зарегистрируйте магазин в настройках.');
    return registered;
  }

  writingStyle(org) { return parseWritingStyle(this.current(org)); }

  async updateWritingStyle(org, { action, samples }) {
    const shop = this.requireShop(org);
    if (action === 'reset') {
      this.store.run(`UPDATE knowledge_shops SET writing_style = '', writing_style_version = writing_style_version + 1
        WHERE shop_ref = ? AND org = ?`, org.storeRef, org.id);
      return this.details(org);
    }
    const attempt = this.styleAttempt ?? {};
    attempt.version ??= shop.writing_style_version;
    const changed = () => new AppError(409, 'style_changed', 'Стиль магазина изменился. Обновите настройки и повторите запрос.');
    if (attempt.version !== shop.writing_style_version) throw changed();
    const profile = attempt.profile ??= await generateWritingStyle(this.settings.conversationModel || this.settings.model, samples);
    this.store.transaction(() => {
      const saved = this.store.run(`UPDATE knowledge_shops SET writing_style = ?, writing_style_version = writing_style_version + 1
        WHERE shop_ref = ? AND org = ? AND writing_style_version = ?`,
      JSON.stringify(profile), org.storeRef, org.id, attempt.version);
      if (!saved.changes) throw changed();
      this.checkDemoMetadataCapacity();
    });
    return this.details(org);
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

  checkDemoMetadataCapacity() {
    if (!this.externalDemoChunks) return;
    const { page_count: pages } = this.store.get('PRAGMA page_count');
    const { page_size: pageBytes } = this.store.get('PRAGMA page_size');
    if (pages * pageBytes > KB_DEMO_SNAPSHOT_BYTES - demoCheckoutReserveBytes) {
      throw new AppError(409, 'demo_metadata_limit', 'В демо достигнут лимит данных базы. Файл не загружен полностью.');
    }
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
        const maxFile = this.externalDemoChunks ? KB_DEMO_FILE_BYTES : inlineDemoFileBytes;
        const maxVersions = this.externalDemoChunks ? KB_DEMO_VERSIONS : inlineDemoVersions;
        if (size > maxFile) throw new AppError(413, 'demo_file_size',
          'Допустимый размер файла в этой базе — ' + (this.externalDemoChunks ? '8 МБ.' : '128 КБ.'));
        const { count, bytes } = this.store.get(`SELECT count(*) AS count, COALESCE(sum(size), 0) AS bytes
          FROM knowledge_files WHERE shop_ref = ?`, shopId);
        if (count >= maxVersions) throw new AppError(409, 'demo_file_limit', 'В демо помещается до ' + maxVersions + ' версий файлов.');
        if (this.externalDemoChunks && bytes + size > KB_DEMO_TOTAL_BYTES) {
          throw new AppError(409, 'demo_storage_limit', 'Для файлов и их версий в демо доступно всего 24 МБ.');
        }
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
      this.checkDemoMetadataCapacity();
      return { source_id: sourceId, received: 0 };
    });
  }

  async writeChunk(shopId, id, offset, bytes) {
    if (this.settings.demoProfile && !this.externalDemoChunks) {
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

  async indexFile(shopId, { id, name, mime, size }, finalChunk) {
    const limit = this.settings.demoProfile ? 12_000 : 24_000;
    const read = (offset) => finalChunk?.offset === offset ? finalChunk.bytes : this.readChunk(shopId, id, offset);
    const first = await read(0);
    const format = documentKind(name, mime, first);
    if (format === 'text') {
      const length = Math.min(first.length, limit * 4 + 4);
      return decodeText(first.subarray(0, length), limit, length < size);
    }
    if (format === 'sql') return sqlDocumentSource(decodeText(first, first.length, first.length < size), limit);
    if (!format || size > documentByteLimit) return emptyIndex;
    const offsets = Array.from({ length: Math.ceil(size / KB_CHUNK_BYTES) }, (_, index) => index * KB_CHUNK_BYTES);
    const chunks = await Promise.all(offsets.map((offset) => offset ? read(offset) : first));
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== size) throw new AppError(503, 'file_storage', 'Размер сохранённого файла изменился. Повторите запрос.');
    if (format === 'zip') {
      const packaged = packagedDocumentKind(bytes);
      return packaged ? this.indexDocument(packaged, bytes, limit) : this.indexArchive(bytes, limit);
    }
    return this.indexDocument(format, bytes, limit);
  }

  async indexArchive(bytes, limit) {
    const archive = zipFiles(bytes);
    if (!archive) return emptyIndex;
    const files = archive.names.map((name) => ({ name, format: documentKind(name, '') }))
      .filter(({ format }) => format && !['jpeg', 'zip'].includes(format));
    const selected = files.slice(0, 32);
    if (!selected.length) return emptyIndex;
    const heading = documentArchiveTitle + '\n\n';
    const allowance = Math.floor((limit - heading.length) / selected.length);
    let truncated = files.length > selected.length;
    const sections = [];
    for (const { name, format } of selected) {
      const title = '### ' + name.slice(0, 190).replace(/[\\`*_{}\[\]<>#!|]/gu, '\\$&') + '\n\n';
      const data = archive.read(name);
      if (!data) {
        truncated = true;
        continue;
      }
      const budget = allowance - title.length - 2;
      if (budget <= 0) {
        truncated = true;
        continue;
      }
      const indexed = format === 'text' ? decodeText(data, budget, false) : format === 'sql' ?
        sqlDocumentSource(decodeText(data.subarray(0, KB_CHUNK_BYTES), KB_CHUNK_BYTES, data.length > KB_CHUNK_BYTES), budget) :
        await this.indexDocument(format, data, budget);
      const tabular = tablePrefixes.some((prefix) => indexed.text.startsWith(prefix));
      const body = tabular ? indexed.text.replace(/</gu, '&lt;') : formatKnowledgeText(indexed.text, 4);
      if (body) {
        const shown = tabular ? completeRows(body, budget) : body.slice(0, budget).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
        if (shown) sections.push(title + shown);
      }
      truncated ||= indexed.truncated || !body || body.length > budget;
    }
    return { text: sections.length ? heading + sections.join('\n\n') : '', truncated };
  }

  async indexDocument(format, bytes, limit) {
    if (format === 'xlsx') return xlsxDocumentSource(bytes, limit);
    if (format === 'jpeg') {
      const model = this.settings.conversationModel || this.settings.model;
      if (model.provider !== 'codex' || bytes.length > 322_500) return emptyIndex;
      const attachment = { type: 'visual', images: [bytes.toString('base64')] };
      const result = await assistantTask(model, 'attachment', attachment).catch(() => null);
      return result?.text ? { text: result.text, truncated: result.text.length >= 800 } : emptyIndex;
    }
    const portable = await portableDocumentText(format, bytes, limit);
    if (portable.text || !['doc', 'rtf'].includes(format)) return portable;
    if (this.settings.model.codexUrl && bytes.length <= 900_000) {
      const result = await assistantTask(this.settings.model, 'attachment', { type:'document', format,
        data: bytes.toString('base64') }).catch(() => null);
      return { text: result?.text || result?.summary || '', truncated: !!(result?.text || result?.summary) };
    }
    if (process.platform !== 'darwin') return emptyIndex;
    const text = await extractDocumentText({ format, data: bytes.toString('base64') });
    return { text, truncated: text.length === 6000 };
  }

  async upload(org, input) {
    if (input.shopId !== undefined && input.shopId !== org.storeRef) {
      throw new AppError(403, 'shop_scope', 'Загрузка предназначена для другого магазина. Выберите его в настройках.');
    }
    this.requireShop(org);
    if (zipName.test(input.name) && input.size > zipUploadLimit) {
      throw new AppError(413, 'file_size', 'ZIP-архив должен быть не больше 8 МБ.');
    }
    const { id, size, offset, data } = input;
    const bytes = Buffer.from(data, 'base64');
    if (data.length % 4 || data !== bytes.toString('base64') || offset % KB_CHUNK_BYTES ||
        bytes.length !== Math.min(KB_CHUNK_BYTES, size - offset) || !bytes.length) {
      throw new AppError(400, 'file_chunk', 'Часть файла не совпадает с заявленным размером.');
    }
    const shopId = org.storeRef;
    const row = this.reserveUpload(shopId, input);
    if (row.received > offset) {
      const saved = await this.readChunk(shopId, id, offset);
      if (!bytes.equals(saved)) throw conflictingChunk();
      return { received: row.received, complete: row.received === size };
    }
    await this.writeChunk(shopId, id, offset, bytes);
    const received = offset + bytes.length;
    const indexed = received === size ? await this.indexFile(shopId, input, { bytes, offset }) : emptyIndex;
    return this.store.transaction(() => {
      const source = this.getSource(shopId, row.source_id);
      if (source.deleted) throw sourceDeleted();
      const saved = this.store.run(`UPDATE knowledge_files SET received = ?, excerpt = ?, truncated = ?, updated = max(updated + 1, ?)
        WHERE shop_ref = ? AND id = ? AND received = ?`, received, indexed.text, Number(indexed.truncated), Date.now(), shopId, id, offset);
      if (!saved.changes) {
        const latest = this.store.get('SELECT received FROM knowledge_files WHERE shop_ref = ? AND id = ?', shopId, id);
        return { received: latest.received, complete: latest.received === size };
      }
      if (received === size) {
        this.store.run('UPDATE knowledge_sources SET active_id = ? WHERE shop_ref = ? AND id = ?', id, shopId, row.source_id);
        if (source.enabled) this.clearGuide(org);
      }
      this.checkDemoMetadataCapacity();
      return { received, complete: received === size };
    });
  }

  async readChunk(shopId, id, offset) {
    let bytes;
    try {
      const inline = this.settings.demoProfile && offset === 0 &&
        this.store.get('SELECT data FROM demo_files WHERE shop_ref = ? AND file_id = ?', shopId, id);
      if (inline) {
        bytes = inline.data;
      } else if (this.settings.loadKnowledgeChunk) {
        bytes = await this.settings.loadKnowledgeChunk(shopId, id, offset);
      } else if (!this.settings.demoProfile) {
        bytes = await readFile(join(this.settings.dataDir, 'knowledge', shopId, id, String(offset)));
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!bytes) throw new AppError(503, 'file_storage', 'Часть файла недоступна. Повторите запрос позже.');
    return Buffer.from(bytes);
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
    const bytes = await this.readChunk(shopId, id, offset);
    if (bytes.length !== Math.min(KB_CHUNK_BYTES, file.size - offset)) {
      throw new AppError(503, 'file_storage', 'Часть файла недоступна. Повторите запрос позже.');
    }
    const received = offset + bytes.length;
    return { ...file, offset, data: bytes.toString('base64'), received, complete: received === file.size };
  }

  modelSources(org, question = '', forSales = false, context = '', productTerms = [], dialogue) {
    return this.sources(org, question, forSales, context, productTerms, { focused: true, requestDialogue: dialogue });
  }

  conversationMaterial(org, status, { dialogue, question, previousContext, target, fast }) {
    if (!status.sourceNames.length) return { sources: [] };
    const active = this.activeIndex(org);
    const selected = selectKnowledge(active.sources, active.indexes, dialogue, question, previousContext, target);
    const sources = selected?.sources || this.modelSources(org, question, true, previousContext, [...target], dialogue);
    return { sources, knowledge: selected?.knowledge, contextMarkdown: fast ? undefined : this.context(org, status, active)?.markdown };
  }

  sources(org, question = '', forSales = false, context = '', productTerms = [], { focused = false, requestDialogue } = {}) {
    if (!this.current(org)) return [];
    const words = tokenize(question);
    const support = tokenize(context).filter((word) => !words.includes(word));
    const score = (text) => 3 * words.filter((word) => text.includes(word)).length +
      support.filter((word) => text.includes(word)).length;
    const mentionsProduct = (text) => productTerms.length > 0 &&
      productTerms.every((term) => text.replace(/ё/gu, 'е').includes(term));
    const excerptScore = (text) => 12 * Number(mentionsProduct(text)) + score(text);
    const salesLimit = focused ? modelSourceLimit : 24_000;
    const limit = forSales ? salesLimit : 2200;
    const target = new Set(productTerms);
    const dialogue = requestDialogue ?? (focused && forSales && question ? salesDialogue({ messages: [
      ...(context ? [{ role: 'staff', text: context }] : []), { role: 'buyer', text: question }
    ] }) : undefined);
    const topic = dialogue ? salesFactTopic(dialogue) : '';
    return this.store.all('SELECT f.name, f.excerpt, f.truncated ' + usableSources, org.storeRef)
      .filter(({ excerpt }) => excerpt.trim())
      .map(({name, excerpt, truncated}) => {
        const selected = focused ? modelExcerpt(name, excerpt, { rank: excerptScore, target, limit, truncated, dialogue, topic }) :
          relevantExcerpt(name, excerpt, excerptScore, limit);
        const facts = forSales || (focused && knowledgeSourceKind(name, excerpt) !== 'text') ? salesEvidence([{ name, excerpt: selected }]) : [];
        const title = name.replace(/\.[a-z0-9]+$/iu, '').toLowerCase();
        const content = (name + ' ' + selected).toLowerCase();
        const productRank = Number(mentionsProduct(content)) + Number(mentionsProduct(title));
        const exact = focused && target.size > 0 && factsForSalesProduct(target, facts).length > 0;
        const topical = topic && factsForSalesTopic(topic, facts, target).length > 0;
        const rendered = !forSales && focused && knowledgeSourceKind(name, excerpt) !== 'text'
          ? completeRows(facts.map(({ text }) => text).join('\n'), limit) : selected;
        return { name, excerpt: rendered, productRank: Number(topical) * 4 + Number(exact) * 3 + productRank, rank: score(content),
          factual: Number(facts.length > 0) };
      })
      .sort((a,b) => b.factual - a.factual || b.productRank - a.productRank || b.rank - a.rank)
      .slice(0, forSales ? 8 : 4)
      .map(({name, excerpt}) => ({ name, excerpt }));
  }

  compile(org) {
    this.requireShop(org);
    const guide = this.status(org).sourceNames.join(', ').slice(0, 1000);
    this.store.run('UPDATE knowledge_shops SET guide = ? WHERE shop_ref = ? AND org = ?', guide, org.storeRef, org.id);
    return this.details(org);
  }

  async index(org, { id, attachment }) {
    this.requireShop(org);
    const file = this.store.get('SELECT * FROM knowledge_files WHERE shop_ref = ? AND id = ?', org.storeRef, id);
    if (!file || file.received !== file.size) throw new AppError(404, 'file_missing', 'Сначала загрузите файл в эту базу.');
    const attempt = this.indexAttempt ?? {};
    attempt.updated ??= file.updated;
    if (attempt.updated !== file.updated) return { indexed: !!file.excerpt };
    const model = attachment?.type === 'visual' ? this.settings.conversationModel || this.settings.model : this.settings.model;
    const parsed = attempt.parsed ??= attachment ? await assistantTask(model, 'attachment', attachment) :
      await this.indexFile(org.storeRef, file);
    const excerpt = parsed.text || parsed.summary;
    const truncated = Number(attachment ? !!excerpt : parsed.truncated);
    if (excerpt) this.store.transaction(() => {
      const updated = this.store.run(`UPDATE knowledge_files SET excerpt = ?, truncated = ?, updated = max(updated + 1, ?)
        WHERE shop_ref = ? AND id = ? AND updated = ? AND (excerpt != ? OR truncated != ?)`,
      excerpt, truncated, Date.now(), org.storeRef, id, attempt.updated, excerpt, truncated);
      this.checkDemoMetadataCapacity();
      const active = updated.changes && this.store.get(`SELECT 1 FROM knowledge_sources
        WHERE shop_ref = ? AND active_id = ? AND enabled = 1 AND deleted = 0`, org.storeRef, id);
      if (active) this.clearGuide(org);
    });
    const saved = this.store.get('SELECT length(excerpt) > 0 AS indexed FROM knowledge_files WHERE shop_ref = ? AND id = ?', org.storeRef, id);
    return { indexed: !!saved?.indexed };
  }
}
