import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';

const catalogue = [
  'tariff_id,Тариф,Цена,Срок,Лимит,В покрытии,Исключения',
  'apartment,Страхование квартиры,1490 ₽,30 дней,100000 ₽,Пожар и залив квартиры,Постепенные протечки и износ',
  'gadget,Страхование гаджета,1290 ₽,30 дней,20000 ₽,Разбитый экран после падения,Кража и косметические царапины'
].join('\n');
const caseName = '07-Ситуации.csv';
const cases = [
  'case_id,tariff_id,Тариф,Случай,Что произошло,Решение,Почему,Что уточнить',
  'A08,apartment,Страхование квартиры,"Прорвало трубу, причина неизвестна",Вода появилась внезапно. Состояние трубы и причина разрыва неизвестны.,Нужно уточнить,Нужно проверить причину разрыва и исключение по износу.,Что установили про причину разрыва и состояние трубы?',
  'A05,apartment,Страхование квартиры,Два эпизода в одном акте,Старая труба подтекала месяц. Потом отдельно затопили соседи.,Разобрать отдельно,Постепенная протечка исключена. Разовый залив относится к покрытию.,Сверьте даты и повреждения по каждому эпизоду.'
].join('\n');
const policy = '# Правила разбора\n\n## Цена и лимит\n\nПо одному лимиту сумму выплаты определить нельзя.\n\n' +
  '## Несколько эпизодов\n\nЗапишите каждое событие отдельно.';

test('active source versions provide a context map, exact case citations and conflicting prices', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watson-context-index-'));
  let app;
  try {
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: directory });
    const org = settings.orgs.get('kurs');
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });
    async function call(path, body = {}) {
      const response = await fetch(origin + '/api/v1/' + path, { method: 'POST', headers: {
        authorization: 'Bearer ' + fixtureKeys.lead, 'content-type': 'application/json'
      }, body: JSON.stringify({ org: org.id, ...body }) });
      const result = await response.json();
      assert.equal(response.status, 200, path + ' · ' + (result.code || ''));
      return result;
    }
    async function upload(name, text, replace) {
      const data = Buffer.from(text);
      const id = randomUUID();
      await call('knowledge/file', { id, name, mime: 'text/plain', size: data.length, offset: 0, data: data.toString('base64'), replace });
      return id;
    }
    const reply = (text, includeLocators = true) => call('conversation', {
      chat: digest('knowledge-index-test'), phase: 'reply', includeEvidence: true, includeLocators,
      messages: [{ role: 'buyer', text }], summaries: [], complete: true, latency: 'fast'
    });

    await call('knowledge/register', { shopId: org.storeRef });
    await upload('Тарифы.csv', catalogue);
    const caseVersion = await upload(caseName, cases);
    await upload('Правила.md', policy);
    await upload('Алиасы.csv', 'tariff_id,alias\napartment,Квартира\ngadget,Телефон');
    const initial = await call('knowledge');
    assert.match(initial.context.markdown, /tariff_id|идентификатор тарифа/iu);
    assert.match(initial.context.markdown, /Страхование гаджета/u);
    assert.doesNotMatch(initial.context.markdown, /gadget,Страхование гаджета|Вода появилась внезапно/u);

    const uncertainty = await reply('По страхованию квартиры. У нас прорвало трубу, воду заметили сразу. ' +
      'Причина разрыва и состояние трубы пока неизвестны. Покрывается ли залив?');
    assert.match(uncertainty.draft, /причин|состояни/iu);
    assert.doesNotMatch(uncertainty.draft, /случай предусмотрен|этот случай покрывается|выплатим/iu);
    const caseEvidence = uncertainty.evidence.find(({ locator }) => locator?.recordId === 'A08');
    assert.equal(caseEvidence?.source, caseName);
    assert.equal(caseEvidence?.locator.versionId, caseVersion);
    assert.equal(caseEvidence?.locator.row, 2);

    const separate = await reply('Старая труба подтекала месяц. Потом отдельно затопили соседи. Покрываются ли оба случая?');
    assert.match(separate.draft, /протечк/iu);
    assert.match(separate.draft, /залив/iu);
    assert(separate.evidence.some(({ locator }) => locator?.recordId === 'A05'));

    const alternate = 'tariff_id,Тариф,Цена\ngadget,Страхование гаджета,';
    const duplicate = await upload('Уточнение прайса.csv', alternate + '1750 ₽');
    const priceQuestion = 'Сколько стоит страхование гаджета?';
    const conflict = await reply(priceQuestion);
    assert.match(conflict.draft + ' ' + conflict.recommendation, /разн|не могу подтвердить|расхожд/iu);
    assert(conflict.checks.some(({ label, status }) => label.startsWith('Цена') && status === 'missing'));
    assert(conflict.evidence.some(({ quote, locator }) => /1290/u.test(quote) && locator?.recordId === 'gadget'));
    assert(conflict.evidence.some(({ quote, locator }) => /1750/u.test(quote) && locator?.recordId === 'gadget'));
    assert.doesNotMatch(conflict.draft, /стоит\s+[\d\s]+₽/iu);

    await upload('Уточнение прайса.csv', alternate + '1290 ₽', duplicate);
    const agreed = await reply(priceQuestion);
    assert.match(agreed.draft, /1\s*290\s*₽/u);
    assert.notEqual((await call('knowledge')).context.revision, initial.context.revision);
    const legacy = await reply(priceQuestion, false);
    assert(legacy.evidence.length);
    assert(legacy.evidence.every((item) => !('locator' in item)));

    await call('knowledge/manage', { sourceId: duplicate, action: 'activate', version: duplicate });
    const restored = await reply(priceQuestion);
    assert(restored.checks.some(({ label, status }) => label.startsWith('Цена') && status === 'missing'));
  } finally {
    await app?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
