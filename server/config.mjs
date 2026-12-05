import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const tokenPattern = /^[A-Za-z0-9._-]{16,200}$/;
export const yooKassaCallbackPath = '/auth/yookassa/callback';
export const telegramBridgePath = '/private/telegram/history';
const key = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const tokenName = z.string().regex(/^[A-Z][A-Z0-9_]{2,80}$/);
const membership = z.object({
  role: z.enum(['admin', 'manager']),
  chats: z.union([z.literal('*'), z.array(z.string().regex(/^[a-f0-9]{64}$/))])
});
const businesses = z.object({
  organizations: z.array(z.object({
    id: key,
    name: z.string().min(1).max(64),
    catalog: z.string().regex(/^[a-z0-9][a-z0-9-]*\.json$/),
    storeRef: z.string().min(1).max(80),
    environment: z.literal('test'),
    tokenEnv: tokenName
  })).min(1).max(20),
  integrations: z.array(z.object({
    id: key,
    name: z.string().min(1).max(64),
    org: key,
    tokenEnv: tokenName,
    permissions: z.array(z.enum(['read', 'analyze', 'confirm'])).min(1).max(3)
  })).max(80).optional(),
  staff: z.array(z.object({
    id: key,
    name: z.string().min(1).max(64),
    tokenEnv: tokenName,
    memberships: z.record(key, membership)
  })).min(1).max(100)
});

export const fixtureKeys = Object.freeze({
  lead: 'otmetka-fixture-lead-2026',
  kurs: 'otmetka-fixture-kurs-2026',
  ateliye: 'otmetka-fixture-ateliye-2026',
  crm: 'otmetka-fixture-crm-kurs-2026',
  reader: 'otmetka-fixture-reader-2026'
});

export const digest = (value) => createHash('sha256').update(value).digest('hex');

function bounded(env, name, fallback, min, max) {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(name + ' outside supported range');
  }
  return value;
}

function readUrl(value, name) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      (!local && url.protocol !== 'https:') || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error(name + ' must use HTTPS or a loopback HTTP address');
  }
  return url.href.replace(/\/+$/, '');
}

function assertDistinct(records, field) {
  const values = records.map((entry) => entry[field]);
  if (new Set(values).size !== values.length) throw new Error('Duplicate configuration field: ' + field);
}

const safariExtensionOrigin = /^safari-web-extension:\/\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function isSafariExtensionOrigin(value) {
  return safariExtensionOrigin.test(value);
}

export function browserOriginKey(value) {
  return isSafariExtensionOrigin(value) ? value.toLowerCase() : value;
}

function exactBrowserOrigin(value) {
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(value)) return true;
  if (isSafariExtensionOrigin(value)) return true;
  const parsed = URL.parse(value);
  return parsed?.protocol === 'https:' && parsed.origin === value;
}

function yooKassaOAuth(env, mode, publicOrigin) {
  const clientId = env.YOOKASSA_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.YOOKASSA_OAUTH_CLIENT_SECRET?.trim();
  if (mode !== 'live' || !publicOrigin || !clientId || !clientSecret) return null;
  const callback = publicOrigin.origin + yooKassaCallbackPath;
  if ((env.YOOKASSA_OAUTH_CALLBACK_URL && env.YOOKASSA_OAUTH_CALLBACK_URL.trim() !== callback) ||
      !/^[^\s:\x00-\x1f\x7f]+$/.test(clientId) || /[\x00-\x1f\x7f]/.test(clientSecret)) {
    throw new Error('Invalid YooKassa OAuth application configuration');
  }
  return { clientId, clientSecret, callback };
}

