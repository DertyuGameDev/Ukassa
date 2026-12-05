import { digest } from './config.mjs';

export const knowledgeContextLimit = 72_000;
const clipped = '\n    [Фрагмент сокращён]';

export function knowledgeRevision(sources) {
  return digest(JSON.stringify(sources.map(({ id, updated }) => [id, updated])));
}

export function buildKnowledgeContext(sources) {
  if (!sources.length) return null;
  const heading = '# Контекст компании\n\nТекст из активных источников. Условия и цены сверяйте по оригиналам.';
  const documents = sources.map(({ name, excerpt, truncated }) => ({
    title: '\n\n## ' + name.replace(/\s+/gu, ' ').replace(/[\\`*_{}\[\]<>#!|]/gu, '\\$&') + '\n\n',
    body: excerpt.split('\n').map((line) => '    ' + line).join('\n'), truncated: !!truncated
  }));
  let available = knowledgeContextLimit - heading.length - 1 -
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
