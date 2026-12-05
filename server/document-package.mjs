import { crc32, inflateRawSync } from 'node:zlib';

const archiveLimit = 8_000_000;
export const zipUploadLimit = archiveLimit;
const entryLimit = 256;
const partLimit = 1_000_000;
const spreadsheetPartLimits = new Map([['worksheet', 48_000_000], ['sharedStrings', 10_000_000]]);
const spreadsheetBudget = 60_000_000;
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

function packageParts(bytes, directory, maxSize = partLimit, budget = 3 * partLimit) {
  let remaining = budget;
  return (name, kind) => {
    const part = directory.entries.get(name);
    const maximum = typeof maxSize === 'number' ? maxSize : maxSize(kind);
    if (!part || !part.size || part.size > maximum || part.size > remaining || (part.flags & 0x2041) ||
        ![0, 8].includes(part.method) || part.offset + 30 > directory.start ||
        bytes.readUInt32LE(part.offset) !== localSignature || bytes.readUInt16LE(part.offset + 6) !== part.flags ||
        bytes.readUInt16LE(part.offset + 8) !== part.method) return null;
    const nameStart = part.offset + 30;
    const nameEnd = nameStart + bytes.readUInt16LE(part.offset + 26);
    const begin = nameEnd + bytes.readUInt16LE(part.offset + 28);
    if (begin + part.compressed > directory.start || bytes.toString('utf8', nameStart, nameEnd) !== name) return null;
    if (part.method === 0 && part.compressed !== part.size) return null;
    remaining -= part.size;
    try {
      const compressed = bytes.subarray(begin, begin + part.compressed);
      const data = part.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: part.size });
      return data.length === part.size && crc32(data) === part.checksum ? data : null;
    } catch {
      return null;
    }
  };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXmlText(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#(?:\d{1,7}|x[\da-fA-F]{1,6}));/gu, (original, entity) => {
    if (Object.hasOwn(entities, entity)) return entities[entity];
    const hex = entity[1] === 'x';
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : original;
  });
}

function readDocumentPackage(bytes, maxSize, budget) {
  if (!Buffer.isBuffer(bytes) || bytes.length > archiveLimit) return null;
  const directory = zipDirectory(bytes);
  if (!directory) return null;
  const read = packageParts(bytes, directory, maxSize, budget);
  return { names: [...directory.entries.keys()], read(name, kind) {
    const data = read(name, kind);
    try { return data ? xmlText(data) : ''; } catch { return ''; }
  } };
}

export function documentPackage(bytes) { return readDocumentPackage(bytes); }

export function spreadsheetPackage(bytes) {
  return readDocumentPackage(bytes, (kind) => spreadsheetPartLimits.get(kind) ?? partLimit, spreadsheetBudget);
}

export function zipFiles(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > zipUploadLimit) return null;
  const directory = zipDirectory(bytes);
  if (!directory) return null;
  const names = [...directory.entries.keys()].filter((name) => name.split('/').every((part) =>
    part && !part.startsWith('.') && part !== '__MACOSX' && !/[\\:\p{Cc}]/u.test(part)));
  return { names, read: packageParts(bytes, directory, zipUploadLimit, 16_000_000) };
}
