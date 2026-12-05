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
