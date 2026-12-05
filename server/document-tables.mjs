export const documentTableLimit = 16;
export const documentRowLimit = 80;
export const documentColumnLimit = 48;
export const documentCellLimit = 1000;
export const sqlTablePrefix = 'Таблица SQL: ';
export const sqliteTablePrefix = 'Таблица SQLite: ';
export const sqlTextPrefix = 'Текст SQL: ';
export const documentArchiveTitle = 'Документы из ZIP';

function normalizedCell(value) {
  return String(value ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

function writeRow(values) {
  return values.map((value) => {
    const text = value.slice(0, documentCellLimit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
    return text.startsWith('"') ? '"' + text.replaceAll('"', '""') + '"' : text;
  }).join('\t');
}

export function documentTables(tables, prefix, limit, truncated = false) {
  const sections = [];
  const all = [...tables];
  const readable = all.filter(({ rows }) => rows.length);
  truncated ||= all.some(({ truncated: incomplete }) => incomplete);
  let available = limit;
  for (const [index, { name, columns, rows }] of readable.entries()) {
    const heading = prefix + normalizedCell(name).slice(0, 120) + '\n';
    const header = writeRow(columns.map(normalizedCell));
    const staged = [];
    let remaining = Math.floor(available / (readable.length - index)) - heading.length - header.length - 4;
    for (const row of rows) {
      const cells = row.map(normalizedCell);
      if (!cells.some(Boolean)) continue;
      const line = writeRow(cells);
      if (line.length >= remaining) {
        truncated = true;
        continue;
      }
      truncated ||= cells.some((value) => value.length > documentCellLimit);
      staged.push(line);
      remaining -= line.length + 1;
    }
    if (!staged.length) continue;
    const block = heading + [header, ...staged].join('\n');
    sections.push(block);
    available -= block.length + 2;
  }
  return { text: sections.join('\n\n'), truncated };
}
