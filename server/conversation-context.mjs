import { salesContext, salesDialogue } from './sales-dialogue.mjs';

const recentMessageCount = 8;
const maxMessages = 12;
const messageCharBudget = 4_000;
const previousContextCharBudget = 1_500;

function earlyAnchors(messages, end, selected, terms) {
  const anchors = [];
  for (let index = 0; index < end; index++) {
    if (selected.has(index)) continue;
    const { role, text } = messages[index];
    const words = text.toLowerCase().replace(/ё/gu, 'е').match(/\p{L}{3,}/gu) || [];
    const score = terms.filter((term) => words.some((word) => word.startsWith(term))).length;
    if (score || (role === 'buyer' && words.length >= 3)) anchors.push({ index, score });
  }
  return anchors.sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 2).map(({ index }) => index);
}

export function conversationContext({ messages, summaries, complete }) {
  const preferBuyerProduct = true;
  const dialogue = salesDialogue({ messages, summaries, preferBuyerProduct });
  const { buyerIndex, lastIndex, staffIndex, focusIndex, summaryIndex, staffSummaryIndex,
    productTerms, questionTerms, focusText } = salesContext(dialogue);
  const latestBuyer = messages.findLastIndex(({ role }) => role === 'buyer');
  const question = messages[latestBuyer]?.text || summaries.at(-1) || '';
  const selected = new Set();
  let messageChars = 0;

  function retain(index) {
    const message = messages[index];
    if (!message || selected.has(index) || selected.size >= maxMessages ||
      messageChars + message.text.length > messageCharBudget) return;
    selected.add(index);
    messageChars += message.text.length;
  }

  // Keep the buyer's request, preceding staff and product choice verbatim. The last substantive
  // row tells the dialogue stage whether staff have already answered the latest request.
  for (const index of [latestBuyer, buyerIndex, staffIndex, focusIndex, lastIndex]) retain(index);
  const recentStart = Math.max(0, messages.length - recentMessageCount);
  const anchors = earlyAnchors(messages, recentStart, selected, productTerms.length ? productTerms : questionTerms);
  for (const index of anchors) retain(index);
  for (let index = messages.length - 1; index >= recentStart; index--) retain(index);

  const rows = messages.filter((_, index) => selected.has(index));
  const notes = summaries.filter((_, index) => [summaryIndex, staffSummaryIndex, summaries.length - 1].includes(index));
  const earlierBuyer = rows.findLast((message) => message.role === 'buyer' && message !== messages[latestBuyer]);
  const previousContext = (productTerms.length ? productTerms : [
    focusText, messages[staffIndex]?.text, earlierBuyer?.text, ...notes.toReversed()
  ].filter(Boolean)).join(' ').slice(0, previousContextCharBudget);

  return { question, previousContext, productTerms, batch: { messages: rows, summaries: notes, preferBuyerProduct,
    complete: complete && rows.length === messages.length && notes.length === summaries.length } };
}
