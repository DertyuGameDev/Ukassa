import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const { bytes, limit } = workerData;
const pageLimit = 64;
const document = getDocument({
  data: bytes,
  cMapUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/cmaps/', import.meta.url)),
  standardFontDataUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)),
  useWorkerFetch: false, useSystemFonts: false, useWasm: false, disableFontFace: true, verbosity: 0
});

async function readText() {
  const pdf = await document.promise;
  const pages = [];
  let length = 0;
  for (let index = 1; index <= Math.min(pdf.numPages, pageLimit); index++) {
    const page = await pdf.getPage(index);
    const content = await page.getTextContent();
    const text = content.items.map(({ str, hasEOL }) => str === undefined ? '' : str + (hasEOL ? '\n' : ' '))
      .join('').replace(/ +\n/gu, '\n').trim();
    page.cleanup();
    if (!text) continue;
    pages.push(text);
    length += text.length + 2;
    if (length > limit + 2) break;
  }
  const text = pages.join('\n\n');
  return { text: text.slice(0, limit), truncated: text.length > limit || pdf.numPages > pageLimit };
}

try {
  parentPort.postMessage(await readText());
} finally {
  await document.destroy();
}
