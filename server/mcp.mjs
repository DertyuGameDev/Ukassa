import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { moneyValue, parseMoney } from './catalog.mjs';

export const officialMcp = 'https://mcp.yookassa.ru';
const paymentListTools = ['get_payments_list', 'get_payments'];
const allowed = new Set(['create_payment', 'get_payment', ...paymentListTools]);
const statuses = new Set(['pending', 'waiting_for_capture', 'succeeded', 'canceled']);
const schemaValidators = [addFormats(new Ajv({ strict: false })), addFormats(new Ajv2020({ strict: false }))];

export class McpFailure extends Error {
  constructor(code, uncertain = false) {
    super(code);
    this.code = code;
    this.uncertain = uncertain;
  }
}

function payload(result) {
  if (result.isError) throw new McpFailure('tool_error', true);
  if (result.structuredContent) return result.structuredContent;
  const texts = result.content?.filter((part) => part.type === 'text') || [];
  if (texts.length === 1 && texts[0].text.length <= 1_000_000) {
    try { return JSON.parse(texts[0].text); } catch { /* Invalid MCP result. */ }
  }
  throw new McpFailure('invalid_result', true);
}

function safePaymentLink(value, attempt, settings) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (settings.mode === 'fixture') {
      return url.origin === settings.origin &&
        url.pathname === '/demo/pay/' + attempt.store_ref + '/' + attempt.provider_id ? url.href : null;
    }
    const hosted = ['yookassa.ru', 'yoomoney.ru'].some((host) => url.hostname === host || url.hostname.endsWith('.' + host));
    return hosted && url.protocol === 'https:' && (!url.port || url.port === '443') ? url.href : null;
  } catch {
    return null;
  }
}

export function checkedPayment(raw, attempt, settings) {
  if (!raw || typeof raw.id !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(raw.id) ||
      (attempt.provider_id && raw.id !== attempt.provider_id) || !statuses.has(raw.status) ||
      parseMoney(raw.amount?.value) !== attempt.amount_minor || raw.amount?.currency !== attempt.currency ||
      raw.test === false || (raw.recipient?.account_id && settings.mode === 'live' && String(raw.recipient.account_id) !== attempt.store_ref) ||
      (raw.description !== undefined && raw.description !== attempt.description)) {
    throw new McpFailure('payment_mismatch', true);
  }
  const link = safePaymentLink(raw.confirmation_url ?? raw.confirmation?.confirmation_url,
    { ...attempt, provider_id: raw.id }, settings);
  if (raw.status === 'pending' && (raw.confirmation_url || raw.confirmation?.confirmation_url) && !link) {
    throw new McpFailure('invalid_checkout_url', true);
  }
  const remembered = raw.status === 'pending' && attempt.provider_id === raw.id
    ? safePaymentLink(attempt.url, attempt, settings) : null;
  return { id: raw.id, status: raw.status, url: raw.status === 'pending' ? (link || remembered) : null };
}

export class McpPayments {
  constructor(settings) {
    this.settings = settings;
  }

  async withClient(org, use) {
    const { mode, origin, mcpTimeout } = this.settings;
    const url = mode === 'fixture' ? origin + '/fixture/mcp/' + org.storeRef : officialMcp;
    const deadline = AbortSignal.timeout(mcpTimeout);
    const client = new Client({ name: 'otmetka', version: '0.1.0' });
    const embedded = mode === 'fixture' ? await this.settings.embeddedMcp?.(org) : undefined;
    const transport = embedded?.client || new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: 'Bearer ' + org.token } },
      fetch: (input, init = {}) => fetch(input, {
        ...init, redirect: 'error', signal: AbortSignal.any([deadline, ...(init.signal ? [init.signal] : [])])
      })
    });
    let dispatched = false;
    try {
      await client.connect(transport, { signal: deadline, timeout: mcpTimeout });
      const tools = new Map();
      let cursor;
      do {
        const list = await client.listTools(cursor ? { cursor } : {}, { signal: deadline, timeout: mcpTimeout });
        for (const tool of list.tools) if (allowed.has(tool.name)) tools.set(tool.name, tool.inputSchema);
        cursor = list.nextCursor;
      } while (cursor && !deadline.aborted);

      return await use({
        schemas: tools,
        call: async (name, args) => {
          const schema = tools.get(name);
          if (!schema) throw new McpFailure('tool_unavailable');
          const ajv = schema.$schema?.includes('2020-12') ? schemaValidators[1] : schemaValidators[0];
          let valid;
          try { valid = ajv.validate(schema, args); } catch { throw new McpFailure('tool_schema'); }
          if (!valid) throw new McpFailure('tool_schema');
          dispatched = true;
          return payload(await client.callTool({ name, arguments: args }, undefined, {
            signal: deadline, timeout: mcpTimeout
          }));
        }
      });
    } catch (error) {
      if (error instanceof McpFailure) throw error;
      if ([401, 403].includes(error.code)) throw new McpFailure('mcp_auth');
      if (deadline.aborted || ['TimeoutError', 'AbortError'].includes(error.name)) {
        throw new McpFailure('mcp_timeout', dispatched);
      }
      throw new McpFailure(dispatched ? 'mcp_response' : 'mcp_connect', dispatched);
    } finally {
      if (transport.sessionId && !deadline.aborted) {
        try { await transport.terminateSession(); } catch { /* Connection cleanup. */ }
      }
      try { await client.close(); } catch { /* Connection cleanup. */ }
      await embedded?.close().catch(() => {});
    }
  }

  async smoke(org) {
    return this.withClient(org, ({ schemas }) => {
      for (const tool of ['create_payment', 'get_payment']) {
        if (!schemas.has(tool)) throw new McpFailure('tool_unavailable');
      }
      return Object.fromEntries([...schemas].map(([name, schema]) => [
        name, { required: schema.required || [], properties: Object.keys(schema.properties || {}) }
      ]));
    });
  }

  async create(org, attempt) {
    const raw = await this.withClient(org, ({ call }) => call('create_payment', {
      amount: { value: moneyValue(attempt.amount_minor), currency: attempt.currency },
      description: attempt.description
    }));
    return checkedPayment(raw, attempt, this.settings);
  }

  async get(org, attempt) {
    const raw = await this.withClient(org, ({ call }) => call('get_payment', { id: attempt.provider_id }));
    return checkedPayment(raw, attempt, this.settings);
  }

  async reconcile(org, attempt) {
    return this.withClient(org, async ({ schemas, call }) => {
      const listTool = paymentListTools.find((tool) => schemas.has(tool));
      if (!listTool) throw new McpFailure('tool_unavailable');
      const match = new Set();
      let cursor;
      for (let page = 0; page < 3; page += 1) {
        const result = await call(listTool, {
          created_at_gte: new Date(attempt.started - 180_000).toISOString(),
          created_at_lte: new Date(Math.min(Date.now(), attempt.started + this.settings.mcpTimeout + 180_000)).toISOString(),
          limit: 100,
          ...(cursor ? { next_cursor: cursor } : {})
        });
        if (!Array.isArray(result?.items)) throw new McpFailure('invalid_result');
        for (const raw of result.items) {
          if (raw.description !== attempt.description) continue;
          match.add(checkedPayment(raw, attempt, this.settings).id);
        }
        cursor = result.next_cursor;
        if (match.size > 1 || (cursor && page === 2)) return { review: true };
        if (!cursor) break;
      }
      if (!match.size) return { payment: null };
      const [id] = match;
      const raw = await call('get_payment', { id });
      return { payment: checkedPayment(raw, { ...attempt, provider_id: id }, this.settings) };
    });
  }
}
