import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { documentPackage } from '../server/document-package.mjs';
import { documentArchiveTitle } from '../server/document-tables.mjs';
import { xlsxDocumentSource, xlsxSource } from '../server/xlsx-source.mjs';
import { portableDocumentText } from '../server/document-text.mjs';
import { salesEvidence } from '../server/sales-evidence.mjs';

function zip(parts) {
  const contents = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [path, text, method = 8] of parts) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    contents.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directorySize += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...contents, ...directory, end]);
}

const inline = (reference, text) => `<c r="${reference}" t="inlineStr"><is><t>${text}</t></is></c>`;
const sheet = (rows) => '<worksheet><sheetData>' + rows.map((row) => '<row>' + row + '</row>').join('') + '</sheetData></worksheet>';
const relationBase = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

function workbook(tabs, strings) {
  const declarations = tabs.map(({ name, state }, i) =>
    `<w:sheet name="${name}"${state ? ' state="' + state + '"' : ''} r:id="tab${i}"/>`).join('');
  const links = tabs.map(({ target }, i) =>
    `<Relationship Id="tab${i}" Type="${relationBase}worksheet" Target="${target}"/>`).join('');
  const stringLink = strings ? `<Relationship Id="strings" Type="${relationBase}sharedStrings" Target="strings.xml"/>` : '';
  return zip([
    ['xl/workbook.xml', `<w:workbook><w:sheets>${declarations}</w:sheets></w:workbook>`],
    ['xl/_rels/workbook.xml.rels', '<Relationships>' + links + stringLink + '</Relationships>'],
    ...tabs.map(({ target, xml, method }) => [target.startsWith('/') ? target.slice(1) : 'xl/' + target, xml, method]),
    ...(strings ? [['xl/strings.xml', strings, 0]] : [])
  ]);
}

test('reads shared and inline cells, preserves columns, and ignores formulas and test sheets', () => {
  const testRows = sheet([inline('A1', 'Продукт') + inline('B1', 'Цена'), inline('A2', 'Тестовый полис') + inline('B2', '9999 ₽')]);
  const scenarioRows = sheet([inline('A1', 'Реплика') + inline('B1', 'Ожидаемый ответ'), inline('A2', 'Учебное условие')]);
  const terms = sheet([
    '<c r="A1" t="s"><v>0</v></c>' + inline('C1', 'Срок') + inline('D1', 'Цена, ₽'),
    '<c r="A2" t="s"><v>1</v></c>' + '<c r="C2" t="inlineStr"><is><r><t>12 </t></r><r><t>месяцев</t></r>' +
      '<rPh><t>не часть значения</t></rPh></is></c>' + '<c r="D2"><f t="shared" si="0"/><v>9999</v></c>',
    inline('A3', 'Полис «Плюс»') + inline('C3', '6 месяцев') + '<c r="D3" t="n"><v>1490</v></c>'
  ]);
  const bytes = workbook([
    { name: 'Заметка', target: 'worksheets/note.xml', xml: sheet([inline('A1', 'Вводная заметка')]) },
    { name: 'Сценарии', target: 'worksheets/test.xml', xml: testRows },
    { name: 'Архив', state: 'veryHidden', target: 'worksheets/hidden.xml', xml: testRows },
    { name: 'Пробный набор', target: 'worksheets/other.xml', xml: scenarioRows },
    { name: 'Условия', target: '/xl/worksheets/terms.xml', xml: terms }
  ], '<sst><si><t>Продукт</t></si><si><t>Спорт &amp; здоровье &#x2116; 2</t></si></sst>');
  assert.equal(xlsxSource(bytes), 'Продукт\t\tСрок\tЦена, ₽\nСпорт & здоровье № 2\t\t12 месяцев\t\nПолис «Плюс»\t\t6 месяцев\t1490');
});

test('supports an ordinary inline workbook without a shared strings part', () => {
  const bytes = workbook([{ name: 'Условия', target: 'worksheets/sheet1.xml', xml: sheet([
    inline('A1', 'Тариф') + inline('B1', 'Покрытие'),
    inline('A2', 'Стандарт') + inline('B2', 'Перенос записи возможен за сутки.')
  ]) }]);
  assert.equal(xlsxSource(bytes), 'Тариф\tПокрытие\nСтандарт\tПеренос записи возможен за сутки.');
  assert.equal(xlsxSource(bytes.subarray(0, -1)), '');
});

test('bounds extracted XML and writes only complete rows within the TSV limit', () => {
  const tooLarge = sheet([inline('A1', 'П'.repeat(500_001))]);
  assert.equal(xlsxSource(workbook([{ name: 'Каталог', target: 'worksheets/large.xml', xml: tooLarge, method: 0 }])), '');
  const sample = 'а'.repeat(600) + ' конец';
  const terms = sheet([inline('A1', 'Тариф') + inline('B1', 'Описание'), ...Array.from({ length: 10 }, (_, index) =>
    inline('A' + (index + 2), 'Тариф ' + index) + inline('B' + (index + 2), sample))]);
  const excerpt = xlsxSource(workbook([{ name: 'Каталог', target: 'worksheets/terms.xml', xml: terms }]));
  const rows = excerpt.split('\n');
  assert.equal(rows[0], 'Тариф\tОписание');
  assert(rows.length > 1 && rows.length < 11);
  assert(rows.slice(1).every((row) => row.endsWith('\t' + sample)));
  assert(excerpt.length <= 4800);
});

