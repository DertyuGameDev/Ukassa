# @otmetka/client

Серверный SDK для CRM и ботов. Node.js 22+, ECMAScript Modules, типы TypeScript включены. Контракт развёрнутого API доступен в [OpenAPI](https://ukassa-otmetka.vercel.app/openapi.json).

## Установка

Соберите пакет в рабочей копии Watson.ai.

```bash
npm pack ./sdk
```

Из проекта интеграции установите полученный файл `npm install /путь/к/otmetka-client-0.1.0.tgz`. `OTMETKA_API_KEY` задайте в окружении сервера интеграции. Здесь нужен ключ приложения с нужными правами, а платёжный MCP-токен хранит сервер Watson.ai.

## Разобрать сообщение

```js
import { createChatId, OtmetkaClient } from '@otmetka/client';

const client = new OtmetkaClient({
  baseUrl: 'https://ukassa-otmetka.vercel.app',
  apiKey: process.env.OTMETKA_API_KEY,
});

const context = { org: 'kurs', chat: createChatId('crm', 'deal-42') };
const message = { id: 'm1', text: 'Беру одно пробное занятие, пришлите ссылку на оплату.' };
const analysis = await client.analyze({ ...context, messages: [message], targetId: message.id }, {
  idempotencyKey: `${context.chat}:${message.id}`,
});

console.log(analysis.action, analysis.card?.snapshot.amountMinor, analysis.reason);
```

Передайте предложение менеджеру. После его подтверждения используйте `id` заказа, `version` и `approval` из этой карточки.

```js
const offer = analysis.card;
if (analysis.action === 'approve' && offer?.approval) {
  // Выполнить только как обработчик явного подтверждения менеджера.
  const input = { ...context, orderId: offer.id, version: offer.version, approval: offer.approval };
  const payment = await client.confirm(input, { idempotencyKey: `${offer.id}:${offer.version}` });
  // Покажите payment.draft менеджеру для проверки и отправки клиенту.
  const saved = await client.getOrder({ ...context, orderId: offer.id });
  console.log(saved.status);
}
```

При `price_conflict` покажите обе цены и передавайте `accepted: true` только после согласования актуальной суммы. Для фактической сверки вызовите `client.check({ ...context, orderId })`. `getOrder()` возвращает сохранённое состояние без обращения к ЮKassa. Он работает на сборках API, где `GET /api/v1/orders/{orderId}` присутствует в OpenAPI.

## Ответить по истории диалога

Из интеграции передайте реплики в хронологическом порядке с ролями `buyer` и `staff`. Используйте постоянный `chat` для каждого диалога и указывайте фактическое имя канала. Код ниже подходит для входящих из CRM, бота или собственного интерфейса.

```js
const chat = createChatId('max', 'external-chat-42');
const reply = await client.conversation({
  org: 'kurs', chat, phase: 'reply', complete: true, summaries: [], includeEvidence: true,
  messages: [
    { role: 'staff', text: 'Могу рассказать о пробном занятии по акварели.' },
    { role: 'buyer', text: 'Сколько оно длится?' },
  ],
});
console.log(reply.draft, reply.evidence);
```

Для длинной истории `phase: 'digest'` возвращает `summary`. Передайте сводки ранних блоков в `summaries` следующего запроса. Для неполной истории установите `complete: false`.

## Right Like Me

Передайте один текст или несколько сообщений автора. Интегратор возвращает профиль стиля в JSON. Сохраните его в своём приложении, чтобы применять к новым текстам. Для двух вызовов достаточно ключа с доступом на анализ в выбранной организации.

```js
const org = 'kurs';
const samples = ['Привет! Ты уже выбрал время?', 'Если удобно, напиши сегодня. Дальше всё просто.'];
const { writingStyle } = await client.createWritingStyle({ org, samples });
const { text } = await client.rewriteInStyle({
  org, writingStyle, text: 'Вы можете забрать заказ после 15:00.',
});
console.log(text);
```

Администратор может сохранить профиль для будущих черновиков магазина через `updateWritingStyle({ org, action: 'generate', samples })`. Чтобы вернуться к стандартному стилю, вызовите `updateWritingStyle({ org, action: 'reset' })`. Текущее значение находится в `knowledge({ org }).writingStyle`.

Ключ администратора даёт доступ к `knowledge({ org })`, `registerKnowledge({ org, shopId })` и `uploadKnowledgeChunk()`. Загружайте части файла по 640 000 байт до кодирования в Base64 с одним UUID, исходным размером `size` и соответствующим `offset`. Сохраняйте ответ `received` для продолжения, а `complete: true` означает, что весь файл получен. Собранный Markdown доступен в `knowledge({ org }).context` после обработки читаемого источника.

## Повторы и ошибки

- Сохраняйте один `idempotencyKey` для повторов того же запроса `analyze` или `confirm` с тем же телом. SDK выполняет одну попытку вызова.
- При `OtmetkaApiError` доступны `status`, `code` и `retryAfterSeconds`. Если сервер вернул `idempotency_pending`, выполните повтор с тем же ключом и прежним телом после указанной задержки. `idempotency_conflict` означает, что для этого ключа ранее использовалось другое тело.
- Для чтения доступны `health()`, `openapi()`, `session()`, `context()`, `getOrder()` и `usage()`. Суммы в API приходят в копейках. Все методы поддерживают `AbortSignal`.
