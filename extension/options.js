const el = (id) => document.getElementById(id);
const call = (message) => chrome.runtime.sendMessage(message);
const chunkBytes = 640_000;
let profile;
let includeKnowledge = false;
el('server').textContent = (OT_CONFIG.remote ? 'HTTPS-стенд · ' : 'Локальное приложение · ') + new URL(OT_CONFIG.origin).host;
el('access-file-label').hidden = !OT_CONFIG.remote;
const scope = document.body;
scope.dataset.scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

function applyTheme(theme) {
  if (!theme) return;
  scope.dataset.scheme = theme.scheme || 'light';
  for (const [name, value] of Object.entries(theme)) if (name !== 'scheme') scope.style.setProperty('--' + name, value);
}

function showAccount(data) {
  el('login').hidden = !!data;
  el('account').hidden = !data;
  el('demo-login').hidden = !!data || !OT_CONFIG.telegramDemo;
  el('result').hidden = true;
  el('identity').textContent = data ? data.name + ' · ' + (data.mode === 'fixture' ? 'Тестовый стенд' : 'Тестовая ЮKassa') : '';
  const admins = data?.organizations.filter(({ role }) => role === 'admin') || [];
  el('setup').hidden = !admins.length;
  el('org').replaceChildren(...admins.map(({ name, id }) => new Option(name, id)));
  includeKnowledge = data?.mode === 'live' && !!admins.length;
  el('knowledge-settings').hidden = !includeKnowledge;
  if (includeKnowledge) void loadKnowledge();
}

async function login(key, control) {
  control.disabled = true;
  try {
    const result = await call({ kind: 'login', key });
    showAccount(result.data);
    el('key').setAttribute('aria-invalid', String(!result.data));
    el('message').textContent = result.data ? 'Вход выполнен. Вернитесь в чат.' : result.message;
    (result.data ? el('logout') : el('key')).focus();
  } finally { control.disabled = false; }
}