test('large XLSX parts return a bounded prefix with shared strings and still validate complete parts', () => {
  const shared = (cell, index) => `<c r="${cell}" t="s"><v>${index}</v></c>`;
  const firstRows = '<row>' + shared('A1', 0) + shared('B1', 1) + '</row><row>' + shared('A2', 2) +
    shared('B2', 3) + '<c r="C2"><f>1+1</f><v>9999</v></c></row>';
  const filler = Array.from({ length: 10_000 }, (_, index) =>
    '<row hidden="1">' + inline('A' + (index + 3), 'x'.repeat(440)) + '</row>').join('');
  const xml = '<worksheet><sheetData>' + firstRows + filler + '<row>' + inline('A10003', 'Строка за бюджетом') +
    '</row></sheetData></worksheet>';
  const strings = '<sst><si><t>Тариф</t></si><si><t>Цена</t></si><si><t>Стандарт</t></si><si><t>750 ₽</t></si>' +
    ('<si><t>' + 'x'.repeat(320) + '</t></si>').repeat(4000) + '</sst>';
  const target = 'worksheets/large.xml';
  const largeWorkbook = (worksheet) => workbook([{ name: 'Прайс', target, xml: worksheet }], strings);
  const bytes = largeWorkbook(xml);
  assert.deepEqual(xlsxDocumentSource(bytes, 4800), {
    text: 'Лист XLSX: Прайс\nТариф\tЦена\nСтандарт\t750 ₽', truncated: true
  });
  assert.equal(documentPackage(bytes).read('xl/' + target, 'worksheet'), '');
  assert.equal(documentPackage(bytes).read('xl/strings.xml', 'sharedStrings'), '');
  const damaged = Buffer.from(bytes);
  const centralName = damaged.lastIndexOf('xl/' + target);
  damaged[centralName - 46 + 16] ^= 1;
  assert.equal(xlsxDocumentSource(damaged, 4800).text, '');
  assert.equal(xlsxDocumentSource(largeWorkbook(xml.replace('</worksheet>', '<!DOCTYPE worksheet></worksheet>')), 4800).text, '');
});

test('workbook context includes visible check sheets but keeps only business citations', () => {
  const rows = (program, price) => sheet([
    inline('A1', 'Продукт') + inline('B1', 'Цена'), inline('A2', program) + inline('B2', price)
  ]);
  const bytes = workbook([
    { name: 'Основное', target: 'worksheets/first.xml', xml: rows('Групповой урок', '600 ₽') },
    { name: 'Дополнительное', target: 'worksheets/second.xml', xml: rows('Индивидуальный урок', '1 800 ₽') },
    { name: 'Тесты', target: 'worksheets/test.xml', xml: rows('Эталон для теста', '9 999 ₽') }
  ]);
  const extracted = xlsxDocumentSource(bytes, 6000);
  assert.equal(extracted.truncated, false);
  assert.match(extracted.text, /Лист XLSX: Основное[\s\S]*600 ₽/u);
  assert.match(extracted.text, /Лист XLSX: Дополнительное[\s\S]*1 800 ₽/u);
  assert.match(extracted.text, /Проверочный лист XLSX: Тесты[\s\S]*9 999 ₽/u);
  const facts = salesEvidence([{ name: 'Прайс.xlsx', excerpt: extracted.text }]);
  assert(facts.some(({ quote }) => quote === '1 800 ₽'));
  assert(facts.every(({ quote }) => !quote.includes('9 999 ₽')));
  const archived = salesEvidence([{ name: 'Пакет.data', excerpt: documentArchiveTitle + '\n\n### Таблицы/Прайс.xlsx\n\n' +
    extracted.text + '\n\n### Черновик.sql\n\nТекст SQL:\nЦена этого примера составляет 10 999 ₽.' }]);
  assert(archived.some(({ quote }) => quote === '1 800 ₽'));
  assert(archived.every(({ quote }) => !/(?:9 999|10 999) ₽/u.test(quote)));
});

test('a checks-only workbook exposes ordinary string and date cells without formula results', () => {
  const rows = sheet([
    inline('A1', 'Продукт') + inline('B1', 'Цена') + inline('C1', 'Ожидаемый результат'),
    '<c r="a2" t="str"><v>Сценарий &amp; проверка</v></c>' + inline('B2', '999 ₽') +
      '<c r="C2" t="d"><v>2026-03-01T10:00:00Z</v></c>' + '<c r="D2" t="str"><f>"Служебное"</f><v>Служебное</v></c>'
  ]);
  const bytes = workbook([{ name: 'Проверки', target: 'worksheets/checks.xml', xml: rows }]);
  const { text } = xlsxDocumentSource(bytes, 4800);
  assert.match(text, /^Проверочный лист XLSX: Проверки\n/u);
  assert.match(text, /Сценарий & проверка\t999 ₽\t2026-03-01T10:00:00Z/u);
  assert.doesNotMatch(text, /Служебное/u);
  assert.deepEqual(salesEvidence([{ name: 'Экспорт.data', excerpt: text }]), []);
});

test('portable Office parsing reads text without macOS utilities', async () => {
  const documents = {
    docx: [['word/document.xml', '<w:document><w:p><w:r><w:t>Программа &amp; язык.</w:t></w:r></w:p></w:document>']],
    odt: [['content.xml', '<office:document><office:text><text:p>Программа &amp; язык.</text:p></office:text></office:document>']],
    pptx: [['ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Программа &amp; язык.</a:t></a:r></a:p></p:sld>']],
    odp: [['content.xml', '<office:document><office:presentation><draw:page><text:p>Программа &amp; язык.</text:p></draw:page></office:presentation></office:document>']]
  };
  for (const [format, parts] of Object.entries(documents)) {
    assert.deepEqual(await portableDocumentText(format, zip(parts), 400), { text: 'Программа & язык.', truncated: false });
  }
});
