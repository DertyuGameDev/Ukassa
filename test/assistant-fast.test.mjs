import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantTask, conversationChecks, conversationEvidence, outreachDraft } from '../server/assistant.mjs';

const remote = { provider: 'codex', codexUrl: 'https://codex.invalid', key: 'test-key', timeout: 5000 };
const fast = { fast: true };
const buyer = (text) => ({ role: 'buyer', text });
const staff = (text) => ({ role: 'staff', text });
const catalog = 'Условия полисов.csv';
const quote = 'Повреждение оборудования и пожар, кроме кражи';
const sources = [{ name: catalog, excerpt: 'Полис;Покрытие\nМаяк;' + quote }];
const proposal = staff('Могу предложить полис «Маяк».');

function conversation(messages, activeSources = sources) {
  return { messages, sources: activeSources, summaries: [], complete: true, business: 'Линия курса' };
}

test('fast reply validates all listed risks without waiting for the configured model', async (t) => {
  const model = t.mock.method(globalThis, 'fetch', () => { throw new Error('Проверочный вызов модели.'); });
  const history = Array.from({ length: 158 }, () => staff('Обсуждаем условия сделки. '.repeat(30)));
  const input = conversation([...history, proposal, buyer('Полис Маяк покрывает повреждение оборудования, кражу и пожар?')]);
  const start = performance.now();
  const reply = await assistantTask(remote, 'conversationReply', input, fast);
  assert.ok(performance.now() - start < 3000);
  assert.equal(model.mock.callCount(), 0);
  assert.deepEqual(conversationChecks(input.sources, input), [
    { label: 'Покрытие · повреждение оборудования', status: 'confirmed', source: catalog, quote },
    { label: 'Покрытие · кражу', status: 'missing' },
    { label: 'Покрытие · пожар', status: 'confirmed', source: catalog, quote }
  ]);
  assert.deepEqual(conversationEvidence(input.sources, reply.evidence), [{ source: catalog, quote }]);
  assert.match(reply.recommendation, /кражу/u);
  assert.equal(reply.orderRequested, false);
});

test('fast replies ask a specific question for a known offer and keep payment and refusal handling', async (t) => {
  const model = t.mock.method(globalThis, 'fetch', () => { throw new Error('Проверочный вызов модели.'); });
  const vague = conversation([proposal, buyer('А можно?')]);
  const clarification = await assistantTask(remote, 'conversationReply', vague, fast);
  assert.match(clarification.draft, /по полису.*сколько стоит\?$/u);
  assert.equal(clarification.orderRequested, false);
  assert.deepEqual(clarification.evidence, []);
  assert.equal((await assistantTask(remote, 'conversationReply', vague)).draft, '');

  const order = await assistantTask(remote, 'conversationReply', conversation([proposal, buyer('Беру. Пришлите ссылку для оплаты.')]), fast);
  assert.equal(order.orderRequested, true);
  assert.doesNotMatch(order.draft, /https?:|₽/u);
  const declined = await assistantTask(remote, 'conversationReply', conversation([proposal, buyer('Беру.'),
    staff('Могу отправить ссылку.'), buyer('Не пишите мне больше.'), buyer('👍')]), fast);
  assert.equal(declined.draft, '');
  assert.equal(declined.orderRequested, false);
  assert.deepEqual(declined.evidence, []);
  assert.equal(model.mock.callCount(), 0);
});

test('fast digest and first contact bypass Codex and default calls keep model routing', async (t) => {
  const model = t.mock.method(globalThis, 'fetch', () => { throw new Error('Проверочный вызов модели.'); });
  const digest = await assistantTask(remote, 'conversationDigest', {
    complete: true, summaries: [], messages: [proposal, buyer('Не пишите больше.')]
  }, fast);
  assert.match(digest.summary, /Покупатель: Не пишите больше\./u);

  const customer = await outreachDraft(remote, 'Линия курса', sources, true, fast);
  assert.deepEqual(customer.evidence, [{ source: catalog, quote }]);
  assert.match(customer.draft, /Повреждение оборудования и пожар/u);
  assert.equal(model.mock.callCount(), 0);

  await assert.rejects(assistantTask(remote, 'conversationReply', conversation([buyer('/start')])), { code: 'codex_unavailable' });
  await assert.rejects(outreachDraft(remote, 'Линия курса', sources, true), { code: 'codex_unavailable' });
  assert.equal(model.mock.callCount(), 2);
});
