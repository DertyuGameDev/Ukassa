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
          <span class="active-business" id="active-business" hidden></span>
        </div>
        <span class="mode-badge" id="mode"></span>
      </div>
      <div class="workspace-tabs" id="workspace-tabs" role="tablist" aria-label="Рабочая область" hidden>
        <button type="button" class="workspace-tab" role="tab" id="tab-reply" aria-controls="reply-view" aria-selected="true">Ответ</button>
        <button type="button" class="workspace-tab" role="tab" id="tab-sources" aria-controls="sources-view" aria-selected="false" tabindex="-1">Источники<span class="tab-count" id="verification-count"></span></button>
        <button type="button" class="workspace-tab" role="tab" id="tab-payment" aria-controls="payment-view" aria-selected="false" tabindex="-1" hidden>Оплата</button>
      </div>
      <div class="scroll" tabindex="0" aria-label="Содержимое панели Watson.ai">
        <p class="error" id="error" role="alert" hidden></p>
        <div class="panel-content">
          <div id="knowledge-gate" class="knowledge-gate" hidden>
            <h2 id="knowledge-gate-title"></h2><p id="knowledge-gate-hint" role="status"></p>
            <button type="button" class="action primary" id="knowledge-action" hidden>Войти</button>
          </div>
          <div class="workspace-view" id="reply-view" role="tabpanel" aria-labelledby="tab-reply" hidden>
            <section id="suggestion" aria-labelledby="suggestion-title">
              <span class="conversation-status" id="conversation-status"></span>
              <h2 id="suggestion-title" tabindex="-1">Ответ клиенту</h2>
              <blockquote class="factcheck-question" id="factcheck-question" hidden></blockquote>
              <div class="compose" id="compose" hidden>
                <div class="compose-head">
                  <label for="suggestion-draft">Черновик</label>
                  <div class="reply-versions" id="reply-versions" role="group" aria-label="Формат ответа" hidden>
                    <button type="button" class="reply-version" id="reply-main" aria-controls="suggestion-draft" aria-pressed="true">Обычный</button>
                    <button type="button" class="reply-version" id="reply-facts" aria-controls="suggestion-draft" aria-pressed="false">По пунктам</button>
                  </div>
                </div>
                <textarea class="suggestion-draft" id="suggestion-draft" dir="auto" rows="4"></textarea>
              </div>
              <p class="response-hint" id="suggestion-next" role="status" hidden></p>
              <button type="button" class="action retry-analysis" id="retry-analysis" hidden>Повторить разбор</button>
              <button type="button" class="payment-nudge" id="payment-nudge" hidden><span>Оформить оплату</span><strong id="requested-amount"></strong></button>
              <details class="trace" id="outreach-call" hidden>
                <summary>Начало звонка</summary><p class="draft" id="call-opening"></p>
              </details>
            </section>
          </div>
          <div class="workspace-view" id="sources-view" role="tabpanel" aria-labelledby="tab-sources" hidden>
            <section id="factcheck" aria-labelledby="sources-heading">
              <h2 id="sources-heading">Проверка по базе</h2>
              <ul id="verified-sources" class="verified-sources"></ul>
              <p class="muted" id="factcheck-empty" hidden></p>
              <button type="button" class="action" id="open-knowledge">Открыть базу магазина</button>
            </section>
          </div>
          <div class="workspace-view" id="payment-view" role="tabpanel" aria-labelledby="tab-payment" hidden>
            <label class="order-choice" id="order-choice" hidden><span class="muted">Заказ в этом чате</span><select id="order" class="field"></select></label>
            <section id="deal" aria-labelledby="order-heading" hidden>
              <div class="payment-heading"><h2 id="order-heading">Заказ</h2><p id="payment" class="payment-line"></p><p class="settled-total" id="settled-total"></p></div>
              <ul id="facts" class="facts"></ul>
              <div id="conflict" class="conflict" hidden></div>
              <label class="checkrow" id="accept-line" hidden><input type="checkbox" id="accept"><strong>Покупатель согласовал актуальную сумму</strong></label>
              <p id="next" class="muted" hidden></p>
              <div class="row" id="payment-actions" hidden>
                <button type="button" class="action" id="check">Проверить статус</button>
                <a class="action" id="open-payment" target="_blank" rel="noopener noreferrer" hidden>Открыть оплату</a>
              </div>
              <div class="order-add-on" id="order-add-on" hidden>
                <h3>Дополнение к заказу</h3>
                <p id="add-on-draft"></p>
                <p class="muted" id="add-on-source"></p>
                <button type="button" class="action" id="insert-add-on">Вставить предложение в чат</button>
              </div>
              <details class="trace" id="trace" hidden><summary>Журнал сделки</summary><ol id="events"></ol></details>
            </section>
          </div>
        </div>
      </div>
      <div class="notice" id="notice" role="status" hidden></div>
      <footer class="draft-actions" id="draft-actions" hidden>
        <button type="button" class="action primary" id="send-draft">Отправить в Telegram</button>
        <div class="draft-tools">
          <button type="button" class="action" id="insert">Вставить в чат</button>
          <button type="button" class="action" id="copy">Копировать</button>
        </div>
      </footer>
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
    opened: false, epoch: 0, session: null, org: '', frame: null, knowledge: null, orders: [], selection: '',
    card: null, accepted: false, suggestion: null, telegramHistory: false, error: '', busy: '', message: '', palette: '', view: 'reply'
  };
  const views = ['reply', 'sources', 'payment'];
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
  const transientAnalysisErrors = new Set(['offline', 'storage', 'storage_busy', 'model_timeout', 'codex_unavailable', 'codex_output']);
  const analysisRetryDelay = 2_000;
  const recentReplyDelay = 240;
  const recentReplyLimit = 36;
  const bratanRetryDelay = 1_500;
  const dismissed = new Set();
  let running;
  let pausedRead;
  let probe;
  let observed;
  let observedWindow;
  let syncing = false;
  let syncRequested = false;
  let refreshKnowledgeRequested = false;
  let selecting = false;
  let sendingDraft = false;
  let factsVersionFor = null;
  let editedDraftKey;
  const draftEdits = new Map();
  let lastDispatch;
  let lastSync = 0;
  let syncFailures = 0;
  let sessionRetryAt = 0;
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

  function baseDraft() {
    const suggestion = state.suggestion;
    if (suggestion?.phase !== 'ready') return '';
    if (suggestion.orderId === state.card?.id && state.card?.payment?.url && checkoutAllowed()) return state.card.draft;
    return suggestion.draft || '';
  }

  function factsVersion(suggestion) {
    if (!suggestion?.draft || suggestion.orderRequested || suggestion.first || !Array.isArray(suggestion.checks)) return '';
    const confirmed = suggestion.checks.filter(({ status, quote }) => status === 'confirmed' && quote?.trim());
    if (confirmed.length < 2) return '';
    return [...new Set(confirmed.map(({ label, quote }) => `${label === 'Покрытие' ? 'Что входит' : label} — ${quote}`))].join('\n');
  }

  function draftVariant() {
    return factsVersionFor === state.suggestion && factsVersion(state.suggestion) ? 'facts' : 'main';
  }

  function draftText() {
    const suggestion = state.suggestion;
    const variant = draftVariant();
    const original = variant === 'facts' ? factsVersion(suggestion) : baseDraft();
    return original && editedDraftKey === draftKey() ? (draftEdits.get(variant) ?? original) : original;
  }

  function draftKey() {
    return [state.epoch, state.suggestion?.marker, state.card?.payment?.url, baseDraft()].join('\n');
  }

  function questionPreview(text) {
    const preview = (text ?? '').replace(/\s+/gu, ' ').trim();
    return preview.length > 160 ? preview.slice(0, 159).trimEnd() + '…' : preview;
  }

  function evidenceLocation(locator) {
    if (!locator) return null;
    const fields = [['member', 'Файл в архиве'], ['section', 'Раздел'], ['table', 'Таблица'], ['sheet', 'Лист'],
      ['row', 'Строка'], ['column', 'Столбец'], ['recordId', 'Запись'], ['versionId', 'Версия'], ['sourceId', 'ID файла']];
    const address = fields.flatMap(([field, label]) => {
      const value = locator[field];
      return (typeof value === 'string' && value.trim()) || Number.isSafeInteger(value) ? [label + ' ' + value] : [];
    });
    return address.length ? textElement('span', address.join(' · '), 'tiny source-locator') : null;
  }

  function renderEvidence(summary, result) {
    const sources = Array.isArray(result?.evidence) ? result.evidence : [];
    const checks = Array.isArray(result?.checks) ? result.checks.map((check) => {
      const locator = check.locator || sources.find(({ source, quote }) => source === check.source && quote === check.quote)?.locator;
      return locator ? { ...check, locator } : check;
    }) : [];
    const additional = sources.filter(({ source, quote }) => !checks.some((check) => check.source === source && check.quote === quote));
    const names = checks.length || sources.length || !Array.isArray(result?.sources) ? [] : result.sources;
    const question = summary?.question || '';
    const empty = !(checks.length || sources.length || names.length);
    const confirmedCount = checks.filter(({ status }) => status === 'confirmed').length + additional.length;
    const total = checks.length + additional.length;
    write('verification-count', checks.length && confirmedCount !== total
      ? confirmedCount + ' из ' + total
      : confirmedCount ? String(confirmedCount) : names.length ? String(names.length) : '');
    visible('factcheck-question', !!question);
    write('factcheck-question', question);
    visible('factcheck-empty', empty);
    write('factcheck-empty', result ? 'В активных файлах нет подтверждённых сведений по этому вопросу.'
      : 'Здесь появятся цитаты, когда Watson.ai сверит вопрос с базой.');
    updateChildren('verified-sources', [checks, additional, names], () => [
      ...checks.map(({ label, status, source, quote, locator }) => {
        const row = textElement('li');
        row.dataset.status = status;
        row.append(textElement('strong', label));
        if (status === 'confirmed') {
          row.append(textElement('q', quote), textElement('span', source, 'tiny'));
          const location = evidenceLocation(locator);
          if (location) row.append(location);
        } else row.append(textElement('span', 'Подтверждение в базе не найдено.', 'muted'));
        return row;
      }),
      ...additional.map(({ source, quote, locator }) => {
        const row = textElement('li');
        row.dataset.status = 'confirmed';
        row.append(textElement('q', quote), textElement('span', source, 'tiny'));
        const location = evidenceLocation(locator);
        if (location) row.append(location);
        return row;
      }),
      ...names.map((source) => textElement('li', source))
    ]);
  }

  function addOnDraft() {
    const { card, frame, org, session, knowledge } = state;
    const addOn = card?.addOn;
    if (card?.status !== 'succeeded' || !addOn || !frame || !session || !eligible(knowledge)) return '';
    const history = histories.get(JSON.stringify([session.id, org, frame.key]));
    const visibleMessages = history?.window?.messages || [];
    const lastBuyer = visibleMessages.findLast(({ role }) => role === 'buyer')?.text?.trim() || '';
    const declined = /^(?:нет[,\s]+спасибо|не\s+(?:надо|нужно|интересно))[\s.!]*$|(?<!\p{L})(?:не пишите|без дополнений)(?!\p{L})/iu;
    const name = '«' + addOn.name + '»';
    const alreadySent = (messages) => {
      for (const { role, text } of messages?.values() || []) {
        if (role === 'staff' && text?.includes(name)) return true;
      }
      return false;
    };
    if (declined.test(lastBuyer) || alreadySent(history?.messages) || alreadySent(history?.remote?.messages)) return '';
    const benefit = addOn.benefit.replace(/[.!?…]+$/u, '') + '.';
    return 'К заказу можем предложить ' + name + ' за ' + rub(addOn.unitMinor) + '. ' + benefit + ' Хотите добавить?';
  }

  function renderDeal() {
    const card = state.card;
    visible('deal', !!card);
    const mayConfirm = eligible(state.knowledge) && !!card?.approval && Number(card.approval.split('.')[0]) >= Date.now() && checkoutAllowed();
    visible('confirmation', mayConfirm && state.view === 'payment');
    visible('payment-nudge', mayConfirm && state.suggestion?.orderId === card?.id);
    if (!card) return;
    const { payment, snapshot } = card;
    write('total', rub(snapshot.amountMinor));
    write('settled-total', rub(snapshot.amountMinor));
    write('requested-amount', rub(snapshot.amountMinor));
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
    const addOn = addOnDraft();
    visible('order-add-on', !!addOn);
    if (addOn) {
      write('add-on-draft', addOn);
      write('add-on-source', 'Источник · ' + card.addOn.source);
      get('insert-add-on').disabled = !!state.busy || !state.frame?.composer;
    }
    visible('trace', !!card.journal.length);
    updateChildren('events', card.journal, () => card.journal.map((event) => textElement('li',
      [time(event.at), event.tool, event.result, event.ms === null ? null : event.ms + ' мс', event.reason].filter(Boolean).join(' · '))));
  }

  function showWorkspace(active) {
    const hasOrders = !!state.card || !!state.orders.length;
    if (state.view === 'payment' && !hasOrders) state.view = 'reply';
    visible('workspace-tabs', active);
    visible('tab-payment', hasOrders);
    for (const view of views) {
      const selected = view === state.view;
      const button = get('tab-' + view);
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      visible(view + '-view', active && selected);
    }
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
    const key = draftKey();
    if (editedDraftKey !== key) {
      draftEdits.clear();
      editedDraftKey = key;
    }
    const hasDraft = ready && !!baseDraft();
    const draft = hasDraft ? draftText() : '';
    visible('session-context', signedIn);
    replaceOptions(get('org'), orgs.map(({ id, name, shopId }) =>
      [id, shopId && session.mode === 'live' ? name + ' · ' + shopId : name]), state.org);
    get('org').disabled = selecting || orgs.length <= 1;
    get('org').hidden = orgs.length <= 1;
    visible('active-business', orgs.length === 1);
    write('active-business', orgs.length === 1 ? orgs[0].name : '');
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
    showWorkspace(!!(frame && ready));
    write('suggestion-title', summary?.first ? 'Первое сообщение' : hasDraft ? 'Ответ клиенту' : 'Разбор переписки');
    let status = 'Ждём сообщения';
    if (summary?.phase === 'reading') status = summary.count ? `Читаем историю · ${numberOfMessages.format(summary.count)}` : 'Читаем историю…';
    if (summary?.phase === 'model') status = summary.first ? 'Готовим первое сообщение…' : 'Сверяем с базой…';
    if (summary?.phase === 'ready') status = summary.preview ? 'Ответ по последним сообщениям · Уточняем…'
      : summary.first ? '' : (summary.complete ? 'Прочитано · ' : 'Доступная часть · ') + numberOfMessages.format(summary.count);
    if (summary?.phase === 'failed') status = 'Сверка недоступна';
    write('conversation-status', status);
    const hasVersions = !!(hasDraft && factsVersion(result));
    const selectedFacts = hasVersions && factsVersionFor === result;
    visible('reply-versions', hasVersions);
    get('reply-main').setAttribute('aria-pressed', String(!selectedFacts));
    get('reply-facts').setAttribute('aria-pressed', String(selectedFacts));
    visible('compose', hasDraft);
    const editor = get('suggestion-draft');
    if (editor.value !== draft) editor.value = draft;
    get('send-draft').disabled = !draft.trim() || sendingDraft || !frame?.composer || !checkoutAllowed() || !!state.busy ||
      !!running || lastDispatch === draftKey();
    const recommendation = result?.recommendation;
    const hasConfirmedFact = result?.checks?.some(({ status }) => status === 'confirmed') || result?.evidence?.length;
    const repeatsFactcheck = hasConfirmedFact && /^Сверьте ответ с источником /u.test(recommendation || '');
    visible('suggestion-next', !!recommendation && !repeatsFactcheck);
    write('suggestion-next', recommendation || '');
    visible('retry-analysis', summary?.phase === 'failed' || !!(result && !hasDraft && !result.orderRequested &&
      result.checks?.some(({ status }) => status === 'missing')));
    get('retry-analysis').disabled = !!running || !!state.busy;
    renderEvidence(summary, result);
    visible('draft-actions', hasDraft && state.view === 'reply');
    get('insert').disabled = !draft.trim() || !frame?.composer || !checkoutAllowed() || !!state.busy;
    get('copy').disabled = !draft.trim();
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
    pausedRead = null;
    state.epoch++;
    Object.assign(state, { orders: [], card: null, accepted: false, knowledge: null, suggestion: null, telegramHistory: false,
      selection: '', error: '', busy: '', message: '', view: 'reply' });
    if (!keepFrame) state.frame = null;
    lastSync = 0;
    syncFailures = 0;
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
    sessionRetryAt = 0;
    try {
      const session = await api('/api/session');
      if (revision !== epochOfSession) return;
      applySession(session);
      state.error = '';
    } catch (error) {
      if (revision !== epochOfSession) return;
      if (error.code === 'access_key') {
        applySession(null);
        state.error = '';
      } else {
        sessionRetryAt = performance.now() + 5_000;
        state.error = error.message;
      }
    }
    render();
    void sync(true);
  }

  function requestContext(refreshKnowledge = false) {
    syncRequested = true;
    refreshKnowledgeRequested ||= refreshKnowledge;
    void sync(true);
  }

  async function sync(force = false) {
    if (!state.opened || syncing || state.busy || document.visibilityState !== 'visible') return;
    const frame = updateFrame();
    const { epoch, org, selection } = state;
    const trackingPayment = ['unknown', 'pending', 'waiting_for_capture', 'verifying'].includes(state.card?.status);
    const interval = syncFailures ? Math.min(30_000, 2_500 * 2 ** syncFailures) : trackingPayment ? 2_100 : 8_000;
    if (!org || !frame || (!force && !syncRequested && lastSync && performance.now() - lastSync < interval)) return;
    const refreshKnowledge = refreshKnowledgeRequested;
    syncRequested = false;
    refreshKnowledgeRequested = false;
    syncing = true;
    lastSync = performance.now();
    try {
      const chat = await adapter.chatHash(frame.key);
      if (!stillHere(epoch, frame)) return;
      const response = await api('/api/context', { chat, org, ...(selection && { orderId: selection }),
        ...(refreshKnowledge && { refreshKnowledge: true }) });
      if (!stillHere(epoch, frame) || state.busy || state.selection !== selection) return;
      if (!eligible(response.knowledge) || (state.knowledge && response.knowledge?.revision !== state.knowledge.revision)) {
        running?.controller.abort();
        running = null;
        pausedRead = null;
        state.suggestion = null;
      }
      state.orders = response.orders;
      state.knowledge = response.knowledge;
      state.telegramHistory = response.telegramHistory === true;
      showCard(response.card);
      syncFailures = 0;
      state.error = '';
    } catch (error) {
      if (stillHere(epoch, frame)) {
        syncFailures = Math.min(4, syncFailures + 1);
        state.error = error.message;
      }
    } finally {
      syncing = false;
      render();
      if (syncRequested) void sync(true);
      else planRead();
    }
  }

  const histories = new Map();

  function newerMarker(candidate, previous) {
    if (!previous) return true;
    if (!candidate || candidate === previous) return false;
    return !(/^\d+$/.test(previous) && /^\d+$/.test(candidate)) || BigInt(candidate) > BigInt(previous);
  }

  function afterHistoryClear(id, clearedThrough) {
    return !clearedThrough || /^\d+$/u.test(id) && BigInt(id) > BigInt(clearedThrough);
  }

  function planRead() {
    if (!state.opened || !eligible(state.knowledge)) return;
    const observed = rememberHistory();
    if (running && observed?.atEnd && observed.history === running.history && observed.history.buyer &&
        (state.suggestion?.preview || ['reading', 'model'].includes(state.suggestion?.phase)) &&
        newerMarker(observed.history.buyer, state.suggestion.marker)) {
      running.controller.abort();
      running = null;
      if (state.suggestion.preview) {
        state.suggestion = observed.history.suggestion || null;
        render();
      }
    }
    if (pendingRead || running) return;
    pendingRead = setTimeout(() => {
      pendingRead = undefined;
      void processHistory();
    }, 170);
  }

  function cleanMessages(messages) {
    const lines = [];
    for (const { role, text, media } of messages) {
      const content = text || (media && '[' + (mediaLabels[media] || 'Вложение') + ']');
      if (!content) continue;
      const characters = [...content.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, ' ')];
      for (let offset = 0; offset < characters.length; offset += 400) {
        const line = characters.slice(offset, offset + 400).join('').trim();
        if (line) lines.push({ role, text: line });
      }
    }
    return lines;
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
    const newClear = window.clearedThrough && newerMarker(window.clearedThrough, history?.clearedThrough);
    if (!history || newClear) {
      if (newClear) {
        running?.controller.abort();
        running = null;
        pausedRead = null;
        state.suggestion = null;
        render();
      }
      history = { messages: new Map(), ranges: [], remote: null, clearedThrough: window.clearedThrough, digests: new Map() };
      histories.set(key, history);
    }
    if (history.revision !== knowledge.revision) {
      Object.assign(history, { revision: knowledge.revision, cursor: null, failed: null, suggestion: null,
        retry: null, recheck: !!history.read });
    }
    if (history.window === window) return { history, atEnd: window.atEnd };
    history.window = window;
    const messages = window.messages.filter(({ id }) => afterHistoryClear(id, history.clearedThrough));
    if (messages.length) {
      const buyer = window.atEnd && messages.findLast(({ role }) => role === 'buyer');
      const previous = buyer && buyer.id === history.buyer && history.messages.get(buyer.id);
      const edited = previous && (previous.text !== buyer.text || previous.media !== buyer.media);
      if (edited) {
        if (running?.history === history) {
          running.controller.abort();
          running = null;
        }
        history.visibleEdit = buyer;
        history.remote?.messages.set(buyer.id, buyer);
        Object.assign(history, { cursor: null, failed: null, retry: null, suggestion: null });
        state.suggestion = null;
        pausedRead = null;
      }
      const range = { ids: new Set(messages.map(({ id }) => id)), start: window.atStart, end: window.atEnd };
      history.ranges = history.ranges.filter((old) => {
        if (![...range.ids].some((id) => old.ids.has(id))) return true;
        for (const id of old.ids) range.ids.add(id);
        range.start ||= old.start;
        range.end ||= old.end;
        return false;
      });
      history.ranges.push(range);
      for (const message of messages) history.messages.set(message.id, message);
      if (window.atEnd) {
        const latest = messages.at(-1)?.id;
        if (newerMarker(latest, history.latest)) history.latest = latest;
        if (buyer && newerMarker(buyer.id, history.buyer)) history.buyer = buyer.id;
      }
      if (edited) render();
    }
    return { history, atEnd: window.atEnd };
  }

  async function conversation(run, messages, complete, fast = false) {
    const rows = cleanMessages(messages);
    if (!rows.length) return null;
    const base = { org: run.org, chat: run.chat, complete, ...(fast && { latency: 'fast' }) };
    const send = async (phase, messages, summaries) => {
      if (!run.current()) throw new DOMException('Диалог изменился.', 'AbortError');
      return api('/api/conversation', { ...base, phase, messages, summaries,
        ...(phase === 'reply' && { includeEvidence: true, includeLocators: true }) });
    };
    if (fast) {
      const reply = await send('reply', rows.slice(-recentReplyLimit), []);
      return { ...reply, orderSummaries: [] };
    }
    const digests = new Map();
    async function digest(messages, summaries) {
      const key = JSON.stringify([complete, messages, summaries]);
      const summary = run.history.digests.get(key) ?? (await send('digest', messages, summaries)).summary;
      if (run.current()) run.history.digests.set(key, summary);
      digests.set(key, summary);
      return summary;
    }
    const summaries = [];
    const maximumRows = 100;
    const retainedRows = rows.length > maximumRows ? 36 : rows.length;
    const older = rows.slice(0, -retainedRows);
    for (let start = 0; start < older.length; start += maximumRows) {
      summaries.push(await digest(older.slice(start, start + maximumRows), []));
      if (summaries.length === 8 && start + maximumRows < older.length) {
        const merged = await digest([], summaries);
        summaries.splice(0, summaries.length, merged);
      }
    }
    const reply = await send('reply', rows.slice(-retainedRows), summaries);
    if (run.current()) run.history.digests = digests;
    return { ...reply, orderSummaries: summaries };
  }

  async function prepareOrder(run, messages, result) {
    const target = messages.findLast(({ role, text }) => role === 'buyer' && text);
    if (!target || !run.current()) return;
    const included = messages.slice(0, messages.indexOf(target) + 1).filter(({ text }) => !!text)
      .slice(result.orderSummaries.length ? -36 : -100)
      .map(({ id, text, role }) => ({ id, role, text: (id === target.id && result.correctedText || text).slice(0, 800) }));
    const order = await api('/api/analyze', { org: run.org, chat: run.chat, messages: included, targetId: target.id,
      ...(result.orderSummaries.length && { summaries: result.orderSummaries }),
      ...(state.knowledge.autoDraft && { auto: true }), ...(state.selection && { orderId: state.selection }) });
    if (!run.current()) return;
    if (!order.card) {
      Object.assign(state.suggestion, { recommendation: order.reason || 'Проверьте, для какого заказа нужна ссылка.',
        draft: order.draft || '' });
      return;
    }
    const card = order.card;
    state.suggestion.orderId = card.id;
    if (!state.orders.some(({ id }) => id === card.id)) state.orders.push({ id: card.id, number: card.number,
      title: card.snapshot.items.map(({ name }) => name).join(', '), status: card.status });
    state.selection = card.id;
    showCard(card);
  }

  async function telegramHistory(run, peer, progress, signal, onRecent) {
    const cached = run.history.remote;
    const messages = new Map();
    let beforeId;
    do {
      signal.throwIfAborted();
      if (!run.current()) throw new DOMException('Диалог изменился.', 'AbortError');
      const page = await api('/api/telegram/history', { org: run.org, chat: run.chat, peer, ...(beforeId && { beforeId }) });
      signal.throwIfAborted();
      let overlaps = false;
      for (const message of page.messages) {
        const id = String(message.id);
        if (messages.has(id) || !afterHistoryClear(id, run.history.clearedThrough)) continue;
        if (cached?.messages.has(id)) overlaps = true;
        const edit = run.history.visibleEdit;
        messages.set(id, edit?.id === id ? edit : { ...message, id });
      }
      if (overlaps && cached.complete) {
        const combined = new Map([...cached.messages, ...messages]);
        progress({ count: combined.size });
        return { messages: combined, complete: true };
      }
      progress({ count: messages.size });
      const next = page.nextBeforeId;
      if (next !== null && (!Number.isSafeInteger(next) || next <= 0 || (beforeId && next >= beforeId))) {
        return { messages, complete: false };
      }
      if (next !== null && !afterHistoryClear(String(next), run.history.clearedThrough)) break;
      if (!beforeId && next !== null) onRecent(orderedHistory(messages));
      beforeId = next;
    } while (beforeId);
    return { messages, complete: true };
  }

  async function collectChatHistory(run, peer, onProgress, onRecent) {
    const history = run.history;
    const newestBeforeRead = history.buyer;
    if (peer) {
      const waiting = new AbortController();
      const signal = AbortSignal.any([run.controller.signal, waiting.signal]);
      const interruption = new Promise((resolve) => {
        adapter.watchHistoryInterruption(signal, (interrupted) => {
          resolve({ messages: [], complete: false, interrupted, newestBeforeRead });
          waiting.abort();
        });
      });
      try {
        const remote = await Promise.race([telegramHistory(run, peer, onProgress, signal, onRecent), interruption]);
        if (remote.interrupted) return remote;
        if (run.current()) {
          history.remote = remote;
          history.remoteTried = true;
          history.remoteRetryAt = 0;
        }
        const messages = orderedHistory(remote.messages);
        const remoteBuyer = messages.findLast(({ role }) => role === 'buyer')?.id;
        if (!newestBeforeRead || remote.messages.has(newestBeforeRead) ||
            (remoteBuyer && newerMarker(remoteBuyer, newestBeforeRead))) return { messages, complete: remote.complete };
      } catch (error) {
        if (!run.current() || !['telegram_unavailable', 'telegram_disabled'].includes(error.code)) throw error;
        history.remoteTried = true;
        if (error.code === 'telegram_unavailable') history.remoteRetryAt = performance.now() + bratanRetryDelay;
      } finally {
        waiting.abort();
      }
    }
    const complete = history.ranges.some(({ ids, start, end }) => start && end && ids.has(history.latest));
    const messages = orderedHistory(history.messages);
    onProgress({ count: messages.length });
    return { messages, complete };
  }

  function savedHistory(history, read) {
    const messages = new Map(read.messages.map((message) => [message.id, message]));
    for (const [id, message] of history.messages) {
      if (!messages.has(id) || history.visibleEdit?.id === id) messages.set(id, message);
    }
    const complete = read.complete || history.ranges.some(({ ids, start, end }) => start && end && ids.has(history.latest));
    return { messages: orderedHistory(messages), complete };
  }

  function reusablePreview(preview, messages, buyer) {
    const result = preview?.result;
    if (!result?.draft || result.orderRequested || preview.buyer.id !== buyer.id ||
        result.checks?.some(({ status }) => status !== 'confirmed') ||
        !(result.checks?.length || result.evidence?.length)) return false;
    const recent = cleanMessages(preview.messages).slice(-recentReplyLimit);
    const complete = cleanMessages(messages);
    return recent.length === complete.length && recent.every(({ role, text }, index) =>
      role === complete[index].role && text === complete[index].text);
  }

  async function processHistory() {
    const { frame, org, epoch, knowledge } = state;
    if (!state.opened || !state.session || !org || !frame || !eligible(knowledge) || state.busy || running || !isActive()) return;
    const observed = rememberHistory();
    if (!observed) return;
    const { history, atEnd } = observed;
    const replay = history.recheck && history.read &&
      (!history.buyer || (history.read.buyer && !newerMarker(history.buyer, history.read.buyer))) ? history.read : null;
    const marker = replay?.buyer || (atEnd && history.buyer) || null;
    if (marker && history.retry?.marker === marker && performance.now() < history.retry.at) return;
    if (pausedRead) {
      if (!marker) return;
      if (!pausedRead.marker) {
        pausedRead.marker = marker;
        return;
      }
      if (!newerMarker(marker, pausedRead.marker)) return;
      pausedRead = null;
    }
    const peer = state.telegramHistory && performance.now() >= (history.remoteRetryAt || 0) &&
      /^weba:(-?[1-9]\d{0,19}):main$/u.exec(frame.key)?.[1];
    const prior = state.suggestion || history.suggestion;
    if (!state.suggestion && prior) {
      state.suggestion = prior;
      render();
    }
    const first = (!peer || !!replay) && !history.messages.size && !replay?.messages.length && adapter.isEmptyDirect(frame);
    const initialRemote = peer && !history.remoteTried;
    if (first ? prior?.first : !initialRemote &&
        (!marker || !newerMarker(marker, history.cursor) || marker === history.failed)) return;
    const controller = new AbortController();
    const record = { marker, first, phase: 'reading', count: 0, question: questionPreview(history.messages.get(marker)?.text) };
    const run = { org, controller, history, current: () => running === run && !controller.signal.aborted && isActive() &&
      stillHere(epoch, frame) && eligible(state.knowledge) && state.knowledge.revision === knowledge.revision };
    state.suggestion = record;
    state.message = '';
    running = run;
    let preview;
    let previewTimer;
    const previewReply = (messages) => {
      const recent = messages.slice(-recentReplyLimit);
      const buyer = recent.findLast(({ role }) => role === 'buyer');
      if (preview || !run.current() || !buyer?.text || buyer.media ||
          (record.marker && buyer.id !== record.marker) || !newerMarker(buyer.id, history.cursor)) return;
      preview = { messages: recent, buyer, result: null };
      void conversation(run, recent, false, true).then((result) => {
        if (!run.current() || state.suggestion !== record || record.phase === 'ready' || !result ||
            (record.marker && buyer.id !== record.marker) ||
            (history.buyer && newerMarker(history.buyer, buyer.id))) return;
        preview.result = result;
        if (!result.draft) return;
        Object.assign(record, result, { phase: 'ready', preview: true, marker: buyer.id, complete: false,
          question: questionPreview(result.correctedText || buyer.text) });
        render();
        announce('Черновик готов');
      }).catch(() => {});
    };
    const keepPreview = () => {
      if (!record.preview) return;
      Object.assign(record, { preview: false, complete: false, count: preview.messages.length });
      history.read ??= { messages: preview.messages, complete: false, buyer: record.marker };
      Object.assign(history, { cursor: record.marker, suggestion: record, recheck: false, retry: null, failed: null });
    };
    render();
    try {
      if (!(await rpc({ kind: 'active', href: location.href }))?.data || !run.current()) return;
      run.chat = await adapter.chatHash(frame.key);
      if (!run.current()) return;
      async function proposeOutreach() {
        Object.assign(record, { phase: 'model', first: true });
        render();
        const result = await api('/api/outreach', { org, chat: run.chat, includeEvidence: true });
        if (!run.current() || !adapter.isEmptyDirect(frame)) return;
        Object.assign(record, result, { phase: 'ready' });
        history.suggestion = record;
        history.recheck = false;
      }
      if (first) {
        await proposeOutreach();
      } else {
        const latestMedia = state.session.assistant && adapter.attachment(frame);
        const mediaId = latestMedia && latestMedia.closest('[data-message-id]')?.dataset.messageId;
        const attachment = mediaId === marker ? globalThis.watsonAttachments.fromChat(latestMedia).catch(() => null) : null;
        const onProgress = ({ count }) => {
          if (run.current() && count !== record.count) {
            record.count = count;
            render();
          }
        };
        const onRecent = (messages) => {
          previewTimer = setTimeout(() => previewReply(savedHistory(history, { messages, complete: false }).messages), recentReplyDelay);
        };
        const { messages, complete, interrupted, newestBeforeRead } = replay ? savedHistory(history, replay) :
          await collectChatHistory(run, peer, onProgress, onRecent);
        clearTimeout(previewTimer);
        if (!run.current()) return;
        if (interrupted) {
          if (interrupted === 'user') {
            pausedRead = { marker: newestBeforeRead || history.buyer };
            keepPreview();
          }
          return;
        }
        if (!messages.length) {
          history.read = { messages, complete, buyer: null };
          if (peer && !prior?.first && adapter.isEmptyDirect(frame)) await proposeOutreach();
          return;
        }
        const buyer = messages.findLast(({ role }) => role === 'buyer');
        if (!buyer || !newerMarker(buyer.id, history.cursor) || buyer.id === history.failed) return;
        history.read = { messages, complete, buyer: buyer.id };
        const superseded = () => history.buyer && newerMarker(history.buyer, buyer.id);
        const showingPreview = record.preview && record.marker === buyer.id;
        Object.assign(record, { preview: showingPreview, phase: showingPreview ? 'ready' : 'model', count: messages.length,
          complete, marker: buyer.id, question: questionPreview(buyer.text) });
        render();
        let contextMessages = messages;
        if (attachment && buyer.id === mediaId) {
          const captured = await attachment;
          if (!run.current() || superseded()) return;
          if (captured) {
            const parsed = await api('/api/attachment', { org, chat: run.chat, attachment: captured }).catch(() => null);
            if (parsed?.text || parsed?.summary) {
              contextMessages = messages.map((message) => message.id === buyer.id
                ? { ...message, text: [message.text, parsed.text || parsed.summary].filter(Boolean).join('\n') } : message);
            }
          }
        }
        if (!run.current() || superseded()) return;
        if (contextMessages.length > 100) previewReply(contextMessages);
        const result = reusablePreview(preview, contextMessages, buyer) ? preview.result :
          await conversation(run, contextMessages, complete);
        if (!run.current() || superseded() || !result) return;
        const editedPreview = record.preview && editedDraftKey === draftKey() && draftEdits.size > 0;
        Object.assign(record, result, { phase: 'ready', preview: false, complete, ...(editedPreview && { draft: record.draft }),
          ...(result.correctedText && { question: questionPreview(result.correctedText) }) });
        Object.assign(history, { cursor: buyer.id, failed: null, retry: null, suggestion: record, recheck: false });
        render();
        if (result.orderRequested) await prepareOrder(run, contextMessages, result);
        if (knowledge.autoDraft && run.current() && checkoutAllowed() && draftText()) {
          state.message = adapter.insert(frame, draftText()) || 'Ответ готов в поле ввода.';
        }
      }
      announce(record.draft ? 'Ответ готов' : 'Сверка завершена');
    } catch (error) {
      if (run.current() && error.name !== 'AbortError') {
        if (error.code === 'knowledge_missing') {
          state.knowledge = null;
          lastSync = 0;
        } else {
          if (record.preview && (transientAnalysisErrors.has(error.code) || error.code === 'rate_limit')) keepPreview();
          if (record.phase !== 'ready' || record.preview) {
            if (record.marker && transientAnalysisErrors.has(error.code) && history.retry?.marker !== record.marker) {
              history.retry = { marker: record.marker, at: performance.now() + analysisRetryDelay };
            } else if (record.marker) history.failed = record.marker;
            else if (peer) history.remoteTried = true;
            record.phase = 'failed';
          }
          state.error = error.message;
        }
      }
    } finally {
      clearTimeout(previewTimer);
      if (running === run) {
        running = null;
        if (state.suggestion === record && (['reading', 'model'].includes(record.phase) ||
            record.preview && record.phase !== 'failed')) state.suggestion = prior || null;
        render();
        if (record.marker && newerMarker(history.buyer, record.marker)) planRead();
      }
    }
  }

  async function probeChat(refreshKnowledge = false) {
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
      const response = await api('/api/context', { org, chat, ...(refreshKnowledge && { refreshKnowledge: true }) });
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
      pausedRead = null;
      updateFrame();
      render();
      if (focus) get('close').focus({ preventScroll: true });
      if (refresh) void refreshSession();
      else planRead();
    } else {
      const key = adapter.routeKey();
      if (key) dismissed.add(key);
      running?.controller.abort();
      watch(null);
      get('open').focus({ preventScroll: true });
    }
  }

  function safeTheme() {
    const theme = adapter.theme();
    const signature = JSON.stringify(theme);
    if (signature === state.palette) return;
    state.palette = signature;
    root.dataset.scheme = theme.scheme;
    if (theme.accent) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context) {
        const luma = (color) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
            const channel = value / 255;
            return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
          });
          return .2126 * red + .7152 * green + .0722 * blue;
        };
        const accent = luma(theme.accent);
        const ink = luma(theme.ink || '#000');
        if ((Math.max(ink, accent) + .05) / (Math.min(ink, accent) + .05) < 4.5) theme.ink = accent > .18 ? '#000' : '#fff';
      }
    }
    for (const name of ['bg', 'surface', 'selected', 'text', 'muted', 'border', 'accent', 'link', 'ink', 'shade', 'press', 'good', 'danger', 'font']) {
      if (theme[name]) root.style.setProperty('--telegram-' + name, theme[name]);
      else root.style.removeProperty('--telegram-' + name);
    }
    globalThis.watsonTelegramSettings?.setPalette(theme);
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

  for (const id of ['settings', 'knowledge-action', 'open-knowledge']) get(id).addEventListener('click', (event) => {
    if (!globalThis.watsonTelegramSettings?.open(event.currentTarget)) void rpc({ kind: 'openOptions' });
  });
  function selectView(view) {
    state.view = view;
    render();
    get('tab-' + view).focus();
    get(view + '-view').closest('.scroll').scrollTop = 0;
  }
  for (const view of views) get('tab-' + view).addEventListener('click', () => selectView(view));
  get('workspace-tabs').addEventListener('keydown', (event) => {
    const available = views.filter((view) => !get('tab-' + view).hidden);
    const position = available.indexOf(state.view);
    const next = { ArrowLeft: (position + available.length - 1) % available.length,
      ArrowRight: (position + 1) % available.length, Home: 0, End: available.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectView(available[next]);
  });
  get('payment-nudge').addEventListener('click', () => selectView('payment'));
  get('retry-analysis').addEventListener('click', () => {
    const observed = rememberHistory();
    const record = state.suggestion;
    if (!observed || !record || running || state.busy) return;
    const { history, atEnd } = observed;
    if (record.marker && !atEnd) {
      state.message = 'Вернитесь к концу переписки, чтобы повторить разбор.';
      render();
      return;
    }
    if (history.cursor === record.marker) history.cursor = null;
    history.failed = null;
    history.retry = null;
    history.suggestion = null;
    if (!record.marker) history.remoteTried = false;
    state.suggestion = null;
    state.error = '';
    pausedRead = null;
    get('suggestion-title').focus();
    render();
    planRead();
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
  get('reply-main').addEventListener('click', () => { factsVersionFor = null; render(); });
  get('reply-facts').addEventListener('click', () => { factsVersionFor = state.suggestion; render(); });
  get('suggestion-draft').addEventListener('input', (event) => {
    if (editedDraftKey !== draftKey()) return;
    draftEdits.set(draftVariant(), event.currentTarget.value);
    render();
  });
  get('send-draft').addEventListener('click', async (event) => {
    if (!event.isTrusted || sendingDraft || running || state.busy || !checkoutAllowed()) return;
    const { epoch, frame } = state;
    const draft = draftText().trim();
    const key = draftKey();
    if (!draft || !frame?.composer || !eligible(state.knowledge) || lastDispatch === key) return;
    const current = () => state.opened && stillHere(epoch, frame) && eligible(state.knowledge) && key === draftKey() && draft === draftText().trim();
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
    const draft = draftText().trim();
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
    const draft = draftText().trim();
    if (!draft || !frame || !eligible(state.knowledge) || !(await rpc({ kind: 'active', href: location.href }))?.data ||
        !stillHere(epoch, frame) || draft !== draftText().trim()) return;
    state.message = adapter.insert(frame, draft) || 'Ответ готов в поле ввода.';
    render();
  });
  get('insert-add-on').addEventListener('click', async (event) => {
    const { epoch, frame, card } = state;
    const draft = addOnDraft();
    if (!event.isTrusted || !draft || !frame?.composer || !checkoutAllowed() || state.busy ||
        !(await rpc({ kind: 'active', href: location.href }))?.data || !stillHere(epoch, frame) ||
        card.id !== state.card?.id || draft !== addOnDraft()) return;
    state.message = adapter.insert(frame, draft) || 'Предложение готово в поле ввода.';
    render();
  });
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.kind === 'toggle') toggle(!state.opened);
    if (message?.kind !== 'sessionChanged') return;
    probe = null;
    if (message.scope === 'knowledge') {
      if (state.opened && state.org === message.org) requestContext();
      return;
    }
    clear(true);
    render();
    if (state.opened) void refreshSession();
  });
  globalThis.watsonTelegramSettings?.onClose(() => {
    if (state.opened) requestContext(true);
    else {
      probe = null;
      void probeChat(true);
    }
  });
  css.addEventListener('load', safeTheme, { once: true });
  const themeObserver = new MutationObserver(safeTheme);
  for (const node of [document.documentElement, document.body, document.getElementById('Main')]) {
    if (node) themeObserver.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
  }
  window.addEventListener('focus', () => { if (state.opened && !state.busy) void refreshSession(); });
  window.addEventListener('hashchange', () => {
    probe = null;
    if (state.opened) { updateFrame(); void sync(true); }
    else void probeChat();
  });
  window.addEventListener('pagehide', () => running?.controller.abort());
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    safeTheme();
    if (autoOpen && adapter.current()) toggle(true, { focus: false });
    if (state.opened) {
      if (sessionRetryAt && performance.now() >= sessionRetryAt) void refreshSession();
      void sync();
      planRead();
    }
    else void probeChat();
  }, 750);
  render();
})();
