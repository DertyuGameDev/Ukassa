importScripts('runtime-config.js');

const demoKey = OT_CONFIG.telegramDemo ? 'otmetka-fixture-lead-2026' : null;
const apiRoutes = new Set(['/api/session', '/api/context', '/api/analyze', '/api/confirm', '/api/check', '/api/setup',
  '/api/attachment', '/api/recommendations', '/api/knowledge', '/api/knowledge/register', '/api/knowledge/file',
  '/api/knowledge/settings', '/api/knowledge/index', '/api/knowledge/guide', '/api/knowledge/manage', '/api/knowledge/download']);
const themeNames = new Set(['bg', 'surface', 'selected', 'text', 'muted', 'border', 'accent', 'link',
  'ink', 'shade', 'press', 'good', 'danger', 'font', 'radius', 'scheme']);
let celebrationQueue = Promise.resolve();
let accountQueue = Promise.resolve();
const trustedStorage = Promise.all([chrome.storage.local, chrome.storage.session].map((area) =>
  area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })));
const offline = () => ({ code: 'offline', message: OT_CONFIG.remote
  ? 'Нет связи с HTTPS-стендом. Проверьте его доступность и повторите.'
  : 'Нет связи с приложением. Проверьте локальный сервер и повторите.' });

function pageAllowed(sender) {
  try {
    const url = new URL(sender.url);
    return sender.frameId === 0 && ((url.origin === 'https://web.telegram.org' && url.pathname.startsWith('/a/')) ||
      (OT_CONFIG.fixture && url.origin === OT_CONFIG.origin && url.pathname === '/demo/'));
  } catch {
    return false;
  }
}

