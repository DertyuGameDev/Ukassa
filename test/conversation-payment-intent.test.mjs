import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantTask } from '../server/assistant.mjs';

test('fixture conversation recognizes payment links and leaves catalog links alone', async () => {
  const cases = [
    ['Пришлите ссылку на оплату.', true],
    ['Пришлите ссылку для оплаты.', true],
    ['Повторите ссылку для оплаты.', true],
    ['Продублируйте ссылку на оплату.', true],
    ['Пришлите ссылку на каталог.', false],
    ['Не присылайте ссылку для оплаты.', false],
    ['Не хочу покупать, пришлите ссылку для оплаты позже.', false]
  ];
  for (const [text, orderRequested] of cases) {
    const reply = await assistantTask({ provider: 'fixture' }, 'conversationReply', {
      business: 'Линия курса', complete: true, summaries: [],
      messages: [{ role: 'buyer', text: 'Выбрали тариф «Стандарт» на двоих.' }, { role: 'buyer', text }],
      sources: [{ name: 'Прайс.txt', excerpt: 'Одно место на тарифе «Стандарт» стоит 1990 ₽.' }]
    });
    assert.equal(reply.orderRequested, orderRequested, text);
  }
});

test('a short request to resend a link uses the last staff message to resolve the payment intent', async () => {
  for (const [staff, text, orderRequested] of [
    ['Вот ссылка на оплату.', 'Скиньте ссылку ещё раз, пожалуйста.', true],
    ['Вот ссылка на каталог.', 'Скиньте ссылку ещё раз, пожалуйста.', false],
    ['Вот ссылка на оплату.', 'Скиньте ссылку на каталог, пожалуйста.', false],
    ['Вот ссылка на оплату.', 'А что за страховка?', false]
  ]) {
    const reply = await assistantTask({ provider: 'fixture' }, 'conversationReply', {
      business: 'Линия курса', complete: true, summaries: [],
      messages: [{ role: 'staff', text: staff }, { role: 'buyer', text }],
      sources: [{ name: 'Прайс.txt', excerpt: 'Одно место на тарифе «Стандарт» стоит 1990 ₽.' }]
    });
    assert.equal(reply.orderRequested, orderRequested, text);
  }
});

test('a buyer’s typo correction continues the previous payment request', async () => {
  const context = {
    business: 'Школа «Бурмалды»', complete: true, summaries: [],
    sources: [{ name: 'Школа.txt', excerpt: 'Полный курс «Математика без пробелов» стоит 9 600 ₽.' }]
  };
  const messages = [
    { role: 'buyer', text: 'Сын в пятом классе, есть группа на выходных?' },
    { role: 'staff', text: 'Да, группа М2.' },
    { role: 'staff', text: 'Полный курс стоит 9 600 ₽.' },
    { role: 'buyer', text: 'Окей давайте поалту' },
    { role: 'buyer', text: 'оплату*' }
  ];
  const reply = (rows) => assistantTask({ provider: 'fixture' }, 'conversationReply', { ...context, messages: rows });
  assert.equal((await reply(messages)).orderRequested, true);
  assert.equal((await reply([messages.at(-1)])).orderRequested, false);
  assert.equal((await reply([...messages.slice(0, -2), { role: 'buyer', text: 'Не давайте поалту' }, messages.at(-1)])).orderRequested, false);
});
