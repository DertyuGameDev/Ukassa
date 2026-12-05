(() => {
  const telegramOrigin = 'https://web.telegram.org';
  if (window !== window.top || location.origin !== telegramOrigin || !location.pathname.startsWith('/a/') ||
      globalThis.watsonTelegramSettings) return;

  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/u, '');
  const settingsScreen = '.settings-main-scroll';
  const inactiveSlide = '.Transition_slide:not(.Transition_slide-active, .Transition_slide-to)';
  const unavailableRoute = '[hidden], [inert], [aria-hidden="true"], ' + inactiveSlide;
  const layoutSheet = new CSSStyleSheet();
  layoutSheet.replaceSync(`
    [data-watson-settings-layout]:is(.Transition_slide-active, .Transition_slide-to, :not(.Transition_slide)) {
      display: flex !important;
      flex-direction: column;
    }
    [data-watson-settings-layout] > :not([data-watson-settings-own], [data-watson-settings-header]),
    [data-watson-settings-header] > :not([data-watson-settings-own]) { display: none !important; }
    [data-watson-settings-fallback] {
      display: flex;
      min-block-size: var(--column-header-height, 3.5rem);
      box-sizing: border-box;
      align-items: center;
      flex: none;
      padding-inline: .75rem;
      color: var(--color-text, CanvasText);
      background: var(--color-background-secondary, Canvas);
    }
    #LeftColumn[data-watson-settings-reveal] {
      transform: none !important;
      visibility: visible !important;
      z-index: 3;
    }
    #LeftColumn[data-watson-settings-reveal]::after { display: none !important; }
    @media (max-width: 925px) {
      body:has(#LeftColumn[data-watson-settings-active]) > #otmetka-extension { display: none !important; }
    }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, layoutSheet];

  const sheets = new CSSStyleSheet();
  sheets.replaceSync(`
    :host {
      display: block;
      color: var(--color-text, CanvasText);
      color-scheme: inherit;
      font: inherit;
      min-inline-size: 0;
    }
    :host(#watson-telegram-settings-header) { inline-size: 100%; }
    :host(#watson-telegram-settings-page) { flex: 1 1 0; min-block-size: 0; }
    button {
      font: inherit;
      color: inherit;
      border: 0;
      background: transparent;
      cursor: pointer;
    }
    button:hover { background: var(--color-chat-hover, var(--color-background-secondary, #edf2f8)); }
    button:focus-visible { outline: 2px solid var(--color-primary, #2863cf); outline-offset: -2px; }
    .entry {
      display: grid;
      grid-template-columns: auto 1fr auto;
      align-items: center;
      gap: .75rem;
      box-sizing: border-box;
      inline-size: 100%;
      min-block-size: var(--watson-row-size, 3.25rem);
      padding: .375rem .875rem;
      border-radius: var(--border-radius-list-item, .75rem);
      text-align: start;
      font-weight: 550;
    }
    .mark {
      display: grid;
      inline-size: 1.875rem;
      block-size: 1.875rem;
      place-items: center;
      border-radius: .625rem;
      background: var(--color-primary, #2863cf);
      color: var(--color-primary-foreground, white);
      font-size: .875rem;
      font-weight: 750;
    }
    .chevron {
      inline-size: .45rem;
      block-size: .45rem;
      margin-inline-end: .25rem;
      color: var(--color-text-secondary, inherit);
      border-block-start: 2px solid;
      border-inline-end: 2px solid;
      transform: rotate(45deg);
    }
    .chevron:dir(rtl) { transform: rotate(-45deg); }
    .nav { display: flex; align-items: center; gap: .875rem; min-inline-size: 0; }
    h2 { margin: 0; font-size: 1.2rem; font-weight: 625; line-height: 1.25; }
    .back {
      display: grid;
      place-items: center;
      inline-size: 2.75rem;
      block-size: 2.75rem;
      flex: none;
      border-radius: 50%;
    }
    .arrow { position: relative; display: block; inline-size: 1.125rem; block-size: 2px; background: currentColor; }
    .arrow::before {
      position: absolute;
      inset-inline-start: 0;
      inset-block-start: 50%;
      inline-size: .55rem;
      block-size: .55rem;
      border-block-end: 2px solid;
      border-inline-start: 2px solid;
      transform: translateY(-50%) rotate(45deg);
      content: '';
    }
    .arrow:dir(rtl)::before { transform: translateY(-50%) rotate(-45deg); }
    .page { display: flex; flex-direction: column; block-size: 100%; overflow: hidden; }
    .status { padding: .75rem 1rem; margin: 0; }
    iframe { flex: 1 1 0; inline-size: 100%; min-block-size: 0; border: 0; display: block; }
    [hidden] { display: none !important; }
  `);

  function node(tag, name, text) {
    const element = document.createElement(tag);
    if (name) element.className = name;
    if (text) element.textContent = text;
    return element;
  }

  function shadowHost(id) {
    const host = document.createElement('div');
    host.id = id;
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.adoptedStyleSheets = [sheets];
    return { host, shadow };
  }

  function sidebar() { return document.getElementById('LeftColumn'); }

  function visible(element) {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return right > Math.max(0, left) && bottom > Math.max(0, top) && left < innerWidth && top < innerHeight &&
      getComputedStyle(element).visibility === 'visible';
  }

  function openedSettings(column) {
    for (const screen of column?.querySelectorAll('#Settings ' + settingsScreen) || []) {
      if (!screen.closest(unavailableRoute) && (screen === active?.screen || visible(screen))) return screen;
    }
    return null;
  }

  const entry = shadowHost('watson-telegram-settings-entry');
  const button = node('button', 'entry');
  button.type = 'button';
  const mark = node('span', 'mark', 'W');
  const chevron = node('span', 'chevron');
  mark.setAttribute('aria-hidden', 'true');
  chevron.setAttribute('aria-hidden', 'true');
  button.append(mark, node('span', '', 'Watson.ai'), chevron);
  entry.shadow.append(button);

  let active;
  let frame;
  let onClosed;
  let palette;
  let authorization = Promise.resolve();

  function settingsGroup(screen) {
    const known = screen.querySelector('[data-testid="settings-account"], [data-testid="settings-general"]');
    const row = known?.closest('[data-list-row], .ListItem, .settings-item') || known;
    if (row && screen.contains(row.parentElement)) return { parent: row.parentElement, row };

    const groups = new Map();
    for (const nativeRow of screen.querySelectorAll('[data-list-row]')) {
      const parent = nativeRow.parentElement;
      const group = groups.get(parent);
      if (group) group.rows++;
      else groups.set(parent, { parent, row: nativeRow, rows: 1 });
    }
    const [mainGroup] = [...groups.values()].sort((first, second) => second.rows - first.rows);
    if (mainGroup) return mainGroup;

    const group = screen.querySelector('.settings-section, .settings-group');
    return { parent: group || screen, row: group?.querySelector('.ListItem, button, [role="button"]') };
  }

  async function revoke(embedToken) {
    if (!embedToken) return;
    try { await chrome.runtime.sendMessage({ kind: 'revokeOptionsEmbed', embedToken }); }
    catch { /* The embedding tab or extension may be closing. */ }
  }

  function close(state, refresh = true) {
    if (active !== state) return;
    active = undefined;
    state.listeners.abort();
    clearTimeout(state.timeout);
    state.layer.removeAttribute('data-watson-settings-layout');
    state.nativeHeader?.removeAttribute('data-watson-settings-header');
    state.column.removeAttribute('data-watson-settings-active');
    state.column.removeAttribute('data-watson-settings-reveal');
    state.page.remove();
    state.header.remove();
    void revoke(state.embedToken);
    if (state.scrollArea?.isConnected && !state.layer.closest(unavailableRoute)) state.scrollArea.scrollTop = state.scrollTop;
    if (state.trigger?.isConnected && !state.layer.closest(unavailableRoute)) state.trigger.focus({ preventScroll: true });
    if (refresh) onClosed?.();
    schedule();
  }

  function requestClose(state) {
    if (active !== state || state.closing) return;
    if (state.iframe.hidden || !state.iframe.isConnected || !state.embedToken) {
      close(state);
      return;
    }
    state.closing = true;
    state.back.setAttribute('aria-disabled', 'true');
    state.status.hidden = false;
    state.status.textContent = 'Завершаем изменения базы…';
    state.iframe.contentWindow.postMessage({ kind: 'watson:settings:prepare-close', embedToken: state.embedToken }, extensionOrigin);
  }

  function unavailable(state) {
    clearTimeout(state.timeout);
    state.iframe.remove();
    void revoke(state.embedToken);
    state.embedToken = undefined;
    state.status.hidden = false;
    state.status.textContent = 'Настройки недоступны. Вернитесь назад и откройте Watson.ai снова.';
    state.back.focus({ preventScroll: true });
  }

  async function authorize(state) {
    const request = authorization.then(() => active === state &&
      chrome.runtime.sendMessage({ kind: 'authorizeOptionsEmbed' })).catch(() => null);
    authorization = request;
    const response = await request;
    const embedToken = response?.data?.embedToken;
    if (active !== state) { void revoke(embedToken); return; }
    if (!/^[\da-f-]{36}$/u.test(embedToken || '')) { unavailable(state); return; }
    state.embedToken = embedToken;
    state.iframe.src = chrome.runtime.getURL('options.html') + '#telegram=' + embedToken;
    state.content.append(state.iframe);
    state.timeout = setTimeout(() => unavailable(state), 12_000);
  }

  function sendTheme(state) {
    if (state.iframe.hidden || !state.iframe.isConnected) return;
    const theme = palette || globalThis.otmetkaWebA?.theme();
    const signature = JSON.stringify(theme);
    if (!theme || signature === state.theme) return;
    state.theme = signature;
    state.iframe.contentWindow.postMessage({ kind: 'watson:settings:palette', theme }, extensionOrigin);
  }

  function setPalette(theme) {
    palette = theme;
    if (active) sendTheme(active);
  }

  function open(trigger) {
    if (active) {
      active.back.focus({ preventScroll: true });
      return true;
    }
    const column = sidebar();
    if (!column || column.closest(unavailableRoute)) return false;
    const screen = openedSettings(column);
    const nativeSlide = column.querySelector('#Settings > .Transition_slide-active');
    const layer = screen?.closest('.Transition_slide') || screen?.parentElement ||
      (nativeSlide && !nativeSlide.closest(unavailableRoute) ? nativeSlide : null) ||
      column.querySelector(':scope > .Transition_slide-active') || column;
    const nativeHeader = layer.querySelector(':scope > [data-testid="settings-header"], :scope > .left-header');
    const scrollArea = screen || layer.querySelector('.settings-content');
    const scrollTop = scrollArea?.scrollTop;
    const reveal = !visible(column);

    const heading = shadowHost('watson-telegram-settings-header');
    const nav = node('div', 'nav');
    const back = node('button', 'back');
    back.type = 'button';
    back.setAttribute('aria-label', 'Назад');
    const arrow = node('span', 'arrow');
    arrow.setAttribute('aria-hidden', 'true');
    back.append(arrow);
    nav.append(back, node('h2', '', 'Watson.ai'));
    heading.shadow.append(nav);
    heading.host.setAttribute('data-watson-settings-own', '');
    const header = nativeHeader ? heading.host : node('header', 'left-header secondary');
    if (!nativeHeader) {
      header.append(heading.host);
      header.setAttribute('data-watson-settings-own', '');
      header.setAttribute('data-watson-settings-fallback', '');
    }

    const page = shadowHost('watson-telegram-settings-page');
    page.host.setAttribute('data-watson-settings-own', '');
    const content = node('section', 'page');
    content.setAttribute('aria-label', 'Настройки Watson.ai');
    const status = node('p', 'status', 'Загружаем настройки…');
    status.setAttribute('role', 'status');
    content.append(status);
    page.shadow.append(content);
    const iframe = document.createElement('iframe');
    iframe.title = 'Настройки Watson.ai';
    iframe.allow = 'clipboard-write';
    iframe.referrerPolicy = 'no-referrer';
    iframe.hidden = true;

    const listeners = new AbortController();
    const state = { column, layer, screen, nativeHeader, header, page: page.host, content, status, iframe, back,
      trigger, listeners, scrollArea, scrollTop };
    active = state;
    column.setAttribute('data-watson-settings-active', '');
    if (reveal) column.setAttribute('data-watson-settings-reveal', '');
    layer.setAttribute('data-watson-settings-layout', '');
    if (nativeHeader) {
      nativeHeader.setAttribute('data-watson-settings-header', '');
      nativeHeader.append(header);
    } else layer.prepend(header);
    layer.append(page.host);

    const options = { signal: listeners.signal };
    back.addEventListener('click', () => requestClose(state), options);
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      requestClose(state);
    }, { ...options, capture: true });
    window.addEventListener('message', (event) => {
      if (active !== state || !iframe.isConnected || !event.isTrusted ||
          event.origin !== extensionOrigin || event.source !== iframe.contentWindow) return;
      switch (event.data?.kind) {
        case 'watson:settings:close-request': requestClose(state); break;
        case 'watson:settings:close-ready':
          if (state.closing) close(state);
          break;
        case 'watson:settings:close-blocked':
          if (state.closing) {
            state.closing = false;
            state.back.removeAttribute('aria-disabled');
            status.textContent = 'Часть файлов не загрузилась. Повторите загрузку или вернитесь назад.';
            state.back.focus({ preventScroll: true });
          }
          break;
        case 'watson:settings:refused': unavailable(state); break;
        case 'watson:settings:ready':
          clearTimeout(state.timeout);
          status.hidden = true;
          iframe.hidden = false;
          sendTheme(state);
          break;
      }
    }, options);
    back.focus({ preventScroll: true });
    void authorize(state);
    return true;
  }

  function reconcile() {
    frame = undefined;
    const column = sidebar();
    if (active && !active.page.isConnected) close(active);
    if (active && (active.column !== column || !active.layer.isConnected ||
        !active.header.isConnected || active.layer.closest(unavailableRoute))) requestClose(active);

    const screen = openedSettings(column);
    if (screen) {
      const { parent, row } = settingsGroup(screen);
      if (entry.host.parentElement !== parent) parent.append(entry.host);
      if (row && screen !== active?.screen) {
        const height = row.getBoundingClientRect().height;
        const size = height >= 44 && height <= 96 ? height + 'px' : '';
        if (entry.host.style.getPropertyValue('--watson-row-size') !== size) entry.host.style.setProperty('--watson-row-size', size);
      }
    } else entry.host.remove();
    if (active) {
      if (!visible(active.column)) active.column.setAttribute('data-watson-settings-reveal', '');
      sendTheme(active);
    }
  }

  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(reconcile);
  }
  button.addEventListener('click', () => {
    if (openedSettings(sidebar())?.contains(entry.host)) open(button);
  });
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'hidden', 'inert', 'aria-hidden']
  });
  document.addEventListener('transitionend', schedule, true);
  window.addEventListener('resize', schedule);
  window.addEventListener('hashchange', () => { if (active) requestClose(active); });
  window.addEventListener('pagehide', () => { if (active) close(active, false); });
  globalThis.watsonTelegramSettings = { open, setPalette, onClose(callback) { onClosed = callback; } };
  reconcile();
})();
