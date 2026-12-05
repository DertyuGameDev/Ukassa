import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from './errors.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    org TEXT NOT NULL,
    chat TEXT NOT NULL,
    version INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    request_key TEXT NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_context ON orders (org, chat, updated DESC);
  CREATE TABLE IF NOT EXISTS order_messages (
    org TEXT NOT NULL,
    chat TEXT NOT NULL,
    request_key TEXT NOT NULL,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    PRIMARY KEY (org, chat, request_key)
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    store_ref TEXT NOT NULL,
    amount_minor INTEGER NOT NULL,
    currency TEXT NOT NULL,
    description TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL,
    started INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('sending','unknown','review','rejected','linked')),
    reason TEXT,
    provider_id TEXT,
    provider_status TEXT,
    url TEXT,
    checked INTEGER,
    completion TEXT UNIQUE,
    next_check INTEGER,
    poll_count INTEGER NOT NULL DEFAULT 0,
    lease_id TEXT,
    lease_until INTEGER,
    UNIQUE(order_id, version),
    UNIQUE(store_ref, provider_id)
  );
  CREATE INDEX IF NOT EXISTS payment_due ON attempts (next_check);
  CREATE TABLE IF NOT EXISTS journal (
    id INTEGER PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    attempt_id TEXT,
    at INTEGER NOT NULL,
    tool TEXT NOT NULL,
    result TEXT NOT NULL,
    ms INTEGER,
    reason TEXT
  );
  CREATE INDEX IF NOT EXISTS journal_order ON journal(order_id, id DESC);
  CREATE TABLE IF NOT EXISTS api_requests (
    org TEXT NOT NULL,
    actor TEXT NOT NULL,
    operation TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    lease TEXT NOT NULL,
    lease_until INTEGER NOT NULL,
    created INTEGER NOT NULL,
    result TEXT,
    PRIMARY KEY (org, actor, operation, key)
  );
  CREATE INDEX IF NOT EXISTS requests_age ON api_requests(created);
  CREATE TABLE IF NOT EXISTS processed_orders (
    org TEXT NOT NULL,
    order_id TEXT NOT NULL,
    processed INTEGER NOT NULL,
    verification TEXT NOT NULL,
    unit_minor INTEGER NOT NULL,
    PRIMARY KEY (org, order_id)
  );
  CREATE INDEX IF NOT EXISTS processed_period ON processed_orders(org, processed);
  CREATE TABLE IF NOT EXISTS knowledge_shops (
    shop_ref TEXT PRIMARY KEY, org TEXT NOT NULL UNIQUE,
    guide TEXT NOT NULL DEFAULT '', auto_draft INTEGER NOT NULL DEFAULT 0, auto_pay INTEGER NOT NULL DEFAULT 0,
    writing_style TEXT NOT NULL DEFAULT '', writing_style_version INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS knowledge_files (
    shop_ref TEXT NOT NULL REFERENCES knowledge_shops(shop_ref),
    id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    received INTEGER NOT NULL, excerpt TEXT NOT NULL, updated INTEGER NOT NULL,
    PRIMARY KEY (shop_ref, id)
  );
  CREATE TABLE IF NOT EXISTS oauth_sessions (
    id TEXT PRIMARY KEY, credential TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_memberships (
    session_id TEXT NOT NULL REFERENCES oauth_sessions(id) ON DELETE CASCADE,
    org TEXT NOT NULL, shop_ref TEXT NOT NULL,
    PRIMARY KEY (session_id, org)
  );
  CREATE TABLE IF NOT EXISTS oauth_flows (
    state_hash TEXT PRIMARY KEY, challenge TEXT NOT NULL, session_id TEXT NOT NULL,
    add_shop INTEGER NOT NULL, expires INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','exchanging','approved','ready','declined','unavailable')),
    org TEXT, shop_ref TEXT
  );
  CREATE INDEX IF NOT EXISTS oauth_flows_expiration ON oauth_flows(expires);
  CREATE INDEX IF NOT EXISTS oauth_sessions_expiration ON oauth_sessions(expires);
`;

export const processingUnitMinor = 550;
const requestLifetime = 86400_000;
const usageLifetime = 180 * 86400_000;

function orderData(row) {
  return row && { ...row, snapshot: JSON.parse(row.snapshot) };
}

export class Store {
  constructor(settings) {
    const { dataDir, mode, orgs } = settings;
    this.verification = mode === 'fixture' ? 'mcp-fixture' : 'yookassa-test';
    mkdirSync(dataDir, { mode: 0o700, recursive: true });
    const dbPath = join(dataDir, 'otmetka.sqlite');
    this.db = new DatabaseSync(dbPath);
    chmodSync(dbPath, 0o600);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(schema);
    try {
      this.signingKey = this.transaction(() => {
        const knowledgeColumns = this.all('PRAGMA table_info(knowledge_shops)').map(({ name }) => name);
        if (!knowledgeColumns.includes('writing_style')) {
          this.db.exec("ALTER TABLE knowledge_shops ADD COLUMN writing_style TEXT NOT NULL DEFAULT ''");
        }
        if (!knowledgeColumns.includes('writing_style_version')) {
          this.db.exec('ALTER TABLE knowledge_shops ADD COLUMN writing_style_version INTEGER NOT NULL DEFAULT 0');
        }
        for (const { id, storeRef } of orgs?.values() || []) {
          const registered = this.get('SELECT shop_ref FROM knowledge_shops WHERE org = ?', id);
          if (registered && registered.shop_ref !== storeRef) {
            throw new Error('Registered Shop ID changed; add a separate organization for the new store');
          }
        }
        this.run('INSERT OR IGNORE INTO metadata VALUES (?, ?)', 'mode', mode);
        if (this.get('SELECT value FROM metadata WHERE key = ?', 'mode').value !== mode) {
          throw new Error('Use separate database directories for fixture and live mode');
        }
        this.run('INSERT OR IGNORE INTO metadata VALUES (?, ?)', 'signing-key', randomBytes(32).toString('hex'));
        this.run(
          'INSERT OR IGNORE INTO processed_orders SELECT orders.org, attempts.order_id, COALESCE(attempts.checked, orders.updated), ?, ? ' +
          'FROM attempts JOIN orders ON orders.id = attempts.order_id WHERE attempts.provider_status = ? ' +
          'AND attempts.completion IS NOT NULL AND COALESCE(attempts.checked, orders.updated) >= ?',
          this.verification, processingUnitMinor, 'succeeded', Date.now() - usageLifetime);
        return this.get('SELECT value FROM metadata WHERE key = ?', 'signing-key').value;
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  run(sql, ...params) { return this.db.prepare(sql).run(...params); }
  get(sql, ...params) { return this.db.prepare(sql).get(...params); }
  all(sql, ...params) { return this.db.prepare(sql).all(...params); }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  mac(...parts) {
    return createHmac('sha256', this.signingKey).update(JSON.stringify(parts)).digest('base64url');
  }

  startOAuthFlow(hash, challenge, sessionId, addShop, expires) {
    this.run('INSERT INTO oauth_flows (state_hash, challenge, session_id, add_shop, expires, status) VALUES (?, ?, ?, ?, ?, ?)',
      hash, challenge, sessionId, Number(addShop), expires, 'pending');
  }

  oauthFlow(hash, now) {
    return this.get('SELECT * FROM oauth_flows WHERE state_hash = ? AND expires > ?', hash, now);
  }

  beginOAuthExchange(hash, now) {
    return this.run("UPDATE oauth_flows SET status = 'exchanging' WHERE state_hash = ? AND status = 'pending' AND expires > ?",
      hash, now).changes > 0;
  }

  finishOAuthExchange(hash, status, org) {
    this.run("UPDATE oauth_flows SET status = ?, org = ?, shop_ref = ? WHERE state_hash = ? AND status = 'exchanging'",
      status, org?.id ?? null, org?.storeRef ?? null, hash);
  }

  oauthSession(credential, now) {
    return this.get('SELECT id FROM oauth_sessions WHERE credential = ? AND expires > ?', credential, now);
  }

  oauthMemberships(sessionId) {
    return this.all('SELECT org, shop_ref FROM oauth_memberships WHERE session_id = ? ORDER BY rowid', sessionId);
  }

  claimOAuthFlow(hash, credential, now, sessionExpires) {
    return this.transaction(() => {
      const flow = this.oauthFlow(hash, now);
      if (!flow || !['approved', 'ready'].includes(flow.status)) return false;
      if (flow.status === 'approved' && !flow.add_shop) {
        this.run('INSERT INTO oauth_sessions VALUES (?, ?, ?)', flow.session_id, credential, sessionExpires);
      }
      const session = this.get('SELECT credential FROM oauth_sessions WHERE id = ? AND expires > ?', flow.session_id, now);
      if (!session || (!flow.add_shop && session.credential !== credential)) return false;
      if (flow.status === 'approved') {
        this.run('INSERT INTO oauth_memberships VALUES (?, ?, ?) ON CONFLICT(session_id, org) DO UPDATE SET shop_ref = excluded.shop_ref',
          flow.session_id, flow.org, flow.shop_ref);
        this.run("UPDATE oauth_flows SET status = 'ready' WHERE state_hash = ?", hash);
      }
      return true;
    });
  }

  deleteOAuthSession(sessionId) {
    this.run('DELETE FROM oauth_sessions WHERE id = ?', sessionId);
  }

  byContext(org, chat) {
    return this.all('SELECT * FROM orders WHERE org = ? AND chat = ? ORDER BY updated DESC LIMIT 50', org, chat)
      .map(orderData);
  }

  order(id) { return orderData(this.get('SELECT * FROM orders WHERE id = ?', id)); }

  scopedOrder(id, org, chat) {
    const order = orderData(this.get('SELECT * FROM orders WHERE id = ? AND org = ? AND chat = ?', id, org, chat));
    if (!order) throw new AppError(404, 'order_missing', 'Заказ не найден в выбранном диалоге.');
    return order;
  }

  attempt(orderId, version) {
    return this.get('SELECT * FROM attempts WHERE order_id = ? AND version = ?', orderId, version);
  }

  journal(orderId, attemptId, tool, result, ms = null, reason = null) {
    this.run('INSERT INTO journal (order_id, attempt_id, at, tool, result, ms, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
      orderId, attemptId, Date.now(), tool, result, ms, reason);
  }

  events(orderId) {
    return this.all('SELECT attempt_id AS operationId, at, tool, result, ms, reason FROM journal WHERE order_id = ? ORDER BY id DESC LIMIT 16', orderId);
  }

  propose({ org, chat, current, snapshot, requestKey }) {
    return this.transaction(() => {
      const duplicate = this.get('SELECT order_id AS id FROM order_messages WHERE org = ? AND chat = ? AND request_key = ?', org, chat, requestKey);
      if (duplicate && (!current || duplicate.id !== current.id)) return this.order(duplicate.id);
      if (!current) {
        const id = randomUUID();
        this.run('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?)',
          id, org, chat, 1, JSON.stringify(snapshot), requestKey, Date.now());
        this.run('INSERT INTO order_messages VALUES (?, ?, ?, ?)', org, chat, requestKey, id);
        this.journal(id, null, 'catalog', 'proposal');
        return this.order(id);
      }
      const latest = this.scopedOrder(current.id, org, chat);
      const attempt = this.attempt(latest.id, latest.version);
      if (latest.version !== current.version || (attempt && !this.canRevise(attempt))) {
        throw new AppError(409, 'order_locked', 'Есть действующий платёж. Уточните заказ или начните отдельную сделку.');
      }
      this.run('UPDATE orders SET version = ?, snapshot = ?, request_key = ?, updated = ? WHERE id = ?',
        latest.version + 1, JSON.stringify(snapshot), requestKey, Date.now(), latest.id);
      this.run('INSERT OR IGNORE INTO order_messages VALUES (?, ?, ?, ?)', org, chat, requestKey, latest.id);
      this.journal(latest.id, null, 'catalog', 'revision');
      return this.order(latest.id);
    });
  }

  canRevise(attempt) {
    return attempt.state === 'rejected' || (attempt.state === 'linked' && attempt.provider_status === 'canceled');
  }

  issueApproval(order, actor, ttl = 5 * 60_000) {
    const expires = Date.now() + ttl;
    return String(expires) + '.' + this.signApproval(order, actor, expires);
  }

  signApproval(order, actor, expires) {
    const { catalogFingerprint, items, amountMinor, currency, conflicts } = order.snapshot;
    return this.mac('confirm-payment', order.org, order.chat, order.id, order.version,
      catalogFingerprint, items, amountMinor, currency, conflicts, actor, expires);
  }

  verifyApproval(order, actor, token) {
    const [rawExpires, signature] = token.split('.');
    const expires = Number(rawExpires);
    if (!Number.isSafeInteger(expires) || expires < Date.now() || !signature) return false;
    const expected = Buffer.from(this.signApproval(order, actor, expires));
    const actual = Buffer.from(signature);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  reserveCreation({ orderId, org, chat, version, actor, approval, catalog, accepted }) {
    return this.transaction(() => {
      const order = this.scopedOrder(orderId, org.id, chat);
      if (order.version !== version) throw new AppError(409, 'stale_order', 'Условия изменились. Откройте актуальную версию заказа.');
      const previous = this.attempt(order.id, order.version);
      if (previous) return { order, attempt: previous, fresh: false };
      if (!this.verifyApproval(order, actor, approval) || order.snapshot.catalogFingerprint !== catalog.fingerprint) {
        throw new AppError(409, 'stale_order', 'Цена, версия или срок согласования изменились. Разберите сообщение заново.');
      }
      if (order.snapshot.conflicts.length && !accepted) {
        throw new AppError(409, 'conflict_unresolved', 'Сначала согласуйте с покупателем актуальную сумму.');
      }
      const id = randomUUID();
      const { amountMinor, currency } = order.snapshot;
      this.run(
        'INSERT INTO attempts (id, order_id, version, store_ref, amount_minor, currency, description, actor, started, state) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, order.id, order.version,
        org.storeRef, amountMinor, currency, 'Otmetka ' + order.id + ' v' + order.version + ' ' + id,
        actor, Date.now(), 'sending'
      );
      this.journal(order.id, id, 'approval', 'confirmed');
      return { order, attempt: this.attempt(order.id, order.version), fresh: true };
    });
  }

  markCreation(attempt, { state, reason, payment, next, ms }) {
    this.transaction(() => {
      const result = this.run(
        'UPDATE attempts SET state = ?, reason = ?, provider_id = ?, provider_status = ?, url = ?, checked = ?, next_check = ? ' +
        'WHERE id = ? AND state = ?', state, reason, payment?.id || null, payment?.status || null, payment?.url || null,
        payment ? Date.now() : null, next, attempt.id, 'sending');
      if (result.changes) this.journal(attempt.order_id, attempt.id, 'create_payment', payment?.status || state, ms, reason);
    });
  }

  expireSends(cutoff) {
    this.transaction(() => {
      for (const attempt of this.all('SELECT * FROM attempts WHERE state = ? AND started < ?', 'sending', cutoff)) {
        this.run('UPDATE attempts SET state = ?, reason = ?, next_check = ? WHERE id = ?',
          'unknown', 'interrupted', Date.now(), attempt.id);
        this.journal(attempt.order_id, attempt.id, 'create_payment', 'unknown', null, 'interrupted');
      }
    });
  }

  due(limit) {
    return this.all('SELECT * FROM attempts WHERE next_check <= ? AND (lease_until IS NULL OR lease_until <= ?) ORDER BY next_check LIMIT ?',
      Date.now(), Date.now(), limit);
  }

  reserveRead(id, timeout, automated) {
    return this.transaction(() => {
      const leaseId = randomUUID();
      const now = Date.now();
      const result = this.run(
        'UPDATE attempts SET lease_id = ?, lease_until = ?, poll_count = poll_count + ? WHERE id = ? ' +
        'AND (lease_until IS NULL OR lease_until <= ?) AND (state = ? OR (state = ? AND provider_status IN (?, ?))) ' +
        'AND (? = 0 OR next_check <= ?)',
        leaseId, now + timeout, automated ? 1 : 0, id, now, 'unknown', 'linked', 'pending', 'waiting_for_capture',
        automated ? 1 : 0, now);
      return result.changes ? this.get('SELECT * FROM attempts WHERE id = ?', id) : null;
    });
  }

  claimRequest({ org, actor, operation, key, fingerprint }) {
    return this.transaction(() => {
      const now = Date.now();
      const scope = [org, actor, operation, key];
      const where = ' WHERE org = ? AND actor = ? AND operation = ? AND key = ?';
      this.run('DELETE FROM api_requests' + where + ' AND created < ? AND lease_until <= ?', ...scope, now - requestLifetime, now);
      const previous = this.get('SELECT * FROM api_requests' + where, ...scope);
      if (previous?.fingerprint !== undefined && previous.fingerprint !== fingerprint) {
        throw new AppError(409, 'idempotency_conflict', 'Этот ключ уже привязан к другому телу запроса.');
      }
      if (previous?.result) return { response: JSON.parse(previous.result) };
      if (previous?.lease_until > now) {
        throw new AppError(409, 'idempotency_pending', 'Запрос в работе. Повторите его с тем же ключом через несколько секунд.');
      }
      const lease = randomUUID();
      if (previous) {
        this.run('UPDATE api_requests SET lease = ?, lease_until = ?' + where, lease, now + 120_000, ...scope);
      } else {
        this.run('INSERT INTO api_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
          ...scope, fingerprint, lease, now + 120_000, now);
      }
      return { lease, scope };
    });
  }

  finishRequest(claim, response) {
    this.run('UPDATE api_requests SET result = ?, lease_until = 0 ' +
      'WHERE org = ? AND actor = ? AND operation = ? AND key = ? AND lease = ?',
      response ? JSON.stringify(response) : null, ...claim.scope, claim.lease);
  }

  usage(org, month) {
    const start = Date.parse(month + '-01T00:00:00+03:00');
    const [year, part] = month.split('-').map(Number);
    const end = Date.UTC(year, part, 1) - 3 * 3600_000;
    const totals = this.get('SELECT COUNT(*) AS count, COALESCE(SUM(unit_minor), 0) AS total FROM processed_orders ' +
      'WHERE org = ? AND processed >= ? AND processed < ?', org, start, end);
    return { org, month, timezone: 'Europe/Moscow', processingCount: totals.count,
      unitMinor: processingUnitMinor, estimatedMinor: totals.total, currency: 'RUB', verification: this.verification };
  }

  applyRead(attempt, { payment, next, reason, tool, ms, review }) {
    this.transaction(() => {
      const state = review ? 'review' : payment ? 'linked' : attempt.state;
      const verified = !!payment;
      const done = payment?.status === 'succeeded';
      const changed = this.run(
        'UPDATE attempts SET state = ?, reason = ?, provider_id = ?, provider_status = ?, url = ?, checked = ?, ' +
        'completion = COALESCE(completion, ?), next_check = ?, lease_id = NULL, lease_until = NULL WHERE id = ? AND lease_id = ?',
        state, reason ?? null, payment?.id ?? attempt.provider_id, payment?.status ?? attempt.provider_status,
        verified ? payment.url : attempt.url, verified ? Date.now() : attempt.checked,
        done ? randomUUID() : null, next, attempt.id, attempt.lease_id
      );
      if (!changed.changes) return;
      this.journal(attempt.order_id, attempt.id, tool, payment?.status || (review ? 'review' : 'unverified'), ms, reason);
      if (done) {
        const now = Date.now();
        this.run('UPDATE orders SET updated = ? WHERE id = ?', now, attempt.order_id);
        this.run('INSERT OR IGNORE INTO processed_orders SELECT org, id, ?, ?, ? FROM orders WHERE id = ?',
          now, this.verification, processingUnitMinor, attempt.order_id);
        this.journal(attempt.order_id, attempt.id, 'deal_completed', 'saved');
      }
    });
  }

  cleanup(retentionDays) {
    const now = Date.now();
    const cutoff = now - retentionDays * 86400_000;
    this.run('DELETE FROM api_requests WHERE created < ? AND lease_until <= ?', now - requestLifetime, now);
    this.run('DELETE FROM processed_orders WHERE processed < ?', now - usageLifetime);
    this.run('DELETE FROM oauth_flows WHERE expires <= ?', now);
    this.run('DELETE FROM oauth_sessions WHERE expires <= ?', now);
    this.run(
      'DELETE FROM orders WHERE updated < ? AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.order_id = orders.id ' +
      'AND (state IN (?, ?, ?) OR (state = ? AND provider_status IN (?, ?))))',
      cutoff, 'sending', 'unknown', 'review', 'linked', 'pending', 'waiting_for_capture');
  }
}
