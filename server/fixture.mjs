import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

const iso = z.iso.datetime({ offset: true });
const checkoutId = /^[a-f0-9-]{36}$/;

export const fixtureDefaults = Object.freeze({ title: 'Локальный MCP-стенд', note: 'Действия на этой странице меняют только данные стенда.' });

export class Fixture {
  constructor(store, settings) {
    this.store = store;
    this.settings = settings;
    this.hooks = {};
    store.db.exec("CREATE TABLE IF NOT EXISTS fixture_payments (id TEXT PRIMARY KEY, store TEXT NOT NULL, " +
      "amount TEXT NOT NULL, description TEXT, created TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending')");
  }

  get(store, id) {
    return this.store.get('SELECT * FROM fixture_payments WHERE id = ? AND store = ?', id, store);
  }

  result(row) {
    return {
      id: row.id, status: row.status, amount: { value: row.amount, currency: 'RUB' }, test: true,
      created_at: row.created, description: row.description,
      ...(row.status === 'pending' && { confirmation_url: this.settings.origin + '/demo/pay/' + row.store + '/' + row.id })
    };
  }

  settle(store, id, status) {
    if (!checkoutId.test(id) || !['succeeded', 'canceled'].includes(status)) return null;
    this.store.run('UPDATE fixture_payments SET status = ? WHERE store = ? AND id = ? AND status = ?',
      status, store, id, 'pending');
    return this.get(store, id);
  }

  checkout(row) {
    const status = { succeeded: 'Оплачено на стенде', canceled: 'Платёж отменён', pending: 'Ожидает тестового действия' }[row.status];
    const amount = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' }).format(Number(row.amount));
    const actions = row.status === 'pending' ? '<form method="post"><button name="result" value="succeeded">Оплатить на стенде</button>' +
      '<button class="secondary" name="result" value="canceled">Отменить тестовый платёж</button></form>' : '';
    return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>Тестовая оплата · Watson.ai</title><link rel="stylesheet" href="/demo/demo.css">' +
      '<body class="checkout"><main><p class="eyebrow">Симулятор MCP</p><h1>' + amount +
      '</h1><p role="status">' + status + '</p><p class="muted">Действие меняет статус в симуляторе.</p>' + actions +
      '<small>Платёж ' + row.id + '</small></main></body></html>';
  }

  toolServer(org, req, res) {
    const server = new McpServer({ name: 'yookassa-simulator', version: '0.1.0' });
    const text = (raw) => ({ content: [{ type: 'text', text: JSON.stringify(raw) }], structuredContent: raw });
    const error = (reason) => ({ isError: true, content: [{ type: 'text', text: reason }] });
    server.registerTool('create_payment', {
      description: 'Создание платежа в локальном тестовом магазине',
      inputSchema: { amount: z.object({ value: z.string().regex(/^\d{1,8}\.\d{2}$/), currency: z.literal('RUB') }),
        description: z.string().max(128).optional() }
    }, async ({ amount, description }) => {
      const row = { id: randomUUID(), store: org.storeRef, created: new Date().toISOString(),
        amount: amount.value, status: 'pending', description: description ?? null };
      this.store.run('INSERT INTO fixture_payments (id, store, amount, description, created, status) VALUES (?, ?, ?, ?, ?, ?)',
        row.id, row.store, row.amount, row.description, row.created, row.status);
      const result = await this.hooks.afterCreate?.(row, req, res) ?? this.result(row);
      return text(result);
    });
    server.registerTool('get_payment', {
      description: 'Чтение платежа в локальном тестовом магазине', inputSchema: { id: z.string() }
    }, async ({ id }) => {
      const row = this.get(org.storeRef, id);
      if (!row) return error('payment_not_found');
      const result = await this.hooks.beforeRead?.(row, req, res) ?? this.result(row);
      return text(result);
    });
    server.registerTool('get_payments_list', {
      description: 'Сверка попытки в локальном тестовом магазине',
      inputSchema: { created_at_gte: iso, created_at_lte: iso, limit: z.number().int().min(1).max(100),
        next_cursor: z.string().optional() }
    }, ({ created_at_gte, created_at_lte, limit, next_cursor }) => {
      const offset = Number(next_cursor || '0');
      if (!Number.isSafeInteger(offset) || offset < 0) return error('invalid_cursor');
      const rows = this.store.all(
        'SELECT * FROM fixture_payments WHERE store = ? AND created BETWEEN ? AND ? ORDER BY created, id LIMIT ? OFFSET ?',
        org.storeRef, created_at_gte, created_at_lte, limit + 1, offset);
      return text({ items: rows.slice(0, limit).map((row) => this.result(row)),
        ...(rows.length > limit && { next_cursor: String(offset + limit) }) });
    });
    return server;
  }

  async localTransport(org) {
    const [client, endpoint] = InMemoryTransport.createLinkedPair();
    const server = this.toolServer(org);
    await server.connect(endpoint);
    return { client, close: () => server.close() };
  }

  async serveMcp(req, res, body, org) {
    const server = this.toolServer(org, req, res);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { void server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
