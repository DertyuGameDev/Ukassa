const el = (id) => document.getElementById(id);
const embedded = window !== window.top;
const embedToken = embedded && new URLSearchParams(location.hash.slice(1)).get('telegram');
const denied = { code: 'extension', message: 'Откройте настройки заново.' };
const send = (message) => chrome.runtime.sendMessage(embedded ? { ...message, embedToken } : message)
  .catch(() => denied);
const initialTheme = !embedded || /^[\da-f-]{36}$/u.test(embedToken || '') ? send({ kind: 'theme' }) : Promise.resolve(denied);
const authorized = embedded ? initialTheme.then((result) => Object.hasOwn(result ?? {}, 'data')) : Promise.resolve(true);
const call = async (message) => await authorized ? send(message) : denied;
const chunkBytes = 640_000;
const maxFileBytes = 48_000_000;
const demoFileBytes = 128 * 1024;
const uploadHint = 'До 48 МБ на файл. Читаемые документы попадут в поиск по базе.';
const demoUploadHint = 'До 128 КБ на тестовый файл. В демо можно сохранить шесть версий.';
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let account;
let accountRevision = 0;
let profile;
let knowledgeRevision = 0;
let knowledgeBusy = false;
let demoEnabled = false;
let oauthEnabled = false;
let oauthPending = false;
let oauthRevision = 0;
el('server').textContent = (OT_CONFIG.remote ? 'HTTPS-стенд · ' : 'Локальное приложение · ') + new URL(OT_CONFIG.origin).host;
el('access-file-label').hidden = !OT_CONFIG.remote;
const scope = document.body;
scope.dataset.scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
scope.dataset.embedded = String(embedded);

function applyTheme(theme) {
  if (!theme) return;
  scope.dataset.scheme = theme.scheme || 'light';
  for (const [name, value] of Object.entries(theme)) if (name !== 'scheme') scope.style.setProperty('--' + name, value);
}

function selectedShop() {
  return account?.organizations.find(({ id }) => id === account.selectedOrg);
}

function demoAccount() {
  return account?.profile?.provider === 'demo';
}

function showDemo() {
  el('demo-entry').hidden = !demoEnabled || account !== null;
}

function showOAuth() {
  const connected = account?.profile?.provider === 'yookassa';
  el('oauth').hidden = !oauthEnabled || demoAccount() || (!!account && !connected && !oauthPending);
  el('oauth-start').hidden = oauthPending;
  el('oauth-start').textContent = connected ? 'Подключить магазин ЮKassa' : 'Войти через ЮKassa';
  el('oauth-cancel').hidden = !oauthPending;
  el('oauth-copy').hidden = !oauthPending;
  el('oauth-cancel').textContent = connected ? 'Отменить подключение' : 'Отменить вход';
}

function showAccount(data) {
  const previous = selectedShop();
  const previousActor = account?.id;
  account = data;
  const shop = selectedShop();
  const demo = demoAccount();
  el('login').hidden = !!data;
  el('account').hidden = !data;
  el('identity').textContent = data ? data.name + (demo ? '' : data.mode === 'fixture' ? ' · Тестовый стенд' : ' · ЮKassa') : '';
  el('shop-choice').hidden = !data?.organizations.length;
  const choices = data?.organizations.map(({ name, id, shopId }) => new Option(
    shopId && !demo ? name + ' · Shop ID ' + shopId : name, id)) || [];
  el('org').replaceChildren(...choices);
  el('org').value = shop?.id || '';
  el('setup').hidden = demo || shop?.role !== 'admin';
  el('knowledge-settings').hidden = shop?.role !== 'admin' || (data?.mode !== 'live' && !demo);
  el('knowledge-index').hidden = demo;
  el('automation').hidden = demo;
  el('register-button').textContent = demo ? 'Создать демо-базу' : 'Создать базу магазина';
  showDemo();
  showOAuth();
  if (shop?.id !== previous?.id || shop?.role !== previous?.role || data?.id !== previousActor) {
    el('result').hidden = true;
    el('replace-source').replaceChildren();
    el('facts-files').value = '';
    el('upload-hint').textContent = demo ? demoUploadHint : uploadHint;
    void loadKnowledge();
  }
}

function commitAccount(data) {
  accountRevision++;
  showAccount(data);
}

async function refreshAccount() {
  const revision = ++accountRevision;
  const result = await call({ kind: 'api', path: '/api/session' });
  if (revision !== accountRevision) return;
  if (result.data || result.code === 'access_key') showAccount(result.data || null);
  else if (!account && result.message) {
    showAccount(null);
    el('message').textContent = result.message;
  }
}

