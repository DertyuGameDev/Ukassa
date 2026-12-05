importScripts('runtime-config.js');

const demoKey = OT_CONFIG.telegramDemo ? 'otmetka-fixture-lead-2026' : null;
const apiRoutes = new Set(['/api/session', '/api/context', '/api/analyze', '/api/confirm', '/api/check', '/api/setup',
  '/api/attachment', '/api/recommendations', '/api/knowledge', '/api/knowledge/register', '/api/knowledge/file',
  '/api/knowledge/settings', '/api/knowledge/index', '/api/knowledge/guide']);
const themeNames = new Set(['bg', 'surface', 'selected', 'text', 'muted', 'border', 'accent', 'link',
  'ink', 'shade', 'press', 'good', 'danger', 'font', 'radius', 'scheme']);
let celebrationQueue = Promise.resolve();
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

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

async function api(path, body, suppliedKey) {
  if (!apiRoutes.has(path)) return { code: 'route', message: 'Операция недоступна.' };
  const { staffKey, demoSignedOut } = await chrome.storage.session.get(['staffKey', 'demoSignedOut']);
  const key = suppliedKey || staffKey || (!demoSignedOut && demoKey);
  if (!key) return { code: 'access_key', message: 'Войдите под ключом сотрудника через настройки.' };
  try {
    const get = path === '/api/session';
    const replayable = path === '/api/analyze' || path === '/api/confirm';
    const autoKey = replayable && body?.auto && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(body.chat + ':' + body.targetId))), (byte) => byte.toString(16).padStart(2, '0')).join('');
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
  } catch {
    return { code: 'offline', message: OT_CONFIG.remote
      ? 'Нет связи с HTTPS-стендом. Проверьте его доступность и повторите.'
      : 'Нет связи с приложением. Проверьте локальный сервер и повторите.' };
  }
}

async function sessionChanged() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter((tab) => tab.id !== undefined).map((tab) =>
    chrome.tabs.sendMessage(tab.id, { kind: 'sessionChanged' }).catch(() => {})));
}

async function handle(message, sender) {
  if (sender.id !== chrome.runtime.id || (!pageAllowed(sender) && !optionsAllowed(sender))) return { code: 'sender' };
  const options = optionsAllowed(sender);
  if (message.kind === 'api') {
    if (options && !['/api/session', '/api/setup'].includes(message.path) &&
      !(typeof message.path === 'string' && message.path.startsWith('/api/knowledge'))) return { code: 'route' };
    if (!options && typeof message.path === 'string' && message.path.startsWith('/api/knowledge')) return { code: 'route' };
    const result = await api(message.path, message.body);
    if (options && result.data && ['/api/knowledge/settings', '/api/knowledge/register'].includes(message.path)) void sessionChanged();
    return result;
  }
  if (options && (message.kind === 'login' || (demoKey && message.kind === 'demoLogin'))) {
    const key = message.kind === 'demoLogin' ? demoKey : (typeof message.key === 'string' ? message.key.trim() : '');
    if (!/^[A-Za-z0-9._-]{16,200}$/.test(key)) return { code: 'access_key', message: 'Введите действующий ключ сотрудника.' };
    const result = await api('/api/session', null, key);
    if (result.data) {
      await chrome.storage.session.set({ staffKey: key, demoSignedOut: false });
      void sessionChanged();
    }
    return result;
  }
  if (options && message.kind === 'logout') {
    if (demoKey) await chrome.storage.session.set({ demoSignedOut: true });
    await chrome.storage.session.remove('staffKey');
    void sessionChanged();
    return { data: true };
  }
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
