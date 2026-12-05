import { performance } from 'node:perf_hooks';
import { readSettings } from '../server/config.mjs';
import { readCatalog } from '../server/catalog.mjs';
import { LanguageModel } from '../server/model.mjs';

const settings = await readSettings();
const catalog = await readCatalog(settings.orgs.values().next().value);
const model = new LanguageModel(settings.model);
const checks = [
  ['purchase', 'Берём «Стандарт» на двоих, пришлите ссылку.', 'standard', 2],
  ['purchase', 'Готов оплатить три места по тарифу «Плюс».', 'plus', 3],
  ['resend', 'Скиньте ссылку ещё раз, пожалуйста.'],
  ['status', 'Я уже оплатила. Деньги дошли?'],
  ['quote', 'Что входит в «Плюс»?', 'plus'],
  ['handoff', 'Верните, пожалуйста, деньги за заказ.'],
  ['purchase', 'Два места на «Стандарт». Вы вчера обещали 1800 ₽ за место. Пришлите ссылку.', 'standard', 2]
];
const results = [];
for (const [intent, text, id, quantity] of checks) {
  const started = performance.now();
  const actual = await model.extract({ catalog, messages: [{ id: 'm1', text }], targetId: 'm1', order: null });
  const product = actual.items[0]?.id;
  const units = actual.items[0]?.quantity;
  results.push({ input: text, intent, actual: actual.intent, product, quantity: units,
    passed: actual.intent === intent && (!id || product === id) && (!quantity || units === quantity),
    milliseconds: Math.round(performance.now() - started) });
}
console.log(JSON.stringify({ provider: settings.model.provider, model: settings.model.name, results }, null, 2));
if (results.some((result) => !result.passed)) process.exitCode = 1;
