const el = (id) => document.getElementById(id);
const call = (message) => chrome.runtime.sendMessage(message);
el('server').textContent = (OT_CONFIG.remote ? 'HTTPS-стенд · ' : 'Локальное приложение · ') + new URL(OT_CONFIG.origin).host;
el('access-file-label').hidden = !OT_CONFIG.remote;
const scope = document.body;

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
call({ kind: 'theme' }).then(({ data }) => applyTheme(data));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.panelTheme) applyTheme(changes.panelTheme.newValue);
});
call({ kind: 'api', path: '/api/session' }).then(({ data }) => showAccount(data));
