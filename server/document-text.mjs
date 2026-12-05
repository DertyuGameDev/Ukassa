import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { decodeXmlText, documentPackage } from './document-package.mjs';

const textTypes = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'srt', 'vtt', 'ini', 'html']);
const documentTypes = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'xlsx', 'pptx']);
const documentMime = new Map([
  ['application/pdf', 'pdf'], ['application/msword', 'doc'], ['application/rtf', 'rtf'],
  ['application/vnd.oasis.opendocument.text', 'odt'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx']
]);
export const documentByteLimit = 12_000_000;
const empty = { text: '', truncated: false };

export function documentKind(name, mime) {
  const extension = extname(name).slice(1).toLowerCase();
  if (documentTypes.has(extension)) return extension;
  return documentMime.get(mime) || (textTypes.has(extension) || mime.startsWith('text/') ? 'text' : '');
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
  if (format === 'odt') {
    const content = /<office:text\b[^>]*>([\s\S]*?)<\/office:text\s*>/u.exec(bundle.read('content.xml'))?.[1] || '';
    return limited(markupText(content, /<\/text:[hp]\s*>|<text:line-break\b[^>]*\/\s*>/gu), limit);
  }
  const slides = bundle.names.filter((name) => /^ppt\/slides\/slide[1-9]\d*\.xml$/u.test(name))
    .sort((a, b) => Number(a.match(/\d+/u)[0]) - Number(b.match(/\d+/u)[0]));
  const selected = slides.slice(0, 40);
  const parts = selected.map((file) => bundle.read(file));
  return limited(parts.map((part) => markupText(part, /<\/a:p\s*>|<a:br\b[^>]*\/\s*>/gu)).join('\n\n'),
    limit, selected.length < slides.length || parts.some((part) => !part));
}

async function pdfText(bytes, limit) {
  if (bytes.length > documentByteLimit || !bytes.subarray(0, 1024).includes('%PDF-')) return empty;
  const worker = new Worker(new URL('./pdf-text-worker.mjs', import.meta.url), {
    workerData: { bytes: Uint8Array.from(bytes), limit }, execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 24 }
  });
  let timer;
  try {
    const result = await new Promise((resolve) => {
      timer = setTimeout(() => resolve(empty), 9000);
      worker.once('message', resolve);
      worker.once('error', () => resolve(empty));
      worker.once('exit', () => resolve(empty));
    });
    return limited(result.text, limit, result.truncated);
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

export function portableDocumentText(format, bytes, limit) {
  if (format === 'pdf') return pdfText(bytes, limit);
  if (['docx', 'odt', 'pptx'].includes(format)) return officeText(format, bytes, limit);
  return empty;
}
