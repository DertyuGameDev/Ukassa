# @otmetka/client

Серверный SDK для CRM и ботов. Node.js 22+, ECMAScript Modules, типы TypeScript включены. Контракт развёрнутого API доступен в [OpenAPI](https://ukassa-otmetka.vercel.app/openapi.json).

## Установка

Соберите пакет в рабочей копии «Отметки».

```bash
npm pack ./sdk
```

Из проекта интеграции установите полученный файл: `npm install /путь/к/otmetka-client-0.1.0.tgz`. `OTMETKA_API_KEY` задайте в окружении сервера интеграции. Здесь нужен ключ приложения с нужными правами, а платёжный MCP-токен хранит сервер «Отметки».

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

## Повторы и ошибки

- Сохраняйте один `idempotencyKey` для повторов того же запроса `analyze` или `confirm` с тем же телом. SDK выполняет одну попытку вызова.
- При `OtmetkaApiError` доступны `status`, `code` и `retryAfterSeconds`. Если сервер вернул `idempotency_pending`, выполните повтор с тем же ключом и прежним телом после указанной задержки. `idempotency_conflict` означает, что для этого ключа ранее использовалось другое тело.
- Для чтения доступны `health()`, `openapi()`, `session()`, `context()`, `getOrder()` и `usage()`. Суммы в API приходят в копейках. Все методы поддерживают `AbortSignal`.
