import { readCatalog } from './catalog.mjs';
import { McpFailure, McpPayments } from './mcp.mjs';

export class Payments {
  constructor(store, settings) {
    this.store = store;
    this.settings = settings;
    this.mcp = new McpPayments(settings);
  }

  async confirm({ org, chat, actor, orderId, version, approval, accepted }) {
    const catalog = await readCatalog(org);
    const reserved = this.store.reserveCreation({ org, chat, actor, orderId, version, approval, catalog, accepted });
    if (!reserved.fresh) return reserved.order;
    const { attempt } = reserved;
    await this.settings.beforeMcpCreate?.();
    const start = performance.now();
    try {
      const result = await this.mcp.create(org, attempt);
      const payment = result.status === 'succeeded' ? { ...result, status: 'pending', url: null } : result;
      this.store.markCreation(attempt, {
        state: 'linked', payment, reason: result.status === 'succeeded' ? 'verify_before_complete' : null,
        ms: Math.round(performance.now() - start),
        next: payment.status === 'canceled' ? null : Date.now() + this.settings.pollInterval
      });
    } catch (error) {
      const failed = error instanceof McpFailure && !error.uncertain;
      this.store.markCreation(attempt, {
        state: failed ? 'rejected' : 'unknown',
        reason: error instanceof McpFailure ? error.code : 'creation_interrupted',
        ms: Math.round(performance.now() - start),
        next: failed ? null : Date.now() + this.settings.pollInterval
      });
    }
    return reserved.order;
  }

  async verify(order, org, automated = false) {
    const current = this.store.attempt(order.id, order.version);
    if (!current) return;
    await this.verifyAttempt(current, org, automated);
  }

  async verifyAttempt(current, org, automated) {
    const { mcpTimeout, pollInterval, pollMax } = this.settings;
    const attempt = this.store.reserveRead(current.id, mcpTimeout + 5000, automated);
    if (!attempt) return;
    const clock = performance.now();
    const tool = attempt.state === 'unknown' ? 'get_payments_list' : 'get_payment';
    let result;
    if (!org || org.storeRef !== attempt.store_ref) {
      result = { review: true, reason: 'shop_changed' };
    } else {
      try {
        result = attempt.state === 'unknown' ? await this.mcp.reconcile(org, attempt)
          : { payment: await this.mcp.get(org, attempt) };
        if (result.review) result.reason = 'ambiguous_attempt';
        if (!result.payment && !result.review) result.reason = 'awaiting_reconciliation';
      } catch (error) {
        const code = error instanceof McpFailure ? error.code : 'read_interrupted';
        result = { reason: code, review: ['payment_mismatch', 'invalid_checkout_url'].includes(code) };
      }
    }
    const final = result.review || ['succeeded', 'canceled'].includes(result.payment?.status);
    const next = final || attempt.poll_count >= pollMax ? null : Date.now() + pollInterval;
    this.store.applyRead(attempt, { ...result, next, tool, ms: Math.round(performance.now() - clock) });
  }

  async poll() {
    this.store.expireSends(Date.now() - this.settings.mcpTimeout - 10_000);
    await Promise.all(this.store.due(4).map(async (attempt) => {
      const order = this.store.order(attempt.order_id);
      if (order) await this.verifyAttempt(attempt, this.settings.orgs.get(order.org), true);
    }));
  }
}
