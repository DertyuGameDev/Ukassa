import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { digest } from './config.mjs';
import { AppError } from './errors.mjs';

const authorizeEndpoint = 'https://yookassa.ru/oauth/v2/authorize';
const tokenEndpoint = 'https://yookassa.ru/oauth/v2/token';
const shopEndpoint = 'https://api.yookassa.ru/v3/me';
const flowLifetime = 10 * 60_000;
const sessionLifetime = 30 * 24 * 60 * 60_000;
const providerTimeout = 8_000;
const unavailable = { status: 'unavailable' };
const tokenPattern = /^yk1\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;
export const oauthStatePattern = /^[A-Za-z0-9_-]{43}$/;
export const oauthVerifierPattern = /^[A-Za-z0-9_-]{43,128}$/;

function sign(config, purpose, value) {
  return createHmac('sha256', config.clientSecret).update(purpose + '\0').update(value).digest();
}

function newState(config) {
  const nonce = randomBytes(16);
  return Buffer.concat([nonce, sign(config, 'watson-oauth-state-v1', nonce).subarray(0, 16)]).toString('base64url');
}

export function validOAuthState(config, state) {
  if (!config || !oauthStatePattern.test(state)) return false;
  const bytes = Buffer.from(state, 'base64url');
  const signature = sign(config, 'watson-oauth-state-v1', bytes.subarray(0, 16)).subarray(0, 16);
  return timingSafeEqual(bytes.subarray(16), signature);
}

function signSession(config, nonce) {
  return sign(config, 'watson-oauth-session-v1', nonce).toString('base64url');
}

export function validOAuthBearer(config, token) {
  if (!config) return false;
  const parts = tokenPattern.exec(token);
  return !!parts && timingSafeEqual(Buffer.from(parts[2]), Buffer.from(signSession(config, parts[1])));
}

async function verifiedShop(config, code) {
  const basic = Buffer.from(config.clientId + ':' + config.clientSecret).toString('base64');
  const tokenReply = await fetch(tokenEndpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(providerTimeout),
    headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code })
  });
  if (!tokenReply.ok) {
    await tokenReply.body?.cancel();
    return null;
  }
  const accessToken = (await tokenReply.json())?.access_token;
  if (typeof accessToken !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(accessToken)) return null;
  const shopReply = await fetch(shopEndpoint, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(providerTimeout),
    headers: { Authorization: 'Bearer ' + accessToken }
  });
  if (!shopReply.ok) {
    await shopReply.body?.cancel();
    return null;
  }
  const shop = await shopReply.json();
  return shop?.test === true && shop.status === 'enabled' ? shop.account_id : null;
}

export class YooKassaOAuth {
  constructor(store, settings) {
    this.store = store;
    this.config = settings.mode === 'live' && settings.oauth;
    this.orgs = settings.orgs;
  }

  get enabled() { return Boolean(this.config); }

  actor(token) {
    if (!validOAuthBearer(this.config, token)) return null;
    const session = this.store.oauthSession(digest(token), Date.now());
    if (!session) return null;
    const memberships = Object.fromEntries(this.store.oauthMemberships(session.id)
      .filter(({ org, shop_ref }) => this.orgs.get(org)?.storeRef === shop_ref)
      .map(({ org }) => [org, { role: 'admin', chats: '*' }]));
    if (!Object.keys(memberships).length) return null;
    return { id: 'yookassa:' + session.id, name: 'Аккаунт ЮKassa', memberships, oauthSession: session.id };
  }

  requireActor(token) {
    const actor = this.actor(token);
    if (!actor) throw new AppError(401, 'access_key', 'Требуется действующий вход через ЮKassa.');
    return actor;
  }

  start(challenge, token) {
    if (!this.enabled) throw new AppError(503, 'oauth_unavailable', 'Вход через ЮKassa пока недоступен.');
    const actor = token === undefined ? null : this.requireActor(token);
    const state = newState(this.config);
    this.store.startOAuthFlow(digest(state), challenge, actor?.oauthSession || randomUUID(), !!actor, Date.now() + flowLifetime);
    const authorize = new URL(authorizeEndpoint);
    authorize.search = new URLSearchParams({ client_id: this.config.clientId, response_type: 'code', state });
    return { state, authorizeUrl: authorize.href };
  }

  async callback(query) {
    const state = query.get('state');
    const code = query.get('code');
    const error = query.get('error');
    if (query.getAll('state').length !== 1 || !validOAuthState(this.config, state) ||
        query.getAll('code').length > 1 || query.getAll('error').length > 1 ||
        (error ? code !== null : !/^[\x21-\x7e]{7,256}$/.test(code || ''))) return;
    const hash = digest(state);
    if (!this.store.beginOAuthExchange(hash, Date.now())) return;
    if (error) {
      this.store.finishOAuthExchange(hash, error === 'access_denied' ? 'declined' : 'unavailable');
      return;
    }

    let shopId;
    try { shopId = await verifiedShop(this.config, code); }
    catch { /* The extension receives an unavailable result without upstream details. */ }
    const org = [...this.orgs.values()].find((item) => item.environment === 'test' && item.storeRef === shopId);
    this.store.finishOAuthExchange(hash, org ? 'approved' : 'unavailable', org);
  }

  claim(state, verifier) {
    if (!validOAuthState(this.config, state)) return unavailable;
    const now = Date.now();
    const hash = digest(state);
    const flow = this.store.oauthFlow(hash, now);
    if (!flow || !timingSafeEqual(Buffer.from(flow.challenge), Buffer.from(digest(verifier)))) return unavailable;
    if (['pending', 'exchanging'].includes(flow.status)) return { status: 'pending' };
    if (flow.status === 'declined') return { status: 'declined' };
    const org = this.orgs.get(flow.org);
    if (org?.environment !== 'test' || org.storeRef !== flow.shop_ref) return unavailable;

    // The extension's verifier lets a retried first claim reproduce its bearer without storing it.
    const nonce = !flow.add_shop && this.store.mac('yookassa-session', flow.session_id, verifier);
    const token = nonce ? 'yk1.' + nonce + '.' + signSession(this.config, nonce) : null;
    if (!this.store.claimOAuthFlow(hash, token && digest(token), now, now + sessionLifetime)) return unavailable;
    return { status: 'ready', ...(token && { token }), org: org.id };
  }

  logout(token) {
    const actor = this.requireActor(token);
    this.store.deleteOAuthSession(actor.oauthSession);
    return { ok: true };
  }
}
