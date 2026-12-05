import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { digest } from './config.mjs';
import { AppError } from './errors.mjs';

const itemId = z.string().regex(/^[a-z0-9-]{1,40}$/);
const addOn = z.strictObject({
  id: itemId,
  benefit: z.string().trim().min(5).max(240),
  source: z.string().trim().min(1).max(190).optional()
});

const item = z.object({
  id: itemId,
  name: z.string().trim().min(1).max(80),
  aliases: z.array(z.string().trim().min(1).max(80)).max(12),
  unitMinor: z.number().int().min(100).max(100_000_000),
  unitCostMinor: z.number().int().min(0).max(100_000_000).optional(),
  currency: z.literal('RUB'),
  available: z.boolean(),
  terms: z.string().trim().min(1).max(300),
  addOns: z.array(addOn).max(12).optional()
});

const schema = z.object({
  version: z.string().min(1).max(80),
  updatedAt: z.iso.datetime({ offset: true }),
  source: z.string().trim().min(1).max(120),
  items: z.array(item).min(1).max(60)
});

export function normalized(text) {
  return text.toLowerCase().replaceAll('ё', 'е').normalize('NFKC');
}

export async function readCatalog(org) {
  try {
    const catalog = schema.parse(JSON.parse(await readFile(org.catalogPath, 'utf8')));
    const ids = new Set();
    const names = new Map();
    for (const entry of catalog.items) {
      if (ids.has(entry.id)) throw new Error('Duplicate ID');
      ids.add(entry.id);
      for (const name of [entry.name, ...entry.aliases].map(normalized)) {
        if (names.has(name) && names.get(name) !== entry.id) throw new Error('Ambiguous alias');
        names.set(name, entry.id);
      }
    }
    for (const entry of catalog.items) {
      const addOnIds = new Set();
      for (const { id } of entry.addOns || []) {
        if (id === entry.id || !ids.has(id) || addOnIds.has(id)) throw new Error('Invalid add-on reference');
        addOnIds.add(id);
      }
    }
    return {
      ...catalog, fingerprint: digest(JSON.stringify(catalog)),
      byId: new Map(catalog.items.map((entry) => [entry.id, entry]))
    };
  } catch {
    throw new AppError(503, 'catalog_unavailable', 'Каталог недоступен. Попросите администратора проверить файл и повторите разбор.');
  }
}

export function moneyValue(minor) {
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new Error('Invalid payment amount');
  return Math.floor(minor / 100) + '.' + String(minor % 100).padStart(2, '0');
}

export function parseMoney(value) {
  if (typeof value !== 'string' || !/^\d{1,8}\.\d{2}$/.test(value)) return null;
  const [whole, cents] = value.split('.').map(Number);
  return whole * 100 + cents;
}

const rubles = /(?<![\d.,+\-−])(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d{1,8})([.,]\d{1,2})?\s*(?:₽|руб(?:\.|лей|ля)?|р\.(?=\s|$))/giu;

export function reportedPrices(messages) {
  const results = [];
  for (const message of messages) {
    for (const match of message.text.matchAll(rubles)) {
      const whole = Number(match[1].replace(/\s/g, ''));
      const decimal = (match[2]?.slice(1) || '').padEnd(2, '0');
      results.push({ messageId: message.id, quote: match[0], amountMinor: whole * 100 + Number(decimal) });
    }
  }
  return results;
}

export const formatMoney = (minor) =>
  new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: minor % 100 ? 2 : 0 })
    .format(minor / 100);
