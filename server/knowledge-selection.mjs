import { factsForSalesProduct, factsForSalesTopic, salesFactTopic, selectSalesFacts } from './sales-dialogue.mjs';

const sourceLimit = 8;
const factLimit = 24;
const comparableKinds = { price: 'price', limit: 'limit', term: 'duration' };
const comparable = new Set(Object.values(comparableKinds));
const conditions = new Set(['coverage', 'exclusions']);
const commonWords = new Set(['какие', 'какой', 'сколько', 'можно', 'подскаж', 'скажи', 'случай', 'страхов',
  'полис', 'входит', 'покрыва', 'покрыти', 'какова', 'как', 'есть', 'этот', 'если', 'будет', 'этого']);

const normalName = (text = '') => text.toLocaleLowerCase('ru').replace(/ё/gu, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (text) => (normalName(text).match(/[\p{L}\p{N}]{3,}/gu) || [])
  .map((word) => word.length > 4 ? word.replace(/[аяуюыеиь]$/u, '').slice(0, 7) : word);

function queryTerms(text) {
  const terms = new Set(words(text).filter((term) => !commonWords.has(term) && !/^\d+$/u.test(term)));
  if (/(?<!\p{L})(?:преподавател\p{L}*|препода[её]т|вед[её]т|вести)(?!\p{L})/iu.test(text)) terms.add('препод');
  return terms;
}

function assignProductIds(facts, aliases) {
  const idsByName = new Map();
  const add = (name, id) => {
    const key = normalName(name);
    if (!key || !id) return;
    if (!idsByName.has(key)) idsByName.set(key, new Set());
    idsByName.get(key).add(id);
  };
  for (const { product, productId } of facts) add(product, productId);
  for (const { alias, productId } of aliases) add(alias, productId);
  return facts.map((fact) => {
    const ids = idsByName.get(normalName(fact.product));
    return !fact.productId && ids?.size === 1 ? { ...fact, productId: ids.values().next().value } : fact;
  });
}

function currentProduct(question, facts, aliases, topicalFacts, explicitTarget) {
  const topicalIds = new Set(topicalFacts.map(({ productId }) => productId).filter(Boolean));
  const aliasesInScope = [...aliases, ...facts.flatMap(({ product, productId }) => product && productId ? [{ alias: product, productId }] : [])];
  const questionText = ' ' + words(question).join(' ') + ' ';
  const named = aliasesInScope.filter(({ alias, productId }) => {
    const tokens = words(alias);
    return tokens.length && (!topicalIds.size || topicalIds.has(productId)) && questionText.includes(' ' + tokens.join(' ') + ' ');
  });
  const namedIds = new Set(named.map(({ productId }) => productId));
  if (namedIds.size) return namedIds.size === 1 ? namedIds.values().next().value : undefined;
  const targeted = explicitTarget.size ? factsForSalesProduct(explicitTarget, topicalFacts) : topicalFacts;
  const candidates = new Set(targeted.map(({ productId }) => productId).filter(Boolean));
  return candidates.size === 1 ? candidates.values().next().value : undefined;
}

function pickCase(question, cases, productId, topic) {
  const requested = new Set(normalName(question).split(' '));
  const named = cases.filter(({ caseId }) => requested.has(caseId.toLocaleLowerCase('ru')));
  if (named.length === 1 && (!productId || !named[0].productId || named[0].productId === productId)) return named[0];
  const candidates = cases.filter((entry) => productId ? entry.productId === productId : topic ?
    factsForSalesTopic(topic, [{ ...entry, text: entry.situation }]).length > 0 : true);
  const query = queryTerms(question);
  const ranked = candidates.map((entry) => {
    const scene = queryTerms(entry.situation);
    const overlap = [...query].filter((term) => scene.has(term));
    return { entry, overlap: overlap.length, score: overlap.reduce((sum, term) => sum + Math.min(term.length, 7), 0) };
  }).filter(({ overlap }) => overlap >= 2).sort((a, b) => b.score - a.score);
  return ranked[0]?.score > (ranked[1]?.score || 0) ? ranked[0].entry : undefined;
}

function comparableValue({ normalizedAmount, value = '', statement = '', kind }) {
  const valueText = (normalizedAmount || value).normalize('NFKC').toLocaleLowerCase('ru').trim();
  const removeSeparators = valueText.replace(/(?<=\d)[\s\u00a0\u202f]+(?=\d{3}\b)/gu, '').replace(/(?<=\d),(?=\d)/gu, '.')
    .replace(/(?<=\d)\.0+(?=\D|$)/gu, '');
  if (kind === 'duration') {
    const unit = /д(?:ней|ня|ень)|days?/iu.test(valueText || statement) || /\(дней\)/iu.test(statement) ? 'дн' : '';
    return removeSeparators.replace(/\s*(?:дней|дня|день|days?)\s*$/iu, '') + unit;
  }
  const rubles = /₽|\brub\b|руб(?:\.|ль|ля|лей)?/iu.test(valueText + ' ' + statement);
  return removeSeparators.replace(/\s*(?:₽|rub|руб(?:\.|ль|ля|лей)?)\s*$/iu, '') + (rubles ? '₽' : '');
}

function findConflicts(fields, selected, candidates, productId) {
  return fields.flatMap(({ id }) => {
    const kind = comparableKinds[id];
    if (!kind) return [];
    const match = selected.find((fact) => fact.kind === kind && (fact.productId || fact.product));
    const scope = productId || match?.productId;
    const name = normalName(match?.product);
    if (!scope && !name) return [];
    const related = candidates.filter((fact) => fact.kind === kind && (scope ? fact.productId === scope : normalName(fact.product) === name));
    const alternatives = [...new Map(related.map((fact) => [comparableValue(fact), fact])).values()];
    return alternatives.length > 1 ? [{ kind, product: related[0].product || scope, alternatives: alternatives.slice(0, 2) }] : [];
  });
}

function packKnowledge(sources, facts, selectedCase, conflicts, productId) {
  const quotes = new Map();
  const add = ({ sourceIndex, quote }) => {
    if (quotes.size >= sourceLimit && !quotes.has(sourceIndex)) return false;
    if (!quotes.has(sourceIndex)) quotes.set(sourceIndex, new Set());
    quotes.get(sourceIndex).add(quote);
    return true;
  };
  const cases = selectedCase && add(selectedCase) ? [selectedCase] : [];
  const acceptedConflicts = conflicts.map((conflict) => ({ ...conflict,
    alternatives: conflict.alternatives.filter(add) })).filter(({ alternatives }) => alternatives.length > 1);
  const seen = new Set();
  const selectedFacts = [];
  for (const fact of facts) {
    if (selectedFacts.length >= factLimit) break;
    const subject = fact.productId || normalName(fact.product);
    const key = subject && comparable.has(fact.kind) ? `${subject}\0${fact.kind}\0${comparableValue(fact)}`
      : `${fact.sourceIndex}\0${fact.quote}\0${fact.kind || ''}`;
    if (seen.has(key) || !add(fact)) continue;
    seen.add(key);
    const { available, field, risk, excluded, ...selected } = fact;
    selectedFacts.push(selected);
  }
  if (!quotes.size) return null;
  const order = new Map([...quotes.keys()].map((key, index) => [key, index]));
  const remap = (fact) => ({ ...fact, sourceIndex: order.get(fact.sourceIndex) });
  return {
    sources: [...quotes].map(([index, parts]) => ({ name: sources[index].name, excerpt: [...parts].join('\n') })),
    knowledge: { facts: selectedFacts.map(remap), cases: cases.map(remap),
      conflicts: acceptedConflicts.map(({ kind, product, alternatives }) => ({ kind, product,
        alternatives: alternatives.map(({ sourceIndex, quote, value, locator }) =>
          remap({ sourceIndex, quote, value, locator })) })),
      ...(productId && { productId }) }
  };
}

function relevantExtras(facts, score) {
  const seen = new Set();
  const unique = facts.filter((fact) => {
    const key = `${fact.productId || fact.product || fact.context}\0${fact.kind || ''}\0${fact.quote}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.map((fact) => ({ fact, score: score(fact) })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score).slice(0, 12).map(({ fact }) => fact);
}

export function selectKnowledge(sources, indexes, dialogue, question, previousContext, explicitTarget) {
  const aliases = indexes.flatMap(({ aliases }) => aliases);
  const indexed = indexes.flatMap(({ facts }, sourceIndex) => facts.map((fact) => ({ ...fact, sourceIndex })));
  const unavailableIds = new Set(indexed.filter(({ available, productId }) => available === false && productId)
    .map(({ productId }) => productId));
  const facts = assignProductIds(indexed, aliases).filter(({ available, productId }) => available !== false && !unavailableIds.has(productId));
  const cases = indexes.flatMap(({ cases }, sourceIndex) => cases.map((entry) => ({ ...entry, sourceIndex })))
    .filter(({ productId, quote }) => !unavailableIds.has(productId) && quote.trim().length >= 5 && quote.trim().length <= 260);
  const topic = salesFactTopic(dialogue);
  const topicalFacts = factsForSalesTopic(topic, facts, explicitTarget);
  const productId = currentProduct(question, facts, aliases, topicalFacts, explicitTarget);
  const foundCase = pickCase(question, cases, productId, topic);
  const mentionsSeveralEvents = /(?<!\p{L})(?:оба\s+случа[яи]|два\s+эпизода|несколько\s+событий|второй|вторая|третий|третья)(?!\p{L})/iu.test(question);
  const multipleRisks = mentionsSeveralEvents && dialogue.fields.filter(({ id, risk }) => id === 'coverage' && risk).length > 1;
  const selectedCase = multipleRisks && !/разобрать отдельно/iu.test(foundCase?.decision || '') ? undefined : foundCase;
  const product = productId || selectedCase?.productId;
  const options = dialogue.fields.some(({ id }) => id === 'options');
  const exact = !options && explicitTarget.size ? factsForSalesProduct(explicitTarget, topicalFacts) : [];
  const candidateFacts = product ? topicalFacts.filter(({ productId }) => !productId || productId === product)
    : exact.length ? exact : topicalFacts;
  const requested = selectSalesFacts(dialogue, candidateFacts);
  const conflicts = findConflicts(dialogue.fields, requested, candidateFacts, product);
  const conflicting = ({ kind, product: name }) => conflicts.some((item) => item.kind === kind && normalName(item.product) === normalName(name));
  const query = queryTerms(question);
  const recent = queryTerms(previousContext);
  const score = (fact) => {
    const terms = queryTerms(fact.text + ' ' + fact.context);
    return [...terms].reduce((total, word) => total + (query.has(word) ? 4 : recent.has(word) ? 1 : 0), 0);
  };
  const ruleKind = selectedCase && /эпизод|отдельн/iu.test(selectedCase.decision + ' ' + selectedCase.quote) ? /событие отдельно|эпизод/iu : null;
  const amountQuestion = dialogue.fields.some(({ id }) => id === 'limit') || /лимит|выплат|возмещени/iu.test(question);
  const rules = facts.filter((fact) => !fact.product && !fact.productId &&
    ((amountQuestion && /лимит/iu.test(fact.quote) && /выплат/iu.test(fact.quote) && /нельзя|границ|отдельн/iu.test(fact.quote)) ||
    ruleKind?.test(fact.quote))).slice(0, 3).map((fact) => ({ ...fact, kind: 'rule' }));
  const asksCoverage = selectedCase || dialogue.fields.some(({ id }) => conditions.has(id));
  const related = asksCoverage && product ? candidateFacts.filter(({ kind, productId }) => productId === product && conditions.has(kind)) : [];
  const extras = relevantExtras(candidateFacts, score);
  const material = packKnowledge(sources, [...requested, ...rules, ...related, ...extras].filter((fact) => !conflicting(fact)),
    selectedCase, conflicts, product);
  return material || (unavailableIds.size && sources.length ? { sources: [{ name: sources[0].name, excerpt: '' }],
    knowledge: { facts: [], cases: [], conflicts: [] } } : null);
}
