import { constants, DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { documentCellLimit, documentColumnLimit, documentRowLimit, documentTableLimit,
  documentTables, sqliteTablePrefix } from './document-tables.mjs';

const identifier = (name) => '"' + name.replaceAll('"', '""') + '"';

function tableRows(db, table) {
  const columns = db.prepare(`SELECT name FROM pragma_table_xinfo(?, 'main') WHERE hidden = 0 LIMIT ?`)
    .all(table, documentColumnLimit + 1).map(({ name }) => name);
  let truncated = columns.length > documentColumnLimit;
  columns.length = Math.min(columns.length, documentColumnLimit);
  if (!columns.length) return { name: table, columns, rows: [], truncated };

  const query = columns.map((name) => {
    const column = identifier(name);
    return `CASE WHEN typeof(${column}) != 'blob' THEN substr(CAST(${column} AS TEXT), 1, ${documentCellLimit + 1}) END AS ${column}`;
  }).join(', ');
  // Node's authorizer arrived in a minor release of 24. The fixed, quoted SELECT is also safe on 24.0.
  const allowed = new Set(columns);
  db.setAuthorizer?.((action, name, value, schema, location) => {
    if (location) return constants.SQLITE_DENY;
    if (action === constants.SQLITE_SELECT || (action === constants.SQLITE_FUNCTION && ['typeof', 'substr'].includes(value)) ||
      (action === constants.SQLITE_READ && name === table && allowed.has(value) && schema === 'main')) return constants.SQLITE_OK;
    return constants.SQLITE_DENY;
  });
  try {
    const statement = db.prepare(`SELECT ${query} FROM main.${identifier(table)} LIMIT ?`);
    const rows = statement.all(documentRowLimit + 1);
    truncated ||= rows.length > documentRowLimit;
    return { name: table, columns, rows: rows.slice(0, documentRowLimit).map((row) => columns.map((name) => row[name])), truncated };
  } finally {
    db.setAuthorizer?.(null);
  }
}

function extract({ file, limit }) {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false, timeout: 0 });
  try {
    db.enableDefensive?.(true);
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON; PRAGMA cell_size_check = ON; PRAGMA mmap_size = 0');
    const candidates = db.prepare(`SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'
      AND substr(name, 1, 7) != 'sqlite_' ORDER BY name LIMIT ?`).all(documentTableLimit + 1);
    let truncated = candidates.length > documentTableLimit;
    const tables = [];
    for (const { name } of candidates.slice(0, documentTableLimit)) {
      if (!name || name.length > 200 || /\p{Cc}/u.test(name)) {
        truncated = true;
        continue;
      }
      try { tables.push(tableRows(db, name)); }
      catch { truncated = true; }
    }
    return documentTables(tables, sqliteTablePrefix, limit, truncated);
  } finally {
    db.close();
  }
}

try { parentPort.postMessage(extract(workerData)); }
catch { parentPort.postMessage({ text: '', truncated: false }); }
