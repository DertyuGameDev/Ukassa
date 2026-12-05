import { decodeXmlText as decode, spreadsheetPackage } from './document-package.mjs';
const sharedStringLimit = 20_000;
const excerptLimit = 4800;
const rowLimit = 80;
const columnLimit = 48;
const worksheetPrefixLimit = 4_000_000;
const cellMarkupLimit = 256_000;
export const worksheetTitlePrefix = 'Лист XLSX: ';
export const worksheetCheckPrefix = 'Проверочный лист XLSX: ';
const prefix = '(?:[A-Za-z_][\\w.-]*:)?';
const attributesPattern = String.raw`((?:[^<>"']|"[^"<]*"|'[^'<]*')*)`;

function* elements(xml, name) {
  const tags = new RegExp(`<(/?)${prefix}${name}(?=[\\s/>])${attributesPattern}>`, 'gu');
  let opened;
  for (const match of xml.matchAll(tags)) {
    if (match[1]) {
      if (opened) yield { attributes: opened[2], body: xml.slice(opened.index + opened[0].length, match.index),
        start: opened.index, end: match.index + match[0].length };
      opened = undefined;
    } else if (match[2].trimEnd().endsWith('/')) {
      yield { attributes: match[2], body: '', start: match.index, end: match.index + match[0].length };
    } else {
      opened = match;
    }
  }
}

function attributes(source) {
  return Object.fromEntries([...source.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)]
    .map(([, name, double, single]) => [name, decode(double ?? single)]));
}

function body(xml, name) { return elements(xml, name).next().value?.body || ''; }

function richText(markup) {
  const guides = elements(markup, 'rPh');
  let guide = guides.next().value;
  const result = [];
  for (const item of elements(markup, 't')) {
    while (guide && item.start >= guide.end) guide = guides.next().value;
    if (!guide || item.start < guide.start) result.push(decode(item.body));
  }
  return result.join('');
}

const worksheetPath = /^xl\/worksheets\/[A-Za-z0-9._-]+\.xml$/u;
const stringsPath = /^xl\/[A-Za-z0-9._-]+\.xml$/u;
const scaffolding = /(?:^|[^\p{L}\p{N}])(?:тест(?:ы|ов(?:ый|ая|ые)|[-_ ]?кейсы?)?|сценари[ийяев]+|оглавление|содержание|проверки|шаблоны?|примеры?|tests?|test[-_ ]?cases?|scenarios?|templates?|contents|fixtures?)(?=$|[^\p{L}\p{N}])/iu;
const scenarioField = /^(?:case[-_ ]?id|test[-_ ]?case|сценарий|реплика|ожидаемый\s+(?:ответ|результат)|шаги\s+теста|expected\s+(?:answer|result))$/iu;
const formula = new RegExp(`<${prefix}f(?=[\\s/>])`, 'u');
const sheetDataOpen = new RegExp(`<${prefix}sheetData(?=[\\s>])${attributesPattern}>`, 'u');
const sheetDataClose = new RegExp(`</${prefix}sheetData\\s*>`, 'u');

function partPath(target) { return target.startsWith('/') ? target.slice(1) : 'xl/' + target; }

