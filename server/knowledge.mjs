import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assistantTask, attachmentInput, extractDocumentText } from './assistant.mjs';
import { AppError } from './errors.mjs';

export const KB_CHUNK_BYTES = 640_000;
export const KB_REQUEST_BYTES = 870_000;
export const KB_MAX_FILE = 48_000_000;
const shop = z.string().regex(/^[1-9]\d{0,14}$/);
const org = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);

export const knowledgeRoutes = {
  '/api/knowledge': z.strictObject({ org }),
  '/api/knowledge/register': z.strictObject({ org, shopId: shop }),
  '/api/knowledge/file': z.strictObject({ org, id: z.uuid(), name: z.string().trim().min(1).max(190),
    mime: z.string().max(110), size: z.number().int().min(1).max(KB_MAX_FILE),
    offset: z.number().int().min(0).max(KB_MAX_FILE),
    data: z.string().max(Math.ceil(KB_CHUNK_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
  '/api/knowledge/settings': z.strictObject({ org, autoDraft: z.boolean(), autoPay: z.boolean() }),
  '/api/knowledge/index': z.strictObject({ org, id:z.uuid(), attachment:attachmentInput }),
  '/api/knowledge/guide': z.strictObject({ org })
};

const textTypes = new Set(['txt','md','csv','tsv','json','xml','yaml','yml','log','srt','vtt','ini','html']);
const officeTypes = new Set(['pdf','doc','docx','odt','rtf','xlsx','pptx']);
const tokenize = (value) => [...new Set((value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).map((word) => word.slice(0, 7)))];

export class Knowledge {
  constructor(store, settings) {
    this.store = store;
    this.settings = settings;
  }

  current(org) {
    return this.store.get('SELECT * FROM knowledge_shops WHERE shop_ref = ? AND org = ?', org.storeRef, org.id);
  }

  status(org) {
    const shop = this.current(org);
    const files = shop && this.store.get('SELECT count(*) AS total FROM knowledge_files WHERE shop_ref = ? AND received = size', org.storeRef);
    return {
      ready: this.settings.mode === 'fixture' || !!files?.total,
      registered: !!shop,
      autoDraft: !!shop?.auto_draft,
      autoPay: !!shop?.auto_pay
    };
  }

  details(org) {
    const current = this.current(org);
    const files = current ? this.store.all(
      'SELECT id, name, mime, size, received, length(excerpt) > 0 AS indexed, updated FROM knowledge_files WHERE shop_ref = ? ORDER BY updated DESC LIMIT 100',
      org.storeRef) : [];
    return { ...this.status(org), shopId: current?.shop_ref, guide: current?.guide || '', files };
  }

  register(org, shopId) {
    if (org.storeRef !== shopId) throw new AppError(403, 'shop_scope', 'Shop ID должен совпадать с подключённым магазином ЮKassa.');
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

  async upload(org, input) {
    this.requireShop(org);
    const { id, name, mime, size, offset, data } = input;
    const bytes = Buffer.from(data, 'base64');
    if (data.length % 4 || data !== bytes.toString('base64') || offset % KB_CHUNK_BYTES ||
        bytes.length !== Math.min(KB_CHUNK_BYTES, size - offset) || !bytes.length) {
      throw new AppError(400, 'file_chunk', 'Часть файла не совпадает с заявленным размером.');
    }
    const shopId = org.storeRef;
    const row = this.store.get('SELECT * FROM knowledge_files WHERE shop_ref = ? AND id = ?', shopId, id);
    if (row && (row.size !== size || row.name !== name || row.mime !== mime) || (row?.received ?? 0) < offset) {
      throw new AppError(409, 'file_offset', 'Начните загрузку файла заново.');
    }
    if (row?.received > offset) return { received: row.received, complete: row.received === size };
    if (!row && this.store.get('SELECT count(*) AS total FROM knowledge_files WHERE shop_ref = ?', shopId).total >= 100) {
      throw new AppError(409, 'knowledge_limit', 'В базе уже 100 файлов.');
    }
    const received = offset + bytes.length;
    if (this.settings.saveKnowledgeChunk) await this.settings.saveKnowledgeChunk(shopId, id, offset, bytes);
    else {
      const directory = join(this.settings.dataDir, 'knowledge', shopId, id);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, String(offset)), bytes, { mode: 0o600 });
    }
    const extension = name.split('.').at(-1).toLowerCase();
    let excerpt = row?.excerpt || '';
    if (offset === 0 && (textTypes.has(extension) || mime.startsWith('text/'))) {
      const text = bytes.subarray(0, 20_000).toString('utf8').trim();
      if (!text.includes('\0')) excerpt = text.slice(0, 4800);
    } else if (offset === 0 && received === size && officeTypes.has(extension)) {
      if (this.settings.model.codexUrl) {
        const result = await assistantTask(this.settings.model, 'attachment', { type:'document', format:extension, data }).catch(() => null);
        excerpt = result?.text || result?.summary || '';
      } else if (process.platform === 'darwin') excerpt = await extractDocumentText({ format:extension, data });
    }
    this.store.run(`INSERT INTO knowledge_files (shop_ref,id,name,mime,size,received,excerpt,updated) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(shop_ref,id) DO UPDATE SET received=excluded.received,excerpt=excluded.excerpt,updated=excluded.updated`,
    shopId, id, name, mime, size, received, excerpt, Date.now());
    return { received, complete: received === size };
  }

  sources(org, question = '') {
    if (!this.current(org)) return [];
    const words = tokenize(question);
    return this.store.all(`SELECT name, excerpt FROM knowledge_files
      WHERE shop_ref = ? AND received = size AND excerpt != '' ORDER BY updated DESC LIMIT 100`, org.storeRef)
      .map(({name, excerpt}) => {
        const lower = (name + ' ' + excerpt).toLowerCase();
        return { name, excerpt, rank: words.reduce((score, word) => score + Number(lower.includes(word)), 0) };
      })
      .sort((a,b) => b.rank - a.rank)
      .slice(0,4)
      .map(({name, excerpt}) => ({ name, excerpt: excerpt.slice(0, 2200) }));
  }

  async compile(org) {
    this.requireShop(org);
    const sources = this.sources(org);
    if (!sources.length) return this.details(org);
    const { guide } = await assistantTask(this.settings.model, 'knowledge', sources);
    this.store.run('UPDATE knowledge_shops SET guide = ? WHERE shop_ref = ? AND org = ?', guide, org.storeRef, org.id);
    return this.details(org);
  }

  async index(org, { id, attachment }) {
    this.requireShop(org);
    const file = this.store.get('SELECT received,size FROM knowledge_files WHERE shop_ref = ? AND id = ?', org.storeRef, id);
    if (!file || file.received !== file.size) throw new AppError(404, 'file_missing', 'Сначала загрузите файл в эту базу.');
    const parsed = await assistantTask(this.settings.model, 'attachment', attachment);
    const excerpt = parsed.text || parsed.summary;
    if (excerpt) this.store.run('UPDATE knowledge_files SET excerpt = ?, updated = ? WHERE shop_ref = ? AND id = ?',
      excerpt, Date.now(), org.storeRef, id);
    return { indexed: !!excerpt };
  }
}