async function login(key, control) {
  control.disabled = true;
  try {
    const result = await call({ kind: 'login', key });
    if (result.data) {
      stopOAuth();
      commitAccount(result.data);
    }
    el('key').setAttribute('aria-invalid', String(!result.data));
    el('message').textContent = result.data ? 'Вход выполнен. Вернитесь в чат.' : result.message;
    (result.data ? el('logout') : el('key')).focus();
  } finally { control.disabled = false; }
}

el('login').addEventListener('submit', (event) => {
  event.preventDefault();
  const key = el('key').value;
  el('key').value = '';
  void login(key, event.submitter);
});

el('access-file').addEventListener('change', async (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    if (file.size > 2048) throw new Error('size');
    const data = JSON.parse(await file.text());
    if (data.origin !== OT_CONFIG.origin || typeof data.key !== 'string') throw new Error('scope');
    input.removeAttribute('aria-invalid');
    await login(data.key, input);
  } catch {
    input.setAttribute('aria-invalid', 'true');
    el('message').textContent = 'Выберите файл доступа именно для этого HTTPS-стенда.';
  }
});
el('demo-login').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  el('message').textContent = 'Открываем учебный магазин…';
  try {
    const result = await call({ kind: 'demoLogin' });
    if (result.data) {
      stopOAuth();
      commitAccount(result.data);
      el('logout').focus();
    }
    el('message').textContent = result.data ? 'Демо открыто. Вернитесь в чат.' : result.message;
  } finally { button.disabled = false; }
});
el('logout').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  stopOAuth();
  try {
    const result = await call({ kind: 'logout' });
    if (result.data) {
      commitAccount(null);
      el(demoEnabled ? 'demo-login' : oauthEnabled ? 'oauth-start' : 'key').focus();
    }
    el('message').textContent = !result.data ? result.message : result.data.revoked ? 'Вы вышли из расширения.'
      : 'Вы вышли из расширения. Сервер не подтвердил завершение сеанса.';
  } finally { button.disabled = false; }
});

function stopOAuth() {
  oauthRevision++;
  oauthPending = false;
  el('oauth-status').textContent = '';
  showOAuth();
}

async function followOAuth() {
  if (demoAccount()) return;
  const revision = ++oauthRevision;
  oauthPending = true;
  showOAuth();
  el('oauth-status').textContent = 'Завершите вход во вкладке ЮKassa.';
  while (revision === oauthRevision) {
    await wait(1800);
    if (revision !== oauthRevision) return;
    const result = await call({ kind: 'oauthClaim' });
    if (revision !== oauthRevision) return;
    if (result.data?.status === 'pending' || result.code === 'offline' || result.status >= 500) continue;
    stopOAuth();
    const status = result.data?.status;
    if (status === 'ready') {
      if (result.data.session) commitAccount(result.data.session);
      else void refreshAccount();
      el('message').textContent = 'Магазин подключён. Его можно выбрать в настройках и в Telegram.';
    } else if (status === 'idle') {
      void refreshAccount();
    } else {
      el('oauth-status').textContent = status === 'declined' ? 'Подключение магазина отклонено.'
        : result.message || 'Вход не завершён. Начните вход заново.';
      if (!result.data) void call({ kind: 'oauthCancel' });
    }
    if (!document.activeElement || document.activeElement === document.body) {
      el(status === 'ready' ? 'org' : 'oauth-start').focus();
    }
    return;
  }
}

el('oauth-start').addEventListener('click', async (event) => {
  const control = event.currentTarget;
  control.disabled = true;
  el('message').textContent = '';
  el('oauth-status').textContent = 'Открываем ЮKassa…';
  try {
    const result = await call({ kind: 'oauthStart' });
    if (result.data?.pending) {
      void followOAuth();
      el('oauth-cancel').focus();
    } else {
      el('oauth-status').textContent = result.message || 'ЮKassa недоступна.';
    }
  } finally { control.disabled = false; }
});

el('oauth-cancel').addEventListener('click', async () => {
  stopOAuth();
  el('oauth-start').disabled = true;
  const result = await call({ kind: 'oauthCancel' });
  el('oauth-start').disabled = false;
  el('oauth-status').textContent = result.data ? 'Подключение отменено.' : result.message;
  el('oauth-start').focus();
});

