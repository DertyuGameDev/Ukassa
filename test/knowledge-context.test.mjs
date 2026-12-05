import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assistantTask, conversationChecks, conversationEvidence } from '../server/assistant.mjs';
import { digest, fixtureKeys, readSettings } from '../server/config.mjs';
import { makeApplication } from '../server/http.mjs';
import { KB_CHUNK_BYTES, Knowledge } from '../server/knowledge.mjs';
import { buildKnowledgeContext, knowledgeContextLimit } from '../server/knowledge-context.mjs';
import { courseRefundCalculation } from '../server/refund-calculation.mjs';

function searchablePdf() {
  const contents = 'BT /F1 14 Tf 50 700 Td (Group classes start in March.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + contents.length + ' >>\nstream\n' + contents + '\nendstream'
  ];
  let pdf = '%PDF-1.4\n';
  for (let index = 0; index < 70; index++) pdf += '%' + ' '.repeat(9500) + '\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const trailerOffset = pdf.length;
  const xref = offsets.map((offset, index) => String(offset).padStart(10, '0') + (index ? ' 00000 n \n' : ' 65535 f \n'));
  pdf += 'xref\n0 ' + offsets.length + '\n' + xref.join('') + 'trailer\n<< /Size ' + offsets.length +
    ' /Root 1 0 R >>\nstartxref\n' + trailerOffset + '\n%%EOF\n';
  return Buffer.from(pdf);
}

