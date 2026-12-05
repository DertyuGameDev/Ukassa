(() => {
  const adapter = globalThis.otmetkaWebA;
  if (!adapter || document.getElementById('otmetka-extension')) return;

  const host = document.createElement('div');
  host.id = 'otmetka-extension';
  const shadow = host.attachShadow({ mode: adapter.fixture ? 'open' : 'closed' });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = chrome.runtime.getURL('panel.css');
  shadow.append(css);
  const root = document.createElement('div');
  root.className = 'ot-root';
  root.innerHTML = `
    <button class="launcher" id="open" type="button" aria-expanded="false" aria-controls="panel"><span class="mark" aria-hidden="true"></span>Watson.ai</button>
    <aside class="panel" id="panel" aria-labelledby="brand" hidden inert>
      <header class="bar">
        <span class="mark" aria-hidden="true"></span>
        <div class="brand" id="brand">Watson.ai<small id="provider" aria-hidden="true">Сделки</small></div>
        <div class="toolbar">
          <button class="icon settings" id="settings" type="button" aria-label="Настройки" title="Настройки"></button>
          <button class="icon close" id="close" type="button" aria-label="Закрыть панель"></button>
        </div>
      </header>
        <section class="context" aria-label="Выбранный бизнес и диалог">
          <div class="business">
            <label for="org" class="sr">Бизнес</label><select class="field" id="org"><option value="">Вход сотрудника</option></select>
          </div>
          <label for="order" class="sr">Заказ</label><select id="order" class="field"><option value="">Автовыбор</option></select>
          <div class="chat-meta tiny"><span class="chat-name" id="chat">Откройте переписку</span><span id="mode">Тест</span></div>
        </section>
      <div class="scroll">
        <div id="knowledge-gate" class="knowledge-gate" hidden>
          <strong id="knowledge-gate-title"></strong>
          <p id="knowledge-gate-hint"></p>
        </div>
        <section class="section" id="source-section" aria-labelledby="source-heading">
          <h2 id="source-heading">Сообщение клиента</h2>
          <p class="muted" id="capture-hint">Выделите фразу или разберите последнее сообщение.</p>
          <blockquote class="input-fragment" id="capture" hidden></blockquote>
          <div class="row source-actions">
            <button type="button" class="primary action" id="analyze">Разобрать сообщение</button>
            <button type="button" class="action attach" id="pick-file" hidden>Файл</button>
            <input id="chat-file" type="file" hidden>
          </div>
          <div class="row assistant-actions" id="assistant-actions" hidden>
            <button type="button" class="quiet" id="read-history">По истории</button>
            <button type="button" class="quiet" id="read-media">Вложение из чата</button>
          </div>
          <details class="trace"><summary>Контекст</summary>
            <label class="checkrow"><input type="checkbox" id="neighbor"> Включить до трёх соседних реплик</label>
          </details>
          <details class="trace knowledge-sources" id="knowledge-sources" open hidden>
            <summary>Источники базы магазина</summary>
            <ul class="facts" id="source-names"></ul>
          </details>
          <details class="trace" id="examples" hidden>
            <summary>Тестовые примеры</summary>
            <div class="examples-body">
              <label for="example">Сценарий</label>
              <select id="example" class="field">
                <option value="purchase">Заказ на двоих</option>
                <option value="resend">Повторить ссылку</option>
                <option value="status">Проверить оплату</option>
                <option value="conflict">Расхождение цены</option>
              </select>
              <button type="button" id="sample-analyze" class="action full">Разобрать пример</button>
            </div>
          </details>
          <p class="error" id="error" role="alert" hidden></p>
          <p id="reason" class="muted" hidden></p>
          <div id="assistant-result" class="assistant-result" hidden>
            <h2 id="assistant-title">Рекомендация</h2>
            <p id="assistant-summary"></p>
            <p id="assistant-next"></p>
            <label id="attachment-text-label" for="attachment-text" hidden>Текст вложения</label>
            <textarea id="attachment-text" class="field" rows="3" maxlength="800" hidden></textarea>
            <button type="button" class="action" id="analyze-attachment" hidden>Разобрать текст</button>
          </div>
          <ul id="quote-facts" class="facts" aria-label="Данные каталога" hidden></ul>
        </section>
        <section class="section" id="deal" aria-labelledby="order-heading" hidden>
          <div class="row-between order-head"><h2 id="order-heading">Заказ</h2><span id="order-number" class="tiny"></span></div>
          <ul id="facts" class="facts"></ul>
          <strong id="total" class="amount"></strong>
          <div id="conflict" class="conflict" hidden></div>
          <label class="checkrow" id="accept-line" hidden><input type="checkbox" id="accept"><strong>Покупатель согласовал актуальную сумму</strong></label>
          <button type="button" class="primary action full" id="confirm" hidden></button>
          <p id="payment" class="payment-line"></p>
          <p id="checked" class="tiny" hidden></p>
          <p id="next" class="muted"></p>
          <div class="row" id="payment-actions" hidden>
            <button type="button" class="action" id="check">Проверить статус</button>
            <a class="action" id="open-payment" target="_blank" rel="noopener noreferrer" hidden>Открыть оплату</a>
          </div>
          <details class="trace" id="trace" hidden><summary>Журнал сделки</summary><ol id="events"></ol></details>
        </section>
        <section class="section" id="draft-section" aria-labelledby="draft-heading" hidden>
          <h2 id="draft-heading">Черновик ответа</h2>
          <p id="draft" class="draft"></p>
          <div class="row">
            <button type="button" class="action primary" id="insert">Вставить в чат</button>
            <button type="button" class="action" id="copy">Копировать</button>
          </div>
        </section>
      </div>
      <div class="notice" id="notice">Ответ отправляет менеджер.</div>
      <span class="sr" id="live" role="status" aria-live="polite"></span>
    </aside>`;
  shadow.append(root);
  document.body.append(host);

  const get = (id) => shadow.getElementById(id);
  const panel = get('panel');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const state = {
    opened: false, epoch: 0, session: null, org: '', frame: null, orders: [], selection: '',
    card: null, analysis: null, assistant: null, knowledge: null, captured: '', error: '', busy: '', message: '', palette: '', accepted: false
  };
  const labels = { draft: 'Черновик', pending: 'Ожидает оплату', succeeded: 'Оплачен', canceled: 'Отменён', unknown: 'Уточняется' };
  const examples = {
    purchase: 'Берём «Стандарт» на двоих, пришлите ссылку.',
    resend: 'Скиньте ссылку ещё раз, пожалуйста.',
    status: 'Я уже оплатила. Деньги дошли?',
    conflict: 'Берём «Стандарт» на двоих. Вы обещали 1 800 ₽ за место. Пришлите ссылку.'
  };
  const providers = { codex: 'Модель Codex', ollama: 'Модель Ollama', 'openai-compatible': 'Подключённая модель', fixture: 'Тестовый разбор' };
  const problems = {
    mcp_auth: 'Сверьте токен тестового магазина.', mcp_timeout: 'Ответ MCP задержался.',
    tool_schema: 'Схема инструмента изменилась.', payment_mismatch: 'Данные платежа расходятся с заказом.',
    invalid_checkout_url: 'Адрес оплаты не прошёл проверку.', shop_changed: 'Подключение магазина изменилось.',
    tool_unavailable: 'Инструмент MCP недоступен.', awaiting_reconciliation: 'Платёж пока не найден при сверке.',
    ambiguous_attempt: 'Найдено несколько результатов. Нужна ручная сверка.'
  };
  let queuedSelection;
  let syncing = false;
  let selectingOrg = false;
  let sessionRevision = 0;
  let readyError = '';
  let lastSync = 0;
  let autoOpen = OT_CONFIG.telegramDemo && !adapter.fixture;
  let announcing = '';
  let latestIncomingId;
  let automaticFrame;
  const incomingObserver = new MutationObserver(() => void processIncoming());

  const rub = (minor) => new Intl.NumberFormat('ru-RU', {
    style: 'currency', currency: 'RUB', maximumFractionDigits: minor % 100 ? 2 : 0
  }).format(minor / 100);
  const time = (stamp) => new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(new Date(stamp));
  const htmlText = (tag, text, className) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  };
  const visible = (id, show) => {
    const node = get(id);
    if (node.hidden !== !show) node.hidden = !show;
  };
  const write = (id, text) => { if (get(id).textContent !== text) get(id).textContent = text; };

  async function rpc(message) {
    try { return await chrome.runtime.sendMessage(message); }
    catch { return { code: 'offline', message: 'Откройте вкладку заново после обновления расширения.' }; }
  }

  async function api(path, body) {
    const result = await rpc({ kind: 'api', path, body });
    if (result?.code) {
      const error = new Error(result.message || 'Операция недоступна.');
      error.code = result.code;
      throw error;
    }
    return result?.data;
  }

  function announce(message) {
    if (message === announcing) return;
    announcing = message;
    write('live', message);
  }

  function offerAllowed() {
    return state.session?.mode === 'live' || (state.session?.mode === 'fixture' && (adapter.fixture || OT_CONFIG.telegramDemo || OT_CONFIG.remote));
  }

  function examplesAllowed() {
    return (state.session?.mode === 'fixture' && (OT_CONFIG.telegramDemo || OT_CONFIG.remote)) ||
      (OT_CONFIG.remote && !!state.session?.testExample);
  }

  function followDraft() {
    if (state.analysis?.draft) return state.analysis.draft;
    if (state.assistant?.kind === 'history' && state.assistant.draft) return state.assistant.draft;
    return state.card?.draft || '';
  }

  function replaceOptions(element, descriptors, value) {
    const signature = JSON.stringify(descriptors);
    if (element.dataset.options !== signature) {
      element.replaceChildren(...descriptors.map(([key, title]) => new Option(title, key)));
      element.dataset.options = signature;
    }
    element.value = value;
  }

  function factRows(items) {
    return items.map((item) => {
      const li = document.createElement('li');
      const row = htmlText('div', '', 'fact-row');
      row.append(htmlText('strong', item.name + (item.quantity ? ' × ' + item.quantity : '')),
        htmlText('span', rub(item.unitMinor) + ' / место'));
      li.append(row, htmlText('span', (item.available ? 'Есть места. ' : 'Мест нет. ') + item.terms, 'source'),
        htmlText('span', item.source.name + ' · ' + item.source.id + ' · ' +
          item.source.version + ' · ' + time(item.source.updatedAt), 'source'));
      return li;
    });
  }

  function updateChildren(id, key, build) {
    const node = get(id);
    const signature = JSON.stringify(key);
    if (node.dataset.content !== signature) {
      node.replaceChildren(...build());
      node.dataset.content = signature;
    }
  }

  function renderDeal() {
    const card = state.card;
    visible('deal', !!card);
    if (!card) return;
    const { payment, snapshot } = card;
    const mayConfirm = !!card.approval && Number(card.approval.split('.')[0]) >= Date.now() && offerAllowed();
    write('order-number', card.number + ' · v' + card.version);
    write('total', rub(snapshot.amountMinor));
    updateChildren('facts', snapshot.items, () => factRows(snapshot.items));
    visible('conflict', snapshot.conflicts.length);
    updateChildren('conflict', snapshot.conflicts, () => snapshot.conflicts.map((item) =>
      htmlText('p', 'Сообщение #' + item.messageId + ' · ' + rub(item.amountMinor) + ' ' +
        (item.scope === 'unit' ? 'за место' : 'за заказ') + '. Прайс · ' + rub(item.expected) + '.')));
    visible('accept-line', mayConfirm && snapshot.conflicts.length);
    get('accept').checked = state.accepted;
    visible('confirm', mayConfirm);
    get('confirm').disabled = !!state.busy || (!!snapshot.conflicts.length && !state.accepted);
    write('confirm', state.busy === 'confirm' ? 'Создаём платёж…' : 'Подтвердить ' + rub(snapshot.amountMinor));
    write('payment', card.label);
    const paymentLine = get('payment');
    if (paymentLine.dataset.status !== card.status) paymentLine.dataset.status = card.status;
    visible('checked', !!payment?.id || !!payment?.operationId);
    write('checked', payment?.id ? (state.session?.mode === 'fixture' ? 'MCP стенда · ' : 'ЮKassa MCP · ') + payment.id + (payment.checked ? ' · ' + time(payment.checked) : '')
      : payment?.operationId ? 'Операция ' + payment.operationId : '');
    const next = card.status === 'draft' && !mayConfirm
      ? (offerAllowed() ? 'Разберите сообщение, чтобы обновить подтверждение.' : 'Тестовый платёж доступен в учебном чате.')
      : card.next;
    write('next', [payment?.reason && problems[payment.reason], next].filter(Boolean).join(' '));
    visible('payment-actions', !!payment && ['unknown', 'pending', 'waiting_for_capture', 'verifying'].includes(card.status));
    get('check').disabled = !!state.busy;
    visible('open-payment', !!payment?.url && offerAllowed());
    if (payment?.url && offerAllowed()) get('open-payment').href = payment.url;
    else get('open-payment').removeAttribute('href');
    visible('trace', !!card.journal.length);
    updateChildren('events', card.journal, () => card.journal.map((event) =>
      htmlText('li', [time(event.at), event.tool, event.result, event.ms === null ? null : event.ms + ' мс',
        event.operationId?.slice(0, 8), event.reason].filter(Boolean).join(' · '))));
  }

  function render() {
    replaceOptions(get('org'), state.session?.organizations.map(({ id, name, shopId }) =>
      [id, shopId ? name + ' · Shop ID ' + shopId : name]) || [['', 'Вход через настройки']], state.org);
    if (!state.session?.organizations.length) get('org').value = '';
    get('org').disabled = selectingOrg || !state.session?.organizations.length;
    const simulated = state.session?.mode === 'fixture';
    write('mode', simulated ? 'Симулятор' : (state.session ? 'Тест ЮKassa' : 'Тест'));
    write('provider', providers[state.session?.model] || 'Сделки');
    write('capture-hint', examplesAllowed()
      ? 'Выделите фразу в чате или выберите тестовый пример.'
      : 'Выделите фразу или разберите последнее видимое сообщение клиента.');
    visible('examples', examplesAllowed());
    get('example').options[0].textContent = state.session?.testExample ? 'Тестовое пробное занятие' : 'Заказ на двоих';
    get('sample-analyze').disabled = !state.org || !state.frame || !!state.busy;
    write('sample-analyze', state.busy === 'analyze' ? 'Разбираем пример…' : 'Разобрать пример');
    write('open-payment', simulated && (OT_CONFIG.telegramDemo || OT_CONFIG.remote) ? 'Открыть симулятор' : 'Открыть оплату');
    write('chat', state.frame?.title || 'Откройте переписку');
    const orderOptions = [['', 'Автовыбор'], ...state.orders.map((order) => [
      order.id, order.number + ' · ' + order.title + (labels[order.status] ? ' · ' + labels[order.status] : '')
    ]), ['new', 'Новый заказ']];
    replaceOptions(get('order'), orderOptions, state.selection);
    get('order').disabled = !state.frame || !state.org;
    const source = state.captured;
    write('capture', source);
    visible('capture', !!source);
    visible('capture-hint', !source);
    const error = state.error || readyError;
    write('error', error);
    visible('error', !!error);
    const reason = state.analysis?.reason || '';
    write('reason', reason);
    visible('reason', !!reason);
    const quoted = state.analysis?.facts || [];
    visible('quote-facts', !!quoted.length);
    updateChildren('quote-facts', quoted, () => factRows(quoted));
    const needsKnowledge = state.session?.mode === 'live' && !state.knowledge?.ready;
    visible('knowledge-gate', !!state.frame && (!state.session || needsKnowledge));
    write('knowledge-gate-title', !state.session ? 'Войдите в Watson.ai' : 'База магазина');
    write('knowledge-gate-hint', !state.session ? 'Откройте настройки, чтобы войти и выбрать магазин.'
      : state.knowledge ? 'Добавьте или включите источники компании в настройках.' : 'Проверяем базу выбранного магазина…');
    const sourceNames = state.knowledge?.sourceNames || [];
    visible('knowledge-sources', !!sourceNames.length);
    updateChildren('source-names', sourceNames, () => sourceNames.map((name) => htmlText('li', name)));
    get('analyze').disabled = !state.org || !state.frame || !!state.busy || needsKnowledge;
    get('sample-analyze').disabled ||= needsKnowledge;
    write('analyze', state.busy === 'auto' ? 'Готовим ответ…'
      : state.busy === 'analyze' ? 'Разбираем сообщение…' : 'Разобрать сообщение');
    const assistant = !!state.session?.assistant;
    visible('pick-file', assistant);
    visible('assistant-actions', assistant);
    for (const id of ['pick-file', 'read-history', 'read-media', 'analyze-attachment']) {
      get(id).disabled = !state.org || !state.frame || !!state.busy || needsKnowledge;
    }
    write('pick-file', state.busy === 'attachment' ? 'Читаем…' : 'Файл');
    write('read-history', state.busy === 'history' ? 'Смотрим историю…' : 'По истории');
    visible('assistant-result', !!state.assistant);
    write('assistant-title', state.assistant?.kind === 'history' ? 'Рекомендация' : 'Содержание вложения');
    write('assistant-summary', state.assistant?.summary || '');
    write('assistant-next', state.assistant?.recommendation || '');
    visible('assistant-next', !!state.assistant?.recommendation);
    const hasText = state.assistant?.kind === 'attachment' && !!state.assistant.text;
    for (const id of ['attachment-text-label', 'attachment-text', 'analyze-attachment']) visible(id, hasText);
    panel.setAttribute('aria-busy', String(!!state.busy));
    renderDeal();
    const draft = followDraft();
    write('draft', draft);
    visible('draft-section', !!draft);
    get('insert').disabled = !state.frame?.composer || !offerAllowed() || !!state.busy;
    get('copy').disabled = !offerAllowed() && !!state.card?.payment?.url;
    write('notice', state.message || (simulated
      ? (state.session.checkout === 'hosted' ? 'Платёж проходит в симуляторе HTTPS-стенда.'
        : OT_CONFIG.remote ? 'Симулятор оплаты открывается на компьютере стенда.'
        : OT_CONFIG.telegramDemo ? 'Локальная тестовая оплата. Ссылка работает на этом Mac.' : 'Платёжный симулятор. Ответ отправляет менеджер.')
      : 'Ответ отправляет менеджер.'));
  }

  function clear({ keepFrame = false } = {}) {
    state.epoch += 1;
    Object.assign(state, { orders: [], card: null, analysis: null, assistant: null, knowledge: null, captured: '', selection: '',
      error: '', busy: '', accepted: false, message: '' });
    if (!keepFrame) state.frame = null;
    announce('');
    queuedSelection = null;
  }

  function updateFrame() {
    const frame = adapter.current();
    if (state.frame?.key !== frame?.key || state.frame?.list !== frame?.list) {
      clear();
      state.frame = frame;
      watchIncoming(frame);
      render();
      lastSync = 0;
    } else {
      state.frame = frame;
    }
    return frame;
  }

  function stillHere(epoch, frame) {
    const now = adapter.current();
    return state.opened && state.epoch === epoch && now?.key === frame.key && now.list === frame.list;
  }

  async function grant(verb, task) {
    const frame = updateFrame();
    if (!frame || !state.org || state.busy) return;
    const epoch = state.epoch;
    const org = state.org;
    state.error = '';
    state.message = '';
    state.busy = verb;
    render();
    try {
      const chat = await adapter.chatHash(frame.key);
      if (stillHere(epoch, frame)) await task({ org, chat, frame, epoch });
    } catch (error) {
      if (stillHere(epoch, frame)) {
        state.error = error.message;
        if (error.code === 'stale_order' && state.card) state.card.approval = null;
      }
    } finally {
      if (state.epoch === epoch) {
        state.busy = '';
        render();
        void sync(true);
        queueMicrotask(() => void processIncoming());
      }
    }
  }

  function showCard(card) {
    if (card && state.analysis?.card?.id === card.id && state.analysis.card.status !== card.status) {
      state.analysis = null;
    }
    if (state.card?.id !== card?.id || state.card?.version !== card?.version) state.accepted = false;
    else if (card?.status === 'draft' && !card.approval) card.approval = state.card.approval;
    state.card = card;
    if (card?.payment?.completion && card.status === 'succeeded') void celebrate(card.payment.completion);
  }

  async function celebrate(id) {
    const frame = state.frame;
    const epoch = state.epoch;
    if (!frame || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    const result = await rpc({ kind: 'celebrate', id, href: location.href });
    if (result?.data && stillHere(epoch, frame) && document.visibilityState === 'visible') {
      announce('Сделка завершена');
      globalThis.otmetkaCelebrate(frame.list, () => stillHere(epoch, frame));
    }
  }

  function applySession(session) {
    const org = session.organizations.some(({ id }) => id === session.selectedOrg)
      ? session.selectedOrg : session.organizations[0]?.id || '';
    if (org !== state.org || session.id !== state.session?.id || session.mode !== state.session?.mode) clear({ keepFrame: true });
    state.session = session;
    state.org = org;
    readyError = '';
  }

  async function refreshSession() {
    const revision = ++sessionRevision;
    try {
      const session = await api('/api/session');
      if (revision !== sessionRevision) return;
      applySession(session);
    } catch (error) {
      if (revision !== sessionRevision) return;
      if (state.session) clear({ keepFrame: true });
      state.session = null;
      state.org = '';
      readyError = error.message;
    }
    render();
    void sync(true);
  }

  async function sync(force = false) {
    if (!state.opened || state.busy || syncing || document.visibilityState !== 'visible') return;
    const frame = updateFrame();
    const epoch = state.epoch;
    if (!state.org || !frame || (!force && performance.now() - lastSync < 2100)) return;
    syncing = true;
    lastSync = performance.now();
    const selection = state.selection;
    try {
      const chat = await adapter.chatHash(frame.key);
      if (!stillHere(epoch, frame)) return;
      const response = await api('/api/context', { chat, org: state.org,
        ...(selection && selection !== 'new' && { orderId: selection }) });
      if (!stillHere(epoch, frame) || state.busy || state.selection !== selection) return;
      state.orders = response.orders;
      state.knowledge = response.knowledge ?? null;
      if (selection !== 'new') showCard(response.card);
      readyError = '';
    } catch (error) {
      if (stillHere(epoch, frame)) readyError = error.message;
    } finally {
      syncing = false;
      render();
    }
  }

  function luminance(color) {
    const canvas = document.createElement('canvas');
    const cx = canvas.getContext('2d', { willReadFrequently: true });
    if (!cx) return 0;
    cx.fillStyle = color.trim();
    cx.fillRect(0, 0, 1, 1);
    const rgb = [...cx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
      const c = value / 255;
      return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
    });
    return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
  }

  function syncTheme() {
    const theme = adapter.theme();
    const key = JSON.stringify(theme);
    if (key === state.palette) return;
    state.palette = key;
    root.dataset.scheme = theme.scheme;
    root.removeAttribute('style');
    for (const [name, value] of Object.entries(theme)) if (name !== 'scheme') root.style.setProperty('--' + name, value);
    const computed = getComputedStyle(root);
    const ink = luminance(computed.getPropertyValue('--ink'));
    const accent = luminance(computed.getPropertyValue('--accent'));
    if ((Math.max(ink, accent) + .05) / (Math.min(ink, accent) + .05) < 4.5) {
      root.style.setProperty('--ink', accent > .18 ? '#000000' : '#ffffff');
      theme.ink = root.style.getPropertyValue('--ink');
    }
    void rpc({ kind: 'theme', theme });
  }

  function dock(open, animated = false) {
    const style = getComputedStyle(panel);
    const reserved = open ? panel.offsetWidth + Math.round(parseFloat(style.right) * 2) : 0;
    const timing = animated && !reducedMotion.matches ? {
      duration: parseFloat(style.getPropertyValue(open ? '--panel-open' : '--panel-close')),
      easing: style.getPropertyValue('--arrival').trim()
    } : undefined;
    adapter.dock(open, reserved, timing);
  }

  function toggle(open, focus = true) {
    autoOpen = false;
    if (open === state.opened) return;
    state.opened = open;
    get('open').hidden = open;
    get('open').setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    panel.inert = !open;
    dock(open, true);
    if (open) {
      watchIncoming(updateFrame());
      if (focus) get('close').focus({ preventScroll: true });
      void refreshSession();
    } else {
      state.epoch += 1;
      state.busy = '';
      watchIncoming(null);
      get('open').focus({ preventScroll: true });
    }
  }

  get('settings').addEventListener('click', () => void rpc({ kind: 'openOptions' }));
  get('open').addEventListener('click', () => toggle(true));
  get('close').addEventListener('click', () => toggle(false));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); toggle(false); }
  });
  get('org').addEventListener('change', async (event) => {
    const org = event.target.value;
    if (selectingOrg) return;
    selectingOrg = true;
    clear({ keepFrame: true });
    state.busy = 'org';
    render();
    const result = await rpc({ kind: 'selectOrg', org });
    selectingOrg = false;
    if (state.busy === 'org') state.busy = '';
    if (result?.data) {
      ++sessionRevision;
      applySession(result.data);
    } else readyError = result?.message || 'Не удалось выбрать магазин.';
    render();
    void sync(true);
  });
  get('order').addEventListener('change', (event) => {
    state.epoch += 1;
    state.selection = event.target.value;
    Object.assign(state, { card: null, accepted: false, analysis: null, error: '', busy: '', message: '' });
    render();
    void sync(true);
  });
  get('analyze').addEventListener('pointerdown', () => { queuedSelection = adapter.selection(updateFrame()); });
  function analyze(example = null, automatic = null) {
    return grant(automatic ? 'auto' : 'analyze', async ({ org, chat, frame, epoch }) => {
      const sample = example ? { id: 'example-' + crypto.randomUUID(), text: example } : null;
      const data = automatic || (sample ? { messages: [sample], targetId: sample.id, text: sample.text }
        : adapter.capture(frame, queuedSelection || adapter.selection(frame), get('neighbor').checked));
      queuedSelection = null;
      if (!data) throw new Error('В текущем диалоге нет видимого сообщения. Выделите текст или прокрутите чат.');
      state.captured = data.text;
      state.analysis = null;
      render();
      const orderId = state.selection === 'new' ? null : state.selection;
      const result = await api('/api/analyze', { org, chat, targetId: data.targetId, messages: data.messages,
        ...(automatic && { auto: true }),
        ...(orderId && { orderId }), ...(state.selection === 'new' && { separate: true }) });
      if (!stillHere(epoch, frame)) return;
      state.analysis = result;
      if (result.card) {
        if (!state.orders.some((item) => item.id === result.card.id)) {
          state.orders.push({ id: result.card.id, number: result.card.number,
            title: result.card.snapshot.items.map(({ name }) => name).join(', '), status: result.card.status });
        }
        state.selection = result.card.id;
        showCard(result.card);
      } else if (result.action === 'choose_order') {
        get('order').focus({ preventScroll: true });
      }
      if (automatic && stillHere(epoch, frame) && offerAllowed()) {
        const draft = result.card?.draft || result.draft ||
          (result.action === 'clarify' ? result.reason : '');
        if (draft && (await rpc({ kind:'active', href:location.href }))?.data && stillHere(epoch, frame)) {
          state.message = adapter.insert(frame, draft) || 'Черновик готов в поле ответа.';
        }
      }
      announce(result.reason || '');
    });
  }
  function watchIncoming(frame) {
    if (automaticFrame?.list === frame?.list) return;
    incomingObserver.disconnect();
    automaticFrame = frame;
    latestIncomingId = frame ? adapter.latestIncoming(frame)?.targetId : undefined;
    if (frame) incomingObserver.observe(frame.list, { childList: true, subtree: true });
  }

  function processIncoming() {
    if (!state.opened || !automaticFrame || !state.knowledge?.ready || !state.knowledge.autoDraft ||
        state.busy || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    const data = adapter.latestIncoming(automaticFrame);
    if (!data || latestIncomingId === data.targetId) return;
    if (latestIncomingId && /^\d+$/.test(latestIncomingId) && /^\d+$/.test(data.targetId) &&
        BigInt(data.targetId) <= BigInt(latestIncomingId)) return;
    latestIncomingId = data.targetId;
    return analyze(null, data);
  }
  get('analyze').addEventListener('click', () => void analyze());
  get('pick-file').addEventListener('click', () => get('chat-file').click());
  get('chat-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) void readAttachment(() => globalThis.watsonAttachments.prepare(file));
  });
  get('read-media').addEventListener('click', () => {
    const media = adapter.attachment(updateFrame());
    if (media) void readAttachment(() => globalThis.watsonAttachments.fromChat(media));
    else {
      state.message = 'Выберите файл или прокрутите до вложения.';
      announce(state.message);
      render();
    }
  });
  function readAttachment(prepare) {
    return grant('attachment', async ({ org, chat, frame, epoch }) => {
      const attachment = await Promise.resolve().then(prepare).catch(() => null);
      if (!attachment || !stillHere(epoch, frame)) return;
      const result = await api('/api/attachment', { org, chat, attachment });
      if (!stillHere(epoch, frame) || !(result.text || result.summary)) return;
      state.assistant = { kind: 'attachment', ...result };
      get('attachment-text').value = result.text;
      announce('Вложение разобрано');
    });
  }
  get('analyze-attachment').addEventListener('click', () => {
    const text = get('attachment-text').value.trim();
    if (text) void analyze(text);
  });
  get('read-history').addEventListener('click', () => void grant('history', async ({ org, chat, frame, epoch }) => {
    const messages = adapter.history(frame);
    if (!messages.length) throw new Error('В загруженной истории пока нет текста.');
    const result = await api('/api/recommendations', { org, chat, messages });
    if (!stillHere(epoch, frame)) return;
    state.analysis = null;
    state.assistant = { kind: 'history', ...result, draft: result.draft.replace(/https?:\/\/[^\s]+/gi, '') };
    announce('Рекомендация готова');
  }));
  get('sample-analyze').addEventListener('click', () => {
    if (!examplesAllowed()) return;
    const example = get('example').value;
    void analyze((example === 'purchase' && state.session?.testExample) || examples[example]);
  });
  get('accept').addEventListener('change', (event) => { state.accepted = event.target.checked; render(); });
  get('confirm').addEventListener('click', () => void grant('confirm', async ({ org, chat, frame, epoch }) => {
    if (!state.card?.approval || !offerAllowed()) return;
    const { id, version, approval } = state.card;
    const result = await api('/api/confirm', { org, chat, orderId: id, version, approval, accepted: state.accepted });
    if (!stillHere(epoch, frame)) return;
    state.analysis = null;
    showCard(result);
    if (result.status !== 'succeeded') announce(result.label);
  }));
  get('check').addEventListener('click', () => void grant('check', async ({ org, chat, frame, epoch }) => {
    if (!state.card?.id) return;
    const result = await api('/api/check', { org, chat, orderId: state.card.id });
    if (!stillHere(epoch, frame)) return;
    state.analysis = null;
    showCard(result);
    if (result.status !== 'succeeded') announce(result.label);
  }));

  get('insert').addEventListener('click', async () => {
    const frame = state.frame;
    const epoch = state.epoch;
    const draft = followDraft();
    if (!frame || !draft || !offerAllowed() || !stillHere(epoch, frame)) return;
    const result = await rpc({ kind: 'active', href: location.href });
    if (!result?.data || !stillHere(epoch, frame)) return;
    state.message = adapter.insert(frame, draft) || 'Черновик в поле ввода. Проверьте и отправьте его из чата.';
    announce(state.message);
    render();
  });
  get('copy').addEventListener('click', async () => {
    const text = followDraft();
    if (!text || get('copy').disabled) return;
    try {
      await navigator.clipboard.writeText(text);
      state.message = 'Черновик скопирован.';
    } catch {
      const input = document.createElement('textarea');
      input.value = text;
      input.className = 'sr';
      root.append(input);
      input.select();
      state.message = document.execCommand('copy') ? 'Черновик скопирован.' : 'Выделите текст черновика и скопируйте вручную.';
      input.remove();
      get('copy').focus({ preventScroll: true });
    }
    announce(state.message);
    render();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.kind === 'toggle') toggle(!state.opened);
    if (message?.kind === 'sessionChanged' && state.opened) void refreshSession();
  });
  css.addEventListener('load', syncTheme, { once: true });
  const themeObserver = new MutationObserver(syncTheme);
  for (const node of [document.documentElement, document.body]) {
    themeObserver.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
  }
  window.addEventListener('resize', () => dock(state.opened));
  window.addEventListener('focus', () => { if (state.opened && !state.busy) void refreshSession(); });
  window.addEventListener('hashchange', () => { if (state.opened) { updateFrame(); void sync(true); } });
  window.addEventListener('pagehide', () => adapter.dock(false, 0));
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    syncTheme();
    if (autoOpen && adapter.current()) toggle(true, false);
    if (state.opened) {
      void processIncoming();
      void sync();
    }
  }, 750);
  render();
})();