el('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = el('key').value;
  el('key').value = '';
  await login(key, event.submitter);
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
el('demo-login').addEventListener('click', async () => {
  const result = await call({ kind: 'demoLogin' });
  showAccount(result.data);
  el('message').textContent = result.data ? 'Стенд подключён. Вернитесь в чат.' : result.message;
  if (result.data) el('logout').focus();
});
el('logout').addEventListener('click', async () => {
  await call({ kind: 'logout' });
  showAccount(null);
  el('message').textContent = 'Вы вышли из расширения.';
  el('key').focus();
});
el('setup').addEventListener('submit', async (event) => {
  event.preventDefault();
  event.submitter.disabled = true;
  el('message').textContent = 'Проверяем подключение…';
  el('result').hidden = true;
  try {
    const result = await call({ kind: 'api', path: '/api/setup', body: { org: el('org').value } });
    if (result.data) {
      const { source, version, storeRef, tools } = result.data;
      el('result').textContent = [source, version, 'Магазин ' + storeRef, ...Object.keys(tools)].join('\n');
      el('result').hidden = false;
    }
    el('message').textContent = result.data ? 'Каталог и инструменты доступны.' : result.message;
  } finally { event.submitter.disabled = false; }
});

async function knowledge(path = '', data = {}, org = el('org').value) {
  const result = await call({ kind:'api', path:'/api/knowledge' + path, body:{ org, ...data } });
  if (!result.data) {
    const error = new Error(result.message || 'База недоступна.');
    error.code = result.code;
    throw error;
  }
  return result.data;
}

function showKnowledge(data) {
  profile = data;
  el('register-shop').hidden = !!data.registered;
  el('knowledge-account').hidden = !data.registered;
  el('registered-shop').textContent = data.shopId ? 'Магазин ' + data.shopId : '';
  el('knowledge-status').textContent = !data.registered ? 'База данных не найдена. Подключите магазин.'
    : data.ready ? 'База подключена.' : 'Добавьте первый источник о компании.';
  el('auto-draft').checked = data.autoDraft;
  el('auto-pay').checked = data.autoPay;
  el('auto-draft').disabled = !data.ready;
  el('auto-pay').disabled = !data.ready || !data.autoDraft;
  el('knowledge-guide').textContent = data.guide || 'Указатель появится после обработки читаемых документов.';
  el('compile-guide').disabled = !data.files.some((file) => file.indexed);
  el('knowledge-files').replaceChildren(...data.files.map((file) => {
    const row = document.createElement('li');
    row.textContent = file.name + ' · ' + (file.received < file.size ? 'Загрузка не завершена' : file.indexed ? 'Доступен для поиска' : 'Сохранён');
    return row;
  }));
}

async function loadKnowledge() {
  const org = el('org').value;
  profile = null;
  el('register-shop').hidden = true;
  el('knowledge-account').hidden = true;
  if (!org || !includeKnowledge) return;
  try {
    const result = await knowledge('', {}, org);
    if (org === el('org').value && includeKnowledge) showKnowledge(result);
  } catch (error) {
    el('knowledge-status').textContent = error.message;
  }
}

el('org').addEventListener('change', () => void loadKnowledge());
el('register-shop').addEventListener('submit', (event) => {
  event.preventDefault();
  void knowledgeAction(event.submitter, () => knowledge('/register', { shopId:el('shop-id').value.trim() }));
});
el('auto-draft').addEventListener('change', () => {
  const active = el('auto-draft').checked;
  el('auto-pay').disabled = !active;
  if (!active) el('auto-pay').checked = false;
});
el('automation').addEventListener('submit', (event) => {
  event.preventDefault();
  void knowledgeAction(event.submitter, () => knowledge('/settings', {
    autoDraft:el('auto-draft').checked, autoPay:el('auto-pay').checked
  }));
});
el('compile-guide').addEventListener('click', (event) => {
  void knowledgeAction(event.currentTarget, () => knowledge('/guide'));
});

async function knowledgeAction(button, run) {
  const org = el('org').value;
  button.disabled = true;
  el('knowledge-status').textContent = 'Обновляем базу…';
  try {
    const result = await run();
    if (el('org').value === org && includeKnowledge) showKnowledge(result);
  } catch (error) {
    el('knowledge-status').textContent = error.message;
  } finally { button.disabled = false; }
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
  const org = el('org').value;
  const files = Array.from(el('facts-files').files);
  void knowledgeAction(event.submitter, async () => {
    let skipped = 0;
    for (const file of files) {
      if (!file.size || file.size > 48_000_000) { skipped++; continue; }
      const meta = { id:crypto.randomUUID(), name:file.name.slice(0, 190), mime:file.type.slice(0, 110), size:file.size };
      for (let offset = 0; offset < file.size;) {
        el('knowledge-status').textContent = file.name + ' · ' + Math.floor(100 * offset / file.size) + '%';
        const data = await readChunk(file.slice(offset, offset + chunkBytes));
        const params = { ...meta, offset, data };
        const saved = await knowledge('/file', params, org).catch(async (error) => {
          if (!['storage_busy', 'offline'].includes(error.code)) throw error;
          await new Promise((resolve) => setTimeout(resolve, 750));
          return knowledge('/file', params, org);
        });
        if (saved.received <= offset) throw new Error('Сервер не подтвердил часть файла.');
        offset = saved.received;
      }
      if (/^(image|video)\//.test(file.type) || /\.(webp|gif|webm|mov|mp4|tgs)$/i.test(file.name)) {
        el('knowledge-status').textContent = 'Распознаём ' + file.name + '…';
        const attachment = await globalThis.watsonAttachments.prepare(file).catch(() => null);
        if (attachment) await knowledge('/index', { id:meta.id, attachment }, org).catch(() => {});
      }
    }
    el('facts-files').value = '';
    const state = await knowledge('', {}, org);
    if (skipped) el('upload-hint').textContent = 'Пропущено пустых файлов или файлов больше 48 МБ — ' + skipped;
    if (state.files.some((file) => file.indexed)) return knowledge('/guide', {}, org).catch(() => state);
    return state;
  });
});
call({ kind: 'theme' }).then(({ data }) => applyTheme(data));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.panelTheme) applyTheme(changes.panelTheme.newValue);
});
call({ kind: 'api', path: '/api/session' }).then(({ data }) => showAccount(data));
