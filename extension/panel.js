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
    <button class="launcher" id="open" type="button" aria-expanded="false" aria-controls="panel"><span class="mark" aria-hidden="true"></span>Watson.ai<span id="launcher-contact" class="launcher-contact" aria-hidden="true" hidden>Первый контакт</span></button>
    <aside class="panel" id="panel" aria-labelledby="brand" hidden inert>
      <header class="bar">
        <span class="mark" aria-hidden="true"></span>
        <div class="brand" id="brand">Watson.ai</div>
        <div class="toolbar">
          <button class="icon settings" id="settings" type="button" aria-label="Настройки" title="Настройки"></button>
          <button class="icon close" id="close" type="button" aria-label="Закрыть панель"></button>
        </div>
      </header>
      <div class="context" id="session-context" hidden>
        <div class="business">
          <label for="org" class="sr">Бизнес</label><select class="field" id="org"><option value="">Вход сотрудника</option></select>
        </div>
        <span class="mode-badge" id="mode">Тест</span>
      </div>
      <div class="panel-tabs" id="panel-tabs" role="tablist" aria-label="Разделы Watson.ai" data-tab="order" hidden>
        <button id="tab-order" type="button" role="tab" aria-selected="true" aria-controls="view-order">Заказ</button>
        <button id="tab-history" type="button" role="tab" aria-selected="false" aria-controls="view-history" tabindex="-1">История</button>
        <button id="tab-draft" type="button" role="tab" aria-selected="false" aria-controls="view-draft" tabindex="-1">Черновик</button>
      </div>
      <div class="scroll">
        <p class="error" id="error" role="alert" hidden></p>
        <div class="tab-view" id="view-order" role="tabpanel" aria-labelledby="tab-order" tabindex="0">
          <section class="section message-preview" id="message-preview" aria-labelledby="source-heading">
            <h2 id="source-heading">Сообщение</h2>
            <p class="muted" id="capture-hint">Откройте диалог в Telegram.</p>
            <blockquote class="input-fragment" id="capture" hidden></blockquote>
          </section>
          <div id="knowledge-gate" class="knowledge-gate" hidden>
            <div class="knowledge-gate-copy"><strong id="knowledge-gate-title"></strong><p id="knowledge-gate-hint"></p></div>
            <button type="button" class="action primary" id="knowledge-action" hidden>Войти</button>
          </div>
          <section class="section contact-proposal" id="outreach" aria-labelledby="outreach-heading" hidden>
            <h2 id="outreach-heading">Первое сообщение</h2>
            <p class="muted" id="outreach-status" role="status" hidden></p>
            <p class="draft" id="outreach-draft" hidden></p>
            <p class="source" id="outreach-sources" hidden></p>
            <details class="trace" id="outreach-call" hidden>
              <summary>Начало звонка</summary>
              <p class="draft" id="call-opening"></p>
            </details>
          </section>
          <section class="section" id="deal" aria-labelledby="order-heading" hidden>
            <div class="row-between order-head"><h2 id="order-heading">Заказ</h2><p id="payment" class="payment-line"></p></div>
            <ul id="facts" class="facts"></ul>
            <p class="settled-total" id="settled-total" hidden></p>
            <div id="conflict" class="conflict" hidden></div>
            <label class="checkrow" id="accept-line" hidden><input type="checkbox" id="accept"><strong>Покупатель согласовал актуальную сумму</strong></label>
            <div class="row" id="payment-actions" hidden>
              <button type="button" class="action" id="check">Проверить статус</button>
              <a class="action" id="open-payment" target="_blank" rel="noopener noreferrer" hidden>Открыть оплату</a>
            </div>
          </section>
          <p id="next" class="order-next muted" hidden></p>
          <div class="row order-draft-actions" id="order-draft-actions" hidden>
            <button type="button" class="action primary" id="insert">Вставить в чат</button>
          </div>
          <details class="order-tools" id="order-tools" data-compact="false" open>
            <summary>Действия с сообщением</summary>
            <section class="section" id="source-section" aria-label="Разбор сообщения">
              <div class="row source-actions">
                <button type="button" class="primary action" id="analyze">Разобрать сообщение</button>
                <button type="button" class="action attach" id="read-media" aria-label="Вложение из чата" hidden>Из чата</button>
                <button type="button" class="action attach" id="pick-file" hidden>Файл</button>
                <input id="chat-file" type="file" hidden>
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
            </section>
          </details>
          <p id="reason" class="order-next muted" hidden></p>
          <ul id="quote-facts" class="facts quote-facts" aria-label="Данные каталога" hidden></ul>
          <div id="attachment-section">
            <div id="assistant-result" class="assistant-result" hidden>
              <h2 id="assistant-title">Рекомендация</h2>
              <p id="assistant-summary"></p>
              <p id="assistant-next"></p>
              <label id="attachment-text-label" for="attachment-text" hidden>Текст вложения</label>
              <textarea id="attachment-text" class="field" rows="3" maxlength="800" hidden></textarea>
              <button type="button" class="action" id="analyze-attachment" hidden>Разобрать текст</button>
            </div>
          </div>
        </div>
        <div class="tab-view" id="view-history" role="tabpanel" aria-labelledby="tab-history" tabindex="0" hidden>
          <section class="section stack">
            <h2>История</h2>
            <label class="muted" for="order">Заказы в этом чате</label>
            <select id="order" class="field"><option value="">Автовыбор</option></select>
            <div class="row" id="history-actions" hidden>
              <button type="button" class="action" id="read-history">Разобрать историю</button>
            </div>
            <div id="history-assistant"></div>
            <div class="row-between order-meta" id="order-meta" hidden>
              <span id="order-number" class="tiny"></span>
              <p id="checked" class="tiny" hidden></p>
            </div>
            <details class="trace" id="trace" open hidden><summary>Журнал сделки</summary><ol id="events"></ol></details>
          </section>
        </div>
        <div class="tab-view" id="view-draft" role="tabpanel" aria-labelledby="tab-draft" tabindex="0" hidden>
          <section class="section stack" aria-labelledby="draft-heading">
            <h2 id="draft-heading">Черновик ответа</h2>
            <p id="draft-empty" class="muted"></p>
            <div id="draft-section" class="stack" hidden>
              <p id="draft" class="draft"></p>
              <div class="row" id="draft-actions">
                <button type="button" class="action" id="copy">Копировать</button>
              </div>
            </div>
          </section>
        </div>
      </div>
      <div class="notice" id="notice" hidden></div>
      <footer class="confirmation" id="confirmation" hidden>
        <strong id="total" class="amount"></strong>
        <button type="button" class="primary action" id="confirm" hidden>Подтвердить</button>
      </footer>
      <span class="sr" id="live" role="status" aria-live="polite"></span>
    </aside>`;
  shadow.append(root);
  document.body.append(host);

  const get = (id) => shadow.getElementById(id);
  const panel = get('panel');
  const tabs = get('panel-tabs');
  const tabNames = ['order', 'history', 'draft'];
  const state = {
    opened: false, epoch: 0, session: null, org: '', frame: null, orders: [], selection: '',
    card: null, analysis: null, assistant: null, knowledge: null, outreach: null, captured: '', error: '', busy: '', message: '', palette: '', accepted: false
  };
  const labels = { draft: 'Черновик', pending: 'Ожидает оплату', succeeded: 'Оплачен', canceled: 'Отменён', unknown: 'Уточняется' };
  const examples = {
    purchase: 'Берём «Стандарт» на двоих, пришлите ссылку.',
    resend: 'Скиньте ссылку ещё раз, пожалуйста.',
    status: 'Я уже оплатила. Деньги дошли?',
    conflict: 'Берём «Стандарт» на двоих. Вы обещали 1 800 ₽ за место. Пришлите ссылку.'
  };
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
  let contextRevision = 0;
  let readyError = '';
  let lastSync = 0;
  let autoOpen = OT_CONFIG.telegramDemo && !adapter.fixture;
  let announcing = '';
  let latestIncomingId;
  let automaticFrame;
  let closedProbe;
  let previewFrame;
  const dismissedOutreachChats = new Set();
  const incomingObserver = new MutationObserver(() => {
    schedulePreview();
    refreshOutreachDisplay();
    void processIncoming();
  });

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

  function knowledgeUsable() {
    return !!(state.knowledge?.ready && state.knowledge.sourceNames?.length);
  }

  function outreachScope() {
    if (!state.opened || !state.org || selectingOrg || !knowledgeUsable() || state.orders.length ||
        state.card || state.analysis || state.assistant || !adapter.isEmptyDirect(state.frame)) return '';
    return JSON.stringify([state.org, state.frame.key, state.knowledge.revision ?? state.knowledge.sourceNames]);
  }

  function outreachForDisplay() {
    const outreach = state.outreach;
    return outreach && outreach.status !== 'skipped' && outreach.scope === outreachScope() ? outreach : null;
  }

  function refreshOutreachDisplay() {
    if (!state.outreach) return;
    if (adapter.hasChatHistory(state.frame)) state.outreach.status = 'skipped';
    if (!get('outreach').hidden && !outreachForDisplay()) render();
  }

  function followDraft(outreach = outreachForDisplay()) {
    if (state.analysis?.draft) return state.analysis.draft;
    if (state.assistant?.kind === 'history' && state.assistant.draft) return state.assistant.draft;
    return state.card?.draft || outreach?.draft || '';
  }

  function updateLauncher() {
    const frame = !state.opened && document.visibilityState === 'visible' && document.hasFocus() && adapter.current();
    const empty = frame && adapter.isEmptyDirect(frame);
    const hint = empty && !!state.session && knowledgeUsable();
    visible('launcher-contact', hint);
    if (hint) get('open').setAttribute('aria-description', 'Открыть подсказку для первого сообщения');
    else get('open').removeAttribute('aria-description');
    if (closedProbe?.key !== adapter.routeKey()) closedProbe = null;
    if (empty && !closedProbe && !dismissedOutreachChats.has(frame.key)) void prepareClosedOutreach(frame);
  }

  async function prepareClosedOutreach(frame) {
    const probe = { key: frame.key };
    closedProbe = probe;
    const current = () => {
      if (state.opened || selectingOrg || closedProbe !== probe || dismissedOutreachChats.has(frame.key) ||
          document.visibilityState !== 'visible' || !document.hasFocus()) return false;
      const active = adapter.current();
      return active?.key === frame.key && active.list === frame.list && adapter.isEmptyDirect(active);
    };
    try {
      if (!(await rpc({ kind: 'active', href: location.href }))?.data || !current()) return;
      const session = await api('/api/session');
      if (!session || !current()) return;
      const org = sessionOrg(session);
      if (!org) return;
      const chat = await adapter.chatHash(frame.key);
      if (!current()) return;
      const response = await api('/api/context', { org, chat });
      if (!response?.knowledge?.ready || !response.knowledge.sourceNames?.length ||
          !Array.isArray(response.orders) || response.orders.length || response.card ||
          !current() || !(await rpc({ kind: 'active', href: location.href }))?.data || !current()) return;
      applySession(session);
      state.frame = frame;
      state.orders = response.orders;
      state.knowledge = response.knowledge;
      lastSync = performance.now();
      toggle(true, { focus: false, refresh: false });
    } catch {
      // The launcher stays available when the account or shop cannot be checked.
    } finally {
      if (closedProbe === probe && !state.opened && !current()) closedProbe = null;
    }
  }

  function renderOutreach(outreach) {
    const { status, draft, callOpening, sources } = outreach || {};
    visible('outreach', !!outreach);
    visible('message-preview', !outreach);
    visible('outreach-status', status === 'loading' || status === 'failed');
    write('outreach-status', status === 'loading' ? 'Готовим черновик по базе магазина…' : 'Черновик сейчас недоступен.');
    visible('outreach-draft', !!draft);
    write('outreach-draft', draft || '');
    visible('outreach-call', !!callOpening);
    write('call-opening', callOpening || '');
    visible('outreach-sources', !!sources?.length);
    write('outreach-sources', sources?.length ? 'Источники · ' + sources.join(' · ') : '');
    const call = get('outreach-call');
    const scope = outreach?.scope || '';
    if (call.dataset.scope !== scope) {
      call.open = false;
      call.dataset.scope = scope;
    }
    write('draft-heading', draft ? 'Первое сообщение' : 'Черновик ответа');
    write('insert', draft ? 'Вставить в Telegram' : 'Вставить в чат');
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
      li.className = 'catalog-item';
      const details = htmlText('details', '', 'trace catalog-details');
      details.append(
        htmlText('summary', item.source.name),
        htmlText('p', (item.available ? 'Есть места. ' : 'Мест нет. ') + item.terms, 'source'),
        htmlText('p', item.source.id + ' · ' + item.source.version + ' · ' + time(item.source.updatedAt), 'source')
      );
      const price = htmlText('div', '', 'catalog-price');
      price.append(htmlText('span', 'Цена из каталога'),
        htmlText('strong', rub(item.unitMinor) + (item.quantity === 1 ? '' : ' / место')));
      li.append(htmlText('strong', item.name + (item.quantity ? ' × ' + item.quantity : ''), 'catalog-item-name'), price, details);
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

  function compactTools(compact) {
    const tools = get('order-tools');
    if (tools.dataset.compact === String(compact)) return;
    tools.dataset.compact = String(compact);
    tools.open = !compact;
  }

  function selectTab(name, focus = false) {
    tabs.dataset.tab = name;
    for (const candidate of tabNames) {
      const active = name === candidate;
      const button = get('tab-' + candidate);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      visible('view-' + candidate, active);
    }
    tabs.nextElementSibling.scrollTop = 0;
    renderTabActions(!!followDraft());
    if (focus) get('tab-' + name).focus({ preventScroll: true });
  }

  function renderTabActions(hasDraft) {
    const order = tabs.dataset.tab === 'order';
    const draft = tabs.dataset.tab === 'draft';
    const confirmable = !get('confirm').hidden;
    visible('confirmation', order && confirmable);
    const target = get(draft ? 'draft-actions' : 'order-draft-actions');
    const insert = get('insert');
    if (insert.parentElement !== target) target.prepend(insert);
    visible('order-draft-actions', order && hasDraft && !confirmable);
  }

  function renderDeal() {
    const card = state.card;
    visible('deal', !!card);
    visible('order-meta', !!card);
    const mayConfirm = !!card?.approval && Number(card.approval.split('.')[0]) >= Date.now() && offerAllowed();
    visible('confirm', mayConfirm);
    visible('next', !!card);
    visible('trace', !!card?.journal.length);
    if (!card) return;
    const { payment, snapshot } = card;
    write('order-number', card.number + ' · v' + card.version);
    write('total', rub(snapshot.amountMinor));
    visible('settled-total', !mayConfirm);
    write('settled-total', 'Итого ' + rub(snapshot.amountMinor));
    updateChildren('facts', snapshot.items, () => factRows(snapshot.items));
    visible('conflict', snapshot.conflicts.length);
    updateChildren('conflict', snapshot.conflicts, () => snapshot.conflicts.map((item) =>
      htmlText('p', 'Сообщение #' + item.messageId + ' · ' + rub(item.amountMinor) + ' ' +
        (item.scope === 'unit' ? 'за место' : 'за заказ') + '. Прайс · ' + rub(item.expected) + '.')));
    visible('accept-line', mayConfirm && snapshot.conflicts.length);
    get('accept').checked = state.accepted;
    get('confirm').disabled = !!state.busy || (!!snapshot.conflicts.length && !state.accepted);
    const confirmLabel = state.busy === 'confirm' ? 'Создаём платёж…' : 'Подтвердить';
    write('confirm', confirmLabel);
    get('confirm').setAttribute('aria-label', state.busy === 'confirm' ? confirmLabel : confirmLabel + ' ' + rub(snapshot.amountMinor));
    write('payment', mayConfirm ? 'К подтверждению' : card.label);
    const paymentLine = get('payment');
    if (paymentLine.dataset.status !== card.status) paymentLine.dataset.status = card.status;
    visible('checked', !!payment?.id || !!payment?.operationId);
    write('checked', payment?.id ? (state.session?.mode === 'fixture' ? 'MCP стенда · ' : 'ЮKassa MCP · ') + payment.id + (payment.checked ? ' · ' + time(payment.checked) : '')
      : payment?.operationId ? 'Операция ' + payment.operationId : '');
    let next = card.next;
    if (mayConfirm && !snapshot.conflicts.length) next = 'Ссылка появится в черновике.';
    if (card.status === 'draft' && !mayConfirm) {
      next = offerAllowed() ? 'Разберите сообщение, чтобы обновить подтверждение.' : 'Тестовый платёж доступен в учебном чате.';
    }
    write('next', [payment?.reason && problems[payment.reason], next].filter(Boolean).join(' '));
    visible('payment-actions', !!payment && ['unknown', 'pending', 'waiting_for_capture', 'verifying'].includes(card.status));
    get('check').disabled = !!state.busy;
    visible('open-payment', !!payment?.url && offerAllowed());
    if (payment?.url && offerAllowed()) get('open-payment').href = payment.url;
    else get('open-payment').removeAttribute('href');
    updateChildren('events', card.journal, () => card.journal.map((event) =>
      htmlText('li', [time(event.at), event.tool, event.result, event.ms === null ? null : event.ms + ' мс',
        event.operationId?.slice(0, 8), event.reason].filter(Boolean).join(' · '))));
  }

  function renderPreview() {
    const frame = state.opened && state.frame;
    const selected = frame && adapter.selection(frame);
    const preview = frame && adapter.preview?.(frame, selected);
    const assistant = !!state.session?.assistant;
    const blocked = !state.org || !frame || !!state.busy || (state.session?.mode === 'live' && !state.knowledge?.ready);
    const media = frame && assistant && adapter.attachment(frame, selected);
    const source = state.captured || preview?.text || '';
    const hint = !frame ? (adapter.routeKey() ? 'Открываем переписку…' : 'Откройте диалог в Telegram.')
      : preview?.kind === 'media' ? (media ? 'В чате видно вложение. Его можно открыть кнопкой «Из чата».' : 'В чате видно вложение.')
        : preview?.kind === 'outgoing' ? 'Выделите фразу в своём сообщении.'
          : preview?.kind === 'empty' ? 'Здесь ещё нет сообщений.'
            : 'На экране нет читаемого текста. Прокрутите чат или выделите фразу.';
    write('source-heading', selected?.text && !state.captured ? 'Выделенный текст' : 'Сообщение');
    write('capture', source);
    write('capture-hint', hint);
    visible('capture', !!source);
    visible('capture-hint', !source);
    visible('read-media', !!media);
    get('analyze').disabled = blocked || !preview?.text;
    get('read-media').disabled = blocked || !media;
    get('analyze').title = preview?.text ? '' : hint;
  }

  function schedulePreview() {
    if (!state.opened || previewFrame) return;
    previewFrame = requestAnimationFrame(() => {
      previewFrame = undefined;
      if (state.opened) renderPreview();
    });
  }

  function render() {
    const signedIn = !!state.session;
    const demoProfile = state.session?.profile?.provider === 'demo';
    replaceOptions(get('org'), state.session?.organizations.map(({ id, name, shopId }) =>
      [id, shopId && !demoProfile ? name + ' · Shop ID ' + shopId : name]) || [['', 'Вход через настройки']], state.org);
    if (!state.session?.organizations.length) get('org').value = '';
    get('org').disabled = selectingOrg || !state.session?.organizations.length;
    visible('session-context', signedIn);
    visible('panel-tabs', signedIn);
    visible('order-tools', signedIn && !!state.frame);
    const simulated = state.session?.mode === 'fixture';
    write('mode', demoProfile ? 'Демо' : simulated ? 'Симулятор' : (state.session ? 'Тест ЮKassa' : 'Тест'));
    visible('examples', examplesAllowed());
    get('example').options[0].textContent = state.session?.testExample ? 'Тестовое пробное занятие' : 'Заказ на двоих';
    get('sample-analyze').disabled = !state.org || !state.frame || !!state.busy;
    write('sample-analyze', state.busy === 'analyze' ? 'Разбираем пример…' : 'Разобрать пример');
    write('open-payment', simulated && (OT_CONFIG.telegramDemo || OT_CONFIG.remote) ? 'Открыть симулятор' : 'Открыть оплату');
    const orderOptions = [['', 'Автовыбор'], ...state.orders.map((order) => [
      order.id, order.number + ' · ' + order.title + (labels[order.status] ? ' · ' + labels[order.status] : '')
    ]), ['new', 'Новый заказ']];
    replaceOptions(get('order'), orderOptions, state.selection);
    get('order').disabled = !state.frame || !state.org;
    renderPreview();
    const error = state.error || readyError;
    write('error', error);
    visible('error', !!error);
    const reason = state.analysis?.reason || '';
    write('reason', reason);
    visible('reason', !!reason && !(state.analysis?.intent === 'purchase' && state.card?.approval && !state.card.snapshot.conflicts.length));
    const quoted = state.analysis?.facts || [];
    visible('quote-facts', !!quoted.length);
    updateChildren('quote-facts', quoted, () => factRows(quoted));
    const needsKnowledge = state.session?.mode === 'live' && !state.knowledge?.ready;
    const emptyDemo = demoProfile && state.knowledge && !state.knowledge.registered && !state.card;
    const emptyBase = !!(state.frame && (needsKnowledge || emptyDemo));
    visible('knowledge-gate', !signedIn || emptyBase);
    visible('knowledge-action', !signedIn || !!state.knowledge && emptyBase);
    write('knowledge-action', signedIn ? 'Настроить' : 'Войти');
    write('knowledge-gate-title', !signedIn ? 'Подключите магазин' : state.knowledge ? 'База пока пуста' : 'База магазина');
    write('knowledge-gate-hint', !signedIn ? 'Войдите, чтобы разбирать сообщения и собирать заказы.'
      : state.knowledge ? 'Добавьте источник компании.' : 'Проверяем подключение…');
    const sourceNames = state.knowledge?.sourceNames || [];
    visible('knowledge-sources', !!sourceNames.length);
    updateChildren('source-names', sourceNames, () => sourceNames.map((name) => htmlText('li', name)));
    get('sample-analyze').disabled ||= needsKnowledge;
    write('analyze', state.busy === 'auto' ? 'Готовим ответ…'
      : state.busy === 'analyze' ? 'Разбираем сообщение…' : 'Разобрать сообщение');
    const assistant = !!state.session?.assistant;
    visible('pick-file', assistant);
    visible('history-actions', assistant);
    for (const id of ['pick-file', 'read-history', 'analyze-attachment']) {
      get(id).disabled = !state.org || !state.frame || !!state.busy || needsKnowledge;
    }
    write('pick-file', state.busy === 'attachment' ? 'Читаем…' : 'Файл');
    write('read-history', state.busy === 'history' ? 'Смотрим историю…' : 'Разобрать историю');
    const result = get('assistant-result');
    const resultParent = get(state.assistant?.kind === 'history' ? 'history-assistant' : 'attachment-section');
    if (result.parentElement !== resultParent) resultParent.append(result);
    visible('assistant-result', !!state.assistant);
    write('assistant-title', state.assistant?.kind === 'history' ? 'Рекомендация' : 'Содержание вложения');
    write('assistant-summary', state.assistant?.summary || '');
    write('assistant-next', state.assistant?.recommendation || '');
    visible('assistant-next', !!state.assistant?.recommendation);
    const hasText = state.assistant?.kind === 'attachment' && !!state.assistant.text;
    for (const id of ['attachment-text-label', 'attachment-text', 'analyze-attachment']) visible(id, hasText);
    panel.setAttribute('aria-busy', String(!!state.busy));
    renderDeal();
    const outreach = outreachForDisplay();
    renderOutreach(outreach);
    compactTools(!get('confirm').hidden || !!outreach);
    const draft = followDraft(outreach);
    write('draft', draft);
    write('draft-empty', get('confirm').hidden ? 'Разберите сообщение, чтобы подготовить ответ.'
      : 'Подтвердите заказ, чтобы добавить в черновик ссылку на оплату.');
    visible('draft-empty', !draft);
    visible('draft-section', !!draft);
    renderTabActions(!!draft);
    get('insert').disabled = !state.frame?.composer || !offerAllowed() || !!state.busy;
    get('copy').disabled = !offerAllowed() && !!state.card?.payment?.url;
    const notice = state.message || (simulated && OT_CONFIG.remote && state.session.checkout !== 'hosted' && state.card?.payment?.url
      ? 'Симулятор оплаты открывается на компьютере стенда.' : '');
    write('notice', notice);
    visible('notice', !!notice);
  }

  function clear({ keepFrame = false } = {}) {
    state.epoch += 1;
    Object.assign(state, { orders: [], card: null, analysis: null, assistant: null, knowledge: null, outreach: null, captured: '', selection: '',
      error: '', busy: '', accepted: false, message: '' });
    selectTab('order');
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

  function sessionOrg(session) {
    return session.organizations.some(({ id }) => id === session.selectedOrg)
      ? session.selectedOrg : session.organizations[0]?.id || '';
  }

  function applySession(session) {
    const org = sessionOrg(session);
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
      readyError = error.code === 'access_key' ? '' : error.message;
    }
    render();
    void sync(true);
  }

  async function sync(force = false) {
    if (!state.opened || state.busy || syncing || document.visibilityState !== 'visible') return;
    const frame = updateFrame();
    const epoch = state.epoch;
    const revision = contextRevision;
    if (!state.org || !frame || (!force && performance.now() - lastSync < 2100)) return;
    syncing = true;
    lastSync = performance.now();
    const selection = state.selection;
    try {
      const chat = await adapter.chatHash(frame.key);
      if (!stillHere(epoch, frame)) return;
      const response = await api('/api/context', { chat, org: state.org,
        ...(selection && selection !== 'new' && { orderId: selection }) });
      if (!stillHere(epoch, frame) || revision !== contextRevision || state.busy || state.selection !== selection) return;
      state.orders = response.orders;
      state.knowledge = response.knowledge ?? null;
      if (selection !== 'new') showCard(response.card);
      readyError = '';
    } catch (error) {
      if (stillHere(epoch, frame) && revision === contextRevision) readyError = error.message;
    } finally {
      syncing = false;
      render();
      void processOutreach();
    }
  }

  async function processOutreach() {
    if (state.busy || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    const scope = outreachScope();
    if (!scope || state.outreach?.scope === scope) return;
    const { epoch, frame, org } = state;
    const entry = { scope, status: 'loading' };
    const current = () => state.outreach === entry && entry.status === 'loading' && stillHere(epoch, frame) &&
      scope === outreachScope();
    let requested = false;
    state.outreach = entry;
    render();
    try {
      if (!(await rpc({ kind: 'active', href: location.href }))?.data || !current()) return;
      const chat = await adapter.chatHash(frame.key);
      if (!current()) return;
      requested = true;
      const data = await api('/api/outreach', { org, chat });
      if (!current()) return;
      const draft = typeof data?.draft === 'string' ? data.draft.trim() : '';
      if (!draft) throw new Error('Пустой черновик.');
      Object.assign(entry, { status: 'ready', draft,
        callOpening: typeof data.callOpening === 'string' ? data.callOpening.trim() : '',
        sources: Array.isArray(data.sources) ? data.sources.filter((source) => typeof source === 'string' && source.trim()) : [] });
      announce('Первое сообщение готово');
    } catch (error) {
      if (current()) entry.status = error.code === 'knowledge_missing' ? 'skipped' : 'failed';
    } finally {
      if (state.outreach === entry) {
        if (entry.status === 'loading') {
          if (requested) entry.status = 'skipped';
          else state.outreach = null;
        }
        render();
      }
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
    for (const name of ['accent', 'ink', 'shade', 'press']) {
      if (theme[name]) root.style.setProperty('--' + name, theme[name]);
    }
    const computed = getComputedStyle(root);
    const ink = luminance(computed.getPropertyValue('--ink'));
    const accent = luminance(computed.getPropertyValue('--accent'));
    if ((Math.max(ink, accent) + .05) / (Math.min(ink, accent) + .05) < 4.5) {
      root.style.setProperty('--ink', accent > .18 ? '#000000' : '#ffffff');
      theme.ink = root.style.getPropertyValue('--ink');
    }
    void rpc({ kind: 'theme', theme });
  }

  function toggle(open, { focus = true, refresh = true } = {}) {
    autoOpen = false;
    if (open === state.opened) return;
    state.opened = open;
    get('open').hidden = open;
    get('open').setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    panel.inert = !open;
    if (open) {
      if (state.outreach?.status !== 'ready') state.outreach = null;
      watchIncoming(updateFrame());
      if (focus) get('close').focus({ preventScroll: true });
      renderPreview();
      if (refresh) void refreshSession();
      else {
        render();
        void processOutreach();
      }
    } else {
      state.epoch += 1;
      state.busy = '';
      const key = adapter.routeKey();
      if (key) dismissedOutreachChats.add(key);
      if (state.outreach?.status === 'loading') state.outreach = null;
      watchIncoming(null);
      get('open').focus({ preventScroll: true });
    }
    updateLauncher();
  }

  for (const id of ['settings', 'knowledge-action']) {
    get(id).addEventListener('click', () => void rpc({ kind: 'openOptions' }));
  }
  get('open').addEventListener('click', () => toggle(true));
  get('close').addEventListener('click', () => toggle(false));
  tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]');
    if (tab) selectTab(tab.id.slice(4));
  });
  tabs.addEventListener('keydown', (event) => {
    const index = tabNames.indexOf(tabs.dataset.tab);
    let next;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabNames.length; break;
      case 'ArrowLeft': next = (index + tabNames.length - 1) % tabNames.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabNames.length - 1; break;
      default: return;
    }
    event.preventDefault();
    selectTab(tabNames[next], true);
  });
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
    selectTab('order', true);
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
        selectTab('history');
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
    if (automaticFrame?.list === frame?.list && automaticFrame?.key === frame?.key) return;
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
  get('read-media').addEventListener('pointerdown', () => { queuedSelection = adapter.selection(updateFrame()); });
  get('read-media').addEventListener('click', () => {
    const frame = updateFrame();
    const media = adapter.attachment(frame, queuedSelection || adapter.selection(frame));
    queuedSelection = null;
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
      if (!stillHere(epoch, frame)) return;
      if (!attachment) {
        state.message = 'Дождитесь загрузки вложения или выберите файл.';
        announce(state.message);
        return;
      }
      const result = await api('/api/attachment', { org, chat, attachment });
      if (!stillHere(epoch, frame)) return;
      if (!result.text && !result.summary) {
        state.message = 'Содержимое вложения пока не распознано.';
        announce(state.message);
        return;
      }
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
    const outreach = outreachForDisplay();
    const draft = followDraft(outreach);
    if (!frame || !draft || !offerAllowed() || !stillHere(epoch, frame)) return;
    const result = await rpc({ kind: 'active', href: location.href });
    if (!result?.data || !stillHere(epoch, frame) || (outreach?.draft && outreachForDisplay() !== outreach)) return;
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
    if (message?.kind === 'sessionChanged') {
      contextRevision += 1;
      closedProbe = null;
      state.knowledge = null;
      state.outreach = null;
      lastSync = 0;
      render();
      updateLauncher();
      if (state.opened) void refreshSession();
    }
  });
  css.addEventListener('load', syncTheme, { once: true });
  const themeObserver = new MutationObserver(syncTheme);
  for (const node of [document.documentElement, document.body]) {
    themeObserver.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
  }
  document.addEventListener('selectionchange', schedulePreview);
  document.addEventListener('scroll', schedulePreview, { capture: true, passive: true });
  window.addEventListener('focus', () => { if (state.opened && !state.busy) void refreshSession(); });
  window.addEventListener('hashchange', () => {
    if (state.opened) {
      updateFrame();
      void sync(true);
    } else updateLauncher();
  });
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    syncTheme();
    if (autoOpen && adapter.current()) toggle(true, { focus: false });
    if (state.opened) {
      void processIncoming();
      void sync();
      refreshOutreachDisplay();
      void processOutreach();
    } else updateLauncher();
  }, 750);
  render();
})();