test('active uploads of mixed formats reach the model as the same Markdown displayed and downloaded by the UI', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watson-context-'));
  const codexBin = join(dataDir, 'codex-fixture');
  const promptFile = join(dataDir, 'prompt.json');
  let bridgeRequest;
  let app;
  const bridge = createServer(async (request, response) => {
    try {
      const body = await Array.fromAsync(request);
      bridgeRequest = JSON.parse(Buffer.concat(body));
      const result = await assistantTask({ provider: 'codex', codexBin, timeout: 5000 }, bridgeRequest.task, bridgeRequest.input);
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  try {
    await writeFile(codexBin, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const input = readFileSync(0, 'utf8');
writeFileSync(${JSON.stringify(promptFile)}, input);
const { facts, sourceFacts, messages } = JSON.parse(input);
const asksTeacher = messages.some(({ text }) => text.includes('ведёт'));
const { sourceIndex, quote } = [...facts, ...sourceFacts].find((fact) => fact.quote.includes(asksTeacher ? 'Громова' : '45 минут'));
const wrongNumber = messages.some(({ text }) => text.includes('точно'));
const text = JSON.stringify({ summary: 'Вопрос о длительности.', recommendation: 'Проверьте правила записи.',
  draft: asksTeacher ? 'Преподаватель — Марина Громова.' : 'По правилам, пробное занятие длится ' + (wrongNumber ? '90' : '45') + ' минут.',
  orderRequested: false, evidence: [{ sourceIndex, quote }], callOpening: '' });
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
console.log(JSON.stringify({ type: 'turn.completed' }));
`, { mode: 0o700 });
    await once(bridge.listen(0, '127.0.0.1'), 'listening');
    const settings = await readSettings({ APP_MODE: 'fixture', MODEL_PROVIDER: 'fixture', DATA_DIR: join(dataDir, 'app') });
    const org = settings.orgs.get('kurs');
    settings.conversationModel = { provider: 'codex', codexUrl: 'http://127.0.0.1:' + bridge.address().port,
      key: 'local-fixture', timeout: 8000 };
    app = makeApplication(settings);
    const origin = await app.start({ port: 0, worker: false });

    async function call(path, body) {
      const response = await fetch(origin + '/api/v1/' + path, { method: 'POST',
        headers: { authorization: 'Bearer ' + fixtureKeys.lead, 'content-type': 'application/json' },
        body: JSON.stringify({ org: org.id, ...body }) });
      const data = await response.json();
      assert.equal(response.status, 200, path + ' · ' + (data.code || ''));
      return data;
    }

    async function upload(name, mime, content, replace) {
      const bytes = Buffer.from(content);
      const id = randomUUID();
      for (let offset = 0; offset < bytes.length; offset += KB_CHUNK_BYTES) {
        const part = bytes.subarray(offset, offset + KB_CHUNK_BYTES);
        const result = await call('knowledge/file', { id, name, mime, size: bytes.length,
          offset, data: part.toString('base64'), replace });
        assert.equal(result.received, offset + part.length);
      }
      return id;
    }

    new Knowledge(app.store, settings).register(org, org.storeRef);
    assert.equal((await call('knowledge')).context, null);
    const rules = await upload('Запись.txt', 'text/plain', 'Просим предупредить об отмене за сутки.');
    const duration = 'Пробное занятие по гитаре длится 45 минут.';
    await upload('Гитара.md', 'text/markdown', '# Гитара\n\n' + 'Вводная информация.\n'.repeat(250) + duration + '\nПреподаватель — Марина Громова.');
    const pdf = await upload('Группы.pdf', 'application/pdf', searchablePdf());
    await upload('Адрес.txt', 'text/plain', 'Студия рядом с парком.');
    await upload('Вечер.md', 'text/markdown', 'Вечерние группы стартуют по четвергам.');
    const unreadable = await upload('архив.bin', 'application/octet-stream', Buffer.from([0, 5, 6]));
    const details = await call('knowledge');
    assert.equal(details.sources.find(({ id }) => id === pdf).versions[0].indexed, 1);
    assert.equal(details.sources.find(({ id }) => id === unreadable).versions[0].indexed, 0);
    assert.equal(details.context.sourceCount, 5);
    assert.equal(details.context.truncated, false);
    assert.equal(details.context.revision, details.revision);
    assert.match(details.context.markdown, /## Запись\.txt[\s\S]*предупредить об отмене/);
    assert.match(details.context.markdown, /## Гитара\.md[\s\S]*45 минут/);
    assert.match(details.context.markdown, /## Группы\.pdf[\s\S]*Group classes start in March\./);
    assert.doesNotMatch(details.context.markdown, /архив\.bin/);

    async function reply(text) {
      return call('conversation', { chat: digest('mixed-context-test'), phase: 'reply', summaries: [], complete: true,
        includeEvidence: true, messages: [{ role: 'buyer', text }] });
    }
    const answer = await reply('Сколько длится пробное занятие по гитаре?');
    assert.equal(answer.draft, 'По правилам, пробное занятие длится 45 минут.');
    assert.deepEqual(answer.evidence, [{ source: 'Гитара.md', quote: duration }]);
    assert.equal(bridgeRequest.task, 'conversationReply');
    assert.equal(bridgeRequest.input.contextMarkdown, details.context.markdown);
    assert.equal(JSON.parse(await readFile(promptFile, 'utf8')).contextMarkdown, details.context.markdown);
    assert.match((await reply('А точно сколько длится пробное занятие по гитаре?')).draft, /45 минут/u);
    const teacher = await reply('Кто ведёт пробное занятие по гитаре?');
    assert.equal(teacher.draft, 'Преподаватель — Марина Громова.');
    assert.deepEqual(teacher.checks, teacher.evidence.map(({ source, quote }) => ({ label: 'Ответ по базе', status: 'confirmed', source, quote })));

    await upload('Запись новая.txt', 'text/plain', 'Просим предупредить об отмене за два дня.', rules);
    const updated = (await call('knowledge')).context;
    assert.notEqual(updated.revision, details.context.revision);
    assert.match(updated.markdown, /за два дня/u);
    assert.doesNotMatch(updated.markdown, /за сутки/u);
    await call('knowledge/manage', { sourceId: pdf, action: 'disable' });
    const disabled = (await call('knowledge')).context;
    assert.equal(disabled.sourceCount, 4);
    assert.doesNotMatch(disabled.markdown, /Группы\.pdf|Group classes/);
    assert.deepEqual(await call('knowledge/index', { id: pdf }), { indexed: true });
    await call('knowledge/manage', { sourceId: pdf, action: 'enable' });
    assert.match((await call('knowledge')).context.markdown, /Group classes start in March\./);
  } finally {
    await app?.stop();
    if (bridge.listening) await new Promise((resolve) => bridge.close(resolve));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a refund amount can be calculated only from stated attendance, payment and a cited prorating policy', () => {
  const buyer = 'Заплатили за математику полные 9 600 без скидки. По расписанию прошло три урока из двенадцати, один пропустили. Какая сумма вернётся и в какой срок?';
  const quotes = ['После первого урока школа возвращает стоимость оставшихся групповых занятий пропорционально их количеству.',
    'Для расчёта берётся фактическая оплата курса после скидок.',
    'Занятие, которое уже прошло по расписанию группы, считается проведённым, даже если ученик отсутствовал.'];
  const evidence = quotes.map((quote) => ({ sourceIndex: 0, quote }));
  assert.deepEqual(courseRefundCalculation(buyer, evidence), {
    paidRubles: 9600, total: 12, completed: 3, remaining: 9, refundRubles: 7200, evidence
  });
  assert.equal(courseRefundCalculation(buyer, evidence.slice(0, 2)), undefined);
  assert.equal(courseRefundCalculation(buyer.replace('три урока из двенадцати', 'три урока'), evidence), undefined);
});

test('Markdown budget preserves a section for every active source and signals clipping', () => {
  const sources = Array.from({ length: 100 }, (_, index) => ({
    id: String(index), updated: index, name: 'Файл ' + index + '.txt', excerpt: 'Данные документа ' + index + '\n' + 'я'.repeat(1000)
  }));
  const context = buildKnowledgeContext(sources);
  assert(context.markdown.length <= knowledgeContextLimit);
  assert.equal(context.sourceCount, 100);
  assert.equal(context.truncated, true);
  for (let index = 0; index < sources.length; index++) assert(context.markdown.includes('## Файл ' + index + '.txt\n'));
});

test('knowledge map connects versions and product aliases without copying tables or examples', () => {
  const sources = [
    { id: 'product-v2', sourceId: 'product', name: 'Тарифы.csv', updated: 1,
      excerpt: 'tariff_id,Тариф,Цена\nsport,Спортивный полис,7999 ₽' },
    { id: 'coverage-v1', sourceId: 'coverage', name: 'Условия.md', updated: 2,
      excerpt: '## Правила отмены\n\nЕсли клиент отменяет договор, уточните дату.\n\n## Список клиентов\n\nИван Тестов, архив заявки 110' },
    { id: 'cases-v1', sourceId: 'cases', name: 'Ситуации.csv', updated: 3,
      excerpt: 'case_id,tariff_id,ситуация\nA08,sport,Секретное описание происшествия' }
  ];
  const index = [
    { facts: [{ productId: 'sport', product: 'Спортивный полис', kind: 'price', quote: '7999 ₽',
      locator: { recordId: 'sport', row: 2, column: 'Цена' } }],
    aliases: [{ productId: 'sport', alias: 'полис для спортсменов' }] },
    null,
    { cases: [{ caseId: 'A08', productId: 'sport', situation: 'Секретное описание происшествия',
      decision: 'Секретное решение по заявке', locator: { row: 2, recordId: 'A08' } }] }
  ];
  const { markdown } = buildKnowledgeContext(sources, index);
  assert.match(markdown, /## Продукты и источники[\s\S]*«Спортивный полис» \(ID sport\)/u);
  assert.match(markdown, /полис для спортсменов[\s\S]*цена — «Тарифы\.csv», запись sport/u);
  assert.match(markdown, /в колонке tariff_id/u);
  assert.match(markdown, /## Тарифы\.csv · таблица[\s\S]*Версия product-v2/u);
  assert.match(markdown, /### Правила отмены[\s\S]*уточните дату\./u);
  assert.match(markdown, /В файле 1 ситуация\. Коды A08\./u);
  assert.doesNotMatch(markdown, /7999|Секретное|Иван Тестов|архив заявки/u);
  assert(markdown.length <= 2_450);
  assert(Buffer.byteLength(markdown) <= 4_900);
});

test('large catalogs describe the search key instead of listing a distracting prefix of products', () => {
  const sources = [
    { id: 'bulk-v1', name: 'Каталог.csv', updated: 1, excerpt: 'tariff_id,Тариф,Цена' },
    { id: 'few-v1', name: 'Спорт.csv', updated: 2, excerpt: 'tariff_id,Тариф,В покрытии' }
  ];
  const facts = Array.from({ length: 251 }, (_, index) => ({
    productId: 'northern-plus-' + index, product: 'Полис Север Плюс ' + index,
    kind: 'price', quote: '1900 ₽', locator: { row: index + 2 }
  }));
  const { markdown } = buildKnowledgeContext(sources, [{ facts }, {
    facts: [{ productId: 'sport', product: 'Спортивный полис', kind: 'coverage', quote: 'Травмы на тренировках' }]
  }]);
  assert.match(markdown, /Каталог\.csv.+В индексе 251 позиция.+Поиск по колонке tariff_id/u);
  assert.match(markdown, /«Спортивный полис» \(ID sport\)\. покрытие — «Спорт\.csv»/u);
  assert.doesNotMatch(markdown, /Север Плюс|1900 ₽|Травмы на тренировках/u);
});

test('a newer case table leaves room for every product and its primary source', () => {
  const products = [['apartment', 'Страхование квартиры'], ['travel', 'Страхование поездки'],
    ['sport', 'Страхование для спорта'], ['gadget', 'Страхование гаджета']];
  const sources = [
    { id: 'case-v1', name: '07-Ситуации.csv', updated: 3, excerpt: 'case_id,tariff_id,Описание' },
    { id: 'coverage-v1', name: '02-Покрытие.csv', updated: 2, excerpt: 'tariff_id,Тариф,Покрытие' },
    { id: 'tariff-v1', name: '01-Тарифы.sql', updated: 1, excerpt: 'tariff_id,Тариф,Цена' }
  ];
  const cases = products.flatMap(([productId, product]) => Array.from({ length: 10 }, (_, index) => {
    const caseId = productId + (index + 1);
    return { caseId, productId, product, situation: 'Описание события из учебной базы.', locator: { recordId: caseId } };
  }));
  const facts = (kind) => products.map(([productId, product]) => ({ productId, product, kind, locator: { recordId: productId } }));
  const { markdown } = buildKnowledgeContext(sources, [{ cases }, { facts: facts('coverage') }, { facts: facts('price') }]);
  for (const [id, name] of products) {
    const productLine = markdown.split('\n').find((line) => line.startsWith('- «' + name + '»'));
    assert(productLine, name);
    assert(productLine.includes('цена — «01-Тарифы.sql», запись ' + id));
    assert(productLine.includes('покрытие — «02-Покрытие.csv», запись ' + id));
  }
  assert.match(markdown, /В файле 40 ситуаций/u);
  assert.doesNotMatch(markdown, /решения по ситуациям — «07-Ситуации.csv», запись/u);
});

test('school inquiries stay grounded when the hosted Codex bridge rejects the request', async () => {
  const schoolText = await readFile(new URL('../docs/demo/burmaldy-school.txt', import.meta.url), 'utf8');
  const name = 'Школьный справочник.txt';
  const sources = [{ name, excerpt: schoolText }];
  const { markdown } = buildKnowledgeContext([{ ...sources[0], id: 'school', updated: 1 }]);
  const requests = [];
  const bridge = createServer(async (request, response) => {
    requests.push(JSON.parse(Buffer.concat(await Array.fromAsync(request))));
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 'invalid_input' }));
  });
  try {
    await once(bridge.listen(0, '127.0.0.1'), 'listening');
    const model = { provider: 'codex', key: 'local-fixture', timeout: 5000,
      codexUrl: 'http://127.0.0.1:' + bridge.address().port };
    async function reply(text, settings = model, earlier = []) {
      const input = { business: 'Школа', sources, contextMarkdown: markdown, summaries: [], complete: true,
        messages: [...earlier, { role: 'buyer', text }] };
      const result = await assistantTask(settings, 'conversationReply', input);
      const evidence = conversationEvidence(sources, result.evidence);
      return { ...result, evidence, checks: conversationChecks(sources, input, evidence) };
    }

    const weekend = await reply('Сын в пятом классе, с дробями тяжело. По будням никак. Есть группа на выходных?');
    assert.match(weekend.draft, /М2.*16 января 2027.*по субботам и воскресеньям в 11:00/u);
    assert.doesNotMatch(weekend.draft, /М1|П1|Ч1|12:30|свободн\p{L}* мест/u);
    assert.deepEqual(weekend.evidence.map(({ quote }) => quote), ['Группа М2 начинает 16 января 2027 года.',
      'Занятия проходят по субботам и воскресеньям в 11:00.']);
    assert(weekend.checks.every(({ status }) => status === 'confirmed'));
    const greeting = { role: 'staff', text: 'Здравствуйте! Могу помочь подобрать тариф на новый поток.' };
    const weekendQuestion = 'Сын в пятом классе, с дробями тяжело. По будням после школы никак. Есть что-нибудь на выходных?';
    const afterGreeting = await reply(weekendQuestion, model, [greeting]);
    assert.equal(afterGreeting.draft, weekend.draft);
    const reordered = await reply('Сын в пятом классе, с дробями тяжело. А по выходным что есть?', { provider: 'fixture' }, [greeting]);
    assert.deepEqual(reordered.evidence, afterGreeting.evidence);
    const followup = await reply('Когда старт, кто ведёт и сколько занятий? Сколько стоит весь курс?', { provider: 'fixture' },
      [greeting, { role: 'buyer', text: weekendQuestion }, { role: 'staff', text: afterGreeting.draft }]);
    assert.match(followup.draft, /16 января 2027.*Марина Громова.*12 занятий.*9\s?600 ₽/u);
    assert.equal(followup.evidence.length, 4);
    assert.equal(followup.orderRequested, false);

    const access = await reply('А сколько записи и методички хранятся после курса?');
    assert.match(access.draft, /запись.*30 календарных дней со дня урока.*материалы.*60 календарных дней/iu);
    assert.doesNotMatch(access.draft, /90|вводных/u);
    assert.equal(access.evidence.length, 2);
    assert.deepEqual(requests.map(({ task, input }) => [task, input.contextMarkdown]),
      Array.from({ length: 3 }, () => ['conversationReply', markdown]));

    const fixture = { provider: 'fixture' };
    assert.match((await reply('Есть занятия по Python в субботу?', fixture)).draft, /П1.*12:30/u);
    assert.match((await reply('Мы купили комплект отдельно. Сколько доступны материалы для самостоятельной подготовки?', fixture)).draft, /90 календарных дней/u);
    for (const question of ['Есть ли живые занятия в выходные?', 'Сколько есть свободных мест в группе по дробям на выходных?',
      'Есть занятия в выходные у группы М1?', 'Дочка хочет заниматься английским по выходным. Есть такая группа?']) {
      const missing = await reply(question, fixture);
      assert.match(missing.draft, /пока не могу/iu, question);
      assert.deepEqual(missing.evidence, [], question);
    }
  } finally {
    if (bridge.listening) await new Promise((resolve) => bridge.close(resolve));
  }
});
