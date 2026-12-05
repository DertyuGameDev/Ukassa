import { documentColumnLimit, documentRowLimit, documentTableLimit, documentTables,
  sqlTablePrefix, sqlTextPrefix } from './document-tables.mjs';

const tokensPattern = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_$]*|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?|\S/gu;
const maxStatementTokens = 24_000;
const columnConstraints = /^(?:CHECK|CONSTRAINT|FOREIGN|PRIMARY|UNIQUE)$/iu;

function* statements(text, incomplete) {
  let tokens = [];
  let truncated = false;
  let skipTrigger = false;
  for (const [token] of text.matchAll(tokensPattern)) {
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    if (token === ';') {
      if (skipTrigger) skipTrigger = !(tokens.length === 1 && tokens[0].toUpperCase() === 'END');
      else if (/^CREATE$/iu.test(tokens[0]) && tokens.slice(1, 4).some((part) => /^TRIGGER$/iu.test(part))) skipTrigger = true;
      else if (tokens.length) yield { tokens, truncated };
      tokens = [];
      truncated = false;
    } else if (tokens.length < maxStatementTokens) tokens.push(token);
    else truncated = true;
  }
  if (!skipTrigger && !incomplete && tokens.length) yield { tokens, truncated };
}

function identifier(token = '') {
  if (/^[\p{L}_][\p{L}\p{N}_$]*$/u.test(token)) return token;
  if (!/^"(?:[^"]|"")*"$|^`(?:[^`]|``)*`$|^\[[^\]]+\]$/u.test(token)) return '';
  return token.slice(1, -1).replaceAll(token[0] + token[0], token[0]);
}

function tableReference(tokens, start) {
  const first = identifier(tokens[start]);
  if (!first) return;
  if (tokens[start + 1] !== '.') return { name: first, next: start + 1 };
  const second = identifier(tokens[start + 2]);
  if (second) return { name: first + '.' + second, next: start + 3 };
}

function tuple(tokens, start) {
  if (tokens[start] !== '(') return;
  const items = [];
  let part = [];
  let depth = 1;
  for (let index = start + 1; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === ')') depth--;
    if (!depth) return { items: [...items, part], next: index + 1 };
    if (depth === 1 && token === ',') {
      items.push(part);
      part = [];
    } else part.push(token);
    if (token === '(') depth++;
  }
}

function literal(tokens) {
  if (tokens.length === 2 && /^x$/iu.test(tokens[0]) && /^'(?:[\da-f]{2})*'$/iu.test(tokens[1])) return '';
  if (tokens.length !== 1) return;
  const [value] = tokens;
  if (value.startsWith("'") && value.endsWith("'") && value.length > 1) return value.slice(1, -1).replaceAll("''", "'");
  if (/^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?|TRUE|FALSE)$/iu.test(value)) return value;
  if (/^NULL$/iu.test(value)) return '';
}

export function sqlDocumentSource(decoded, limit) {
  if (!decoded.text) return decoded;
  const schema = new Map();
  const tables = new Map();
  let incomplete = decoded.truncated;
  const proceduralDump = /^\s*(?:DELIMITER\s|COPY\b[^\n]*\bFROM\s+stdin\s*;|CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s)/imu.test(decoded.text);
  for (const { tokens, truncated } of proceduralDump ? [] : statements(decoded.text, decoded.truncated)) {
    incomplete ||= truncated;
    const [verb, noun] = tokens.slice(0, 2).map((token) => token.toUpperCase());
    if (verb === 'CREATE' && noun === 'TABLE') {
      const table = tableReference(tokens, tokens[2]?.toUpperCase() === 'IF' ? 5 : 2);
      const definition = table && tuple(tokens, table.next);
      if (definition && schema.size < documentTableLimit) {
        const columns = definition.items.filter(([head]) => !columnConstraints.test(head)).map(([head]) => identifier(head));
        if (columns.every(Boolean)) schema.set(table.name.toLowerCase(), columns);
      }
      continue;
    }
    if (verb !== 'INSERT' || noun !== 'INTO') continue;
    const table = tableReference(tokens, 2);
    if (!table) continue;
    const explicit = tuple(tokens, table.next);
    const values = explicit?.next ?? table.next;
    if (tokens[values]?.toUpperCase() !== 'VALUES') continue;
    let columns = explicit?.items.map(([name, extra]) => extra ? '' : identifier(name)) || schema.get(table.name.toLowerCase());
    if (columns?.some((column) => !column)) continue;
    for (let offset = values + 1; offset < tokens.length;) {
      const row = tuple(tokens, offset);
      if (!row) break;
      const literals = row.items.map(literal);
      columns ??= literals.map((_, index) => 'Колонка ' + (index + 1));
      if (literals.length === columns.length && literals.every((cell) => cell !== undefined)) {
        const key = JSON.stringify([table.name.toLowerCase(), columns]);
        if (!tables.has(key) && tables.size < documentTableLimit) {
          tables.set(key, { name: table.name, columns: columns.slice(0, documentColumnLimit), rows: [],
            truncated: columns.length > documentColumnLimit });
        }
        const target = tables.get(key);
        if (target && target.rows.length < documentRowLimit) target.rows.push(literals.slice(0, documentColumnLimit));
        else incomplete = true;
      } else incomplete = true;
      if (tokens[row.next] !== ',') break;
      offset = row.next + 1;
    }
  }
  const result = documentTables(tables.values(), sqlTablePrefix, limit, incomplete);
  if (result.text) return result;
  const prefix = sqlTextPrefix.trimEnd() + '\n';
  if (limit <= prefix.length) return { text: '', truncated: true };
  return { text: (prefix + decoded.text).slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd(),
    truncated: incomplete || prefix.length + decoded.text.length > limit };
}
