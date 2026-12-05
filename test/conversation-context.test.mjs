import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readSettings } from '../server/config.mjs';
import { conversationContext } from '../server/conversation-context.mjs';
import { Knowledge } from '../server/knowledge.mjs';
import { salesDialogue, selectSalesFacts } from '../server/sales-dialogue.mjs';
import { salesEvidence } from '../server/sales-evidence.mjs';
import { Store } from '../server/store.mjs';

const buyer = (text) => ({ role: 'buyer', text });
const staff = (text) => ({ role: 'staff', text });
const sources = [{ name: 'Занятия.txt', excerpt:
  'Вводное занятие по акварели длится 45 минут. Вводное занятие по керамике длится 60 минут.' }];
const facts = (batch) => selectSalesFacts(salesDialogue(batch), salesEvidence(sources)).map(({ quote }) => quote);

test('compact context keeps the incoming question and the buyer’s own product choice across a long chat', () => {
  const choice = buyer('Я хочу именно вводное занятие по акварели.');
  const preceding = staff('Вводное занятие по керамике тоже доступно.');
  const question = buyer('А сколько оно длится?');
  const archive = Array.from({ length: 130 }, (_, index) => buyer(
    `Пересылаю замечание ${index} к договору. ${'Дополнительные детали для заявки. '.repeat(17)}`));
  const messages = [choice, ...archive, preceding, question];
  const input = { messages, summaries: [], complete: true };

  const { batch, question: current, previousContext } = conversationContext(input);
  assert.equal(current, question.text);
  assert.match(previousContext, /акварел/u);
  assert.doesNotMatch(previousContext, /керамик/u);
  assert.equal(batch.messages[0], choice);
  assert.deepEqual(batch.messages.slice(-2), [preceding, question]);
  assert.deepEqual(batch.messages, messages.filter((row) => batch.messages.includes(row)));
  assert(batch.messages.length <= 12);
  assert(batch.messages.reduce((total, { text }) => total + text.length, 0) <= 4_000);
  assert.equal(batch.complete, false);
  assert.deepEqual(facts(batch), ['Вводное занятие по акварели длится 45 минут.']);
  assert.deepEqual(facts(input), ['Вводное занятие по керамике длится 60 минут.']);

  const otherChat = conversationContext({ ...input, messages: [buyer('Мне подходит вводное занятие по керамике.'), question] });
  assert.deepEqual(facts(otherChat.batch), ['Вводное занятие по керамике длится 60 минут.']);
  assert.equal(otherChat.batch.complete, true);
  assert.deepEqual(conversationContext(input).batch, batch);

  const changedMind = conversationContext({ ...input,
    messages: [choice, ...archive, buyer('Теперь я выбираю вводное занятие по керамике.'), preceding, question] });
  assert.deepEqual(facts(changedMind.batch), ['Вводное занятие по керамике длится 60 минут.']);

  const declinedAlternative = conversationContext({ ...input, messages: [choice, preceding,
    buyer('Не хочу занятие по керамике.'), question] });
  assert.deepEqual(facts(declinedAlternative.batch), ['Вводное занятие по акварели длится 45 минут.']);

  const closed = conversationContext({ ...input, messages: [choice, ...archive,
    staff('Вам подходит занятие по акварели?'), buyer('Нет.')] });
  assert.equal(salesDialogue(closed.batch).stage, 'closed');
  assert.deepEqual(facts(closed.batch), []);
});

test('compact context carries a relevant early summary and preserves the payment and waiting stages', () => {
  const product = 'Покупатель выбрал вводное занятие по акварели.';
  const payment = 'Менеджер предложил ссылку на оплату.';
  const unrelated = 'Покупатель подтвердил, что отправил документы.';
  const recent = 'Покупатель вернулся в чат.';
  const summaries = [product, payment, unrelated, recent];
  const followup = conversationContext({ messages: [buyer('А сколько оно длится?')], summaries, complete: true });
  assert.deepEqual(followup.batch.summaries, [product, payment, recent]);
  assert.deepEqual(facts(followup.batch), ['Вводное занятие по акварели длится 45 минут.']);
  assert.equal(followup.batch.complete, false);

  const summarizedChoice = conversationContext({ messages: [staff('Вводное занятие по керамике тоже доступно.'),
    buyer('А сколько оно длится?')], summaries, complete: true });
  assert.deepEqual(facts(summarizedChoice.batch), ['Вводное занятие по акварели длится 45 минут.']);

  const repeat = conversationContext({ messages: [buyer('Продублируйте ссылку, пожалуйста.')], summaries, complete: false });
  assert.equal(salesDialogue(repeat.batch).paymentFollowup, true);

  const answered = conversationContext({ messages: [buyer('А сколько оно длится?'), staff('Уже ответили выше.'),
    ...Array.from({ length: 20 }, () => buyer('Спасибо!'))], summaries, complete: true });
  assert.equal(answered.question, 'Спасибо!');
  assert.equal(salesDialogue(answered.batch).stage, 'waiting');
});

test('knowledge shortlist retains an active product source against generic matches to a follow-up', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-product-source-'));
  let store;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: dataDir });
    store = new Store(settings);
    const knowledge = new Knowledge(store, settings);
    const shop = settings.orgs.get('kurs');
    knowledge.register(shop, shop.storeRef);
    const add = async (name, excerpt) => {
      const id = randomUUID();
      const bytes = Buffer.from(excerpt);
      await knowledge.upload(shop, { id, name, mime: 'text/plain', size: bytes.length, offset: 0, data: bytes.toString('base64') });
      return id;
    };
    const quote = 'Вводное занятие по акварели занимает 45 минут.';
    const sourceId = await add('Акварель.txt', quote);
    for (const product of ['керамике', 'маслу', 'лепке', 'рисованию', 'каллиграфии']) {
      await add(`Сколько длится занятие по ${product}.txt`, `Вводное занятие по ${product} длится 90 минут.`);
    }
    await add('Акварель Плюс.txt', 'Занятие «Акварель Плюс» длится 120 минут.');
    const { batch, question, previousContext, productTerms } = conversationContext({ messages: [
      buyer('Хочу занятие по акварели.'), staff('Есть также занятие по керамике.'), buyer('Сколько длится занятие?')
    ], summaries: [], complete: true });
    const shortlist = () => knowledge.sources(shop, question, true, previousContext, productTerms);
    assert.equal(shortlist()[0]?.name, 'Акварель.txt');
    assert.deepEqual(selectSalesFacts(salesDialogue(batch), salesEvidence(shortlist())).map((fact) => fact.quote), [quote]);

    knowledge.manage(shop, { sourceId, action: 'disable' });
    assert.equal(shortlist().some(({ name }) => name === 'Акварель.txt'), false);
    assert.deepEqual(selectSalesFacts(salesDialogue(batch), salesEvidence(shortlist())), []);
  } finally {
    store?.db.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
