import { digest } from './config.mjs';
import { knowledgeSourceKind } from './sales-evidence.mjs';

// The relay still accepts the previous limit during a staged rollout.
export const knowledgeContextLimit = 72_000;
export const knowledgePromptLimit = 6_000;
const clipped = ' …';

export function formatKnowledgeText(excerpt, level = 3) {
  const text = excerpt.trim().replace(/^([^\n]+)\n(={3,}|[-—]{3,})[ \t]*$/gmu,
    (_, title, underline) => (underline.startsWith('=') ? '# ' : '## ') + title.trim());
  const headings = /^(#{1,6})[ \t]+/gmu;
  const top = [...text.matchAll(headings)].reduce((min, [, heading]) => Math.min(min, heading.length), level);
  return text.replace(headings, (_, heading) => '#'.repeat(Math.min(6, heading.length + level - top)) + ' ')
    .replace(/</gu, '&lt;');
}

export function knowledgeRevision(sources) {
  return digest(JSON.stringify(sources.map(({ id, updated }) => [id, updated])));
}

export function buildKnowledgeContext(sources) {
  if (!sources.length) return null;
  const heading = '# Контекст компании\n\nКраткие сведения об активных источниках. Условия таблиц проверяются по цитатам, выбранным для вопроса.';
  const namesBudget = Math.floor((knowledgePromptLimit - heading.length - 1) / sources.length) - 21;
  const documents = sources.map(({ name, excerpt, truncated }) => {
    const kind = knowledgeSourceKind(name, excerpt);
    const original = name.replace(/\s+/gu, ' ').replace(/[\\`*_{}\[\]<>#!|]/gu, '\\$&');
    const title = original.length <= namesBudget ? original :
      original.slice(0, namesBudget - 1).replace(/[\\\uD800-\uDBFF]$/u, '').trimEnd() + '…';
    const label = { table: ' · таблица', archive: ' · архив', sql: ' · SQL' }[kind] || '';
    const body = kind === 'text' ? formatKnowledgeText(excerpt) : '';
    return { title: '\n\n## ' + title + label + (body ? '\n\n' : ''), body,
      truncated: !!truncated || kind !== 'text' || title !== original };
  });
  let available = knowledgePromptLimit - heading.length - 1 -
    documents.reduce((length, { title }) => length + title.length + clipped.length, 0);
  const sizes = documents.map(({ body }) => body.length).sort((a, b) => a - b);
  let allowance;
  for (const [index, size] of sizes.entries()) {
    allowance = Math.floor(available / (sizes.length - index));
    if (size > allowance) break;
    available -= size;
  }
  let truncated = false;
  const sections = documents.map(({ title, body, truncated: incomplete }) => {
    const trim = body.length > allowance;
    incomplete ||= trim;
    truncated ||= incomplete;
    const text = trim ? body.slice(0, allowance).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() : body;
    return title + text + (incomplete ? clipped : '');
  });
  return { markdown: heading + sections.join('') + '\n', revision: knowledgeRevision(sources), sourceCount: sources.length, truncated };
}
