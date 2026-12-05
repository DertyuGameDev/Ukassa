import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { decodeXmlText, documentPackage } from './document-package.mjs';

const textTypes = new Set(['txt', 'text', 'md', 'markdown', 'rst', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yaml', 'yml',
  'toml', 'log', 'srt', 'vtt', 'ini', 'html', 'htm']);
const documentTypes = new Set(['pdf', 'doc', 'docx', 'odt', 'odp', 'rtf', 'xlsx', 'pptx', 'sql', 'sqlite', 'jpeg', 'zip']);
const documentAliases = new Map([
  ['sqlite3', 'sqlite'], ['db', 'sqlite'], ['db3', 'sqlite'], ['jpg', 'jpeg'], ['xlsm', 'xlsx'],
  ['docm', 'docx'], ['pptm', 'pptx'], ['ppsx', 'pptx'], ['psql', 'sql']
]);
const documentMime = new Map([
  ['application/pdf', 'pdf'], ['application/msword', 'doc'], ['application/rtf', 'rtf'],
  ['application/vnd.oasis.opendocument.text', 'odt'], ['application/vnd.oasis.opendocument.presentation', 'odp'],
  ['application/sql', 'sql'], ['application/x-sql', 'sql'], ['text/sql', 'sql'], ['text/x-sql', 'sql'],
  ['application/vnd.sqlite3', 'sqlite'], ['application/x-sqlite3', 'sqlite'], ['image/jpeg', 'jpeg'],
  ['application/zip', 'zip'], ['application/x-zip-compressed', 'zip'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx']
]);
export const documentByteLimit = 12_000_000;
const empty = { text: '', truncated: false };
const sqliteMagic = Buffer.from('SQLite format 3\u0000');
const zipMagic = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const jpegMagic = Buffer.from([0xff, 0xd8, 0xff]);

export function documentKind(name, mime = '', bytes) {
  const extension = extname(name).slice(1).toLowerCase();
  const media = mime.toLowerCase().split(';', 1)[0].trim();
  const hint = documentAliases.get(extension) || (documentTypes.has(extension) && extension) || documentMime.get(media);
  if (bytes?.subarray(0, sqliteMagic.length).equals(sqliteMagic)) return 'sqlite';
  if (bytes?.subarray(0, jpegMagic.length).equals(jpegMagic)) return 'jpeg';
  if (bytes?.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  if (bytes?.subarray(0, zipMagic.length).equals(zipMagic)) {
    return ['docx', 'odt', 'odp', 'xlsx', 'pptx'].includes(hint) ? hint : 'zip';
  }
  return hint || (textTypes.has(extension) || media.startsWith('text/') ? 'text' : '');
}

export function packagedDocumentKind(bytes) {
  const bundle = documentPackage(bytes);
  if (!bundle) return '';
  if (bundle.names.includes('xl/workbook.xml')) return 'xlsx';
  if (bundle.names.includes('word/document.xml')) return 'docx';
  if (bundle.names.includes('ppt/presentation.xml')) return 'pptx';
  if (bundle.names.includes('content.xml')) {
    const format = documentMime.get(bundle.read('mimetype').trim());
    if (format === 'odt' || format === 'odp') return format;
  }
  return '';
}

function limited(value, limit, incomplete = false) {
  const text = value.replace(/\r\n?/gu, '\n').trim();
  return { text: text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd(), truncated: incomplete || text.length > limit };
}

export function decodeText(bytes, limit, incomplete) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  let text;
  try {
    text = new TextDecoder(utf16 || 'utf-8', { fatal: true }).decode(bytes, { stream: incomplete });
  } catch {
    if (utf16) return empty;
    text = new TextDecoder('windows-1251').decode(bytes);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/u.test(text)) return empty;
  return limited(text, limit, incomplete);
}

function markupText(xml, breaks) {
  return decodeXmlText(xml.replace(breaks, '\n').replace(/<[^>]*>/gu, '')).replace(/\n(?:\s*\n)+/gu, '\n\n');
}

function officeText(format, bytes, limit) {
  const bundle = documentPackage(bytes);
  if (!bundle) return empty;
  if (format === 'docx') {
    return limited(markupText(bundle.read('word/document.xml'), /<\/w:p\s*>|<w:br\b[^>]*\/\s*>|<\/w:tr\s*>/gu), limit);
  }
  if (format === 'odt' || format === 'odp') {
    const container = format === 'odt' ? 'text' : 'presentation';
    const pattern = new RegExp(`<office:${container}\\b[^>]*>([\\s\\S]*?)<\\/office:${container}\\s*>`, 'u');
    const content = pattern.exec(bundle.read('content.xml'))?.[1] || '';
    return limited(markupText(content, /<\/(?:text:[hp]|draw:page)\s*>|<text:line-break\b[^>]*\/\s*>/gu), limit);
  }
  const slides = bundle.names.filter((name) => /^ppt\/slides\/slide[1-9]\d*\.xml$/u.test(name))
    .sort((a, b) => Number(a.match(/\d+/u)[0]) - Number(b.match(/\d+/u)[0]));
  const selected = slides.slice(0, 40);
  const parts = selected.map((file) => bundle.read(file));
  return limited(parts.map((part) => markupText(part, /<\/a:p\s*>|<a:br\b[^>]*\/\s*>/gu)).join('\n\n'),
    limit, selected.length < slides.length || parts.some((part) => !part));
}

async function workerText(location, workerData, timeout = 9000) {
  const worker = new Worker(location, { workerData, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 24 } });
  let timer;
  try {
    return await new Promise((resolve) => {
      timer = setTimeout(() => resolve({ text: '', truncated: true }), timeout);
      worker.once('message', resolve);
      worker.once('error', () => resolve(empty));
      worker.once('exit', () => resolve(empty));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function pdfText(bytes, limit) {
  if (bytes.length > documentByteLimit || !bytes.subarray(0, 1024).includes('%PDF-')) return empty;
  const result = await workerText(new URL('./pdf-text-worker.mjs', import.meta.url), { bytes: Uint8Array.from(bytes), limit });
  return limited(result.text, limit, result.truncated);
}

async function sqliteText(bytes, limit) {
  if (bytes.length < 100 || !bytes.subarray(0, sqliteMagic.length).equals(sqliteMagic)) return empty;
  if (bytes.length > documentByteLimit) return { text: '', truncated: true };
  const directory = await mkdtemp(join(tmpdir(), 'watson-document-sqlite-'));
  try {
    const file = join(directory, 'source.sqlite');
    await writeFile(file, bytes, { mode: 0o600, flag: 'wx' });
    return await workerText(new URL('./document-sqlite-worker.mjs', import.meta.url), { file, limit }, 3500);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function portableDocumentText(format, bytes, limit) {
  if (format === 'pdf') return pdfText(bytes, limit);
  if (format === 'sqlite') return sqliteText(bytes, limit);
  if (['docx', 'odt', 'odp', 'pptx'].includes(format)) return officeText(format, bytes, limit);
  return empty;
}