el('oauth-copy').addEventListener('click', async () => {
  const result = await call({ kind:'oauthLink' });
  if (!result.data) {
    el('oauth-status').textContent = result.message;
    return;
  }
  try { await navigator.clipboard.writeText(result.data); }
  catch {
    const value = document.createElement('textarea');
    value.value = result.data;
    value.className = 'sr';
    document.body.append(value);
    value.select();
    const copied = document.execCommand('copy');
    value.remove();
    el('oauth-copy').focus();
    if (!copied) {
      el('oauth-status').textContent = 'Скопируйте адрес из вкладки входа.';
      return;
    }
  }
  el('oauth-status').textContent = 'Ссылка скопирована. Откройте её в браузере с вашим аккаунтом ЮKassa.';
});

el('org').addEventListener('change', async (event) => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    const result = await call({ kind: 'selectOrg', org: control.value });
    if (result.data) commitAccount(result.data);
    else {
      control.value = selectedShop()?.id || '';
      el('message').textContent = result.message;
    }
  } finally {
    control.disabled = false;
    control.focus();
  }
});
el('setup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const org = selectedShop()?.id;
  const button = event.submitter;
  button.disabled = true;
  el('message').textContent = 'Проверяем подключение…';
  el('result').hidden = true;
  try {
    const result = await call({ kind: 'api', path: '/api/setup', body: { org } });
    if (org !== selectedShop()?.id) return;
    if (result.data) {
      const { source, version, storeRef, tools } = result.data;
      el('result').textContent = [source, version, 'Магазин ' + storeRef, ...Object.keys(tools)].join('\n');
      el('result').hidden = false;
    }
    el('message').textContent = result.data ? 'Каталог и инструменты доступны.' : result.message;
  } finally { button.disabled = false; }
});

async function knowledge(path, data, org) {
  const result = await call({ kind: 'api', path: '/api/knowledge' + path, body: { org, ...data } });
  if (!result.data) {
    const error = new Error(result.message || 'База недоступна.');
    error.code = result.code;
    throw error;
  }
  return result.data;
}

function sourceButton(label, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'action';
  button.textContent = label;
  button.addEventListener('click', run);
  return button;
}

function versionLabel(version, isActive) {
  const stamp = new Date(version.updated);
  const parts = [version.name];
  if (isActive) parts.push('активная версия');
  if (version.received < version.size) parts.push('загрузка не завершена');
  else parts.push(version.indexed ? 'доступна для поиска' : 'сохранена');
  if (Number.isFinite(+stamp)) parts.push(dateFormat.format(stamp));
  return parts.join(' · ');
}

function sourceRow(source) {
  const row = document.createElement('li');
  row.dataset.source = source.id;
  const title = document.createElement('h3');
  title.textContent = source.name;
  const status = document.createElement('p');
  status.className = 'tiny';
  status.textContent = source.deleted ? 'Удалён' : source.enabled ? 'Включён' : 'Отключён';
  const actions = document.createElement('div');
  actions.className = 'source-actions';
  const versionSelect = document.createElement('select');
  versionSelect.className = 'field';
  versionSelect.setAttribute('aria-label', 'Версия источника «' + source.name + '»');
  versionSelect.replaceChildren(...source.versions.map((version) =>
    new Option(versionLabel(version, version.id === source.activeId), version.id)));
  versionSelect.value = source.activeId || source.versions[0]?.id || '';
  const selectedVersion = () => source.versions.find(({ id }) => id === versionSelect.value);
  const manage = (action, version) => void runKnowledge('Обновляем базу…', (org) =>
    knowledge('/manage', { sourceId: source.id, action, ...(version && { version }) }, org), { focusSource: source.id });
  const activate = sourceButton('Сделать активной', () => manage('activate', versionSelect.value));
  const download = sourceButton('Скачать', () => void runKnowledge('Готовим файл…', (org) =>
    downloadVersion(selectedVersion(), org), { completeMessage: 'Файл передан браузеру.' }));
  function showVersionActions() {
    const version = selectedVersion();
    const complete = version && version.received === version.size;
    activate.disabled = source.deleted || !complete || version.id === source.activeId;
    download.disabled = !complete;
  }
  versionSelect.addEventListener('change', showVersionActions);
  showVersionActions();
  if (source.deleted) actions.append(sourceButton('Восстановить', () => manage('restore')));
  else actions.append(activate, sourceButton(source.enabled ? 'Отключить' : 'Включить',
    () => manage(source.enabled ? 'disable' : 'enable')), sourceButton('Удалить', () => manage('delete')));
  actions.append(download);
  const content = document.createElement('div');
  content.className = 'source-content';
  content.append(versionSelect, actions);
  row.append(title, status, content);
  return row;
}

