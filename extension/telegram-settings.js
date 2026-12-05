(() => {
  const telegramOrigin = 'https://web.telegram.org';
  if (window !== window.top || location.origin !== telegramOrigin || !location.pathname.startsWith('/a/') ||
      globalThis.watsonTelegramSettings) return;

  const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/u, '');
  const sheets = new CSSStyleSheet();
  sheets.replaceSync(`
    :host {
      display: block;
      color: var(--color-text, #192333);
      color-scheme: inherit;
      font: 14px/1.45 ui-rounded, "SF Pro Rounded", system-ui, sans-serif;
    }
    .entry, .dismiss {
      font: inherit;
      font-weight: 720;
      color: inherit;
      border: 0;
      cursor: pointer;
    }
    .entry {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      min-height: 48px;
      padding: 8px 12px;
      border-radius: 12px;
      text-align: start;
      background: var(--color-background, #fff);
    }
    .section { margin: 8px 12px; }
    .entry:hover, .dismiss:hover { background: var(--color-background-secondary, #edf2f8); }
    button:focus-visible { outline: 2px solid var(--color-primary, #2863cf); outline-offset: 2px; }
    .mark {
      display: grid;
      width: 26px;
      height: 26px;
      place-items: center;
      border-radius: 9px;
      background: #2863cf;
      color: white;
    }
    dialog {
      position: fixed;
      inset: 0;
      box-sizing: border-box;
      width: min(460px, calc(100vw - 24px));
      height: min(700px, calc(100dvh - 24px));
      max-width: none;
      max-height: none;
      margin: auto;
      padding: 0;
      border: 0;
      border-radius: 18px;
      overflow: hidden;
      background: var(--color-background, #f8fafd);
      color: inherit;
      box-shadow: 0 16px 48px rgb(20 30 55 / 22%);
    }
    dialog[open] { display: flex; flex-direction: column; animation: appear 150ms ease-out; }
    dialog::backdrop { background: rgb(17 24 39 / 32%); }
    @keyframes appear {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: none; }
    }
    @media (prefers-reduced-motion: reduce) { dialog[open] { animation: none; } }
    header {
      display: flex;
      flex: none;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 14px;
    }
    h2 { margin: 0; font-size: 17px; font-weight: 760; }
    .dismiss {
      min-height: 44px;
      padding: 0 8px;
      border-radius: 9px;
      background: transparent;
    }
    .status { margin: 8px 14px; }
    iframe { flex: 1; width: 100%; min-height: 0; border: 0; }
    [hidden] { display: none !important; }
  `);

  function shadowHost(id) {
    const host = document.createElement('div');
    host.id = id;
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.adoptedStyleSheets = [sheets];
    return { host, shadow };
  }

  function openedSettings() {
    for (const screen of document.querySelectorAll('#LeftColumn #Settings .settings-main-scroll')) {
      if (screen.closest('[hidden], [inert], [aria-hidden="true"], .Transition_slide:not(.Transition_slide-active)')) continue;
      const { left, right, top, bottom } = screen.getBoundingClientRect();
      if (right > Math.max(0, left) && bottom > Math.max(0, top) && left < innerWidth && top < innerHeight &&
          getComputedStyle(screen).visibility === 'visible') return screen;
    }
    return null;
  }

  const entry = shadowHost('watson-telegram-settings-entry');
  const section = document.createElement('section');
  section.className = 'section';
  section.setAttribute('aria-label', 'Watson.ai');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'entry';
  button.setAttribute('aria-haspopup', 'dialog');
  const mark = document.createElement('span');
  mark.className = 'mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = 'W';
  button.append(mark, 'Watson.ai');
  section.append(button);
  entry.shadow.append(section);

  let active;
  let frame;
  let authorization = Promise.resolve();
  async function revoke(embedToken) {
    if (!embedToken) return;
    try { await chrome.runtime.sendMessage({ kind: 'revokeOptionsEmbed', embedToken }); }
    catch { /* The embedding tab or extension may be closing. */ }
  }

  function close(state) {
    if (active !== state) return;
    active = undefined;
    state.listeners.abort();
    clearTimeout(state.timeout);
    state.dialog.close();
    state.host.remove();
    void revoke(state.embedToken);
    if (state.trigger?.isConnected) state.trigger.focus({ preventScroll: true });
  }

  function unavailable(state) {
    clearTimeout(state.timeout);
    state.iframe.remove();
    void revoke(state.embedToken);
    state.embedToken = undefined;
    state.status.hidden = false;
    state.status.textContent = 'Настройки недоступны. Откройте их ещё раз.';
    state.dismiss.focus({ preventScroll: true });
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
    state.dialog.append(state.iframe);
    state.timeout = setTimeout(() => unavailable(state), 12_000);
  }

  function open(trigger) {
    if (active) {
      active.dismiss.focus({ preventScroll: true });
      return true;
    }
    const { host, shadow } = shadowHost('watson-telegram-settings-dialog');
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'watson-settings-heading');
    const header = document.createElement('header');
    const heading = document.createElement('h2');
    heading.id = 'watson-settings-heading';
    heading.textContent = 'Настройки Watson.ai';
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'dismiss';
    dismiss.textContent = 'Закрыть';
    dismiss.autofocus = true;
    header.append(heading, dismiss);
    const status = document.createElement('p');
    status.className = 'status';
    status.setAttribute('role', 'status');
    status.textContent = 'Загружаем настройки…';
    const iframe = document.createElement('iframe');
    iframe.title = 'Настройки Watson.ai';
    iframe.allow = 'clipboard-write';
    iframe.referrerPolicy = 'no-referrer';
    iframe.hidden = true;
    dialog.append(header, status);
    shadow.append(dialog);
    document.body.append(host);
    const listeners = new AbortController();
    const state = { host, dialog, dismiss, iframe, status, listeners, screen: openedSettings(), trigger };
    active = state;
    const options = { signal: listeners.signal };
    dismiss.addEventListener('click', () => close(state), options);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close(state);
    }, options);
    dialog.addEventListener('close', () => close(state), options);
    window.addEventListener('message', (event) => {
      if (active !== state || !iframe.isConnected || !event.isTrusted ||
          event.origin !== extensionOrigin || event.source !== iframe.contentWindow) return;
      switch (event.data?.kind) {
        case 'watson:settings:close': close(state); break;
        case 'watson:settings:refused': unavailable(state); break;
        case 'watson:settings:ready':
          clearTimeout(state.timeout);
          status.hidden = true;
          iframe.hidden = false;
          iframe.focus({ preventScroll: true });
          break;
      }
    }, options);
    dialog.showModal();
    void authorize(state);
    return true;
  }

  function reconcile() {
    frame = undefined;
    const screen = openedSettings();
    if (entry.host.parentElement !== screen) {
      entry.host.remove();
      if (screen) screen.insertBefore(entry.host, screen.children[1] || null);
    }
    if (active?.screen && active.screen !== screen) close(active);
  }

  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(reconcile);
  }
  button.addEventListener('click', () => {
    const screen = openedSettings();
    if (screen && screen === entry.host.parentElement) open(button);
  });
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'inert', 'aria-hidden']
  });
  document.addEventListener('transitionend', schedule, true);
  window.addEventListener('resize', schedule);
  window.addEventListener('hashchange', () => { if (active) close(active); });
  window.addEventListener('pagehide', () => { if (active) close(active); });
  globalThis.watsonTelegramSettings = { open };
  reconcile();
})();