function optionsAllowed(sender) {
  return sender.url?.split(/[?#]/)[0] === chrome.runtime.getURL('options.html');
}

async function credentials() {
  await trustedStorage;
  const [{ oauthToken }, { staffKey, demoSignedOut }] = await Promise.all([
    chrome.storage.local.get('oauthToken'), chrome.storage.session.get(['staffKey', 'demoSignedOut'])
  ]);
  return { oauthToken, key: oauthToken || staffKey || (!demoSignedOut && demoKey) };
}

async function sha256(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function api(path, body, suppliedKey) {
  if (!apiRoutes.has(path)) return { code: 'route', message: 'Операция недоступна.' };
  const key = suppliedKey || (await credentials()).key;
  if (!key) return { code: 'access_key', message: 'Войдите через настройки расширения.' };
  try {
    const get = path === '/api/session';
    const replayable = path === '/api/analyze' || path === '/api/confirm';
    const autoKey = replayable && body?.auto && await sha256(body.chat + ':' + body.targetId);
    const response = await fetch(OT_CONFIG.origin + '/api/v1/' + path.slice(5), {
      method: get ? 'GET' : 'POST',
      cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { authorization: 'Bearer ' + key, ...(!get && { 'content-type': 'application/json' }),
        ...(replayable && { 'Idempotency-Key': autoKey || crypto.randomUUID() }) },
      signal: AbortSignal.timeout(['/api/analyze', '/api/attachment', '/api/recommendations', '/api/knowledge/guide',
        '/api/knowledge/index', '/api/knowledge/file'].includes(path) ? 100_000 : 35_000),
      ...(!get && { body: JSON.stringify(body) })
    });
    const data = await response.json();
    return response.ok ? { data } : { code: data.code || 'error', message: data.message || 'Операция не завершилась.' };
  } catch { return offline(); }
}

async function sessionChanged() {
  const tabs = await chrome.tabs.query({});
  const event = { kind: 'sessionChanged' };
  await Promise.all([chrome.runtime.sendMessage(event).catch(() => {}),
    ...tabs.filter((tab) => tab.id !== undefined).map((tab) => chrome.tabs.sendMessage(tab.id, event).catch(() => {}))]);
}

async function session(suppliedKey) {
  const result = await api('/api/session', null, suppliedKey);
  if (!result.data) return result;
  const { selectedShop } = await chrome.storage.local.get('selectedShop');
  const { id, organizations } = result.data;
  const saved = selectedShop?.actor === id && organizations.find((org) => org.id === selectedShop.org);
  return { data: { ...result.data, selectedOrg: saved?.id || organizations[0]?.id || '' } };
}

async function selectOrg(org) {
  const result = await session();
  if (!result.data) return result;
  if (!result.data.organizations.some(({ id }) => id === org)) {
    return { code: 'org_scope', message: 'Этот магазин недоступен для текущего аккаунта.' };
  }
  await chrome.storage.local.set({ selectedShop: { actor: result.data.id, org } });
  if (result.data.selectedOrg !== org) void sessionChanged();
  return { data: { ...result.data, selectedOrg: org } };
}

async function oauthRequest(path, body, token) {
  try {
    const response = await fetch(OT_CONFIG.origin + '/api/v1/oauth/' + path, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { ...(token && { authorization: 'Bearer ' + token }),
        ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000)
    });
    const data = await response.json();
    return response.ok ? { data } : { status: response.status, code: data.code || 'oauth',
      message: data.message || 'Не удалось подключиться к ЮKassa.' };
  } catch { return offline(); }
}

async function pendingOAuth() {
  await trustedStorage;
  const { oauthPending } = await chrome.storage.session.get('oauthPending');
  return oauthPending;
}

async function oauthStart() {
  const pending = await pendingOAuth();
  if (pending?.expires > Date.now()) return { data: { pending: true } };
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const challenge = await sha256(verifier);
  const { oauthToken } = await credentials();
  let result = await oauthRequest('start', { challenge }, oauthToken);
  if (oauthToken && result.status === 401) {
    await chrome.storage.local.remove('oauthToken');
    void sessionChanged();
    result = await oauthRequest('start', { challenge });
  }
  if (!result.data) return result;
  const { state, authorizeUrl } = result.data;
  const url = new URL(authorizeUrl);
  if (typeof state !== 'string' || url.origin !== 'https://yookassa.ru' || url.pathname !== '/oauth/v2/authorize' ||
      url.username || url.password || url.searchParams.get('state') !== state) {
    return { code: 'oauth_url', message: 'Сервер вернул неизвестный адрес входа в ЮKassa.' };
  }
  await chrome.storage.session.set({ oauthPending: { state, verifier, authorizeUrl:url.href, expires: Date.now() + 10 * 60_000 } });
  try { await chrome.tabs.create({ url: url.href }); }
  catch (error) {
    await chrome.storage.session.remove('oauthPending');
    throw error;
  }
  return { data: { pending: true } };
}

async function oauthClaim() {
  const pending = await pendingOAuth();
  if (!pending) return { data: { status: 'idle' } };
  if (pending.expires <= Date.now()) {
    await chrome.storage.session.remove('oauthPending');
    return { data: { status: 'unavailable' } };
  }
  const result = await oauthRequest('claim', { state: pending.state, verifier: pending.verifier });
  if (!result.data) return result;
  const { status, token, org } = result.data;
  if (status === 'pending') return { data: { status } };
  if (status === 'ready') {
    if (typeof token === 'string') {
      await chrome.storage.local.set({ oauthToken: token });
      await chrome.storage.session.remove('staffKey');
    }
    const selected = await selectOrg(org);
    void sessionChanged();
    await chrome.storage.session.remove('oauthPending');
    return { data: { status, session: selected.data } };
  }
  await chrome.storage.session.remove('oauthPending');
  return { data: { status } };
}

function updateAccount(task) {
  const next = accountQueue.then(task);
  accountQueue = next.catch(() => {});
  return next;
}

async function handle(message, sender) {
  if (sender.id !== chrome.runtime.id || (!pageAllowed(sender) && !optionsAllowed(sender))) return { code: 'sender' };
  const options = optionsAllowed(sender);
  if (message.kind === 'api') {
    if (message.path === '/api/session') return session();
    if (options && !['/api/session', '/api/setup'].includes(message.path) &&
      !(typeof message.path === 'string' && message.path.startsWith('/api/knowledge'))) return { code: 'route' };
    if (!options && typeof message.path === 'string' && message.path.startsWith('/api/knowledge')) return { code: 'route' };
    const result = await api(message.path, message.body);
    if (options && result.data && (['/api/knowledge/settings', '/api/knowledge/register', '/api/knowledge/manage',
      '/api/knowledge/index'].includes(message.path) || (message.path === '/api/knowledge/file' && result.data.complete))) {
      void sessionChanged();
    }
    return result;
  }
  if (message.kind === 'selectOrg') return updateAccount(() => selectOrg(message.org));
  if (options && message.kind === 'oauthConfig') {
    const [result, pending] = await Promise.all([oauthRequest('config'), pendingOAuth()]);
    return { data: { enabled: !!result.data?.enabled, pending: pending?.expires > Date.now() } };
  }
  if (options && message.kind === 'oauthStart') return updateAccount(oauthStart);
  if (options && message.kind === 'oauthClaim') return updateAccount(oauthClaim);
  if (options && message.kind === 'oauthLink') {
    const pending = await pendingOAuth();
    return pending?.authorizeUrl && pending.expires > Date.now() ? { data:pending.authorizeUrl }
      : { code:'oauth_expired', message:'Начните вход заново.' };
  }
  if (options && message.kind === 'oauthCancel') return updateAccount(async () => {
    await chrome.storage.session.remove('oauthPending');
    return { data: true };
  });
  if (options && (message.kind === 'login' || (demoKey && message.kind === 'demoLogin'))) {
    const key = message.kind === 'demoLogin' ? demoKey : (typeof message.key === 'string' ? message.key.trim() : '');
    if (!/^[A-Za-z0-9._-]{16,200}$/.test(key)) return { code: 'access_key', message: 'Введите действующий ключ сотрудника.' };
    return updateAccount(async () => {
      await trustedStorage;
      const result = await session(key);
      if (result.data) {
        await chrome.storage.session.set({ staffKey: key, demoSignedOut: false });
        await chrome.storage.local.remove('oauthToken');
        await chrome.storage.session.remove('oauthPending');
        void sessionChanged();
      }
      return result;
    });
  }
  if (options && message.kind === 'logout') return updateAccount(async () => {
    const { oauthToken } = await credentials();
    if (demoKey) await chrome.storage.session.set({ demoSignedOut: true });
    await chrome.storage.session.remove(['staffKey', 'oauthPending']);
    await chrome.storage.local.remove('oauthToken');
    void sessionChanged();
    const revoked = oauthToken && await oauthRequest('logout', {}, oauthToken);
    return { data: { revoked: !oauthToken || !!revoked.data?.ok || revoked.status === 401 } };
  });
  if (message.kind === 'theme') {
    if (options) return { data: (await chrome.storage.session.get('panelTheme')).panelTheme };
    const incoming = Object.entries(message.theme ?? {}).filter(([key, value]) => themeNames.has(key) &&
      typeof value === 'string' && value.length < 180 && !/[{};]/.test(value));
    await chrome.storage.session.set({ panelTheme: Object.fromEntries(incoming) });
    return { data: true };
  }
  if (!options && message.kind === 'openOptions') {
    await chrome.runtime.openOptionsPage();
    return { data: true };
  }
  if (!options && ['active', 'celebrate'].includes(message.kind)) {
    const tab = await chrome.tabs.get(sender.tab.id);
    if (!tab.active) return { data: false };
    if (typeof tab.url === 'string' && message.href !== tab.url) return { data: false };
    if (message.kind === 'active') return { data: true };
    if (!/^[a-f0-9-]{36}$/.test(message.id)) return { data: false };
    const claim = celebrationQueue.then(async () => {
      await trustedStorage;
      const completed = (await chrome.storage.local.get('celebrated')).celebrated || {};
      if (completed[message.id]) return { data: false };
      const cutoff = Date.now() - 180 * 86400_000;
      for (const [id, at] of Object.entries(completed)) if (at < cutoff) delete completed[id];
      completed[message.id] = Date.now();
      await chrome.storage.local.set({ celebrated: completed });
      return { data: true };
    });
    celebrationQueue = claim.catch(() => {});
    return claim;
  }
  return { code: 'route' };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  void handle(message ?? {}, sender).then(reply, () => reply({ code: 'extension', message: 'Откройте расширение заново.' }));
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { kind: 'toggle' }).catch(() => {});
});
