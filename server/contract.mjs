import { z } from 'zod';
import { attachmentInput, conversationInput, historyInput } from './assistant.mjs';
import { KB_STYLE_REQUEST_BYTES, knowledgeRoutes, writingStyleSamples } from './knowledge.mjs';
import { oauthStatePattern, oauthVerifierPattern } from './oauth.mjs';
import { telegramHistoryFields, telegramHistoryResult } from './telegram-mcp.mjs';
import { writingStyleProfile } from './writing-style.mjs';

const context = {
  org: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  chat: z.string().regex(/^[a-f0-9]{64}$/)
};
const fastLatency = z.literal('fast').describe('Черновик по локальным правилам для совместимости с расширением 0.1.11.').optional();
const uuid = z.uuid();
const messageId = z.string().regex(/^[A-Za-z0-9:_.-]{1,80}$/);
export const orderReadQuery = z.strictObject(context);
export const orderReadId = uuid;
export const usageQuery = z.strictObject({ org: context.org, month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/).optional() });
export const routes = {
  '/api/context': z.strictObject({ ...context, orderId: uuid.optional(),
    refreshKnowledge: z.boolean().describe('Сверить ревизию и подготовить контекст из активных источников магазина.').optional() }),
  '/api/analyze': z.strictObject({
    ...context, orderId: uuid.optional(), separate: z.boolean().optional(),
    knowledgeRequired: z.boolean().optional(),
    auto: z.boolean().optional(), messages: z.array(z.strictObject({ id: messageId, text: z.string().trim().min(1).max(800),
      role: z.enum(['buyer', 'staff']).optional() })).min(1).max(100),
    summaries: z.array(z.string().trim().min(1).max(1000)).max(8).optional(),
    targetId: messageId
  }),
  '/api/confirm': z.strictObject({
    ...context, orderId: uuid, version: z.number().int().positive(),
    approval: z.string().regex(/^\d{13}\.[A-Za-z0-9_-]{43}$/), accepted: z.boolean().optional()
  }),
  '/api/check': z.strictObject({ ...context, orderId: uuid }),
  '/api/attachment': z.strictObject({ ...context, attachment: attachmentInput, knowledgeRequired: z.boolean().optional() }),
  '/api/recommendations': z.strictObject({ ...context, messages: historyInput }),
  '/api/conversation': conversationInput.safeExtend({
    ...context, phase: z.enum(['digest', 'reply']), includeEvidence: z.boolean().optional(),
    includeLocators: z.boolean().optional(), latency: fastLatency
  }),
  '/api/telegram/history': z.strictObject({ ...context, ...telegramHistoryFields }),
  '/api/outreach': z.strictObject({ ...context, includeEvidence: z.boolean().optional(), latency: fastLatency }),
  '/api/style/profile': z.strictObject({ org: context.org, samples: writingStyleSamples }),
  '/api/style/rewrite': z.strictObject({ org: context.org, text: z.string().trim().min(1).max(12_000), writingStyle: writingStyleProfile }),
  '/api/oauth/start': z.strictObject({ challenge: z.string().regex(/^[a-f0-9]{64}$/) }),
  '/api/oauth/claim': z.strictObject({ state: z.string().regex(oauthStatePattern), verifier: z.string().regex(oauthVerifierPattern) }),
  '/api/setup': z.strictObject({ org: context.org }),
  ...knowledgeRoutes
};
export const telegramBridgeInput = routes['/api/telegram/history'].extend({
  actor: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/)
});

const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const epoch = { ...integer, description: 'Время UTC в миллисекундах Unix' };
const id = { type: 'string', format: 'uuid' };
const currency = { const: 'RUB' };
const bool = { type: 'boolean' };
const date = { type: 'string', format: 'date-time' };
const link = { type: 'string', format: 'uri' };
const nullable = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const array = (items) => ({ type: 'array', items });
const reference = (name) => ({ $ref: '#/components/schemas/' + name });
const choices = (...values) => ({ type: 'string', enum: values });
const object = (required, optional = {}) => ({ type: 'object', additionalProperties: false,
  properties: { ...required, ...optional }, required: Object.keys(required) });

