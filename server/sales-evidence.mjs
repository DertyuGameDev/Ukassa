import { worksheetCheckPrefix, worksheetTitlePrefix } from './xlsx-source.mjs';
import { documentArchiveTitle, sqlTablePrefix, sqliteTablePrefix, sqlTextPrefix } from './document-tables.mjs';

const sourceScaffolding = /(?:^|[\s_.-])(?:оглавление|содержание|сценарии|проверки|тест(?:ы|[-_ ]?кейсы?)?|шаблоны?|test(?:s|[-_ ]?cases?)?|templates?|contents)(?=$|[\s_.-])/iu;
const sectionScaffolding = /^(?:\d+[.)-]?\s*)?(?:оглавление|содержание|тест(?:ы|[-_ ]?кейсы?)?|шаблоны?|сценарии|примеры\s+(?:диалогов|ответов|ситуаций)|test cases|scenarios|templates|table of contents)(?=$|[\s:])/iu;
const contentsTitle = /^(?:оглавление|содержание|table of contents)\s*:?$/iu;
const contentsEntry = /(?:[.…]{2,}|[-–—]|\t|\s(?:стр\.?|страница|page))\s*\d+(?:\s*[-–—]\s*\d+)?$/iu;
const scenarioHeader = /(?:^|[^\p{L}])(?:сценари[ийяев]+|тест[-_ ]?кейс[ыаов]*|пример[ыа]?|ожидаемый результат|шаги теста|scenario|test case|case description|expected result|fixture)(?=$|[^\p{L}])/iu;
const placeholder = /\{\{|\$\{|\[\s*(?:укажите|вставьте|заполните|ваш\s|placeholder)|<(?:название|товар|укажите|значение|placeholder)[^>]*>|^(?:todo|tbd|placeholder|заполнить|указать|вставить|описать|пример|сценарий)(?=$|[\s:])/iu;
const contact = /(?:https?:\/\/|www\.|mailto:|tel:)|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/iu;
const genericHeading = /^(?:описание|характеристики|условия|параметры|покрытие|исключения|цена|стоимость|сроки?|документы)$/iu;
const maximumQuote = 260;
const tablePrefixes = [worksheetTitlePrefix, sqlTablePrefix, sqliteTablePrefix];

const headings = [
  ['product', /^(?:товар|продукт|услуга|тариф|полис|программа|курс|название|наименование|product|service|plan|course|name)(?=$|[\s(/])/iu],
  ['category', /^(?:категория|вид страхования|тип продукта|category)(?=$|[\s(/])/iu],
  ['description', /^(?:описание|назначение|description|purpose)(?=$|[\s(/])/iu],
  ['audience', /^(?:для кого|кому подходит|возраст|аудитория|условия участия|eligibility|for whom|age)(?=$|[\s(/])/iu],
  ['coverage', /^(?:покрытие|страховое покрытие|что покрывается|что входит|включено|coverage|covered|benefits)(?=$|[\s(/?])/iu],
  ['duration', /^(?:срок|период|длительность|продолжительность|duration|term|period)(?=$|[\s(,/])/iu],
  ['exclusions', /^(?:исключени[ея]|ограничени[ея]|не покрывается|что не покрывается|exclusions?|limitations?)(?=$|[\s(/?])/iu],
  ['price', /^(?:цена|стоимость|взнос|премия|страховая премия|price|cost|premium)(?=$|[\s(,/])/iu],
  ['attribute', /^(?:параметр|характеристика|условие|attribute|feature|parameter)$/iu],
  ['value', /^(?:значение|value)$/iu],
  ['note', /^(?:код|артикул|id|sku|примечани[ея]|note|единица измерения|валюта|currency)$/iu]
];
const labels = {
  description: 'Описание', audience: 'Кому подходит', coverage: 'Покрытие', duration: 'Срок',
  exclusions: 'Исключения', price: 'Стоимость'
};

function clean(value) {
  return value.replace(/!?\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__|\x60([^\x60]+)\x60/gu, (_, bold, strong, code) => bold || strong || code)
    .replace(/\\([|*_])/gu, '$1').replace(/\s+/gu, ' ').trim();
}

function usable(quote, text, numeric = false) {
  return quote.length >= 5 && quote.length <= maximumQuote && (/\p{L}/u.test(text) || (numeric && /\d/u.test(text))) &&
    !placeholder.test(text) && !contact.test(quote) && !text.includes('?') &&
    !/^(?:н\/д|n\/a|нет данных|не указано|не заполнено|значение|описание)$/iu.test(text);
}

function cells(line, delimiter) {
  const parsed = [];
  let start = 0;
  let quoted = false;
  for (let offset = 0; offset <= line.length; offset++) {
    const character = line[offset];
    if (delimiter !== '|' && character === '"' && (quoted || !line.slice(start, offset).trim())) {
      if (quoted && line[offset + 1] === '"') { offset++; continue; }
      quoted = !quoted;
    }
    if (quoted || (offset !== line.length && (character !== delimiter || (delimiter === '|' && line[offset - 1] === '\\')))) continue;
    const raw = line.slice(start, offset).trim();
    const wrapped = delimiter !== '|' && raw.startsWith('"');
    if (wrapped && !raw.endsWith('"')) return [];
    const quote = wrapped ? raw.slice(1, -1).trim() : raw;
    parsed.push({ quote, value: clean(wrapped ? quote.replaceAll('""', '"') : quote) });
    start = offset + 1;
  }
  if (quoted) return null;
  if (delimiter === '|' && !parsed[0]?.quote) parsed.shift();
  if (delimiter === '|' && !parsed.at(-1)?.quote) parsed.pop();
  return parsed;
}

function column(value) {
  return headings.find(([, test]) => test.test(value))?.[0];
}

function tableSchema(header) {
  if (!header || header.length < 2) return null;
  const names = header.map(({ value }) => value.replace(/[_-]+/gu, ' '));
  if (names.some((name) => scenarioHeader.test(name))) return null;
  const kinds = names.map(column);
  const attributes = kinds.includes('attribute') && kinds.includes('value');
  const catalog = kinds.includes('product') && kinds.includes('category');
  if (!attributes && !catalog && (!kinds.some((kind) => Object.hasOwn(labels, kind)) || kinds.filter(Boolean).length < 2)) return null;
  return { header, kinds };
}

function tableFacts(schema, row, fallback, raw) {
  if (!row || row.length !== schema.kinds.length) return [];
  const item = row[schema.kinds.indexOf('product')];
  const product = item?.value && !placeholder.test(item.value) && !contact.test(item.value) ? item.value : '';
  const context = product || fallback;
  const category = row[schema.kinds.indexOf('category')]?.value;
  const attribute = row[schema.kinds.indexOf('attribute')]?.value;
  const facts = row.flatMap(({ quote: cellQuote, value }, index) => {
    const kind = schema.kinds[index] === 'value' ? column(attribute || '') : schema.kinds[index];
    const quote = cellQuote.length >= 5 ? cellQuote : raw.trim();
    if (!Object.hasOwn(labels, kind) || !usable(quote, value, ['price', 'duration', 'audience'].includes(kind))) return [];
    const heading = schema.kinds[index] === 'value' ? attribute : schema.header[index].value;
    const [labelPart, unit] = heading.split(/,\s*/u, 2);
    const label = /[?:]/u.test(labelPart) || !/\p{Script=Cyrillic}/u.test(labelPart) ? labels[kind]
      : labelPart.charAt(0).toUpperCase() + labelPart.slice(1);
    const descriptor = product ? ' для «' + product + '»' : '';
    const suffix = (unit ? ' (' + unit + ')' : '') + ' — ' + value + (/[.!]$/u.test(value) ? '' : '.');
    return [{ quote, text: label + descriptor + suffix, context, statement: label + suffix, kind, value, product,
      category, section: fallback }];
  });
  const quote = item?.quote.length >= 5 ? item.quote : raw.trim();
  if (product && (facts.length || category) && usable(quote, product)) {
    const description = facts.find(({ kind }) => kind === 'description')?.value;
    facts.push({ quote, text: 'В каталоге есть «' + product + '».', context, kind: 'product', product,
      category, section: [description, fallback].filter(Boolean).join(' ') });
  }
  return facts;
}

function csvFacts(excerpt, name) {
  for (const delimiter of ['\t', ';', ',']) {
    let record = '';
    let schema;
    const facts = [];
    for (const line of excerpt.split(/(?<=\n)/u)) {
      record += line;
      const row = cells(record, delimiter);
      if (row === null) continue;
      const raw = record;
      record = '';
      if (!row.some(({ quote }) => quote)) continue;
      if (schema) facts.push(...tableFacts(schema, row, name, raw));
      else {
        schema = tableSchema(row);
        if (!schema) break;
      }
    }
    if (schema) return facts;
  }
  return [];
}

function proseFacts(excerpt, name) {
  const lines = excerpt.split(/(?<=\n)/u);
  const facts = [];
  const sections = [];
  let context = name;
  let skippedLevel = 0;
  let inPlainContents = false;
  let fence;
  let paragraph = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) paragraph++;
    const marker = /^(\x60{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (marker) { fence = marker; continue; }
    if (!line) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/u.exec(line);
    const underline = /^(?:={3,}|-{3,}|—{3,})\s*$/u.exec(lines[index + 1] || '');
    if (heading || underline) {
      inPlainContents = false;
      const level = heading ? heading[1].length : underline[0].startsWith('=') ? 1 : 2;
      const title = clean(heading?.[2] || line);
      if (underline && !heading) index++;
      if (skippedLevel && level > skippedLevel) continue;
      skippedLevel = sectionScaffolding.test(title) ? level : 0;
      while (sections.at(-1)?.level >= level) sections.pop();
      if (title && !skippedLevel && !genericHeading.test(title)) sections.push({ level, title });
      context = sections.at(-1)?.title || name;
      continue;
    }
    if (contentsTitle.test(clean(line))) {
      inPlainContents = true;
      continue;
    }
    if (inPlainContents && contentsEntry.test(line)) continue;
    inPlainContents = false;
    if (skippedLevel || /^[-*]\s+\[[ xX]\]/u.test(line) || /^[{\[}<]/u.test(line) ||
        /^"(?:[^"\\]|\\.)+"\s*[:,\]}]/u.test(line) || /^\w[\w.-]*\s*[,;\t][^,;\t]+[,;\t]/u.test(line)) continue;

    if (line.includes('|')) {
      const separator = cells(lines[index + 1] || '', '|');
      if (separator?.length && separator.every(({ value }) => /^:?-{3,}:?$/u.test(value))) {
        const schema = tableSchema(cells(line, '|'));
        index++;
        while (lines[index + 1]?.includes('|')) {
          const raw = lines[++index];
          if (schema) facts.push(...tableFacts(schema, cells(raw, '|'), context, raw));
        }
      }
      continue;
    }

    let content = lines[index].trimStart().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '');
    while (!/[.!?]$/u.test(content.trimEnd()) && lines[index + 1]) {
      const next = lines[index + 1].trim();
      if (!/^\p{Ll}/u.test(next) || placeholder.test(next) || next.includes('|')) break;
      content += lines[++index];
    }
    for (const part of content.split(/(?<=[!?])\s+|(?<=\.)\s+(?=[\p{Lu}\p{N}«"])/u)) {
      const quote = part.trim();
      const text = clean(quote);
      if (!usable(quote, text) || sectionScaffolding.test(text) || !/\s/u.test(text) ||
          !(/[.!]$/u.test(text) || /\d/u.test(text) ||
            /(?<!\p{L})(?:действу|покрыва|защища|включа|предусмотр|проход|провод|доступ|стои|дли|работа|возмеща|компенсиру|подход|предназнач|рассчитан|предлага)\p{L}*/iu.test(text))) continue;
      facts.push({ quote, text, context, paragraph });
    }
  }
  return facts;
}

function fileFacts(name, excerpt, archive = true) {
  const file = name.split(/[\\/]/u).at(-1);
  if (sourceScaffolding.test(file) || /\.(?:jsonl?|ya?ml)$/iu.test(file) ||
    excerpt.startsWith(sqlTextPrefix.trimEnd() + '\n') || /^[\s\uFEFF]*[\[{]\s*(?:["\[{]|$)/u.test(excerpt)) return [];
  if (archive && (excerpt.startsWith(documentArchiveTitle + '\n\n') || (/\.zip$/iu.test(file) && excerpt.startsWith('### ')))) {
    return [...excerpt.matchAll(/(?:^|\n\n)### ([^\n]+)\n\n([\s\S]*?)(?=\n\n### |$)/gu)]
      .flatMap(([, path, content]) => fileFacts(path.replace(/\\([\\`*_{}\[\]<>#!|])/gu, '$1'), content, false));
  }
  const structured = [worksheetCheckPrefix, ...tablePrefixes].some((prefix) => excerpt.startsWith(prefix));
  const spreadsheet = /\.(?:xlsx|xlsm)$/iu.test(file);
  if (structured || spreadsheet) {
    return excerpt.split('\n\n').flatMap((table) => {
      if (table.startsWith(worksheetCheckPrefix)) return [];
      const prefix = tablePrefixes.find((item) => table.startsWith(item));
      const newline = table.indexOf('\n');
      if (!prefix) return spreadsheet ? csvFacts(table, file) : [];
      if (newline < 0) return [];
      const title = table.slice(prefix.length, newline);
      return sourceScaffolding.test(title) ? [] : csvFacts(table.slice(newline + 1), file + ' · ' + title);
    });
  }
  return /\.(?:csv|tsv)$/iu.test(file) ? csvFacts(excerpt, file) : proseFacts(excerpt, file);
}

export function salesEvidence(sources) {
  return sources.flatMap(({ name, excerpt }, sourceIndex) =>
    fileFacts(name, excerpt).map((fact) => ({ sourceIndex, ...fact })));
}
