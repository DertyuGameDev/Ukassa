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
const demoFileBytes = 8_000_000;
const formats = 'Выберите или перетащите файлы. Подойдут таблицы, презентации, PDF и изображения.';
const uploadHint = formats + ' До 48 МБ на файл и до 8 МБ на ZIP.';
const demoUploadHint = formats + ' До 8 МБ на файл и всего 24 МБ на демо-базу.';
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const sourcePlural = new Intl.PluralRules('ru');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let account;
let accountRevision = 0;
let profile;
let knowledgeRevision = 0;
let knowledgeBusy = false;
const uploadBatches = new Map();
let uploadingBatch;
let closingSettings;
let styleCollection;
let stylePermissionPending = false;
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
  if (!theme || scope.dataset.telegramTheme) return;
  scope.dataset.scheme = theme.scheme || 'light';
  for (const [name, value] of Object.entries(theme)) if (name !== 'scheme') scope.style.setProperty('--' + name, value);
}

function selectedShop() {
  return account?.organizations.find(({ id }) => id === account.selectedOrg);
}

function knowledgeScope() {
  const shop = selectedShop();
  return shop && { org: shop.id, shopId: String(shop.shopId || ''), actor: account.id };
}

function sameKnowledgeScope(scope) {
  const current = knowledgeScope();
  return !!current && current.actor === scope.actor && current.org === scope.org && current.shopId === scope.shopId;
}

function uploadScopeKey({ actor, org, shopId }) {
  return JSON.stringify([actor, org, shopId]);
}