const persistence = choices('draft', 'pending', 'sending', 'unknown', 'review', 'rejected', 'waiting_for_capture', 'verifying', 'succeeded', 'canceled');
const providerStatus = choices('pending', 'waiting_for_capture', 'succeeded', 'canceled');
const success = (schema, description = 'Операция выполнена') => ({
  description, content: { 'application/json': { schema } }
});
const errorResponses = Object.fromEntries([
  [400, 'Не прошла проверка параметров'], [401, 'Требуется действующий ключ'], [403, 'Доступ к операции или контексту закрыт'],
  [404, 'Запись в рамках контекста не найдена'], [409, 'Запрос в работе, ключ использован для другого тела или версия устарела'],
  [413, 'Тело запроса превышает 12 000 байт'], [415, 'Требуется application/json'],
  [421, 'Адрес не совпадает с адресом стенда'], [429, 'Превышен лимит запросов'],
  [500, 'Сервер не завершил операцию'], [503, 'Модель, каталог или MCP временно недоступны']
].map(([status, description]) => [status, success(reference('Error'), description)]));

export function openApiDocument(origin) {
  function post(path, result, summary, replayable = false, security) {
    return {
      post: {
        summary,
        operationId: path.slice(5),
        ...(security && { security }),
        ...(replayable && { parameters: [{
          name: 'Idempotency-Key', in: 'header', required: false,
          description: 'Повторяет сохранённый результат для того же ключа и тела в течение суток. Конфликт ключа или запрос в работе возвращают 409.',
          schema: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$' }
        }] }),
        requestBody: { required: true, content: { 'application/json': { schema: z.toJSONSchema(routes[path], { target: 'draft-2020-12' }) } } },
        responses: { 200: success(reference(result)), ...errorResponses }
      }
    };
  }
  const outreach = post('/api/outreach', 'Outreach', 'Черновики первого сообщения и звонка по базе магазина');
  outreach.post.responses[409] = success(reference('Error'), 'В базе нет читаемых источников или база обновилась');
  function stylePost(path, result, summary) {
    const operation = post(path, result, summary);
    operation.post.responses[413] = success(reference('Error'), `Тело запроса превышает ${KB_STYLE_REQUEST_BYTES.toLocaleString('ru-RU')} байт`);
    return operation;
  }
  const conversation = post('/api/conversation', 'Conversation', 'Сводка доступной переписки или черновик ответа');
  conversation.post.responses[409] = success(reference('Error'), 'В базе нет читаемых источников или база обновилась');
  conversation.post.responses[413] = success(reference('Error'), 'Тело запроса превышает 200 000 байт');
  conversation.post.requestBody.description = 'Массивы summaries и messages перечислены от ранних к поздним. Хотя бы один массив содержит данные.';
  conversation.post.requestBody.content['application/json'].schema.anyOf = [
    { properties: { messages: { type: 'array', minItems: 1 } } },
    { properties: { summaries: { type: 'array', minItems: 1 } } }
  ];
  const telegramHistory = post('/api/telegram/history', 'TelegramHistory', 'Доступная история текущего диалога Telegram');
  telegramHistory.post.responses[409] = success(reference('Error'), 'В базе магазина нет читаемых источников');
  return {
    openapi: '3.1.1',
    info: { title: 'Watson.ai API', version: '1.0.0', description: 'Интеграция тестовых платежей. chat — hex SHA-256 от строки «канал:внешний идентификатор разговора» в UTF-8. Один контекст изолирован в рамках организации.' },
    servers: [{ url: origin }],
    security: [{ bearerAuth: [] }],
    paths: {
      '/healthz': { get: { operationId: 'health', security: [], summary: 'Готовность API',
        responses: { 200: success(reference('Health')), 421: errorResponses[421] } } },
      '/openapi.json': { get: { operationId: 'openapi', security: [], summary: 'Схема OpenAPI 3.1',
        responses: { 200: success({ type: 'object' }), 421: errorResponses[421] } } },
      '/api/v1/session': { get: { operationId: 'session', summary: 'Доступные бизнесы и права',
        responses: { 200: success(reference('Session')), ...errorResponses } } },
      '/api/v1/demo/config': { get: { operationId: 'demoConfig', security: [], summary: 'Доступность демо-входа',
        responses: { 200: success(object({ enabled: bool })), ...errorResponses } } },
      '/api/v1/demo/login': { post: { operationId: 'demoLogin', security: [], summary: 'Создание отдельного демо-профиля',
        requestBody: { required: true, content: { 'application/json': { schema: object({}) } } },
        responses: { 200: success(object({ token: string, expiresAt: epoch })), ...errorResponses } } },
      '/api/v1/oauth/config': { get: { operationId: 'oauthConfig', security: [], summary: 'Доступность входа через ЮKassa',
        responses: { 200: success(object({ enabled: bool })), ...errorResponses } } },
      '/api/v1/oauth/start': post('/api/oauth/start', 'OAuthStart', 'Открытие подключения магазина ЮKassa', false, [{ bearerAuth: [] }, {}]),
      '/api/v1/oauth/claim': post('/api/oauth/claim', 'OAuthClaim', 'Получение результата подключения', false, []),
      '/api/v1/oauth/logout': { post: { operationId: 'oauthLogout', summary: 'Завершение сессии ЮKassa',
        responses: { 200: success(object({ ok: { const: true } })), ...errorResponses } } },
      '/api/v1/context': post('/api/context', 'Context', 'Сохранённое состояние сделок'),
      '/api/v1/analyze': post('/api/analyze', 'Analysis', 'Разбор фразы и предложение к подтверждению', true),
      '/api/v1/attachment': post('/api/attachment', 'Attachment', 'Текст и содержание файла'),
      '/api/v1/recommendations': post('/api/recommendations', 'Recommendation', 'Следующий шаг на основе истории текущего диалога'),
      '/api/v1/conversation': conversation,
      '/api/v1/telegram/history': telegramHistory,
      '/api/v1/outreach': outreach,
      '/api/v1/style/profile': stylePost('/api/style/profile', 'StyleProfile', 'Создание переносимого профиля по выбранным примерам'),
      '/api/v1/style/rewrite': stylePost('/api/style/rewrite', 'StyleRewrite', 'Редактура текста в указанной манере'),
      '/api/v1/knowledge': post('/api/knowledge', 'Knowledge', 'Состояние и файлы базы магазина'),
      '/api/v1/knowledge/register': post('/api/knowledge/register', 'Knowledge', 'Регистрация базы по проверенному Shop ID'),
      '/api/v1/knowledge/file': post('/api/knowledge/file', 'Upload', 'Загрузка части файла базы'),
      '/api/v1/knowledge/manage': post('/api/knowledge/manage', 'Knowledge', 'Доступность источника и выбор версии'),
      '/api/v1/knowledge/download': post('/api/knowledge/download', 'FileChunk', 'Скачивание части выбранной версии'),
      '/api/v1/knowledge/index': post('/api/knowledge/index', 'Indexed', 'Повторное извлечение текста из загруженного файла'),
      '/api/v1/knowledge/settings': post('/api/knowledge/settings', 'Knowledge', 'Автоматизация активного диалога'),
      '/api/v1/knowledge/style': stylePost('/api/knowledge/style', 'Knowledge', 'Создание или сброс стиля магазина'),
      '/api/v1/knowledge/guide': post('/api/knowledge/guide', 'Knowledge', 'Общий Markdown-контекст активных источников'),
      '/api/v1/confirm': post('/api/confirm', 'Card', 'Явное подтверждение и создание ссылки', true),
      '/api/v1/check': post('/api/check', 'Card', 'Сверка связанного платежа через MCP'),
      '/api/v1/orders/{orderId}': { get: { operationId: 'getOrder', summary: 'Сохранённая карточка заказа',
        description: 'Возвращает карточку только в пределах разрешённой организации и диалога. Для актуальной сверки с ЮKassa используйте check.',
        parameters: [
          { name: 'orderId', in: 'path', required: true, schema: id },
          { name: 'org', in: 'query', required: true, schema: z.toJSONSchema(context.org) },
          { name: 'chat', in: 'query', required: true, schema: z.toJSONSchema(context.chat) }
        ],
        responses: { 200: success(reference('Card')), ...errorResponses } } },
      '/api/v1/usage': { get: { operationId: 'usage', summary: 'Обработки по организации за месяц',
        parameters: [
          { name: 'org', in: 'query', required: true, schema: z.toJSONSchema(context.org) },
          { name: 'month', in: 'query', schema: { type: 'string', pattern: '^20\\d{2}-(0[1-9]|1[0-2])$' },
            description: 'По умолчанию текущий месяц по Москве' }
        ],
        responses: { 200: success(reference('Usage')), ...errorResponses } } }
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      schemas: {
        Error: object({ code: string, message: string }),
        Health: object({ status: { const: 'ready' }, mode: choices('fixture', 'live') }, { model: string }),
        Access: object({ id: string, name: string, role: choices('admin', 'manager', 'integration') },
          { shopId: string, permissions: array(choices('read', 'analyze', 'confirm')) }),
        Session: object({ id: string, name: string, mode: choices('fixture', 'live'), model: string, organizations: array(reference('Access')) },
          { checkout: { const: 'hosted' }, testExample: string, assistant: bool,
            profile: object({ provider: choices('yookassa', 'demo'), name: string }) }),
        OAuthStart: object({ state: string, authorizeUrl: link }),
        OAuthClaim: object({ status: choices('pending', 'ready', 'declined', 'unavailable') }, { token: string, org: string }),
        Attachment: object({ text: string, summary: string }),
        Recommendation: object({ summary: string, recommendation: string, draft: string }),
        Conversation: { oneOf: [object({ summary: { ...string, minLength: 1, maxLength: 1000 } }),
          object({ summary: string, recommendation: string, draft: string, orderRequested: bool },
            { callOpening: string, correctedText: string, evidence: array(object({ source: string, quote: string }, { locator: reference('FactLocator') })),
              checks: array(object({ label: string, status: choices('confirmed', 'missing') }, { source: string, quote: string,
                locator: reference('FactLocator') })) })] },
        FactLocator: object({}, { sourceId: id, versionId: id, section: string, table: string, sheet: string,
          row: integer, column: string, recordId: string, member: string }),
        TelegramHistory: z.toJSONSchema(telegramHistoryResult, { target: 'draft-2020-12' }),
        Outreach: object({ draft: string, callOpening: string, sources: { ...array(string), maxItems: 3 } },
          { evidence: array(object({ source: string, quote: string })) }),
        WritingStyle: z.toJSONSchema(writingStyleProfile, { target: 'draft-2020-12' }),
        StyleProfile: object({ writingStyle: reference('WritingStyle') }),
        StyleRewrite: object({ text: string }),
        KnowledgeState: object({ ready: bool, registered: bool, autoDraft: bool, autoPay: bool, sourceNames: array(string) },
          { revision: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
        Knowledge: object({ ready: bool, registered: bool, autoDraft: bool, autoPay: bool, sourceNames: array(string),
          guide: string, context: nullable(reference('KnowledgeContext')), writingStyle: nullable(reference('WritingStyle')),
          files: array({ type:'object' }), sources: array(reference('KnowledgeSource')) },
          { shopId: string, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
        KnowledgeContext: object({ markdown: string, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          sourceCount: integer, truncated: bool }),
        KnowledgeSource: object({ id, name:string, enabled:bool, deleted:bool, activeId:nullable(id), versions:array(reference('KnowledgeVersion')) }),
        KnowledgeVersion: object({ id, name:string, size:integer, received:integer, indexed:integer, updated:epoch }, { truncated: integer }),
        FileChunk: object({ id, name:string, mime:string, size:integer, offset:integer, data:string, received:integer, complete:bool }),
        Upload: object({ received: integer, complete: bool }),
        Indexed: object({ indexed: bool }),
        Source: object({ name: string, id: string, version: string, updatedAt: date }),
        Item: object({ id: string, name: string, quantity: nullable(integer), unitMinor: integer, currency, available: bool, terms: string, source: reference('Source') }),
        ReportedPrice: object({ messageId: string, quote: string, amountMinor: integer, expected: integer, scope: choices('unit', 'total') }),
        Offer: object({ items: array(reference('Item')), amountMinor: integer, currency, catalogFingerprint: string, catalogVersion: string,
          conflicts: array(reference('ReportedPrice')), reported: array(reference('ReportedPrice')) }),
        Payment: object({ operationId: id, id: nullable(string), status: nullable(providerStatus), checked: nullable(epoch),
          url: nullable(link), reason: nullable(string), next: nullable(epoch), completion: nullable(id) }),
        JournalEntry: object({ operationId: nullable(id), at: epoch, tool: string, result: string, ms: nullable(integer), reason: nullable(string) }),
        AddOn: object({ itemId: string, forItemId: string, name: string, unitMinor: integer, currency, benefit: string, source: string }),
        Card: object({
          id, number: string, version: integer, updated: epoch, snapshot: reference('Offer'), draft: string,
          label: string, status: persistence, next: string, approval: nullable(string),
          payment: nullable(reference('Payment')), journal: array(reference('JournalEntry'))
        }, { addOn: reference('AddOn') }),
        OrderBrief: object({ id, number: string, title: string, amountMinor: integer, status: persistence }),
        Context: object({ orders: array(reference('OrderBrief')), card: nullable(reference('Card')) },
          { knowledge: reference('KnowledgeState'), telegramHistory: { const: true } }),
        Analysis: object({ intent: string, action: string, reason: string },
          { card: reference('Card'), facts: array(reference('Item')), draft: string }),
        Usage: object({ org: string, month: string, timezone: { const: 'Europe/Moscow' }, processingCount: integer,
          unitMinor: integer, estimatedMinor: integer, currency, verification: choices('mcp-fixture', 'yookassa-test') })
      }
    }
  };
}
