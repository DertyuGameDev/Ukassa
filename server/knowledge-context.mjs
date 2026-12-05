import { digest } from './config.mjs';
import { archiveKnowledgeParts, knowledgeSourceKind } from './sales-evidence.mjs';
import { sqlTablePrefix, sqliteTablePrefix } from './document-tables.mjs';
import { worksheetTitlePrefix } from './xlsx-source.mjs';

// The relay still accepts the previous limit during a staged rollout.
export const knowledgeContextLimit = 72_000;
export const knowledgePromptLimit = 2_450;

export function formatKnowledgeText(excerpt, level = 3) {
  const text = excerpt.trim().replace(/^([^\n]+)\n(={3,}|[-—]{3,})[ \t]*$/gmu,
    (_, title, underline) => (underline.startsWith('=') ? '# ' : '## ') + title.trim());
  const headings = /^(#{1,6})[ \t]+/gmu;
  const top = [...text.matchAll(headings)].reduce((min, [, heading]) => Math.min(min, heading.length), level);
  return text.replace(headings, (_, heading) => '#'.repeat(Math.min(6, heading.length + level - top)) + ' ')
    .replace(/</gu, '&lt;');
}

export function knowledgeRevision(sources) {
  return digest(JSON.stringify(sources.map(({ id, updated }) => [id, updated])));
}

const fieldLabels = {
  coverage: 'покрытие', exclusions: 'исключения', price: 'цена', limit: 'лимиты',
  duration: 'срок', term: 'срок', eligibility: 'условия участия', product: 'описание',
  rules: 'правила', cancellation: 'отмена', refund: 'возврат', schedule: 'расписание', age: 'возраст'
};
const bulkHeading = /^(?:оглавление|содержание|черновики|логи|(?:реестр|список|база|выгрузка)\s+(?:клиентов|покупателей|контактов|заявок)|(?:fake|mock|dummy)\s*(?:customers?|clients?))(?=$|[\s:.–—])/iu;
const noise = /^(?:вводная информация|общая информация|introduction|overview)[.!\s]*$/iu;
const condition = /(?<!\p{L})(?:если|только|при условии|кроме|до|после|обязател|нельзя|действу|возмещ|порядок|рассчитыва|определя|не покрыва)\p{L}*/iu;
const codeLike = /^\s*(?:\{|\[\s*["{\[]|(?:insert into|create table|select)\b)/iu;

const catalogKey = /(?:^|[\t,;|])\s*["']?(tariff_id|product_id|plan_id|policy_id)["']?\s*(?:$|[\t,;|])/iu;
const quantities = new Intl.PluralRules('ru');
const individualProducts = 12;

function quantity(count, names) {
  return count + ' ' + names[quantities.select(count)];
}

// Reserve space for both the character count and the UTF-8 bytes sent to the model.
function cost(value) {
  return Math.max(value.length, Math.ceil(Buffer.byteLength(value) / 2));
}

function brief(value, maximum = 100) {
  const clean = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (clean.length <= maximum) return clean;
  return clean.slice(0, maximum - 1).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…';
}

function markdown(value) {
  return value.replace(/[\\\x60*_{}\[\]<>#!|]/gu, '\\$&');
}

function versionInfo(source) {
  const id = source.versionId || (source.sourceId ? source.id : '');
  if (!id) return '';
  const date = Number.isFinite(source.updated) && source.updated > 0 && new Date(source.updated);
  const updated = date && !Number.isNaN(date.getTime()) ? ' · ' + date.toISOString().slice(0, 10) : '';
  return 'Версия ' + markdown(brief(id, 12)) + updated + '.';
}

function position(locator) {
  if (!locator) return '';
  const { member, section, sheet, table, row, recordId } = locator;
  const parts = [[member, 'файл архива'], [section, 'раздел'], [sheet, 'лист'], [table, 'таблица']]
    .filter(([value]) => !!value).map(([value, name]) => name + ' «' + markdown(brief(value, 38)) + '»');
  if (recordId != null) parts.push('запись ' + markdown(brief(recordId, 28)));
  else if (Number.isSafeInteger(row) && row > 0) parts.push('строка ' + row);
  return parts.join(', ');
}

function catalogEntries(documents) {
  const names = new Map();
  const products = new Map();
  for (const { facts, cases } of documents) {
    for (const { productId, product } of [...facts, ...cases]) {
      if (!productId || !product) continue;
      const name = product.toLocaleLowerCase('ru');
      if (!names.has(name)) names.set(name, productId);
      else if (names.get(name) !== productId) names.set(name, null);
    }
  }
  function entry(productId, product) {
    const name = product?.toLocaleLowerCase('ru');
    const id = productId || names.get(name);
    if (!id && !name) return null;
    const key = id ? 'id:' + id : 'name:' + name;
    if (!products.has(key)) products.set(key, { id, product, aliases: new Set(), locations: new Map() });
    const result = products.get(key);
    result.product ||= product;
    return result;
  }
  const catalogs = [];
  for (const { facts, aliases, cases, name, keyColumn } of documents) {
    const groups = new Map();
    for (const item of [...facts, ...cases]) {
      const current = entry(item.productId, item.product);
      if (!current) continue;
      const { member, section, sheet, table } = item.locator || {};
      const label = position({ member, section, sheet, table });
      const group = groups.get(label) || { items: [], products: new Set(), fields: new Set() };
      const kind = item.kind || item.field;
      const field = (Object.hasOwn(fieldLabels, kind) && fieldLabels[kind]) || (item.caseId ? 'решения по ситуациям' : 'условия');
      group.items.push({ current, field, locator: item.locator });
      group.products.add(current);
      group.fields.add(field);
      groups.set(label, group);
    }
    const filename = '«' + markdown(brief(name, 70)) + '»';
    for (const [label, { items, products, fields }] of groups) {
      if (products.size > individualProducts) {
        const count = quantity(products.size, { one: 'позиция', few: 'позиции', many: 'позиций', other: 'позиции' });
        const location = filename + (label ? ', ' + label : '');
        const byId = [...products].some(({ id }) => id);
        catalogs.push({ title: '- ' + location + '. В индексе ' + count + '. Доступные сведения — ' + [...fields].join(', ') +
          '. Поиск ' + (keyColumn ? 'по колонке ' + keyColumn : byId ? 'по ID или названию' : 'по названию') + '.' });
        continue;
      }
      const location = filename + (label ? ', ' + label : '');
      for (const { current, field, locator } of items) {
        const group = current.locations.get(location) || { fields: new Set(), addresses: new Set(), priority: 0 };
        group.fields.add(field);
        const { recordId, row } = locator || {};
        const address = position({ recordId, row });
        if (address) group.addresses.add(address);
        const priority = field === 'решения по ситуациям' ? 0 : field === 'условия' ? 1 : 2;
        group.priority = Math.max(group.priority, priority);
        current.locations.set(location, group);
      }
    }
    for (const { productId, alias } of aliases) {
      if (productId && alias) entry(productId).aliases.add(alias);
    }
  }
  const details = [...products.values()].filter(({ locations }) => locations.size).map(({ id, product, aliases, locations }) => {
    const title = product ? '«' + markdown(brief(product, 64)) + '»' : 'Продукт';
    const reference = id ? ' (ID ' + markdown(brief(id, 44)) + ')' : '';
    const also = [...aliases].slice(0, 4).map((alias) => '«' + markdown(brief(alias, 52)) + '»');
    const links = [...locations].sort((a, b) => b[1].priority - a[1].priority).map(([location, { fields, addresses }]) => {
      const address = addresses.size === 1 ? ', ' + addresses.values().next().value : '';
      return ' ' + [...fields].join(', ') + ' — ' + location + address + '.';
    });
    return { title: '- ' + title + reference + '.', aliases: also.length ? ' Также ' + also.join(', ') + '.' : '', links };
  });
  return [...catalogs, ...details];
}

function abbreviateCatalog(documents, allowance) {
  const rows = [];
  let incomplete = false;
  for (const { title, aliases, links = [] } of catalogEntries(documents)) {
    if (cost(title) + 1 > allowance) { incomplete = true; continue; }
    rows.push({ title, aliases: '', availableAliases: aliases, links, details: '' });
    allowance -= cost(title) + 1;
  }
  // Give each product a source before adding extra links for products with long histories.
  for (let rank = 0; rank < 3; rank++) {
    for (const row of rows) {
      const link = row.links[rank];
      if (!link) continue;
      if (cost(link) > allowance) { incomplete = true; continue; }
      row.details += link;
      allowance -= cost(link);
    }
  }
  for (const row of rows) {
    if (!row.availableAliases) continue;
    if (cost(row.availableAliases) > allowance) { incomplete = true; continue; }
    row.aliases = row.availableAliases;
    allowance -= cost(row.aliases);
  }
  return { body: rows.map(({ title, aliases, details }) => title + aliases + details).join('\n'), incomplete };
}

function documentUnits(excerpt, kind, facts, cases) {
  const entries = [];
  const seen = new Set();
  const sentences = /(?<=[!?])\s+|(?<=\.)\s+(?=[\p{Lu}«"])/u;
  const caseText = new Set(cases.flatMap(({ situation, decision, ask }) => [situation, decision, ask]
    .filter(Boolean).flatMap((description) => brief(description, 1_000).split(sentences)
      .map((line) => line.trim().toLocaleLowerCase('ru')))));
  let incomplete = false;
  function add(text, section = '', priority = 0) {
    const clean = text.replace(/\s+/gu, ' ').trim();
    if (!clean || noise.test(clean) || bulkHeading.test(clean)) return;
    if (clean.length > 360) { incomplete = true; return; }
    const key = clean.toLocaleLowerCase('ru');
    if (seen.has(key) || caseText.has(key)) return;
    seen.add(key);
    entries.push({ text: markdown(clean), section: markdown(brief(section, 72)),
      rank: priority + (condition.test(clean) ? 4 : 0) + (/\d|₽/u.test(clean) ? 3 : 0), order: entries.length });
  }

  if (kind === 'text' && !codeLike.test(excerpt.trimStart())) {
    const lines = excerpt.split(/\r?\n/u);
    let section = '';
    let privateLevel = 0;
    let fence = '';
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].trim();
      const marker = /^(?:\x60{3,}|~{3,})/u.exec(line);
      if (fence) {
        if (marker?.[0].startsWith(fence)) fence = '';
        continue;
      }
      if (marker) { fence = marker[0]; continue; }
      if (!line) continue;
      const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
      const underline = /^(?:={3,}|-{3,}|—{3,})\s*$/u.exec(lines[index + 1] || '');
      if (heading || underline) {
        const level = heading ? heading[1].length : underline[0].startsWith('=') ? 1 : 2;
        const name = heading?.[2] || line;
        if (!heading) index++;
        if (privateLevel && privateLevel < level) continue;
        const caseSection = cases.length && /^(?:ситуаци|кейс|пример|scenario|case)/iu.test(name);
        privateLevel = bulkHeading.test(name) || caseSection ? level : 0;
        section = name;
        continue;
      }
      if (privateLevel || codeLike.test(line) || line.includes('|') || line.includes('\t') ||
          ((line.match(/[;,]/gu) || []).length > 2 && !/[.!?]$/u.test(line))) continue;
      for (const sentence of line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '')
        .split(sentences)) add(sentence, section);
    }
  }
  for (const fact of facts) {
    if (kind !== 'text' || fact.locator?.table || fact.locator?.sheet || fact.locator?.column ||
        bulkHeading.test(fact.locator?.section || fact.context || '')) continue;
    add(fact.statement || fact.quote || fact.text || '', fact.locator?.section, 5);
  }
  if (cases.length) {
    const codes = [...new Set(cases.map(({ caseId }) => caseId).filter(Boolean))];
    const sampleCodes = codes.slice(0, 6).map((code) => brief(code, 26));
    const codeList = sampleCodes.length ? ' Коды ' + sampleCodes.join(', ') + (codes.length > sampleCodes.length ? ' и другие.' : '.') : '';
    add('Примеры решений по обращениям. В файле ' +
      quantity(cases.length, { one: 'ситуация', few: 'ситуации', many: 'ситуаций', other: 'ситуации' }) +
      '.' + codeList, '', 9);
  }

  const frequency = new Map();
  const sets = entries.map(({ text }) => new Set(text.toLocaleLowerCase('ru').match(/\p{L}{5,}/gu) || []));
  for (const terms of sets) {
    for (const word of terms) frequency.set(word, (frequency.get(word) || 0) + 1);
  }
  for (const [index, item] of entries.entries()) {
    item.rank += Math.min(3, [...sets[index]].filter((word) => frequency.get(word) === 1).length) * 0.35;
  }
  return { entries, incomplete };
}

function abbreviateDocument(entries, allowance) {
  const picked = [];
  const headings = new Set();
  for (const item of entries.toSorted((a, b) => b.rank - a.rank || a.order - b.order)) {
    if (cost(item.text) + 3 > allowance) continue;
    allowance -= cost(item.text) + 3;
    if (item.section && !headings.has(item.section) && allowance >= cost(item.section) + 6) {
      headings.add(item.section);
      allowance -= cost(item.section) + 6;
    }
    picked.push(item);
  }
  const sections = new Map([['', []]]);
  for (const item of picked.toSorted((a, b) => a.order - b.order)) {
    const title = headings.has(item.section) ? item.section : '';
    if (!sections.has(title)) sections.set(title, []);
    sections.get(title).push('- ' + item.text);
  }
  const lines = [...sections].flatMap(([title, items]) => title ? ['### ' + title, ...items] : items);
  return { body: lines.join('\n'), incomplete: picked.length !== entries.length };
}

function headers({ name, excerpt }) {
  const kind = knowledgeSourceKind(name, excerpt);
  if (kind === 'archive') return (archiveKnowledgeParts(name, excerpt) || [])
    .flatMap(({ name, content }) => headers({ name, excerpt: content }));
  if (kind !== 'table') return [];
  const prefixes = [sqlTablePrefix, sqliteTablePrefix, worksheetTitlePrefix];
  const structured = excerpt.split(/\n\n/u).filter((block) => prefixes.some((prefix) => block.startsWith(prefix)));
  return structured.length ? structured.map((block) => block.split(/\r?\n/u, 2)[1] || '')
    : [excerpt.trimStart().split(/\r?\n/u, 1)[0]];
}

function keyColumn(source) {
  return headers(source).find((line) => /[\t,;|]/u.test(line) && catalogKey.test(line))?.match(catalogKey)?.[1];
}

function connectionNote(sources, index) {
  const linked = new Map();
  for (const [source, descriptor] of index.entries()) {
    const { facts = [], cases = [], aliases = [] } = descriptor || {};
    for (const { productId } of [...facts, ...cases, ...aliases]) {
      if (!productId) continue;
      const documents = linked.get(productId) || new Set();
      documents.add(source);
      linked.set(productId, documents);
    }
  }
  const related = new Set([...linked.values()].filter((documents) => documents.size > 1).flatMap((documents) => [...documents]));
  if (!related.size) return '';
  const header = sources.filter((_, offset) => related.has(offset)).map(keyColumn).find(Boolean);
  return '\n\nСопоставляйте сведения об одном продукте по общему ID' +
    (header ? ' в колонке ' + header : '') + '.';
}

export function buildKnowledgeContext(sources, index = []) {
  if (!sources.length) return null;
  const heading = '# Карта базы магазина\n\nСверяйте условия по указанной записи в активной версии источника.' +
    connectionNote(sources, index);
  const namesBudget = Math.max(12, Math.min(120,
    Math.floor((knowledgePromptLimit - cost(heading)) / sources.length) - 25));
  const documents = sources.map((source, offset) => {
    const { name, excerpt, truncated } = source;
    const { facts = [], aliases = [], cases = [] } = index[offset] || {};
    const kind = knowledgeSourceKind(name, excerpt);
    const title = brief(name, namesBudget);
    const label = { table: ' · таблица', archive: ' · архив', sql: ' · SQL' }[kind] || '';
    const { entries, incomplete } = documentUnits(excerpt, kind, facts, cases);
    return { name, facts, aliases, cases, entries, keyColumn: keyColumn(source), title: '\n\n## ' + markdown(title) + label,
      version: versionInfo(source), incomplete: !!truncated || incomplete || kind !== 'text' || title.endsWith('…') };
  });

  let available = knowledgePromptLimit - cost(heading) - 1;
  let truncated = false;
  const shown = [];
  for (const document of documents) {
    if (available < cost(document.title)) { truncated = true; break; }
    available -= cost(document.title);
    shown.push(document);
  }
  const productHeading = '\n\n## Продукты и источники\n';
  const productBudget = Math.min(1_150, Math.floor(available / 2));
  const catalog = abbreviateCatalog(shown, productBudget - cost(productHeading));
  const products = catalog.body ? productHeading + catalog.body : '';
  truncated ||= catalog.incomplete;
  available -= cost(products);

  const sizes = shown.map(({ entries, version }) => entries.reduce((sum, { text }) => sum + cost(text) + 3, 0) +
    [...new Set(entries.map(({ section }) => section).filter(Boolean))].reduce((sum, name) => sum + cost(name) + 6, 0) +
    cost(version) + 4).sort((a, b) => a - b);
  let allowance = 0;
  for (const [offset, length] of sizes.entries()) {
    allowance = Math.floor(available / (sizes.length - offset));
    if (length > allowance) break;
    available -= length;
  }
  const sections = shown.map((document) => {
    const version = document.version && cost(document.version) + 6 <= allowance ? document.version : '';
    const { body, incomplete } = abbreviateDocument(document.entries, allowance - cost(version) - 4);
    truncated ||= incomplete || document.incomplete || version !== document.version;
    return document.title + (version ? '\n\n' + version : '') + (body ? '\n\n' + body : '');
  });
  return { markdown: heading + products + sections.join('') + '\n', revision: knowledgeRevision(sources),
    sourceCount: sources.length, truncated };
}