function currentUploadBatch() {
  const selected = knowledgeScope();
  return selected && uploadBatches.get(uploadScopeKey(selected));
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
  if (data?.id !== previousActor) uploadBatches.clear();
  const shop = selectedShop();
  const demo = demoAccount();
  el('login').hidden = !!data;
  el('account').hidden = !data;
  el('identity').textContent = data ? data.name + (demo ? '' : data.mode === 'fixture' ? ' · Тестовый стенд' : ' · ЮKassa') : '';
  el('shop-choice').hidden = !data?.organizations.length;
  const choices = data?.organizations.map(({ name, id, shopId }) => new Option(
    shopId && data.mode === 'live' ? name + ' · Shop ID ' + shopId : name, id)) || [];
  el('org').replaceChildren(...choices);
  el('org').value = shop?.id || '';
  el('business-select').hidden = choices.length <= 1;
  el('business-name').hidden = choices.length !== 1;
  el('business-name').textContent = choices.length === 1 ? choices[0].text : '';
  el('setup').hidden = demo || shop?.role !== 'admin';
  el('knowledge-settings').hidden = shop?.role !== 'admin' || (data?.mode !== 'live' && !demo && !OT_CONFIG.telegramDemo);
  el('options-title').textContent = el('knowledge-settings').hidden ? (data ? 'Подключение магазина' : 'Подключение') : 'База магазина';
  el('automation-details').hidden = data?.mode !== 'live';
  el('register-button').textContent = demo ? 'Создать демо-базу' : 'Создать базу магазина';
  showDemo();
  showOAuth();
  if (shop?.id !== previous?.id || shop?.shopId !== previous?.shopId || shop?.role !== previous?.role || data?.id !== previousActor) {
    styleCollection?.abort();
    el('result').hidden = true;
    el('replace-source').replaceChildren();
    el('facts-files').value = '';
    restoreUploadReport();
    el('style-samples').value = '';
    el('style-samples').removeAttribute('aria-invalid');
    el('style-status').textContent = '';
    showWritingStyle(null);
    selectKnowledgeTab('files');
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
  else parts.push(version.indexed ? (version.truncated ? 'извлечена часть текста' : 'текст извлечён') : 'текст не извлечён');
  if (Number.isFinite(+stamp)) parts.push(dateFormat.format(stamp));
  return parts.join(' · ');
}

function sourceRow(source, selection) {
  const row = document.createElement('li');
  row.dataset.source = source.id;
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const title = document.createElement('span');
  title.className = 'source-name';
  title.textContent = source.name;
  const status = document.createElement('span');
  const activeVersion = source.versions.find(({ id }) => id === source.activeId);
  status.className = 'source-status';
  status.dataset.ready = String(!source.deleted && source.enabled && !!activeVersion?.indexed);
  status.textContent = source.deleted ? 'В корзине' : !source.enabled ? 'Отключён' : activeVersion?.indexed
    ? (activeVersion.truncated ? 'В контексте · часть' : 'В контексте')
    : activeVersion?.received === activeVersion?.size && !!activeVersion ? 'Без текста' : 'Не загружен';
  const actions = document.createElement('div');
  actions.className = 'source-actions';
  const versionSelect = document.createElement('select');
  versionSelect.className = 'field';
  versionSelect.setAttribute('aria-label', 'Версия источника «' + source.name + '»');
  versionSelect.replaceChildren(...source.versions.map((version) =>
    new Option(versionLabel(version, version.id === source.activeId), version.id)));
  versionSelect.value = source.versions.some(({ id }) => id === selection) ? selection
    : source.activeId || source.versions[0]?.id || '';
  const selectedVersion = () => source.versions.find(({ id }) => id === versionSelect.value);
  const manage = (action, version) => void runKnowledge('Обновляем базу…', (org) =>
    knowledge('/manage', { sourceId: source.id, action, ...(version && { version }) }, org), { focusSource: source.id });
  const activate = sourceButton('Сделать активной', () => manage('activate', versionSelect.value));
  const download = sourceButton('Скачать', () => void runKnowledge('Готовим файл…', (org) =>
    downloadVersion(selectedVersion(), org), { completeMessage: 'Файл передан браузеру.' }));
  const extract = sourceButton('Извлечь текст', () => void runKnowledge('Извлекаем текст…', async (org) => {
    const version = selectedVersion();
    const result = await knowledge('/index', { id: version.id }, org);
    if (!result.indexed) {
      const visual = version.size <= 30_000_000 && await loadVersionBlob(version, org, { visualOnly: true });
      if (!visual || !await indexVisualFile(new File([visual], version.name, { type: visual.type }), version.id, org)) {
        throw new Error('В файле не удалось извлечь текст. Файл сохранён.');
      }
    }
    return knowledge('', {}, org);
  }, { focusSource: source.id }));
  function showVersionActions() {
    const version = selectedVersion();
    const complete = version && version.received === version.size;
    activate.disabled = source.deleted || !complete || version.id === source.activeId;
    download.disabled = !complete;
    extract.hidden = source.deleted || !complete || version.indexed;
  }
  versionSelect.addEventListener('change', showVersionActions);
  showVersionActions();
  if (source.deleted) actions.append(sourceButton('Восстановить', () => manage('restore')));
  else actions.append(activate, sourceButton(source.enabled ? 'Отключить' : 'Включить',
    () => manage(source.enabled ? 'disable' : 'enable')), sourceButton('Удалить', () => manage('delete')));
  actions.append(extract, download);
  const content = document.createElement('div');
  content.className = 'source-content';
  content.append(versionSelect, actions);
  summary.append(title, status);
  details.append(summary, content);
  row.append(details);
  return row;
}

function updateUploadMode() {
  const replacing = !!el('replace-source').value;
  const fileInput = el('facts-files');
  if (fileInput.multiple === replacing) fileInput.multiple = !replacing;
  el('file-picker').textContent = replacing ? 'Загрузить новую версию' : 'Добавить файлы';
  const retry = !!currentUploadBatch()?.items.some(({ state }) => state === 'error');
  el('upload-button').hidden = !retry;
  el('upload-button').disabled = !retry || knowledgeBusy || !!closingSettings;
  el('upload-hint').textContent = (demoAccount() ? demoUploadHint : uploadHint) +
    (replacing ? ' Выберите один файл для новой версии.' : ' Выбранные файлы загружаются сразу.');
}

const knowledgeTabs = ['files', 'context', 'style'];

function selectKnowledgeTab(selected) {
  for (const name of knowledgeTabs) {
    const active = name === selected;
    const tab = el(name + '-tab');
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    el(name + '-view').hidden = !active;
  }
}

for (const name of knowledgeTabs) el(name + '-tab').addEventListener('click', () => selectKnowledgeTab(name));
el('knowledge-tabs').addEventListener('keydown', (event) => {
  const tabs = knowledgeTabs.filter((name) => !el(name + '-tab').hidden);
  const current = tabs.findIndex((name) => el(name + '-tab') === event.target);
  if (current < 0) return;
  const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  const selected = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
    : direction ? tabs[(current + direction + tabs.length) % tabs.length] : null;
  if (!selected) return;
  event.preventDefault();
  selectKnowledgeTab(selected);
  el(selected + '-tab').focus();
});

function renderMarkdown(markdown) {
  const fragment = document.createDocumentFragment();
  let paragraph;
  let list;
  const plain = (value) => value.replace(/\\([\\`*_{}\[\]<>#!|])/gu, '$1').replaceAll('&lt;', '<');
  for (const line of markdown.split('\n')) {
    const heading = line.match(/^(#{1,6})\s+(.+)$/u);
    const item = line.match(/^\s*(?:([-+*])|\d+[.)])\s+(.+)$/u);
    if (heading) {
      const element = document.createElement('h' + Math.min(6, heading[1].length + 1));
      element.textContent = plain(heading[2]);
      fragment.append(element);
    } else if (item) {
      const tag = item[1] ? 'ul' : 'ol';
      if (list?.localName !== tag) {
        list = document.createElement(tag);
        fragment.append(list);
      }
      const element = document.createElement('li');
      element.textContent = plain(item[2]);
      list.append(element);
      paragraph = null;
      continue;
    } else if (line.trim()) {
      if (!paragraph) {
        paragraph = document.createElement('p');
        fragment.append(paragraph);
      } else {
        paragraph.append(' ');
      }
      paragraph.append(plain(line.trim()));
      list = null;
      continue;
    }
    list = paragraph = null;
  }
  return fragment;
}

function showContext(context) {
  const markdown = context?.markdown || '';
  const preview = el('context-markdown');
  preview.replaceChildren(renderMarkdown(markdown));
  preview.hidden = !markdown;
  el('download-context').disabled = !markdown;
  const fileLabel = { one: 'файл', few: 'файла', many: 'файлов' }[sourcePlural.select(context?.sourceCount || 0)];
  el('context-status').textContent = markdown ?
    `${context.sourceCount} ${fileLabel} в базе. ${context.truncated ? 'Часть текста сокращена для модели.' : 'Обновляется при изменении файлов.'}`
    : 'Загрузите файл с читаемым текстом. Контекст появится автоматически.';
}

const styleTraits = {
  tone: ['Тон', { neutral: 'Нейтральный', warm: 'Доброжелательный', formal: 'Деловой', direct: 'Прямой' }],
  address: ['Обращение', { neutral: 'Без прямого обращения', formal: 'На «вы»', informal: 'На «ты»' }],
  length: ['Длина ответа', { short: 'Короткая', medium: 'Средняя', detailed: 'Подробная' }],
  rhythm: ['Предложения', { 'short-sentences': 'Короткие', mixed: 'Разной длины', extended: 'Развёрнутые' }],
  format: ['Оформление', { plain: 'Сплошной текст', paragraphs: 'Абзацы', bullets: 'Список' }],
  emoji: ['Эмодзи', { none: 'Нет', light: 'Иногда' }]
};

function updateStyleActions() {
  const disabled = knowledgeBusy || !!closingSettings || el('style-tab').hidden;
  el('style-from-chat').disabled = disabled || stylePermissionPending;
  el('style-cancel').hidden = !styleCollection;
  el('style-generate').disabled = disabled;
  el('style-reset').disabled = disabled || !profile?.writingStyle;
}

function showWritingStyle(data) {
  const available = embedded && data?.registered && Object.hasOwn(data, 'writingStyle');
  const style = available ? data.writingStyle : null;
  el('style-tab').hidden = !available;
  if (!available && !el('style-view').hidden) selectKnowledgeTab('files');
  el('style-mode').textContent = style ? 'Применяется сохранённый стиль магазина.' : 'Используется стандартный стиль.';
  el('style-reset-hint').hidden = !style;
  const summary = el('style-profile');
  summary.hidden = !style;
  summary.replaceChildren();
  if (style) {
    const traits = Object.entries(styleTraits).map(([field, [label, labels]]) => [label, labels[style[field]]]);
    if (style.phrases.length) traits.push(['Обороты', style.phrases.join(' · ')]);
    for (const [label, value] of traits) {
      const trait = document.createElement('div');
      const title = document.createElement('dt');
      const detail = document.createElement('dd');
      title.textContent = label;
      detail.textContent = value;
      trait.append(title, detail);
      summary.append(trait);
    }
  }
  updateStyleActions();
}

function restoreUploadReport() {
  const batch = currentUploadBatch();
  if (batch) {
    showUploadReport(batch);
    return;
  }
  el('upload-summary').textContent = '';
  el('upload-results').replaceChildren();
  el('upload-report').hidden = true;
  updateUploadMode();
}

function showUploadReport(batch) {
  if (currentUploadBatch() !== batch) return;
  const saved = batch.items.filter(({ offset, file, state }) => state !== 'skipped' && offset === file.size).length;
  const failed = batch.items.filter(({ state, offset, file }) => state === 'error' && offset !== file.size).length;
  const notIndexed = batch.items.filter(({ state, offset, file }) => state === 'error' && offset === file.size).length;
  const skipped = batch.items.filter(({ state }) => state === 'skipped').length;
  el('upload-summary').textContent = 'Сохранено ' + saved + ' из ' + batch.items.length +
    (failed ? ' · Не загружено: ' + failed : '') + (notIndexed ? ' · Не обработано: ' + notIndexed : '') +
    (skipped ? ' · Пропущено: ' + skipped : '');
  el('upload-results').replaceChildren(...batch.items.map(({ file, message }) => {
    const row = document.createElement('li');
    row.textContent = file.name + ' · ' + message;
    return row;
  }));
  el('upload-report').hidden = false;
  updateUploadMode();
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
  showContext(data.context);
  showWritingStyle(data);
  const sources = data.sources || [];
  const files = data.files || [];
  const presentRows = Array.from(el('knowledge-files').querySelectorAll('[data-source]'));
  const expanded = new Set(presentRows.filter((row) => row.querySelector('details').open).map((row) => row.dataset.source));
  const selectedVersions = new Map(presentRows.map((row) => [row.dataset.source, row.querySelector('select').value]));
  el('knowledge-files').replaceChildren(...(data.sources ? sources.map((source) => sourceRow(source, selectedVersions.get(source.id))) : files.map((file) => {
    const row = document.createElement('li');
    row.textContent = versionLabel(file, false);
    return row;
  })));
  for (const row of el('knowledge-files').children) {
    if (expanded.has(row.dataset.source)) row.querySelector('details').open = true;
  }
  const select = el('replace-source');
  const current = select.value;
  const replaceable = sources.filter(({ deleted }) => !deleted);
  el('replace-options').hidden = !replaceable.length;
  select.replaceChildren(new Option('Выберите источник', ''), ...replaceable.map(({ name, id }) => new Option(name, id)));
  select.value = replaceable.some(({ id }) => id === current) ? current : '';
  if (current && !select.value) {
    el('facts-files').value = '';
  }
  updateUploadMode();
}

async function loadKnowledge() {
  const revision = ++knowledgeRevision;
  const org = selectedShop()?.id;
  profile = null;
  showContext(null);
  el('register-shop').hidden = true;
  el('knowledge-account').hidden = true;
  if (!org || el('knowledge-settings').hidden) return;
  el('knowledge-status').textContent = 'Загружаем базу магазина…';
  try {
    const result = await knowledge('', {}, org);
    if (revision === knowledgeRevision) {
      showKnowledge(result);
      uploadFiles();
    }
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
el('download-context').addEventListener('click', () => {
  const markdown = profile?.context?.markdown;
  if (markdown) downloadFile(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), 'context.md');
});
function updateShopStyle(action, fromChat = false) {
  if (!embedded || el('style-tab').hidden || knowledgeBusy || closingSettings) return;
  const input = el('style-samples');
  const original = input.value;
  const creating = action === 'generate';
  const status = el('style-status');
  if (creating && !fromChat && !original.trim()) {
    status.textContent = 'Вставьте хотя бы одно своё сообщение.';
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  input.removeAttribute('aria-invalid');
  const message = creating ? 'Создаём стиль магазина…' : 'Возвращаем стандартный стиль…';
  const collecting = 'Собираем ваши сообщения из Telegram…';
  status.textContent = fromChat ? collecting : message;
  void runKnowledge(fromChat ? '' : message, async (org, progress, isCurrent) => {
    try {
      let samples = original.trim();
      let capturedCount;
      let collectionNote = '';
      if (fromChat) {
        styleCollection = new AbortController();
        updateStyleActions();
        try {
          const signal = AbortSignal.any([styleCollection.signal, AbortSignal.timeout(600_000)]);
          const captured = await globalThis.watsonTelegramStyle.read({ signal, progress: (count) => {
            if (isCurrent() && count) status.textContent = 'Собрано ' + styleCount(count) + '.';
          } });
          if (!isCurrent() || closingSettings || signal.aborted) return;
          capturedCount = captured.samples.length;
          collectionNote = { rate_limited: ' Telegram ограничил чтение.', timeout: ' Время сбора истекло.' }[captured.reason] || '';
          samples = globalThis.watsonTelegramStyle.toRequestSamples(captured.samples, org);
        } finally {
          styleCollection = undefined;
          updateStyleActions();
        }
        status.textContent = 'Анализируем стиль… Собрано ' + styleCount(capturedCount) + '.';
      }
      const result = await knowledge('/style', creating ? { action, samples } : { action }, org);
      if (isCurrent()) {
        if (!fromChat && input.value === original) input.value = '';
        status.textContent = fromChat ? 'Стиль сохранён для этого магазина. Учтено ' + styleCount(capturedCount) + '.' + collectionNote
          : creating ? 'Стиль сохранён для этого магазина.' : 'Стандартный стиль восстановлен.';
      }
      return result;
    } catch (error) {
      const notice = error.name === 'AbortError' ? 'Сбор сообщений остановлен.' :
        error.name === 'TimeoutError' ? 'Время сбора истекло. Попробуйте ещё раз.' : error.message;
      if (isCurrent()) status.textContent = notice;
      if (!fromChat) progress(notice);
    }
  });
}
function styleCount(count) {
  const noun = { one: 'сообщение', few: 'сообщения', many: 'сообщений', other: 'сообщения' };
  return count.toLocaleString('ru-RU') + ' ' + noun[sourcePlural.select(count)];
}
el('style-form').addEventListener('submit', (event) => {
  event.preventDefault();
  updateShopStyle('generate');
});
el('style-from-chat').addEventListener('click', async (event) => {
  const selected = knowledgeScope();
  if (!event.isTrusted || !selected || knowledgeBusy || closingSettings || stylePermissionPending) return;
  const status = el('style-status');
  if (typeof chrome.permissions?.request !== 'function') {
    status.textContent = 'Для сбора из Telegram откройте Watson.ai в Chrome с подключённым Bratan.';
    return;
  }
  stylePermissionPending = true;
  status.textContent = 'Запрашиваем разрешение Chrome на подключение к Bratan…';
  updateStyleActions();
  let granted;
  try {
    granted = await chrome.permissions.request({ permissions: ['nativeMessaging'] });
  } catch {
    granted = null;
  } finally {
    stylePermissionPending = false;
    updateStyleActions();
  }
  if (!sameKnowledgeScope(selected) || closingSettings) return;
  if (granted === null) status.textContent = 'Chrome не смог запросить доступ к Bratan. Перезагрузите расширение Watson.ai.';
  else if (!granted) status.textContent = 'Разрешите Chrome подключиться к локальному Bratan, чтобы собрать сообщения.';
  else if (knowledgeBusy) status.textContent = 'Дождитесь сохранения изменений и повторите сбор.';
  else updateShopStyle('generate', true);
});
el('style-cancel').addEventListener('click', () => styleCollection?.abort());
el('style-reset').addEventListener('click', () => updateShopStyle('reset'));
el('style-samples').addEventListener('input', (event) => {
  event.currentTarget.removeAttribute('aria-invalid');
  if (!knowledgeBusy && !stylePermissionPending) el('style-status').textContent = '';
});
el('replace-options').addEventListener('toggle', () => {
  const select = el('replace-source');
  if (!el('replace-options').open && select.value) {
    select.value = '';
    updateUploadMode();
  }
});
el('replace-source').addEventListener('change', () => {
  updateUploadMode();
});
el('facts-files').addEventListener('change', (event) => {
  const input = event.currentTarget;
  const files = Array.from(input.files);
  input.value = '';
  addFiles(files);
});
const dropZone = el('file-drop');
dropZone.addEventListener('dragover', (event) => {
  if (!closingSettings && event.dataTransfer?.types.includes('Files')) {
    event.preventDefault();
    dropZone.dataset.dragging = '';
  }
});
dropZone.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget || !dropZone.contains(event.relatedTarget)) delete dropZone.dataset.dragging;
});
dropZone.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  delete dropZone.dataset.dragging;
  addFiles(Array.from(event.dataTransfer.files));
});

function setKnowledgeBusy(busy) {
  knowledgeBusy = busy;
  if (busy) el('knowledge-controls').setAttribute('aria-busy', 'true');
  else el('knowledge-controls').removeAttribute('aria-busy');
  el('register-button').disabled = busy;
  el('knowledge-files').inert = busy;
  el('automation').inert = busy;
  updateStyleActions();
  updateUploadMode();
}

async function runKnowledge(message, run, { focusSource, completeMessage, upload = false } = {}) {
  const scope = knowledgeScope();
  if (knowledgeBusy || (closingSettings && !upload) || !scope) return;
  const { org } = scope;
  const fieldset = el('knowledge-controls');
  setKnowledgeBusy(true);
  el('knowledge-status').textContent = message;
  const isCurrent = () => sameKnowledgeScope(scope) && !el('knowledge-settings').hidden;
  const progress = (text) => { if (isCurrent()) el('knowledge-status').textContent = text; };
  try {
    const result = await run(org, progress, isCurrent);
    if (result && isCurrent()) showKnowledge(result);
    if (completeMessage) progress(completeMessage);
  } catch (error) {
    progress(error.message);
  } finally {
    uploadingBatch = undefined;
    setKnowledgeBusy(false);
    if (!uploadFiles()) {
      if (focusSource && isCurrent() && document.activeElement === document.body) {
        const source = fieldset.querySelector('[data-source="' + CSS.escape(focusSource) + '"] details');
        if (source) {
          source.open = true;
          source.querySelector('select').focus();
        }
      }
      finishSettingsClose();
    }
  }
}

async function loadVersionBlob(version, org, { visualOnly = false } = {}) {
  const chunks = [];
  let mime;
  for (let offset = 0; offset < version.size;) {
    const part = await knowledge('/download', { id: version.id, offset }, org);
    const chunk = Uint8Array.from(atob(part.data), (byte) => byte.charCodeAt(0));
    if (part.id !== version.id || part.offset !== offset || part.size !== version.size || !chunk.length ||
        offset + chunk.length !== part.received || part.received > version.size ||
        part.complete !== (part.received === version.size)) {
      throw new Error('Сервер вернул неполную версию файла.');
    }
    if (!offset) {
      mime = part.mime || 'application/octet-stream';
      if (visualOnly && !await globalThis.watsonAttachments?.visualKind(new File([chunk], version.name, { type: mime }))) return null;
    }
    chunks.push(chunk);
    offset = part.received;
  }
  return new Blob(chunks, { type: visualOnly ? mime : 'application/octet-stream' });
}

async function downloadVersion(version, org) {
  downloadFile(await loadVersionBlob(version, org), version.name);
}

async function indexVisualFile(file, id, org, isCurrent = () => true) {
  const attachment = await globalThis.watsonAttachments?.prepare(file, { visualOnly: true }).catch(() => null);
  if (!attachment || !isCurrent()) return false;
  return (await knowledge('/index', { id, attachment }, org)).indexed;
}

function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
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

function makeUploadBatch(scope, files, replace, sizeLimit) {
  return {
    scope, waitedForRateLimit: false,
    items: files.map((file) => {
      const limit = /\.zip$/iu.test(file.name) ? Math.min(sizeLimit, demoFileBytes) : sizeLimit;
      const reason = !file.size ? 'Пустой файл.' : file.size > limit
        ? 'Размер больше ' + limit / 1_000_000 + ' МБ.' : '';
      return {
        file, offset: 0, state: reason ? 'skipped' : 'queued', message: reason ? 'Пропущен. ' + reason : 'Ожидает загрузки.',
        meta: { shopId: scope.shopId, id: crypto.randomUUID(), name: file.name.trim().slice(0, 190) || 'Файл',
          mime: file.type.slice(0, 110), size: file.size, ...(replace && { replace }) }
      };
    })
  };
}

async function saveUploadChunk(batch, params, progress, isCurrent) {
  for (let retries = 0; ; retries++) {
    if (!isCurrent()) throw new Error('Магазин или аккаунт изменился.');
    try {
      return await knowledge('/file', params, batch.scope.org);
    } catch (error) {
      if (error.code === 'rate_limit' && !batch.waitedForRateLimit) {
        batch.waitedForRateLimit = true;
        progress('Сервер ограничил частоту загрузки. Продолжим через минуту.');
        await wait(60_000);
      } else if (retries < 2 && ['storage_busy', 'offline', 'storage', 'file_storage'].includes(error.code)) {
        await wait(750 * (retries + 1));
      } else {
        throw error;
      }
    }
  }
}

function addFiles(files) {
  const scope = knowledgeScope();
  if (!profile?.registered || closingSettings || !scope?.shopId || !files.length) return;
  const select = el('replace-source');
  const replace = select.value;
  if (replace && files.length !== 1) {
    el('knowledge-status').textContent = 'Для новой версии выберите один файл.';
    return;
  }
  if (replace) {
    select.value = '';
    el('replace-options').open = false;
  }
  const selection = makeUploadBatch(scope, files, replace, demoAccount() ? demoFileBytes : maxFileBytes);
  const previous = currentUploadBatch();
  const kept = previous && (previous === uploadingBatch || previous.items.some(({ state }) => ['queued', 'error'].includes(state)));
  const batch = kept ? previous : selection;
  if (kept) batch.items.push(...selection.items);
  else uploadBatches.set(uploadScopeKey(scope), batch);
  showUploadReport(batch);
  uploadFiles();
}

el('upload-facts').addEventListener('submit', (event) => {
  event.preventDefault();
  const batch = currentUploadBatch();
  if (!batch || knowledgeBusy || closingSettings) return;
  for (const item of batch.items) if (item.state === 'error') {
    item.state = 'queued';
    item.message = 'Ожидает повторной загрузки.';
  }
  uploadFiles();
});

function uploadError(item, error) {
  item.state = 'error';
  const prefix = item.offset === item.file.size ? 'Файл сохранён. ' : item.offset ?
    'Загрузка прервана на ' + Math.floor(100 * item.offset / item.file.size) + '%. ' : 'Не загружен. ';
  item.message = prefix + error.message;
}

function uploadFiles() {
  const batch = currentUploadBatch();
  if (!batch || knowledgeBusy || !profile?.registered || el('knowledge-settings').hidden) return false;
  const items = batch.items.filter(({ state }) => state === 'queued');
  if (!items.length) return false;
  uploadingBatch = batch;
  batch.waitedForRateLimit = false;
  showUploadReport(batch);
  void runKnowledge('Загружаем файлы…', async (org, progress, isCurrent) => {
    for (const item of items) {
      if (!isCurrent()) return;
      const { file, meta } = item;
      item.state = 'queued';
      item.message = 'Загружается.';
      showUploadReport(batch);
      try {
        while (item.offset < file.size) {
          const end = Math.min(file.size, item.offset + chunkBytes);
          progress(file.name + ' · ' + Math.floor(100 * item.offset / file.size) + '%');
          const data = await readChunk(file.slice(item.offset, end));
          const saved = await saveUploadChunk(batch, { ...meta, offset: item.offset, data }, progress, isCurrent);
          if (!Number.isInteger(saved.received) || saved.received < end || saved.received > file.size ||
              saved.complete !== (saved.received === file.size) || (!saved.complete && saved.received % chunkBytes)) {
            throw new Error('Сервер не подтвердил часть файла.');
          }
          item.offset = saved.received;
        }
        item.state = 'saved';
        item.message = 'Сохранён.';
      } catch (error) {
        if (!isCurrent()) return;
        uploadError(item, error);
      }
      showUploadReport(batch);
    }
    if (!isCurrent()) return;
    let uploaded;
    try { uploaded = await knowledge('', {}, org); }
    catch (error) {
      for (const item of items) if (item.state === 'saved') uploadError(item, error);
      showUploadReport(batch);
      throw error;
    }
    if (!isCurrent()) return;
    showKnowledge(uploaded);
    const versions = uploaded.sources?.flatMap(({ versions }) => versions) || uploaded.files || [];
    const byId = new Map(versions.map(({ id, indexed }) => [id, indexed]));
    for (const item of items) {
      if (item.state !== 'saved') continue;
      if (!isCurrent()) return;
      let indexed = byId.get(item.meta.id);
      if (!indexed) {
        progress('Читаем ' + item.file.name + '…');
        try { indexed = await indexVisualFile(item.file, item.meta.id, org, isCurrent); }
        catch (error) {
          uploadError(item, error);
          continue;
        }
      }
      item.message = indexed ? 'Сохранён и доступен для поиска.' : 'Сохранён. Текст для поиска не извлечён.';
    }
    showUploadReport(batch);
    if (isCurrent()) return knowledge('', {}, org);
  }, { upload: true });
  return true;
}

const telegramOrigin = 'https://web.telegram.org';
const tellParent = (kind) => window.parent.postMessage({ kind: 'watson:settings:' + kind }, telegramOrigin);

function finishSettingsClose() {
  if (!closingSettings || knowledgeBusy) return;
  const interruptedUpload = closingSettings.waited && currentUploadBatch()?.items.some(({ state }) => ['error', 'queued'].includes(state));
  closingSettings = undefined;
  if (interruptedUpload) {
    el('settings-view').inert = false;
    updateStyleActions();
    updateUploadMode();
  }
  tellParent(interruptedUpload ? 'close-blocked' : 'close-ready');
}

void Promise.all([authorized, initialTheme]).then(([allowed, theme]) => {
  el('settings-view').hidden = !allowed;
  el('embed-blocked').hidden = allowed;
  if (allowed) applyTheme(theme?.data);
  if (embedded) tellParent(allowed ? 'ready' : 'refused');
});
if (embedded) {
  window.addEventListener('message', async (event) => {
    if (!event.isTrusted || event.source !== window.parent || event.origin !== telegramOrigin || !await authorized) return;
    if (event.data?.kind === 'watson:settings:prepare-close' && event.data.embedToken === embedToken) {
      if (!closingSettings) {
        const queued = currentUploadBatch()?.items.some(({ state }) => state === 'queued');
        closingSettings = { waited: knowledgeBusy || queued };
        el('settings-view').inert = true;
        styleCollection?.abort();
        if (!uploadFiles()) finishSettingsClose();
      }
      return;
    }
    if (event.data?.kind !== 'watson:settings:palette') return;
    const theme = event.data.theme;
    if (!theme || !['light', 'dark'].includes(theme.scheme)) return;
    scope.dataset.scheme = theme.scheme;
    scope.dataset.telegramTheme = 'true';
    for (const name of ['bg', 'surface', 'selected', 'text', 'muted', 'border', 'accent', 'link', 'ink', 'shade', 'press', 'good', 'danger', 'font']) {
      const value = theme[name];
      scope.style.removeProperty('--' + name);
      if (typeof value === 'string' && value.length <= 180 && !/[{};]|\b(?:url|var)\(/iu.test(value) &&
          CSS.supports(name === 'font' ? 'font-family' : 'color', value)) {
        scope.style.setProperty('--telegram-' + name, value);
      } else scope.style.removeProperty('--telegram-' + name);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    tellParent('close-request');
  });
}
window.addEventListener('pagehide', () => styleCollection?.abort());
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
