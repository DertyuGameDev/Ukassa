import { crc32, inflateRawSync } from 'node:zlib';

const archiveLimit = 8_000_000;
const entryLimit = 256;
const partLimit = 1_000_000;
const sharedStringLimit = 20_000;
const excerptLimit = 4800;
const rowLimit = 80;
const columnLimit = 48;
const localSignature = 0x04034b50;
const centralSignature = 0x02014b50;
const endSignature = 0x06054b50;

function zipDirectory(bytes) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== localSignature) return null;
  const searchStart = Math.max(0, bytes.length - 22 - 65535);
  for (let end = bytes.length - 22; end >= searchStart; end--) {
    if (bytes.readUInt32LE(end) !== endSignature || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) continue;
    const count = bytes.readUInt16LE(end + 10);
    const start = bytes.readUInt32LE(end + 16);
    if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count || !count || count > entryLimit ||
        start + bytes.readUInt32LE(end + 12) !== end) return null;
    const entries = new Map();
    let position = start;
    for (let index = 0; index < count; index++) {
      if (position + 46 > end || bytes.readUInt32LE(position) !== centralSignature) return null;
      const nameStart = position + 46;
      const nameEnd = nameStart + bytes.readUInt16LE(position + 28);
      const next = nameEnd + bytes.readUInt16LE(position + 30) + bytes.readUInt16LE(position + 32);
      if (next > end || bytes.readUInt16LE(position + 34) !== 0) return null;
      const name = bytes.toString('utf8', nameStart, nameEnd);
      if (!name || entries.has(name)) return null;
      entries.set(name, { flags: bytes.readUInt16LE(position + 8), method: bytes.readUInt16LE(position + 10),
        checksum: bytes.readUInt32LE(position + 16), compressed: bytes.readUInt32LE(position + 20),
        size: bytes.readUInt32LE(position + 24), offset: bytes.readUInt32LE(position + 42) });
      position = next;
    }
    return position === end ? { start, entries } : null;
  }
  return null;
}

function xmlText(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  const directives = /<!--|<\?|<!/gu;
  const parts = [];
  let start = 0;
  for (let match = directives.exec(text); match; match = directives.exec(text)) {
    // Drop comments and processing instructions. Never expand XML declarations or entities.
    if (match[0] === '<!') return '';
    const terminator = match[0] === '<!--' ? '-->' : '?>';
    const end = text.indexOf(terminator, directives.lastIndex);
    if (end < 0) return '';
    parts.push(text.slice(start, match.index));
    start = end + terminator.length;
    directives.lastIndex = start;
  }
  parts.push(text.slice(start));
  return parts.join('');
}

function packageParts(bytes, directory) {
  let remaining = 3 * partLimit;
  return (name) => {
    const part = directory.entries.get(name);
    if (!part || !part.size || part.size > partLimit || part.size > remaining || (part.flags & 0x2041) ||
        ![0, 8].includes(part.method) || part.offset + 30 > directory.start ||
        bytes.readUInt32LE(part.offset) !== localSignature || bytes.readUInt16LE(part.offset + 6) !== part.flags ||
        bytes.readUInt16LE(part.offset + 8) !== part.method) return '';
    const nameStart = part.offset + 30;
    const nameEnd = nameStart + bytes.readUInt16LE(part.offset + 26);
    const begin = nameEnd + bytes.readUInt16LE(part.offset + 28);
    if (begin + part.compressed > directory.start || bytes.toString('utf8', nameStart, nameEnd) !== name) return '';
    if (part.method === 0 && part.compressed !== part.size) return '';
    remaining -= part.size;
    try {
      const compressed = bytes.subarray(begin, begin + part.compressed);
      const data = part.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: part.size });
      return data.length === part.size && crc32(data) === part.checksum ? xmlText(data) : '';
    } catch {
      return '';
    }
  };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#(?:\d{1,7}|x[\da-fA-F]{1,6}));/gu, (original, entity) => {
    if (Object.hasOwn(entities, entity)) return entities[entity];
    const hex = entity[1] === 'x';
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : original;
  });
}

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

