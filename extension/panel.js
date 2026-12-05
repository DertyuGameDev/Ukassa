(() => {
  const adapter = globalThis.otmetkaWebA;
  if (!adapter || document.getElementById('otmetka-extension')) return;

  const host = document.createElement('div');
  host.id = 'otmetka-extension';
  const shadow = host.attachShadow({ mode: adapter.fixture ? 'open' : 'closed' });
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = chrome.runtime.getURL('panel.css');
  const root = document.createElement('div');
  root.className = 'ot-root';
  root.innerHTML = `
    <button class="launcher" id="open" type="button" aria-expanded="false" aria-controls="panel"><span class="mark" aria-hidden="true"></span>Watson.ai</button>
    <aside class="panel" id="panel" aria-labelledby="brand" hidden inert>
      <header class="bar">
        <span class="mark" aria-hidden="true"></span>
        <div class="brand" id="brand">Watson.ai</div>
        <div class="toolbar">
          <div class="dock-positions" role="group" aria-label="Расположение панели">
            <button class="icon dock-side" id="dock-left" type="button" aria-label="Панель слева" aria-pressed="false" title="Панель слева"></button>
            <button class="icon dock-side" id="dock-right" type="button" aria-label="Панель справа" aria-pressed="true" title="Панель справа"></button>
          </div>
          <button class="icon settings" id="settings" type="button" aria-label="Настройки" title="Настройки"></button>
          <button class="icon close" id="close" type="button" aria-label="Закрыть панель"></button>
        </div>
      </header>
      <div id="dock-resize" class="dock-resize" role="separator" aria-label="Ширина панели" aria-controls="panel"
        aria-orientation="vertical" aria-valuemin="288" aria-valuemax="560" aria-valuenow="336" tabindex="0"></div>
      <div class="context" id="session-context" hidden>
        <div class="business">
          <label for="org" class="sr">Бизнес</label><select class="field" id="org"></select>
        </div>
        <span class="mode-badge" id="mode"></span>
      </div>
      <div class="scroll">
        <p class="error" id="error" role="alert" hidden></p>
        <div class="panel-content">
          <div id="knowledge-gate" class="knowledge-gate" hidden>
            <div class="knowledge-gate-copy"><strong id="knowledge-gate-title"></strong><p id="knowledge-gate-hint" role="status"></p></div>
            <button type="button" class="action primary" id="knowledge-action" hidden>Войти</button>
          </div>
          <section class="section" id="suggestion" aria-labelledby="factcheck-title" hidden>
            <section class="section factcheck" id="factcheck" aria-labelledby="factcheck-title">
              <div class="row-between">
                <h2 id="factcheck-title">Фактчек</h2>
                <span class="tiny" id="conversation-status"></span>
              </div>
              <p class="factcheck-question" id="factcheck-question" hidden></p>
              <ul id="verified-sources" class="verified-sources"></ul>
              <p class="muted" id="factcheck-empty" role="status" hidden></p>
            </section>
            <h2 id="suggestion-title" hidden>Предложенный ответ</h2>
            <button type="button" class="suggestion-draft" id="suggestion-draft" aria-describedby="draft-send-hint" hidden></button>
            <span class="sr" id="draft-send-hint">Отправляет этот ответ в открытый чат Telegram</span>
            <p class="muted" id="suggestion-next" hidden></p>
            <details class="trace" id="outreach-call" hidden>
              <summary>Начало звонка</summary><p class="draft" id="call-opening"></p>
            </details>
            <div class="row" id="draft-actions" hidden>
              <button type="button" class="action" id="copy">Копировать</button>
              <button type="button" class="action" id="insert" title="Вставить ответ в поле ввода для редактирования">Вставить в Telegram</button>
            </div>
          </section>
          <section class="section" id="deal" aria-labelledby="order-heading" hidden>
            <div class="row-between"><h2 id="order-heading">Заказ</h2><p id="payment" class="payment-line"></p></div>
            <ul id="facts" class="facts"></ul>
            <p class="settled-total" id="settled-total" hidden></p>
            <div id="conflict" class="conflict" hidden></div>
            <label class="checkrow" id="accept-line" hidden><input type="checkbox" id="accept"><strong>Покупатель согласовал актуальную сумму</strong></label>
            <p id="next" class="muted" hidden></p>
            <div class="row" id="payment-actions" hidden>
              <button type="button" class="action" id="check">Проверить статус</button>
              <a class="action" id="open-payment" target="_blank" rel="noopener noreferrer" hidden>Открыть оплату</a>
            </div>
            <details class="trace" id="trace" hidden><summary>Журнал сделки</summary><ol id="events"></ol></details>
          </section>
          <label class="order-choice" id="order-choice" hidden><span class="muted">Заказ в этом чате</span><select id="order" class="field"></select></label>
        </div>
      </div>
      <div class="notice" id="notice" role="status" hidden></div>
      <footer class="confirmation" id="confirmation" hidden>
        <strong id="total" class="amount"></strong>
        <button type="button" class="primary action" id="confirm">Подтвердить</button>
      </footer>
      <span class="sr" id="live" role="status" aria-live="polite"></span>
    </aside>`;
  shadow.append(css, root);
  document.body.append(host);
  globalThis.watsonPanelDock?.mount({ host, root });

  const get = (id) => shadow.getElementById(id);
  const panel = get('panel');
  const state = {
    opened: false, openedAt: 0, epoch: 0, session: null, org: '', frame: null, knowledge: null, orders: [], selection: '',
    card: null, accepted: false, suggestion: null, telegramHistory: false, error: '', busy: '', message: '', palette: ''
  };
  const problems = {
    mcp_auth: 'Сверьте токен тестового магазина.', mcp_timeout: 'Ответ MCP задержался.',
    tool_schema: 'Схема инструмента изменилась.', payment_mismatch: 'Данные платежа расходятся с заказом.',
    invalid_checkout_url: 'Адрес оплаты не прошёл проверку.', shop_changed: 'Подключение магазина изменилось.',
    tool_unavailable: 'Инструмент MCP недоступен.', awaiting_reconciliation: 'Платёж пока не найден при сверке.',
    ambiguous_attempt: 'Найдено несколько результатов. Нужна ручная сверка.'
  };
  const mediaLabels = {
    photo: 'Фото', video: 'Видео', video_note: 'Видеосообщение', sticker: 'Стикер', voice: 'Голосовое сообщение',
    audio: 'Аудио', file: 'Файл', document: 'Файл', other: 'Вложение'
  };
  const numberOfMessages = new Intl.NumberFormat('ru-RU');
  const dismissed = new Set();
  const replyBudget = 2850;
  const requestRows = 100;
  const historyPages = 3;
  const historyCacheSize = 600;
  let running;
  let preloading;
  let readingMedia;
  let probe;
  let observed;
  let observedWindow;
  let syncing = false;
  let selecting = false;
  let sendingDraft = false;
  let lastDispatch;
  let lastSync = 0;
  let epochOfSession = 0;
  let announcement = '';
  let autoOpen = OT_CONFIG.telegramDemo && !adapter.fixture;
  let pendingRead;
  const arrivals = new MutationObserver(() => {
    observedWindow = undefined;
    planRead();
  });

  const rub = (minor) => new Intl.NumberFormat('ru-RU', {
    style: 'currency', currency: 'RUB', maximumFractionDigits: minor % 100 ? 2 : 0
  }).format(minor / 100);
  const time = (stamp) => new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).format(new Date(stamp));
  const isActive = () => document.visibilityState === 'visible' && document.hasFocus();
  const eligible = (knowledge) => !!(knowledge?.registered && knowledge?.ready && knowledge.sourceNames?.length);
  const visible = (id, show) => { if (get(id).hidden === !!show) get(id).hidden = !show; };
  const write = (id, value) => { if (get(id).textContent !== value) get(id).textContent = value; };
  const textElement = (tag, text, className) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  async function rpc(message) {
    try { return await chrome.runtime.sendMessage(message); }
    catch { return { code: 'offline', message: 'Обновите вкладку Telegram после обновления Watson.ai.' }; }
  }

  async function api(path, body) {
    const result = await rpc({ kind: 'api', path, body, href: location.href });
    if (!result?.data) throw Object.assign(new Error(result?.message || 'Операция недоступна.'), { code: result?.code });
    return result.data;
  }

  function announce(message) {
    if (message === announcement) return;
    announcement = message;
    write('live', message);
  }

  function replaceOptions(element, descriptors, value) {
    const signature = JSON.stringify(descriptors);
    if (element.dataset.options !== signature) {
      element.replaceChildren(...descriptors.map(([key, title]) => new Option(title, key)));
      element.dataset.options = signature;
    }
    element.value = value;
  }

  function updateChildren(id, key, build) {
    const node = get(id);
    const signature = JSON.stringify(key);
    if (node.dataset.content !== signature) {
      node.replaceChildren(...build());
      node.dataset.content = signature;
    }
  }

  function factRows(items) {
    return items.map(({ name, source, quantity, unitMinor, available, terms }) => {
      const li = textElement('li', '', 'catalog-item');
      const details = textElement('details', '', 'trace catalog-details');
      details.append(textElement('summary', source.name), textElement('p', (available ? 'Есть места. ' : 'Мест нет. ') + terms, 'source'),
        textElement('p', source.id + ' · ' + source.version + ' · ' + time(source.updatedAt), 'source'));
      const price = textElement('div', '', 'catalog-price');
      price.append(textElement('span', 'Цена из каталога'), textElement('strong', rub(unitMinor) + (quantity === 1 ? '' : ' / место')));
      li.append(textElement('strong', name + (quantity ? ' × ' + quantity : ''), 'catalog-item-name'), price, details);
      return li;
    });
  }

  function checkoutAllowed() {
    return state.session?.mode === 'live' || (state.session?.mode === 'fixture' && (adapter.fixture || OT_CONFIG.telegramDemo || OT_CONFIG.remote));
  }

  function draftText() {
    const suggestion = state.suggestion;
    if (suggestion?.phase !== 'ready') return '';
    const history = state.frame && histories.get(JSON.stringify([state.session?.id, state.org, state.frame.key]));
    if (newerMarker(history?.buyer, suggestion.marker)) return '';
    const { card } = state;
    if (suggestion.orderId === card?.id && suggestion.orderVersion === card?.version &&
        card?.payment?.url && checkoutAllowed()) return card.draft;
    return suggestion.draft || '';
  }

  function draftKey(text) {
    return [state.epoch, state.suggestion?.marker, text].join('\n');
  }

  function questionPreview(text) {
    const preview = (text ?? '').replace(/\s+/gu, ' ').trim();
    return preview.length > 160 ? preview.slice(0, 159).trimEnd() + '…' : preview;
  }

  function renderEvidence(summary, result) {
    const checks = Array.isArray(result?.checks) ? result.checks : [];
    const sources = Array.isArray(result?.evidence) ? result.evidence : [];
    const names = sources.length || !Array.isArray(result?.sources) ? [] : result.sources;
    const question = summary?.question || '';
    const empty = !!result && !(checks.length || sources.length || names.length) &&
      (question.includes('?') || !!result.draft);
    visible('factcheck-question', !!question);
    write('factcheck-question', question);
    visible('factcheck-empty', empty);
    write('factcheck-empty', empty ? 'В активных файлах нет подтверждённых сведений по этой теме.' : '');
    updateChildren('verified-sources', [checks, sources, names], () => checks.length
      ? checks.map(({ label, status, source, quote }) => {
        const row = textElement('li');
        row.append(textElement('strong', label));
        if (status === 'confirmed') row.append(textElement('q', quote), textElement('span', source, 'tiny'));
        else row.append(textElement('span', 'Подтверждение в базе не найдено.', 'muted'));
        return row;
      }) : [
        ...sources.map(({ source, quote }) => {
          const row = textElement('li');
          row.append(textElement('strong', source), textElement('q', quote));
          return row;
        }),
        ...names.map((source) => textElement('li', source))
      ]);
  }

  function renderDeal() {
    const card = state.card;
    visible('deal', !!card);
    const mayConfirm = eligible(state.knowledge) && !!card?.approval && Number(card.approval.split('.')[0]) >= Date.now() && checkoutAllowed();
    visible('confirmation', mayConfirm);
    if (!card) return;
    const { payment, snapshot } = card;
    write('total', rub(snapshot.amountMinor));
    visible('settled-total', !mayConfirm);
    write('settled-total', 'Итого ' + rub(snapshot.amountMinor));
    updateChildren('facts', snapshot.items, () => factRows(snapshot.items));
    visible('conflict', snapshot.conflicts.length);
    updateChildren('conflict', snapshot.conflicts, () => snapshot.conflicts.map(({ messageId, amountMinor, scope, expected }) =>
      textElement('p', 'Сообщение #' + messageId + ' · ' + rub(amountMinor) + ' ' + (scope === 'unit' ? 'за место' : 'за заказ') + '. Прайс · ' + rub(expected) + '.')));
    visible('accept-line', mayConfirm && snapshot.conflicts.length);
    get('accept').checked = state.accepted;
    get('confirm').disabled = !!state.busy || (!!snapshot.conflicts.length && !state.accepted);
    const confirmLabel = state.busy === 'confirm' ? 'Создаём платёж…' : 'Подтвердить';
    write('confirm', confirmLabel);
    get('confirm').setAttribute('aria-label', state.busy === 'confirm' ? confirmLabel : confirmLabel + ' ' + rub(snapshot.amountMinor));
    write('payment', mayConfirm ? 'К подтверждению' : card.label);
    get('payment').dataset.status = card.status;
    const next = [payment?.reason && problems[payment.reason], mayConfirm ? 'После подтверждения появится ссылка.' : card.next].filter(Boolean).join(' ');
    write('next', next);
    visible('next', !!next);
    visible('payment-actions', !!payment && ['unknown', 'pending', 'waiting_for_capture', 'verifying'].includes(card.status));
    get('check').disabled = !!state.busy;
    const link = payment?.url && checkoutAllowed();
    visible('open-payment', !!link);
    if (link) get('open-payment').href = payment.url;
    else get('open-payment').removeAttribute('href');
    write('open-payment', state.session?.mode === 'fixture' && (OT_CONFIG.remote || OT_CONFIG.telegramDemo) ? 'Открыть симулятор' : 'Открыть оплату');
    visible('trace', !!card.journal.length);
    updateChildren('events', card.journal, () => card.journal.map((event) => textElement('li',
      [time(event.at), event.tool, event.result, event.ms === null ? null : event.ms + ' мс', event.reason].filter(Boolean).join(' · '))));
  }

  function render() {
    const { session, frame, knowledge, suggestion } = state;
    const orgs = session?.organizations || [];
    const signedIn = !!session;
    const ready = eligible(knowledge);
    const gate = !signedIn || !frame || !ready;
    const connected = signedIn && !!state.org;
    const summary = ready && suggestion;
    const result = summary?.phase === 'ready' ? summary : null;
    const draft = ready ? draftText() : '';
    visible('session-context', signedIn);
    replaceOptions(get('org'), orgs.map(({ id, name, shopId }) =>
      [id, shopId && session.profile?.provider !== 'demo' ? name + ' · ' + shopId : name]), state.org);
    get('org').disabled = selecting || orgs.length <= 1;
    write('mode', session?.mode === 'fixture' ? 'Демо' : 'Тест ЮKassa');
    visible('knowledge-gate', gate);
    const gateTitle = !connected ? 'Подключите магазин' : !frame ? 'Откройте диалог' : 'База магазина';
    const gateHint = !connected ? 'Войдите в Watson.ai, чтобы разобрать переписку.'
      : !frame ? 'Watson.ai начнёт разбор автоматически.'
        : knowledge ? 'Добавьте или включите читаемый источник.' : 'Проверяем подключение…';
    write('knowledge-gate-title', gateTitle);
    write('knowledge-gate-hint', gateHint);
    visible('knowledge-action', !connected || !!(frame && knowledge && !ready));
    write('knowledge-action', connected ? 'Настроить' : 'Войти');
    visible('suggestion', !!(frame && ready));
    write('suggestion-title', summary?.first ? 'Первое сообщение' : 'Предложенный ответ');
    visible('suggestion-title', !!draft);
    let status = 'Ждём сообщения';
    if (summary?.phase === 'model') status = summary.first ? 'Готовим первое сообщение…' : 'Сверяем с базой…';
    if (summary?.phase === 'ready') status = summary.first ? '' : (summary.complete ? 'Прочитано · ' : 'Доступная часть · ') + numberOfMessages.format(summary.count);
    if (summary?.phase === 'failed') status = 'Сверка недоступна';
    if (readingMedia && readingMedia.record === summary && !draft) status = 'Читаем вложение…';
    write('conversation-status', status);
    visible('suggestion-draft', !!draft);
    write('suggestion-draft', draft);
    get('suggestion-draft').disabled = sendingDraft || !frame?.composer || !checkoutAllowed() || !!state.busy ||
      !!running || lastDispatch === draftKey(draft);
    const recommendation = result?.recommendation;
    const hasConfirmedFact = result?.checks?.some(({ status }) => status === 'confirmed') || result?.evidence?.length;
    const repeatsFactcheck = hasConfirmedFact && /^Сверьте ответ с источником /u.test(recommendation || '');
    visible('suggestion-next', !!recommendation && !repeatsFactcheck);
    write('suggestion-next', recommendation || '');
    renderEvidence(summary, result);
    visible('draft-actions', !!draft);
    get('insert').disabled = !frame?.composer || !checkoutAllowed() || !!state.busy;
    visible('outreach-call', !!result?.callOpening);
    write('call-opening', result?.callOpening || '');
    visible('order-choice', state.orders.length > 1 || (state.orders.length === 1 && !state.card));
    replaceOptions(get('order'), [['', 'Выбрать заказ'], ...state.orders.map(({ id, number, title }) => [id, number + ' · ' + title])], state.selection);
    write('error', state.error);
    visible('error', !!state.error);
    write('notice', state.message);
    visible('notice', !!state.message);
    panel.setAttribute('aria-busy', String(!!state.busy || !!running));
    renderDeal();
  }

  function clear(keepFrame = false) {
    running?.controller.abort();
    running = null;
    cancelBackground();
    clearTimeout(pendingRead);
    pendingRead = undefined;
    state.epoch++;
    Object.assign(state, { orders: [], card: null, accepted: false, knowledge: null, suggestion: null, telegramHistory: false,
      selection: '', error: '', busy: '', message: '' });
    if (!keepFrame) state.frame = null;
    lastSync = 0;
  }

  function watch(frame) {
    if (observed?.list === frame?.list && observed?.key === frame?.key) return;
    arrivals.disconnect();
    observed = frame;
    observedWindow = undefined;
    if (frame) arrivals.observe(frame.list, { childList: true, characterData: true, subtree: true });
  }

  function updateFrame() {
    const frame = adapter.current();
    const previous = state.frame;
    if (previous?.key !== frame?.key || previous?.list !== frame?.list) clear();
    state.frame = frame;
    if (state.opened) watch(frame);
    if (previous?.key !== frame?.key || previous?.list !== frame?.list) render();
    return frame;
  }

  function stillHere(epoch, frame) {
    const current = adapter.current();
    return state.opened && state.epoch === epoch && current?.key === frame.key && current.list === frame.list;
  }

  function showCard(card) {
    if (card?.approval !== state.card?.approval) state.accepted = false;
    state.card = card;
    if (card?.payment?.completion && card.status === 'succeeded') void celebrate(card.payment.completion);
  }

  async function celebrate(id) {
    const { epoch, frame } = state;
    if (!frame || !isActive()) return;
    const result = await rpc({ kind: 'celebrate', id, href: location.href });
    if (result?.data && stillHere(epoch, frame) && isActive()) {
      announce('Сделка завершена');
      globalThis.otmetkaCelebrate(frame.list, () => stillHere(epoch, frame));
    }
  }

  function chosenOrg(session) {
    return session.organizations.some(({ id }) => id === session.selectedOrg) ? session.selectedOrg : session.organizations[0]?.id || '';
  }

  function applySession(session) {
    const org = session && chosenOrg(session) || '';
    if (org !== state.org || session?.id !== state.session?.id) clear(true);
    state.session = session;
    state.org = org;
  }

  async function refreshSession() {
    const revision = ++epochOfSession;
    try {
      const session = await api('/api/session');
      if (revision !== epochOfSession) return;
      applySession(session);
      state.error = '';
    } catch (error) {
      if (revision !== epochOfSession) return;
      applySession(null);
      state.error = error.code === 'access_key' ? '' : error.message;
    }
    render();
    void sync(true);
  }

  async function sync(force = false) {
    if (!state.opened || syncing || state.busy || document.visibilityState !== 'visible') return;
    const frame = updateFrame();
    const { epoch, org, selection } = state;
    if (!org || !frame || (!force && performance.now() - lastSync < 2100)) return;
    syncing = true;
    lastSync = performance.now();
    try {
      const chat = await adapter.chatHash(frame.key);
      if (!stillHere(epoch, frame)) return;
      const response = await api('/api/context', { chat, org, ...(selection && { orderId: selection }) });
      if (!stillHere(epoch, frame) || state.busy || state.selection !== selection) return;
      if (!eligible(response.knowledge) || (state.knowledge && response.knowledge?.revision !== state.knowledge.revision)) {
        running?.controller.abort();
        running = null;
        cancelBackground();
        state.suggestion = null;
      }
      state.orders = response.orders;
      state.knowledge = response.knowledge;
      state.telegramHistory = response.telegramHistory === true;
      showCard(response.card);
      state.error = '';
    } catch (error) {
      if (stillHere(epoch, frame)) state.error = error.message;
    } finally {
      syncing = false;
      render();
      planRead();
    }
  }

  const histories = new Map();

  function newerMarker(candidate, previous) {
    if (!candidate || candidate === previous) return false;
    if (!previous) return true;
    return !(/^\d+$/.test(previous) && /^\d+$/.test(candidate)) || BigInt(candidate) > BigInt(previous);
  }

  function planRead() {
    if (!state.opened || !eligible(state.knowledge)) return;
    const observed = rememberHistory();
    if (!observed) return;
    if (running && !running.current()) running.controller.abort();
    if (readingMedia && !readingMedia.current()) readingMedia.controller.abort();
    if (preloading && !preloading.current()) preloading.controller.abort();
    if (state.suggestion?.phase === 'ready' && newerMarker(observed.history.buyer, state.suggestion.marker)) render();
    if (pendingRead || running) return;
    pendingRead = setTimeout(() => {
      pendingRead = undefined;
      void processHistory();
    }, 60);
  }

  function orderedHistory(messages) {
    const ordered = [...messages.values()];
    if (ordered.every(({ id }) => /^\d+$/u.test(id))) ordered.sort((first, second) =>
      BigInt(first.id) < BigInt(second.id) ? -1 : BigInt(first.id) > BigInt(second.id) ? 1 : 0);
    return ordered;
  }

  function rememberHistory() {
    const { frame, org, session, knowledge } = state;
    if (!frame || !org || !session || !eligible(knowledge) || !isActive()) return null;
    const window = observedWindow ??= adapter.historySnapshot(frame);
    if (!window) return null;
    const key = JSON.stringify([session.id, org, frame.key]);
    let history = histories.get(key);
    if (!history) {
      history = { messages: new Map(), ranges: [], remote: null };
      histories.set(key, history);
    }
    if (history.revision !== knowledge.revision || !Object.hasOwn(history, 'revision')) {
      Object.assign(history, { revision: knowledge.revision, cursor: null, failed: null, suggestion: null,
        observedAt: performance.now() });
    }
    if (history.epoch !== state.epoch) Object.assign(history, { epoch: state.epoch, observedAt: performance.now() });
    if (history.window === window) return { history, atEnd: window.atEnd };
    history.window = window;
    if (window.messages.length) {
      const range = { ids: new Set(window.messages.map(({ id }) => id)), start: window.atStart, end: window.atEnd };
      history.ranges = history.ranges.filter((old) => {
        if (![...range.ids].some((id) => old.ids.has(id))) return true;
        for (const id of old.ids) range.ids.add(id);
        range.start ||= old.start;
        range.end ||= old.end;
        return false;
      });
      history.ranges.push(range);
      for (const message of window.messages) history.messages.set(message.id, message);
      if (window.atEnd) {
        const latest = window.messages.at(-1)?.id;
        if (newerMarker(latest, history.latest)) history.latest = latest;
        const buyer = window.messages.findLast(({ role }) => role === 'buyer')?.id;
        if (newerMarker(buyer, history.buyer)) Object.assign(history, { buyer, observedAt: performance.now() });
      }
    }
    return { history, atEnd: window.atEnd };
  }

  function until(signal, work) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return work();
      }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  function availableHistory(history) {
    const tail = history.ranges.findLast(({ end, ids }) => end && ids.has(history.latest));
    const remote = history.remote;
    const connected = remote && tail && [...tail.ids].some((id) => remote.messages.has(id));
    const cache = connected ? new Map([...remote.messages, ...history.messages]) : history.messages;
    const messages = orderedHistory(cache).filter(({ id }) => !/^\d+$/u.test(id) || !/^\d+$/u.test(history.latest) ||
      BigInt(id) <= BigInt(history.latest));
    return { messages, complete: !!(tail?.start || (connected && remote.complete)) };
  }

  function fastRows(rows) {
    if (rows.length <= requestRows) return rows;
    const early = rows.slice(0, 10);
    const recent = rows.slice(-72);
    const middle = rows.slice(early.length, -recent.length);
    const buyers = middle.filter(({ role, text }) => role === 'buyer' && text);
    const named = buyers.filter(({ text }) => /«[^»]+»|"[^"]+"/u.test(text));
    const keep = new Set(named.slice(-9));
    for (let index = buyers.length - 1; index >= 0 && keep.size < 18; index--) keep.add(buyers[index]);
    for (let index = middle.length - 1; index >= 0 && keep.size < 18; index--) keep.add(middle[index]);
    return [...early, ...middle.filter((message) => keep.has(message)), ...recent];
  }

  function conversationInput(messages, complete) {
    const selected = fastRows(messages);
    let shortened = selected.length !== messages.length;
    const rows = [];
    for (const { role, text, media } of selected) {
      const content = (text || (media ? '[' + (mediaLabels[media] || 'Вложение') + ']' : ''))
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, ' ').trim();
      if (!content) continue;
      const characters = [...content];
      shortened ||= characters.length > 400;
      rows.push({ role, text: characters.length <= 400 ? content
        : characters.slice(0, 160).join('') + ' … ' + characters.slice(-237).join('') });
    }
    return { messages: rows, complete: complete && !shortened };
  }

  function conversation(run, input) {
    return api('/api/conversation', { org: run.org, chat: run.chat, phase: 'reply', latency: 'fast',
      summaries: [], includeEvidence: true, ...input });
  }

  function currentContext(epoch, frame, knowledge) {
    return isActive() && stillHere(epoch, frame) && eligible(state.knowledge) && state.knowledge.revision === knowledge.revision;
  }

  function cancelBackground() {
    preloading?.controller.abort();
    readingMedia?.controller.abort();
    preloading = null;
    readingMedia = null;
  }

  async function preloadHistory(frame, history) {
    const { epoch, org, knowledge } = state;
    const peer = state.telegramHistory && /^weba:(-?[1-9]\d{0,19}):main$/u.exec(frame.key)?.[1];
    const marker = history.buyer ?? history.latest;
    if (!peer || preloading || (history.preloadMarker === marker &&
        (history.remote?.complete || history.remote?.capped || performance.now() < (history.preloadAfter || 0)))) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && state.telegramHistory && (history.buyer ?? history.latest) === marker &&
      currentContext(epoch, frame, knowledge);
    const run = { controller, current };
    preloading = run;
    history.preloadMarker = marker;
    history.preloadAfter = performance.now() + 15_000;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    adapter.watchHistoryInterruption(signal, () => controller.abort());
    frame.list.addEventListener('scroll', () => controller.abort(), { passive: true, signal });
    try {
      const chat = await until(signal, () => history.chat ??= adapter.chatHash(frame.key));
      const cached = history.remote;
      let messages = new Map();
      let beforeId;
      let complete = false;
      let joined = false;
      for (let index = 0; index < historyPages && current(); index++) {
        const page = await until(signal, () => api('/api/telegram/history', { org, chat, peer, ...(beforeId && { beforeId }) }));
        if (!current()) return;
        let next = page.nextBeforeId;
        if (next !== null && (!Number.isSafeInteger(next) || next <= 0 || (beforeId && next >= beforeId))) return;
        let overlaps = false;
        for (const message of page.messages) {
          const id = String(message.id);
          overlaps ||= cached?.messages.has(id);
          messages.set(id, { ...message, id });
        }
        if (next === null) {
          complete = true;
          break;
        }
        if (overlaps && (cached.complete || cached.capped)) {
          messages = new Map([...cached.messages, ...messages]);
          beforeId = cached.beforeId;
          complete = cached.complete;
          break;
        }
        if (overlaps && !joined) {
          joined = true;
          messages = new Map([...cached.messages, ...messages]);
          if (cached.beforeId && cached.beforeId < next) next = cached.beforeId;
        }
        beforeId = next;
      }
      if (!current()) return;
      const ordered = orderedHistory(messages);
      if (ordered.length > historyCacheSize) {
        const retained = ordered.slice(-historyCacheSize);
        beforeId = Number(retained[0].id);
        messages = new Map(retained.map((message) => [message.id, message]));
        complete = false;
      }
      history.remote = { messages, beforeId, complete, capped: !complete && messages.size >= historyCacheSize };
    } catch {
      // The visible dialogue remains readable when the optional history service is unavailable.
    } finally {
      controller.abort();
      if (preloading === run) preloading = null;
    }
  }

  async function prepareOrder(run, messages) {
    const target = messages.findLast(({ role, text }) => role === 'buyer' && text);
    if (target?.id !== run.record.marker || !run.current() || state.busy) return;
    const included = messages.slice(Math.max(0, messages.indexOf(target) - 3), messages.indexOf(target) + 1)
      .filter(({ text }) => !!text).map(({ id, text }) => ({ id, text: text.slice(0, 800) }));
    const result = await api('/api/analyze', { org: run.org, chat: run.chat, messages: included, targetId: target.id,
      ...(state.knowledge.autoDraft && { auto: true }), ...(state.selection && { orderId: state.selection }) });
    if (!run.current() || !result.card) return;
    const card = result.card;
    if (!state.orders.some(({ id }) => id === card.id)) state.orders.push({ id: card.id, number: card.number,
      title: card.snapshot.items.map(({ name }) => name).join(', '), status: card.status });
    state.selection = card.id;
    Object.assign(run.record, { orderId: card.id, orderVersion: card.version });
    showCard(card);
  }

  function insertAutomatic(run) {
    const draft = draftText();
    if (run.current() && state.knowledge.autoDraft && checkoutAllowed() && draft && lastDispatch !== draftKey(draft)) {
      state.message = adapter.insert(run.frame, draft) || 'Ответ готов в поле ввода.';
    }
  }

  async function completeOrder(run, messages) {
    try {
      await prepareOrder(run, messages);
      insertAutomatic(run);
    } catch (error) {
      if (run.current()) state.error = error.message;
    } finally {
      if (run.current()) render();
    }
  }

  async function enrichMedia(run, messages, buyer, complete) {
    if (!run.current() || !state.session.assistant) return;
    const element = adapter.attachment(run.frame);
    if (!element || element.closest('[data-message-id]')?.dataset.messageId !== buyer.id) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    const current = () => !signal.aborted && run.current() && lastDispatch !== draftKey(draftText());
    const waiting = { controller, current, record: run.record };
    readingMedia?.controller.abort();
    readingMedia = waiting;
    render();
    try {
      const attachment = await until(signal, () => globalThis.watsonAttachments.fromChat(element));
      if (!current() || !attachment) return;
      const parsed = await until(signal, () => api('/api/attachment', { org: run.org, chat: run.chat, attachment }));
      const text = parsed.text || parsed.summary;
      if (!current() || !text) return;
      const enriched = messages.map((message) => message.id === buyer.id
        ? { ...message, text: [message.text, text].filter(Boolean).join('\n') } : message);
      const result = await until(signal, () => conversation(run, conversationInput(enriched, complete)));
      if (!current()) return;
      const { draft, evidence } = run.record;
      if ((draft && !result.draft) || (evidence?.length && !result.evidence?.length)) return;
      Object.assign(run.record, result, { orderRequested: false });
      insertAutomatic(run);
    } catch {
      // The first reply already used the visible message and its attachment type.
    } finally {
      controller.abort();
      if (readingMedia === waiting) {
        readingMedia = null;
        if (run.current()) render();
      }
    }
  }

  async function processHistory() {
    const { frame, org, epoch, knowledge } = state;
    if (!state.opened || !state.session || !org || !frame || !eligible(knowledge) || running || !isActive()) return;
    const observed = rememberHistory();
    if (!observed?.atEnd) return;
    const { history } = observed;
    const marker = history.buyer;
    const prior = state.suggestion || history.suggestion;
    if (!state.suggestion && prior) {
      state.suggestion = prior;
      render();
    }
    const first = !history.messages.size && adapter.isEmptyDirect(frame);
    if (first ? prior?.first : !newerMarker(marker, history.cursor) || marker === history.failed) {
      void preloadHistory(frame, history);
      return;
    }
    const { messages, complete } = availableHistory(history);
    const buyer = history.messages.get(marker);
    const input = conversationInput(messages, complete);
    if (!first && !input.messages.length) return;
    const record = { marker, first, phase: 'model', count: input.messages.length,
      complete: input.complete, question: questionPreview(buyer?.text) };
    const controller = new AbortController();
    const run = { org, frame, record, controller, current: () => !controller.signal.aborted &&
      state.suggestion === record && history.buyer === marker && currentContext(epoch, frame, knowledge) };
    state.suggestion = record;
    state.message = '';
    state.error = '';
    running = run;
    render();
    try {
      const startedAt = Math.max(history.observedAt, state.openedAt);
      const remaining = first ? replyBudget : Math.ceil(startedAt + replyBudget - performance.now());
      if (remaining <= 0) throw new DOMException('Срок сверки истёк.', 'TimeoutError');
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(remaining)]);
      run.chat = await until(signal, () => history.chat ??= adapter.chatHash(frame.key));
      if (!run.current()) return;
      const result = await until(signal, () => first
        ? api('/api/outreach', { org, chat: run.chat, includeEvidence: true, latency: 'fast' })
        : conversation(run, input));
      signal.throwIfAborted();
      if (!run.current() || (first && !adapter.isEmptyDirect(frame))) return;
      Object.assign(record, result, { phase: 'ready' });
      Object.assign(history, { cursor: marker, failed: null, suggestion: record });
      announce(record.draft ? 'Ответ готов' : 'Сверка завершена');
    } catch (error) {
      if (run.current() && error.name !== 'AbortError') {
        if (error.code === 'knowledge_missing') {
          state.knowledge = null;
          lastSync = 0;
        } else {
          history.failed = marker;
          record.phase = 'failed';
          state.error = error.name === 'TimeoutError' || error.code === 'reply_timeout'
            ? 'Сверка не завершилась вовремя.' : error.message;
        }
      }
    } finally {
      if (running === run) {
        running = null;
        if (state.suggestion === record && record.phase === 'model') state.suggestion = prior || null;
        render();
      }
    }
    if (record.phase === 'ready' && run.current()) {
      if (record.orderRequested) void completeOrder(run, messages);
      else {
        insertAutomatic(run);
        render();
        if (buyer?.media && messages.at(-1)?.id === buyer.id) void enrichMedia(run, messages, buyer, complete);
      }
    }
    if (run.current()) void preloadHistory(frame, history);
    else if (history.buyer !== marker) planRead();
  }

  async function probeChat() {
    if (state.opened || !isActive()) return;
    const frame = adapter.current();
    if (!frame || dismissed.has(frame.key) || probe?.frame.key === frame.key && probe?.frame.list === frame.list) return;
    const check = { frame };
    probe = check;
    const current = () => {
      const actual = adapter.current();
      return probe === check && !state.opened && isActive() && actual?.key === frame.key && actual.list === frame.list;
    };
    try {
      if (!(await rpc({ kind: 'active', href: location.href }))?.data || !current()) return;
      const session = await api('/api/session');
      if (!current()) return;
      const org = chosenOrg(session);
      if (!org) return;
      const chat = await adapter.chatHash(frame.key);
      if (!current()) return;
      const response = await api('/api/context', { org, chat });
      if (!current() || !eligible(response.knowledge)) return;
      applySession(session);
      state.frame = frame;
      state.orders = response.orders;
      state.knowledge = response.knowledge;
      state.telegramHistory = response.telegramHistory === true;
      showCard(response.card);
      lastSync = performance.now();
      toggle(true, { focus: false, refresh: false });
    } catch {
      // A clean extension leaves the launcher available until a store is connected.
    } finally {
      if (probe === check && !state.opened && !current()) probe = null;
    }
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
      state.openedAt = performance.now();
      updateFrame();
      render();
      if (focus) get('close').focus({ preventScroll: true });
      if (refresh) void refreshSession();
      else planRead();
    } else {
      const key = adapter.routeKey();
      if (key) dismissed.add(key);
      running?.controller.abort();
      cancelBackground();
      clearTimeout(pendingRead);
      pendingRead = undefined;
      watch(null);
      get('open').focus({ preventScroll: true });
    }
  }

  function safeTheme() {
    const incoming = adapter.theme();
    const theme = { scheme: incoming.scheme };
    for (const name of ['accent', 'ink', 'shade', 'press']) if (incoming[name]) theme[name] = incoming[name];
    const signature = JSON.stringify(theme);
    if (signature === state.palette) return;
    state.palette = signature;
    root.dataset.scheme = theme.scheme;
    for (const name of ['accent', 'ink', 'shade', 'press']) {
      root.style.removeProperty('--' + name);
      if (theme[name]) root.style.setProperty('--' + name, theme[name]);
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context) {
      const computed = getComputedStyle(root);
      const luma = (color) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color.trim();
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
          const channel = value / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const ink = luma(computed.getPropertyValue('--ink'));
      const accent = luma(computed.getPropertyValue('--accent'));
      if ((Math.max(ink, accent) + .05) / (Math.min(ink, accent) + .05) < 4.5) {
        theme.ink = accent > .18 ? '#000000' : '#ffffff';
        root.style.setProperty('--ink', theme.ink);
      }
    }
    void rpc({ kind: 'theme', theme });
  }

  async function payment(action) {
    const { card, org, epoch, frame } = state;
    if (!card || !frame || !org || state.busy || (action === 'confirm' && !eligible(state.knowledge))) return;
    state.busy = action;
    state.error = '';
    render();
    try {
      const chat = await adapter.chatHash(frame.key);
      if (!stillHere(epoch, frame)) return;
      const body = { org, chat, orderId: card.id };
      if (action === 'confirm') Object.assign(body, { version: card.version, approval: card.approval, accepted: state.accepted });
      const result = await api('/api/' + action, body);
      if (stillHere(epoch, frame)) showCard(result);
    } catch (error) {
      if (stillHere(epoch, frame)) state.error = error.message;
    } finally {
      if (epoch === state.epoch) state.busy = '';
      render();
    }
  }

  for (const id of ['settings', 'knowledge-action']) get(id).addEventListener('click', (event) => {
    if (!globalThis.watsonTelegramSettings?.open(event.currentTarget)) void rpc({ kind: 'openOptions' });
  });
  get('open').addEventListener('click', () => toggle(true));
  get('close').addEventListener('click', () => toggle(false));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); toggle(false); }
  });
  get('org').addEventListener('change', async (event) => {
    if (selecting) return;
    const org = event.target.value;
    selecting = true;
    clear(true);
    render();
    const result = await rpc({ kind: 'selectOrg', org });
    selecting = false;
    if (result?.data) {
      epochOfSession++;
      applySession(result.data);
    } else state.error = result?.message || 'Не удалось выбрать магазин.';
    render();
    void sync(true);
  });
  get('order').addEventListener('change', (event) => {
    state.selection = event.target.value;
    showCard(null);
    render();
    void sync(true);
  });
  get('accept').addEventListener('change', (event) => { state.accepted = event.target.checked; render(); });
  get('confirm').addEventListener('click', () => void payment('confirm'));
  get('check').addEventListener('click', () => void payment('check'));
  get('suggestion-draft').addEventListener('click', async (event) => {
    if (!event.isTrusted || sendingDraft || running || state.busy || !checkoutAllowed()) return;
    const { epoch, frame } = state;
    const draft = draftText();
    const key = draftKey(draft);
    if (!draft || !frame?.composer || !eligible(state.knowledge) || lastDispatch === key) return;
    const current = () => state.opened && stillHere(epoch, frame) && eligible(state.knowledge) && key === draftKey(draftText());
    sendingDraft = true;
    render();
    try {
      if (!(await rpc({ kind: 'active', href: location.href }))?.data || !current()) return;
      const notice = await adapter.send(frame, draft, current);
      if (!current()) return;
      if (!notice) lastDispatch = key;
      state.message = notice || 'Ответ передан в Telegram.';
    } finally {
      sendingDraft = false;
      render();
    }
  });
  get('copy').addEventListener('click', async () => {
    const draft = draftText();
    if (!draft || !eligible(state.knowledge)) return;
    try {
      await navigator.clipboard.writeText(draft);
      state.message = 'Ответ скопирован.';
    } catch {
      get('insert').focus();
      state.message = 'Вставьте ответ в поле Telegram для копирования.';
    }
    render();
  });
  get('insert').addEventListener('click', async () => {
    const { epoch, frame } = state;
    const draft = draftText();
    if (!draft || !frame || !eligible(state.knowledge) || !(await rpc({ kind: 'active', href: location.href }))?.data ||
        !stillHere(epoch, frame) || draft !== draftText()) return;
    state.message = adapter.insert(frame, draft) || 'Ответ готов в поле ввода.';
    render();
  });
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.kind === 'toggle') toggle(!state.opened);
    if (message?.kind !== 'sessionChanged') return;
    probe = null;
    clear(true);
    render();
    if (state.opened) void refreshSession();
  });
  css.addEventListener('load', safeTheme, { once: true });
  const themeObserver = new MutationObserver(safeTheme);
  for (const node of [document.documentElement, document.body]) themeObserver.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
  window.addEventListener('focus', () => { if (state.opened && !state.busy) void refreshSession(); });
  window.addEventListener('hashchange', () => {
    probe = null;
    if (state.opened) { updateFrame(); void sync(true); }
    else void probeChat();
  });
  window.addEventListener('pagehide', () => {
    running?.controller.abort();
    cancelBackground();
  });
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    safeTheme();
    if (autoOpen && adapter.current()) toggle(true, { focus: false });
    if (state.opened) { void sync(); planRead(); }
    else void probeChat();
  }, 750);
  render();
})();