async function readTelegramSettings(env, orgs, credentials) {
  const org = env.WATSON_BRATAN_ORG?.trim();
  const actor = env.WATSON_BRATAN_ACTOR?.trim();
  if (!orgs.has(org) || !/^[A-Za-z0-9._:-]{1,120}$/.test(actor || '')) return null;

  const key = env.WATSON_BRATAN_BRIDGE_KEY?.trim();
  const bridgeHash = key?.length >= 32 && tokenPattern.test(key) &&
    ![env.OTMETKA_MODEL_BRIDGE_KEY, env.WATSON_STATE_BRIDGE_KEY, env.MODEL_API_KEY].includes(key) &&
    !credentials.has(digest(key)) ? digest(key) : undefined;
  if (env.WATSON_BRATAN_URL) {
    const url = URL.parse(env.WATSON_BRATAN_URL);
    if (!bridgeHash || url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !['/', telegramBridgePath].includes(url.pathname)) return null;
    return { org, actor, remote: { url: url.origin + telegramBridgePath, key } };
  }

  const command = env.WATSON_BRATAN_COMMAND?.trim();
  const directory = env.WATSON_BRATAN_DIRECTORY?.trim();
  if (!command || !directory || !isAbsolute(command) || !isAbsolute(directory)) return null;
  let localEnv;
  try {
    await access(command, constants.X_OK);
    await access(directory, constants.X_OK);
    const dotEnv = await readFile(join(directory, '.env'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    localEnv = parseEnv(dotEnv);
  } catch {
    return null;
  }
  const token = (env.BRATAN_TOKEN ?? localEnv.BRATAN_TOKEN)?.trim();
  const daemonUrl = URL.parse(env.BRATAN_DAEMON_URL ?? localEnv.BRATAN_DAEMON_URL ?? 'http://127.0.0.1:8787');
  if (!token || !daemonUrl || !['http:', 'https:'].includes(daemonUrl.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(daemonUrl.hostname) ||
      daemonUrl.username || daemonUrl.password || daemonUrl.search || daemonUrl.hash) return null;
  return { org, actor, local: { command, directory, daemonUrl: daemonUrl.href, token },
    bridgeHash: token === key ? undefined : bridgeHash };
}

async function fixtureConfig() {
  const example = JSON.parse(await readFile(join(root, 'config/businesses.example.json'), 'utf8'));
  return {
    organizations: example.organizations.map((org) => ({ ...org, storeRef: 'fixture-' + org.id })),
    integrations: [
      { id: 'crm-kurs', name: 'Учебная CRM', org: 'kurs', tokenEnv: 'FIXTURE_CRM', permissions: ['read', 'analyze', 'confirm'] },
      { id: 'reader-kurs', name: 'Учебная витрина', org: 'kurs', tokenEnv: 'FIXTURE_READER', permissions: ['read'] }
    ],
    staff: [
      { id: 'lead', name: 'Анна Орлова', tokenEnv: 'FIXTURE_ADMIN', memberships: {
        kurs: { role: 'admin', chats: '*' }, ateliye: { role: 'admin', chats: '*' }
      } },
      { id: 'manager-a', name: 'Менеджер курса', tokenEnv: 'FIXTURE_KURS', memberships: {
        kurs: { role: 'manager', chats: '*' }
      } },
      { id: 'manager-b', name: 'Менеджер студии', tokenEnv: 'FIXTURE_ATELIYE', memberships: {
        ateliye: { role: 'manager', chats: '*' }
      } }
    ]
  };
}

export async function readSettings(env = process.env, { modelKey, configuration } = {}) {
  const mode = env.APP_MODE || 'fixture';
  if (!['fixture', 'live'].includes(mode)) throw new Error('APP_MODE must be fixture or live');
  const provider = env.MODEL_PROVIDER || 'ollama';
  if (!['codex', 'ollama', 'openai-compatible', 'fixture'].includes(provider)) throw new Error('Unsupported MODEL_PROVIDER');
  if (provider === 'fixture' && mode === 'live') {
    throw new Error('Live mode requires a real language model');
  }
  const publicOrigin = env.APP_PUBLIC_ORIGIN ? new URL(env.APP_PUBLIC_ORIGIN) : null;
  if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.pathname !== '/' ||
      publicOrigin.username || publicOrigin.password || publicOrigin.search || publicOrigin.hash ||
      ['localhost', '127.0.0.1', '[::1]'].includes(publicOrigin.hostname))) {
    throw new Error('APP_PUBLIC_ORIGIN must be the external HTTPS origin without a path');
  }
  const codexUrl = env.MODEL_CODEX_URL && readUrl(env.MODEL_CODEX_URL, 'MODEL_CODEX_URL');
  if ((publicOrigin && provider === 'codex' && !codexUrl) || (codexUrl &&
      (new URL(codexUrl).protocol !== 'https:' || !tokenPattern.test(env.MODEL_API_KEY || '') || env.MODEL_API_KEY.length < 32))) {
    throw new Error('Hosted Codex requires an authenticated HTTPS endpoint');
  }
  const port = bounded(env, 'APP_PORT', 49173, 1, 65535);
  const publicPort = publicOrigin ? bounded(env, 'APP_PUBLIC_PORT', 49175, 1, 65535) : null;
  if (publicPort === port) throw new Error('Use distinct local and public ingress ports');
  const publicOrigins = new Set((env.APP_ALLOWED_ORIGINS || '').split(',')
    .map((item) => browserOriginKey(item.trim())).filter(Boolean));
  if ([...publicOrigins].some((origin) => !exactBrowserOrigin(origin))) {
    throw new Error('APP_ALLOWED_ORIGINS must contain exact HTTPS, Chrome, or Safari extension origins');
  }
  const configDir = resolve(root, env.CONFIG_DIR || 'config');
  const bundledFixture = mode === 'fixture' && !publicOrigin && !env.APP_BUSINESSES_FILE && !configuration;
  const rawConfig = configuration ?? (bundledFixture ? await fixtureConfig()
    : JSON.parse(await readFile(resolve(configDir, env.APP_BUSINESSES_FILE || 'local.json'), 'utf8')));
  const config = businesses.parse(rawConfig);
  if (!bundledFixture && mode === 'fixture') {
    for (const org of config.organizations) org.storeRef = 'fixture-' + org.id;
  }
  assertDistinct(config.organizations, 'id');
  assertDistinct(config.organizations, 'storeRef');
  assertDistinct(config.organizations, 'tokenEnv');
  assertDistinct(config.staff, 'id');
  assertDistinct(config.integrations || [], 'id');
  const orgs = new Map(config.organizations.map((org) => {
    const token = mode === 'fixture' ? 'fixture-store-' + org.id : env[org.tokenEnv];
    if (mode === 'live' && (!/^\d{3,15}$/.test(org.storeRef) || !token?.trim() || token !== token.trim())) {
      throw new Error('Set the test store ID and ' + org.tokenEnv + ' for ' + org.id);
    }
    return [org.id, { ...org, token, catalogPath: join(configDir, org.catalog) }];
  }));
  assertDistinct([...orgs.values()], 'token');
  const fixtureSecrets = {
    FIXTURE_ADMIN: fixtureKeys.lead, FIXTURE_KURS: fixtureKeys.kurs, FIXTURE_ATELIYE: fixtureKeys.ateliye,
    FIXTURE_CRM: fixtureKeys.crm, FIXTURE_READER: fixtureKeys.reader
  };
  const credentials = new Map();
  function addCredential(tokenEnv, actor) {
    const token = bundledFixture ? fixtureSecrets[tokenEnv] : env[tokenEnv];
    if (!token || !tokenPattern.test(token) || (!bundledFixture && token.length < 32)) {
      throw new Error('Set a high-entropy access key in ' + tokenEnv);
    }
    const hash = digest(token);
    if (credentials.has(hash)) throw new Error('Access keys must be distinct');
    for (const id of Object.keys(actor.memberships)) {
      if (!orgs.has(id)) throw new Error('Unknown organization: ' + id);
    }
    credentials.set(hash, actor);
  }
  for (const { id, name, memberships, tokenEnv } of config.staff) {
    addCredential(tokenEnv, { id, name, memberships });
  }
  for (const integration of config.integrations || []) {
    const { id, name, tokenEnv, permissions, org } = integration;
    if (!permissions.includes('read')) throw new Error('Integration keys must include the read scope');
    addCredential(tokenEnv, { id: 'integration:' + id, name, permissions,
      memberships: { [org]: { role: 'integration', chats: '*' } } });
  }
  const modelUrl = readUrl(env.MODEL_URL || 'http://127.0.0.1:11439', 'MODEL_URL');
  if (provider === 'openai-compatible' && new URL(modelUrl).protocol === 'https:' && !env.MODEL_API_KEY && !modelKey) {
    throw new Error('MODEL_API_KEY is required for a remote model');
  }
  const bridgeKey = env.OTMETKA_MODEL_BRIDGE_KEY;
  if (bridgeKey && (!publicOrigin || mode !== 'fixture' || provider !== 'ollama' ||
      new URL(modelUrl).hostname !== '127.0.0.1' || !tokenPattern.test(bridgeKey) || bridgeKey.length < 32)) {
    throw new Error('The model bridge requires a separate public test instance and a local Ollama service');
  }
  const codexBridge = env.OTMETKA_CODEX_BRIDGE === '1';
  if (codexBridge && !bridgeKey) throw new Error('The Codex bridge requires a server credential');
  const stateBridgeKey = env.WATSON_STATE_BRIDGE_KEY;
  const stateDirectory = env.WATSON_STATE_DIRECTORY;
  if ((stateDirectory && (!publicOrigin || !stateBridgeKey || !tokenPattern.test(stateBridgeKey) || stateBridgeKey.length < 32))) {
    throw new Error('The state relay requires HTTPS ingress and a dedicated server credential');
  }
  const demoMessage = env.APP_TEST_EXAMPLE?.trim();
  if (demoMessage && demoMessage.length > 800) throw new Error('APP_TEST_EXAMPLE must be a short test message');
  return {
    mode,
    orgs,
    credentials,
    oauth: yooKassaOAuth(env, mode, publicOrigin),
    telegramHistory: await readTelegramSettings(env, orgs, credentials),
    dataDir: resolve(root, env.DATA_DIR || (mode === 'live' ? '.local/yookassa' : '.local/fixture')),
    port, publicPort, publicOrigins, publicOrigin: publicOrigin?.origin, modelBridgeHash: bridgeKey && digest(bridgeKey), codexBridge, demoMessage,
    stateRelay: stateDirectory && { hash:digest(stateBridgeKey), directory:resolve(root, stateDirectory) },
    model: {
      provider, url: modelUrl, name: provider === 'codex' ? (env.MODEL_CODEX_MODEL || 'Codex default') : (env.MODEL_NAME || 'qwen3:4b'),
      key: env.MODEL_API_KEY || modelKey || '', codexUrl, codexBin: env.MODEL_CODEX_BIN || 'codex', codexModel: env.MODEL_CODEX_MODEL,
      timeout: bounded(env, 'MODEL_TIMEOUT_MS', codexUrl ? 52_000 : provider === 'codex' ? 80_000 : 45_000, 1000, 90000)
    },
    mcpTimeout: bounded(env, 'MCP_TIMEOUT_MS', 12000, 250, 30000),
    pollInterval: bounded(env, 'POLL_INTERVAL_MS', 5000, 1000, 120000),
    pollMax: bounded(env, 'POLL_MAX_CHECKS', 120, 1, 500),
    retention: bounded(env, 'RETENTION_DAYS', 30, 1, 180)
  };
}