function partPath(target) { return target.startsWith('/') ? target.slice(1) : 'xl/' + target; }

function column(reference) {
  const letters = /^([A-Z]{1,3})[1-9]\d{0,6}$/u.exec(reference)?.[1];
  if (!letters) return columnLimit;
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function cellValue(type, markup, strings) {
  if (formula.test(markup)) return '';
  if (type === 'inlineStr') return richText(body(markup, 'is'));
  const value = body(markup, 'v').trim();
  if (type === 's') return /^\d{1,7}$/u.test(value) ? strings[Number(value)] || '' : '';
  if (type === 'b') return value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : '';
  return (!type || type === 'n') && /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u.test(value) ? value : '';
}

function parseRow(markup, strings) {
  const row = [];
  const used = new Set();
  let next = 0;
  for (const cell of elements(markup, 'c')) {
    const { r, t } = attributes(cell.attributes);
    const index = r ? column(r) : next;
    next = index + 1;
    if (index >= columnLimit) continue;
    if (used.has(index)) return [];
    used.add(index);
    const value = cellValue(t, cell.body, strings).replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim().slice(0, 1000);
    if (value) row[index] = value;
  }
  return row;
}

function worksheetTsv(xml, strings) {
  const rows = [];
  let columns = 0;
  for (const entry of elements(body(xml, 'sheetData'), 'row')) {
    if (/^(?:true|1)$/u.test(attributes(entry.attributes).hidden || '')) continue;
    const row = parseRow(entry.body, strings);
    const values = row.filter(Boolean);
    if (!values.length) continue;
    if (values.some((value) => scenarioField.test(value)) || (values.length === 1 && scaffolding.test(values[0]))) break;
    rows.push(row);
    columns = Math.max(columns, row.length);
    if (rows.length >= rowLimit) break;
  }
  const result = [];
  let available = excerptLimit;
  for (const row of rows) {
    row.length = columns;
    const line = row.map((value) => value.startsWith('"') ? '"' + value.replaceAll('"', '""') + '"' : value).join('\t');
    if (line.length > available) break;
    result.push(line);
    available -= line.length + 1;
  }
  return result.join('\n');
}

export function xlsxSource(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > archiveLimit) return '';
  const directory = zipDirectory(bytes);
  if (!directory) return '';
  const readPart = packageParts(bytes, directory);
  const workbook = readPart('xl/workbook.xml');
  const relationships = readPart('xl/_rels/workbook.xml.rels');
  if (!workbook || !relationships) return '';
  const sheets = new Map();
  let stringsFile = '';
  for (const entry of elements(relationships, 'Relationship')) {
    const { Id, Type, Target, TargetMode } = attributes(entry.attributes);
    if (!Id || !Type || !Target || (TargetMode && TargetMode !== 'Internal')) continue;
    const path = partPath(Target);
    if (Type.endsWith('/worksheet') && worksheetPath.test(path)) {
      if (sheets.has(Id)) return '';
      sheets.set(Id, path);
    } else if (Type.endsWith('/sharedStrings') && stringsPath.test(path)) {
      if (stringsFile) return '';
      stringsFile = path;
    }
  }
  const strings = [];
  if (stringsFile) {
    for (const { body } of elements(readPart(stringsFile), 'si')) {
      strings.push(richText(body));
      if (strings.length === sharedStringLimit) break;
    }
  }
  let singleRow = '';
  for (const entry of elements(workbook, 'sheet')) {
    const fields = attributes(entry.attributes);
    if (!fields.name || scaffolding.test(fields.name) || (fields.state && fields.state !== 'visible')) continue;
    const relation = Object.keys(fields).find((key) => key.endsWith(':id'));
    if (!relation) continue;
    const path = sheets.get(fields[relation]);
    if (!path) continue;
    const tsv = worksheetTsv(readPart(path), strings);
    if (tsv.includes('\n')) return tsv;
    singleRow ||= tsv;
  }
  return singleRow;
}