function column(reference) {
  const letters = /^([A-Z]{1,3})[1-9]\d{0,6}$/u.exec(reference.toUpperCase())?.[1];
  if (!letters) return columnLimit;
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function cellValue(type, markup, strings) {
  if (formula.test(markup)) return '';
  if (type === 'inlineStr') return richText(body(markup, 'is'));
  const value = body(markup, 'v').trim();
  if (type === 's') return /^\d{1,7}$/u.test(value) ? strings[Number(value)] ?? null : '';
  if (type === 'str') return decode(value);
  if (type === 'd') return /^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/u.test(value) ? value : '';
  if (type === 'b') return value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : '';
  return (!type || type === 'n') && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u.test(value) ? value : '';
}

function parseRow(markup, strings) {
  const row = [];
  const used = new Set();
  let truncated = false;
  let next = 0;
  for (const cell of elements(markup, 'c')) {
    const { r, t } = attributes(cell.attributes);
    const index = r ? column(r) : next;
    next = index + 1;
    if (index >= columnLimit) continue;
    if (used.has(index)) return { row: [], truncated };
    used.add(index);
    if (cell.body.length > cellMarkupLimit) {
      truncated = true;
      continue;
    }
    const raw = cellValue(t, cell.body, strings);
    if (raw === null) {
      truncated = true;
      continue;
    }
    const value = raw.replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim();
    truncated ||= value.length > 1000;
    if (value) row[index] = value.slice(0, 1000).replace(/[\uD800-\uDBFF]$/u, '');
  }
  return { row, truncated };
}

function worksheetTsv(xml, strings, limit, includeChecks) {
  // The XML part has already passed complete ZIP integrity and declaration checks.
  // Scan only an initial window and accept rows with their closing tags present.
  const window = xml.slice(0, worksheetPrefixLimit);
  const clipped = window.length < xml.length;
  const sheetStart = sheetDataOpen.exec(window);
  const data = sheetStart ? window.slice(sheetStart.index + sheetStart[0].length) : '';
  const sheetEnd = data.search(sheetDataClose);
  const markup = sheetEnd >= 0 ? data.slice(0, sheetEnd) : clipped ? data : '';
  const rows = [];
  let columns = 0;
  let review = false;
  let truncated = clipped && sheetEnd < 0;
  for (const entry of elements(markup, 'row')) {
    if (/^(?:true|1)$/u.test(attributes(entry.attributes).hidden || '')) continue;
    const { row, truncated: shortened } = parseRow(entry.body, strings);
    truncated ||= shortened;
    const values = row.filter(Boolean);
    if (!values.length) continue;
    review ||= values.some((value) => scenarioField.test(value)) || (values.length === 1 && scaffolding.test(values[0]));
    if (review && !includeChecks) break;
    rows.push(row);
    columns = Math.max(columns, row.length);
    if (rows.length >= rowLimit) break;
  }
  const result = [];
  let available = limit;
  for (const row of rows) {
    row.length = columns;
    const line = row.map((value) => value.startsWith('"') ? '"' + value.replaceAll('"', '""') + '"' : value).join('\t');
    if (line.length > available) break;
    result.push(line);
    available -= line.length + 1;
  }
  return { text: result.join('\n'), truncated: truncated || result.length < rows.length || rows.length === rowLimit, review };
}

function workbookSources(bytes, limit, includeChecks = false) {
  const bundle = spreadsheetPackage(bytes);
  if (!bundle) return [];
  const { read: readPart } = bundle;
  const workbook = readPart('xl/workbook.xml');
  const relationships = readPart('xl/_rels/workbook.xml.rels');
  if (!workbook || !relationships) return [];
  const sheets = new Map();
  let stringsFile = '';
  for (const entry of elements(relationships, 'Relationship')) {
    const { Id, Type, Target, TargetMode } = attributes(entry.attributes);
    if (!Id || !Type || !Target || (TargetMode && TargetMode !== 'Internal')) continue;
    const path = partPath(Target);
    if (Type.endsWith('/worksheet') && worksheetPath.test(path)) {
      if (sheets.has(Id)) return [];
      sheets.set(Id, path);
    } else if (Type.endsWith('/sharedStrings') && stringsPath.test(path)) {
      if (stringsFile) return [];
      stringsFile = path;
    }
  }
  const strings = [];
  if (stringsFile) {
    for (const { body } of elements(readPart(stringsFile, 'sharedStrings'), 'si')) {
      strings.push(body.length > cellMarkupLimit ? undefined : richText(body));
      if (strings.length === sharedStringLimit) break;
    }
  }
  const found = [];
  for (const entry of elements(workbook, 'sheet')) {
    const fields = attributes(entry.attributes);
    if (!fields.name || (fields.state && fields.state !== 'visible')) continue;
    const review = scaffolding.test(fields.name);
    if (review && !includeChecks) continue;
    const relation = Object.keys(fields).find((key) => key.endsWith(':id'));
    if (!relation) continue;
    const path = sheets.get(fields[relation]);
    if (!path) continue;
    const xml = readPart(path, 'worksheet');
    const table = worksheetTsv(xml, strings, limit, includeChecks);
    if (table.text || table.truncated || !xml) {
      found.push({ ...table, title: fields.name.replace(/\s+/gu, ' ').slice(0, 100),
        review: review || table.review, truncated: table.truncated || !xml });
    }
  }
  return found;
}

export function xlsxSource(bytes) {
  const tabs = workbookSources(bytes, excerptLimit);
  return (tabs.find(({ text }) => text.includes('\n')) || tabs.find(({ text }) => text))?.text || '';
}

export function xlsxDocumentSource(bytes, limit) {
  const tabs = workbookSources(bytes, limit, true);
  const readable = tabs.filter(({ text }) => text);
  let truncated = tabs.some((sheet) => sheet.truncated);
  let available = limit;
  const blocks = [];
  for (const [index, sheet] of readable.entries()) {
    const heading = (sheet.review ? worksheetCheckPrefix : worksheetTitlePrefix) + sheet.title + '\n';
    const target = Math.floor(available / (readable.length - index));
    const end = sheet.text.length + heading.length + 2 <= target ? sheet.text.length :
      sheet.text.lastIndexOf('\n', target - heading.length - 2);
    if (end < sheet.text.length) truncated = true;
    if (end < 0 || target <= heading.length + 2) continue;
    const block = heading + sheet.text.slice(0, end);
    blocks.push(block);
    available -= block.length + 2;
  }
  return { text: blocks.join('\n\n'), truncated };
}
