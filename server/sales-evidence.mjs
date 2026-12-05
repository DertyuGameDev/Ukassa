import { worksheetCheckPrefix, worksheetTitlePrefix } from './xlsx-source.mjs';
import { documentArchiveTitle, sqlTablePrefix, sqliteTablePrefix, sqlTextPrefix } from './document-tables.mjs';
import { factsForSalesProduct, factsForSalesTopic, selectSalesFacts } from './sales-dialogue.mjs';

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
  ['limit', /^(?:лимит|страховая сумма|максимальная выплата|предел выплат(?:ы)?|coverage limit|payout limit|limit)(?=$|[\s(,/])/iu],
  ['coverage', /^(?:покрытие|в покрытии|страховое покрытие|что покрывается|что входит|включено|coverage|covered|benefits)(?=$|[\s(/?])/iu],
  ['duration', /^(?:срок|период|длительность|продолжительность|duration|term|period)(?=$|[\s(,/])/iu],
  ['exclusions', /^(?:исключени[ея]|ограничени[ея]|не покрывается|что не покрывается|exclusions?|limitations?)(?=$|[\s(/?])/iu],
  ['price', /^(?:цена|стоимость|взнос|премия|страховая премия|price|cost|premium)(?=$|[\s(,/])/iu],
  ['attribute', /^(?:параметр|характеристика|условие|attribute|feature|parameter)$/iu],
  ['value', /^(?:значение|value)$/iu],
  ['currency', /^(?:валюта|currency)$/iu],
  ['note', /^(?:код|артикул|id|sku|примечани[ея]|note|единица измерения)$/iu]
];
const labels = {
  description: 'Описание', audience: 'Кому подходит', coverage: 'Покрытие', duration: 'Срок',
  exclusions: 'Исключения', price: 'Стоимость', limit: 'Лимит выплаты'
};
const identity = (value) => value;
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', minimumFractionDigits: 0 });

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

const fromKopecks = (value, currency) => /^\d{1,14}$/u.test(value) && (!currency || currency.toUpperCase() === 'RUB')
  ? rubles.format(Number(value) / 100) : '';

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

function tableFacts(schema, row, fallback, raw, annotate = identity) {
  if (!row || row.length !== schema.kinds.length) return [];
  const productColumn = schema.kinds.indexOf('product');
  const item = row[productColumn];
  const product = item?.value && !placeholder.test(item.value) && !contact.test(item.value) ? item.value : '';
  const context = product || fallback;
  const category = row[schema.kinds.indexOf('category')]?.value;
  const attribute = row[schema.kinds.indexOf('attribute')]?.value;
  const currency = row[schema.kinds.indexOf('currency')]?.value;
  const facts = row.flatMap(({ quote: cellQuote, value: rawValue }, index) => {
    const kind = schema.kinds[index] === 'value' ? column(attribute || '') : schema.kinds[index];
    const quote = cellQuote.length >= 5 ? cellQuote : raw.trim();
    if (!Object.hasOwn(labels, kind) || !usable(quote, rawValue, ['price', 'limit', 'duration', 'audience'].includes(kind))) return [];
    const heading = (schema.kinds[index] === 'value' ? attribute : schema.header[index].value).replace(/[_-]+/gu, ' ');
    const minorUnits = ['price', 'limit'].includes(kind) && /\bkopecks?$/iu.test(heading);
    const value = minorUnits ? fromKopecks(rawValue, currency) : rawValue;
    if (!value) return [];
    const [labelPart, unit] = heading.split(/,\s*/u, 2);
    const label = /[?:]/u.test(labelPart) || /^в покрытии$/iu.test(labelPart) || !/\p{Script=Cyrillic}/u.test(labelPart) ? labels[kind]
      : labelPart.charAt(0).toUpperCase() + labelPart.slice(1);
    const descriptor = product ? ' для «' + product + '»' : '';
    const valueUnit = unit || (kind === 'duration' && /\bdays?$/iu.test(heading) ? 'дней' : '');
    const suffix = (valueUnit ? ' (' + valueUnit + ')' : '') + ' — ' + value + (/[.!]$/u.test(value) ? '' : '.');
    return [annotate({ quote, text: label + descriptor + suffix, context, statement: label + suffix, kind, value, product,
      category, section: fallback, ...(minorUnits && { normalizedAmount: value }) }, index)];
  });
  const quote = item?.quote.length >= 5 ? item.quote : raw.trim();
  if (product && (facts.length || category) && usable(quote, product)) {
    const description = facts.find(({ kind }) => kind === 'description')?.value;
    facts.push(annotate({ quote, text: 'В каталоге есть «' + product + '».', context, kind: 'product', product,
      category, section: [description, fallback].filter(Boolean).join(' ') }, productColumn));
  }
  return facts;
}

function delimitedTable(excerpt, truncated, headerSchema) {
  const lines = excerpt.split(/(?<=\n)/u);
  for (const delimiter of ['\t', ';', ',']) {
    let record = '';
    let rowNumber;
    let schema;
    let header;
    const records = [];
    for (const [index, line] of lines.entries()) {
      if (!record) rowNumber = index + 1;
      record += line;
      const row = cells(record, delimiter);
      if (row === null) continue;
      const raw = record.replace(/\r?\n$/u, '');
      const incomplete = truncated && !record.endsWith('\n');
      record = '';
      if (incomplete) break;
      if (!row.some(({ quote }) => quote)) continue;
      if (schema) records.push({ raw, row, rowNumber });
      else {
        schema = headerSchema(row);
        if (!schema) break;
        header = raw;
      }
    }
    if (schema) return { header, schema, records };
  }
  return null;
}

function csvRecords(excerpt, name, truncated = false) {
  const table = delimitedTable(excerpt, truncated, tableSchema);
  if (!table) return null;
  return { header: table.header, records: table.records.flatMap(({ raw, row }) => {
    const facts = tableFacts(table.schema, row, name, raw);
    return facts.length ? [{ raw, facts }] : [];
  }) };
}

export function archiveKnowledgeParts(name, excerpt) {
  if (!excerpt.startsWith(documentArchiveTitle + '\n\n') && !(/\.zip$/iu.test(name) && excerpt.startsWith('### '))) return null;
  return [...excerpt.matchAll(/(?:^|\n\n)### ([^\n]+)\n\n([\s\S]*?)(?=\n\n### |$)/gu)]
    .map(([, heading, content]) => ({ heading, name: heading.replace(/\\([\\`*_{}\[\]<>#!|])/gu, '$1'), content }));
}

export function knowledgeSourceKind(name, excerpt) {
  if (excerpt.startsWith(documentArchiveTitle + '\n\n') || (/\.zip$/iu.test(name) && excerpt.startsWith('### '))) return 'archive';
  if (excerpt.startsWith(sqlTextPrefix.trimEnd() + '\n')) return 'sql';
  if (/\.(?:csv|tsv|xlsx|xlsm)$/iu.test(name) || [worksheetCheckPrefix, ...tablePrefixes].some((prefix) => excerpt.startsWith(prefix))) return 'table';
  const firstLine = excerpt.split('\n', 1)[0];
  return ['\t', ';', ','].some((separator) => firstLine.includes(separator) && tableSchema(cells(firstLine, separator))) ? 'table' : 'text';
}

function tablesInSource(name, excerpt, truncated = false, parse = csvRecords) {
  if (sourceScaffolding.test(name)) return [];
  const structured = [worksheetCheckPrefix, ...tablePrefixes].some((prefix) => excerpt.startsWith(prefix));
  if (!structured) {
    const table = parse(excerpt, name, truncated && !/\.(?:xlsx|xlsm)$/iu.test(name));
    return table ? [{ title: '', ...table }] : [];
  }
  return excerpt.split('\n\n').flatMap((block) => {
    if (block.startsWith(worksheetCheckPrefix)) return [];
    const prefix = tablePrefixes.find((item) => block.startsWith(item));
    const newline = block.indexOf('\n');
    if (!prefix || newline < 0) return [];
    const title = block.slice(0, newline);
    const label = title.slice(prefix.length);
    const table = !sourceScaffolding.test(label) && parse(block.slice(newline + 1), name + ' · ' + label);
    return table ? [{ title, label, prefix, ...table }] : [];
  });
}

export function focusTableSource(name, excerpt, { rank, target, limit, truncated, dialogue, topic }) {
  const file = name.split(/[\\/]/u).at(-1);
  const records = tablesInSource(file, excerpt, truncated).flatMap((table) => table.records.map((record) => ({
    table, record, exact: target.size > 0 && factsForSalesProduct(target, record.facts).length > 0,
    score: rank(record.facts.map(({ text }) => text).join(' ').toLowerCase())
  })));
  const key = ({ quote, text }) => quote + '\0' + text;
  const facts = records.flatMap(({ record, exact }) => !target.size || exact ? record.facts : []);
  const preferred = new Set(dialogue ? selectSalesFacts(dialogue, facts).map(key) : []);
  const inTopic = new Set(factsForSalesTopic(topic, records.flatMap(({ record }) => record.facts), target));
  const ranked = records.filter(({ record }) => record.facts.some((fact) => inTopic.has(fact))).map((entry) => ({ ...entry,
    requested: entry.record.facts.some((fact) => preferred.has(key(fact)))
  })).sort((a, b) => Number(b.requested) - Number(a.requested) || Number(b.exact) - Number(a.exact) || b.score - a.score);
  const chosen = new Map();
  let remaining = limit;
  let count = 0;
  for (const { table, record } of ranked) {
    const rows = chosen.get(table);
    const cost = record.raw.length + 1 + (rows ? 0 : table.header.length + table.title.length + 3);
    if (cost > remaining) continue;
    if (rows) rows.push(record.raw);
    else chosen.set(table, [record.raw]);
    remaining -= cost;
    if (++count >= 8) break;
  }
  return [...chosen].map(([table, rows]) => [table.title, table.header, ...rows].filter(Boolean).join('\n')).join('\n\n');
}

function proseFacts(excerpt, name, annotate) {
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
          if (!schema) continue;
          const locate = annotate && ((fact, column) => annotate(fact, { row: index + 1, column: schema.header[column].quote,
            ...(context !== name && { section: context }) }));
          facts.push(...tableFacts(schema, cells(raw, '|'), context, raw, locate));
        }
      }
      continue;
    }

    const firstLine = index + 1;
    let content = lines[index].trimStart().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/u, '');
    while (!/[.!?]$/u.test(content.trimEnd()) && lines[index + 1]) {
      const next = lines[index + 1].trim();
      if (!/^\p{Ll}/u.test(next) || placeholder.test(next) || next.includes('|')) break;
      content += lines[++index];
    }
    let previousEnd = 0;
    for (const part of content.split(/(?<=[!?])\s+|(?<=\.)\s+(?=[\p{Lu}\p{N}«"])/u)) {
      const quote = part.trim();
      const start = annotate ? content.indexOf(part, previousEnd) : 0;
      previousEnd = start + part.length;
      const text = clean(quote);
      if (!usable(quote, text) || sectionScaffolding.test(text) || !/\s/u.test(text) ||
          !(/[.!]$/u.test(text) || /\d/u.test(text) ||
            /(?<!\p{L})(?:действу|покрыва|защища|включа|предусмотр|проход|провод|доступ|стои|дли|работа|возмеща|компенсиру|подход|предназнач|рассчитан|предлага)\p{L}*/iu.test(text))) continue;
      const fact = { quote, text, context, paragraph };
      const row = annotate ? firstLine + (content.slice(0, start + part.indexOf(quote)).match(/\n/gu)?.length || 0) : 0;
      facts.push(annotate ? annotate(fact, { row, ...(context !== name && { section: context }) }) : fact);
    }
  }
  return facts;
}

function fileFacts(name, excerpt, archive = true) {
  const file = name.split(/[\\/]/u).at(-1);
  if (sourceScaffolding.test(file) || /\.(?:jsonl?|ya?ml)$/iu.test(file) ||
    excerpt.startsWith(sqlTextPrefix.trimEnd() + '\n') || /^[\s\uFEFF]*[\[{]\s*(?:["\[{]|$)/u.test(excerpt)) return [];
  const nested = archive && archiveKnowledgeParts(file, excerpt);
  if (nested) return nested.flatMap(({ name: child, content }) => fileFacts(child, content, false));
  if (knowledgeSourceKind(file, excerpt) === 'table') {
    return tablesInSource(file, excerpt).flatMap(({ records }) => records.flatMap(({ facts }) => facts));
  }
  return proseFacts(excerpt, file);
}

export function salesEvidence(sources) {
  return sources.flatMap(({ name, excerpt }, sourceIndex) =>
    fileFacts(name, excerpt).map((fact) => ({ sourceIndex, ...fact })));
}

const indexedHeaders = {
  productId: /^(?:(?:tariff|product|service|plan)\s+(?:id|code)|(?:код|id|идентификатор)\s+(?:тарифа|товара|продукта|полиса|услуги))$/u,
  recordId: /^(?:id|record id|row id|код записи|id записи)$/u,
  alias: /^(?:alias|псевдоним|синоним)$/u,
  available: /^(?:available|is available|доступность|доступен|доступно)$/u,
  caseId: /^(?:case id|scenario id|id случая|код случая|идентификатор случая)$/u,
  title: /^(?:ситуация|случай|сценарий|case|scenario|case title|situation)$/u,
  details: /^(?:что произошло|вводные|details|case description|what happened)$/u,
  decision: /^(?:решение|decision|вердикт)$/u,
  reason: /^(?:почему|обоснование|причина решения|reason|rationale|quote)$/u,
  ask: /^(?:что уточнить|уточняющий вопрос|ask|clarifying question)$/u
};

function indexTableHeader(header) {
  const names = header.map(({ value }) => value.replace(/([a-z])([A-Z])/gu, '$1 $2')
    .replace(/[\s_-]+/gu, ' ').toLowerCase());
  const columns = Object.fromEntries(Object.entries(indexedHeaders).map(([field, pattern]) =>
    [field, names.findIndex((name) => pattern.test(name))]));
  const sales = tableSchema(header);
  if (columns.caseId >= 0) {
    return columns.decision >= 0 && columns.reason >= 0 && (columns.title >= 0 || columns.details >= 0)
      ? { header, columns, caseTable: true } : null;
  }
  return sales || (columns.productId >= 0 && columns.alias >= 0) ? { header, columns, sales } : null;
}

function indexTableRecords(table, name, reference, output) {
  const { schema, prefix, label, records } = table;
  const { header, columns, sales, caseTable } = schema;
  const location = prefix === worksheetTitlePrefix ? { sheet: label } : prefix ? { table: label } : {};
  const hasRows = !prefix && !/\.(?:xlsx|xlsm)$/iu.test(name);
  const fallback = label ? name + ' · ' + label : name;
  for (const { raw, row, rowNumber } of records) {
    if (row.length !== header.length) continue;
    const cell = (field) => row[columns[field]]?.value;
    const productId = cell('productId');
    const caseId = cell('caseId');
    const recordId = caseId || cell('recordId') || productId;
    const locate = (index) => ({ ...reference, ...location, ...(hasRows && { row: rowNumber }),
      ...(recordId && { recordId }), ...(header[index]?.quote && { column: header[index].quote }) });
    if (caseTable) {
      const title = cell('title');
      const details = cell('details');
      const situation = title && details && title !== details ? title + (/[.!?…]$/u.test(title) ? ' ' : '. ') + details : title || details;
      const decision = cell('decision');
      const quote = row[columns.reason]?.quote;
      if (caseId && situation && decision && quote) {
        const product = row[header.findIndex(({ value }) => column(value) === 'product')]?.value;
        const ask = cell('ask');
        output.cases.push({ caseId, ...(productId && { productId }), ...(product && { product }), situation,
          decision, quote, ...(ask && { ask }), locator: locate(columns.reason) });
      }
      continue;
    }
    const alias = cell('alias');
    if (productId && alias) output.aliases.push({ productId, alias });
    if (!sales) continue;
    const flag = cell('available')?.toLowerCase();
    const available = flag === '1' || flag === 'true' ? true : flag === '0' || flag === 'false' ? false : undefined;
    const annotate = (fact, column) => ({ ...fact, ...(productId && { productId }),
      ...(available !== undefined && { available }), locator: locate(column) });
    output.facts.push(...tableFacts(sales, row, fallback, raw, annotate));
  }
}

export function indexKnowledgeSource({ name, excerpt, id, sourceId, truncated = false }) {
  const output = { facts: [], aliases: [], cases: [] };
  const reference = { ...(sourceId && { sourceId }), ...(id && { versionId: id }) };
  function visit(path, text, location, partial, archive = true) {
    const file = path.split(/[\\/]/u).at(-1);
    if (sourceScaffolding.test(file) || /\.(?:jsonl?|ya?ml)$/iu.test(file) ||
        text.startsWith(sqlTextPrefix.trimEnd() + '\n') || /^[\s\uFEFF]*[\[{]\s*(?:["\[{]|$)/u.test(text)) return;
    const parts = archive && archiveKnowledgeParts(file, text);
    if (parts) {
      for (const { name: member, content } of parts) visit(member, content, { ...location, member }, partial, false);
      return;
    }
    const tables = tablesInSource(file, text, partial, (body, _, clipped) => delimitedTable(body, clipped, indexTableHeader));
    if (tables.length || knowledgeSourceKind(file, text) === 'table') {
      for (const table of tables) indexTableRecords(table, file, location, output);
      return;
    }
    const intact = partial && !/[.!?\n]\s*$/u.test(text) ? text.slice(0, text.lastIndexOf('\n') + 1) : text;
    output.facts.push(...proseFacts(intact, file, (fact, anchor) => ({ ...fact, locator: { ...location, ...anchor } })));
  }
  visit(name, excerpt, reference, truncated);
  return output;
}