function updateUploadMode() {
  const replacing = !!el('replace-source').value;
  el('facts-files').multiple = !replacing;
  el('upload-button').textContent = replacing ? 'Загрузить новую версию' : 'Загрузить файлы';
}

function showKnowledge(data) {
  profile = data;
  const shop = selectedShop();
  const demo = demoAccount();
  el('register-shop').hidden = !!data.registered || !shop?.shopId;
  el('knowledge-account').hidden = !data.registered;
  el('knowledge-status').textContent = !data.registered ? (demo ? 'Создайте демо-базу, чтобы загрузить файлы.'
    : shop?.shopId ? 'Создайте базу для магазина ' + shop.shopId + '.' : 'В подключении отсутствует подтверждённый Shop ID.')
    : data.ready && (!demo || data.sourceNames?.length) ? 'База подключена.'
    : 'Добавьте или включите источник о компании.';
  el('auto-draft').checked = data.autoDraft;
  el('auto-pay').checked = data.autoPay;
  el('auto-draft').disabled = !data.ready;
  el('auto-pay').disabled = !data.ready || !data.autoDraft;
  el('knowledge-guide').textContent = data.guide || 'Указатель появится после обработки читаемых документов.';
  const sources = data.sources || [];
  const files = data.files || [];
  el('compile-guide').disabled = !(data.sources ? sources.some((source) => source.enabled && !source.deleted &&
    source.versions.some((version) => version.id === source.activeId && version.indexed))
    : files.some((file) => file.indexed));
  el('knowledge-files').replaceChildren(...(data.sources ? sources.map(sourceRow) : files.map((file) => {
    const row = document.createElement('li');
    row.textContent = versionLabel(file, false);
    return row;
  })));
  const select = el('replace-source');
  const current = select.value;
  const replaceable = sources.filter(({ deleted }) => !deleted);
  el('replace-label').hidden = select.hidden = !replaceable.length;
  select.replaceChildren(new Option('Новый источник', ''), ...replaceable.map(({ name, id }) =>
    new Option('Новая версия · ' + name, id)));
  select.value = replaceable.some(({ id }) => id === current) ? current : '';
  updateUploadMode();
}

async function loadKnowledge() {
  const revision = ++knowledgeRevision;
  const org = selectedShop()?.id;
  profile = null;
  el('register-shop').hidden = true;
  el('knowledge-account').hidden = true;
  if (!org || el('knowledge-settings').hidden) return;
  el('knowledge-status').textContent = 'Загружаем базу магазина…';
  try {
    const result = await knowledge('', {}, org);
    if (revision === knowledgeRevision) showKnowledge(result);
  } catch (error) {
    if (revision === knowledgeRevision) el('knowledge-status').textContent = error.message;
  }
}

el('register-shop').addEventListener('submit', (event) => {
  event.preventDefault();
  const shop = selectedShop();
  if (shop?.shopId) void runKnowledge('Создаём базу…', (org) =>
    knowledge('/register', { shopId: String(shop.shopId) }, org));
});
el('auto-draft').addEventListener('change', () => {
  const active = el('auto-draft').checked;
  el('auto-pay').disabled = !active;
  if (!active) el('auto-pay').checked = false;
});
el('automation').addEventListener('submit', (event) => {
  event.preventDefault();
  void runKnowledge('Сохраняем настройки…', (org) => knowledge('/settings', {
    autoDraft: el('auto-draft').checked, autoPay: el('auto-pay').checked
  }, org));
});
el('compile-guide').addEventListener('click', () => {
  void runKnowledge('Обновляем указатель…', (org) => knowledge('/guide', {}, org));
});
el('replace-source').addEventListener('change', () => {
  el('facts-files').value = '';
  updateUploadMode();
});

async function runKnowledge(message, run, { focusSource, completeMessage } = {}) {
  const org = selectedShop()?.id;
  if (knowledgeBusy || !org) return;
  knowledgeBusy = true;
  const fieldset = el('knowledge-controls');
  fieldset.disabled = true;
  fieldset.setAttribute('aria-busy', 'true');
  el('knowledge-status').textContent = message;
  const isCurrent = () => selectedShop()?.id === org && !el('knowledge-settings').hidden;
  const progress = (text) => { if (isCurrent()) el('knowledge-status').textContent = text; };
  try {
    const result = await run(org, progress);
    if (result && isCurrent()) showKnowledge(result);
    if (completeMessage) progress(completeMessage);
  } catch (error) {
    progress(error.message);
  } finally {
    knowledgeBusy = false;
    fieldset.disabled = false;
    fieldset.removeAttribute('aria-busy');
    if (focusSource && isCurrent() && document.activeElement === document.body) {
      fieldset.querySelector('[data-source="' + CSS.escape(focusSource) + '"] select')?.focus();
    }
  }
}

async function downloadVersion(version, org) {
  const chunks = [];
  for (let offset = 0; offset < version.size;) {
    const part = await knowledge('/download', { id: version.id, offset }, org);
    const chunk = Uint8Array.from(atob(part.data), (byte) => byte.charCodeAt(0));
    if (part.id !== version.id || part.offset !== offset || part.size !== version.size || !chunk.length ||
        offset + chunk.length !== part.received || part.received > version.size ||
        part.complete !== (part.received === version.size)) {
      throw new Error('Сервер вернул неполную версию файла.');
    }
    chunks.push(chunk);
    offset = part.received;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(chunks, { type: 'application/octet-stream' }));
  link.download = version.name;
  link.click();
  const url = link.href;
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function readChunk(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('Файл не удалось прочитать.'));
    reader.readAsDataURL(blob);
  });
}

el('upload-facts').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!profile?.registered) return;
  const files = Array.from(el('facts-files').files);
  const replace = el('replace-source').value;
  const demo = demoAccount();
  const sizeLimit = demo ? demoFileBytes : maxFileBytes;
  void runKnowledge('Загружаем файлы…', async (org, progress) => {
    let skipped = 0;
    for (const file of files) {
      if (!file.size || file.size > sizeLimit) { skipped++; continue; }
      const meta = { id: crypto.randomUUID(), name: file.name.trim().slice(0, 190) || 'Файл',
        mime: file.type.slice(0, 110), size: file.size, ...(replace && { replace }) };
      for (let offset = 0; offset < file.size;) {
        progress(file.name + ' · ' + Math.floor(100 * offset / file.size) + '%');
        const data = await readChunk(file.slice(offset, offset + chunkBytes));
        const params = { ...meta, offset, data };
        const saved = await knowledge('/file', params, org).catch(async (error) => {
          if (!['storage_busy', 'offline'].includes(error.code)) throw error;
          await wait(750);
          return knowledge('/file', params, org);
        });
        if (saved.received <= offset) throw new Error('Сервер не подтвердил часть файла.');
        offset = saved.received;
      }
      if (!demo && (/^(image|video)\//.test(file.type) || /\.(webp|gif|webm|mov|mp4|tgs)$/i.test(file.name))) {
        progress('Распознаём ' + file.name + '…');
        const attachment = await globalThis.watsonAttachments.prepare(file).catch(() => null);
        if (attachment) await knowledge('/index', { id: meta.id, attachment }, org).catch(() => {});
      }
    }
    if (selectedShop()?.id === org) {
      el('facts-files').value = '';
      el('upload-hint').textContent = skipped
        ? 'Пропущено пустых или слишком больших файлов — ' + skipped : demo ? demoUploadHint : uploadHint;
    }
    const state = await knowledge('', {}, org);
    if (!demo && state.files?.some((file) => file.indexed)) return knowledge('/guide', {}, org).catch(() => state);
    return state;
  });
});

const tellParent = (kind) => window.parent.postMessage({ kind: 'watson:settings:' + kind }, 'https://web.telegram.org');
void Promise.all([authorized, initialTheme]).then(([allowed, theme]) => {
  el('settings-view').hidden = !allowed;
  el('embed-blocked').hidden = allowed;
  if (allowed) applyTheme(theme?.data);
  if (embedded) tellParent(allowed ? 'ready' : 'refused');
});
if (embedded) {
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    tellParent('close');
  });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.panelTheme) applyTheme(changes.panelTheme.newValue);
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message?.kind === 'sessionChanged') void refreshAccount();
});
void refreshAccount();
void call({ kind: 'demoConfig' }).then(({ data }) => {
  demoEnabled = !!data?.enabled;
  showDemo();
});
void call({ kind: 'oauthConfig' }).then(({ data }) => {
  oauthEnabled = !!data?.enabled;
  showOAuth();
  if (oauthEnabled && data.pending) void followOAuth();
});
