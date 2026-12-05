(() => {
  const fixture = OT_CONFIG.fixture && location.origin === OT_CONFIG.origin && location.pathname === '/demo/';
  const permitted = fixture || (location.origin === 'https://web.telegram.org' && location.pathname.startsWith('/a/'));
  if (!permitted) return;

  const messageSelector = '.Message[data-message-id]';
  const historySelector = '.Message, [data-message-id], .messages-container, .local-action-message';
  const emptyLabel = /^(?:no messages(?: (?:here|in this chat))?(?: yet)?|(?:в этом чате |здесь )?(?:сообщений (?:пока |ещ[её] )?нет|(?:пока |ещ[её] )?нет сообщений))[\s.!…]*$/iu;
  let previousRoute;
  let previousList;
  let listBeforeChange;
  let routeSince = 0;
  let savedWidth;
  let dockedApp;
  let dockAnimation;

  function routeKey() {
    const hash = location.hash.slice(1).split('?')[0];
    const parts = hash.match(/^(-?\d{1,20})(?:_(-?\d{1,20}))?(?:_thread)?$/);
    return parts ? 'weba:' + parts[1] + ':' + (parts[2] || 'main') : null;
  }

  function visible(element) {
    if (!element?.isConnected || !element.getClientRects().length) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  function selectedList(element) {
    const slide = element.closest('.messages-layout > .Transition > .Transition_slide');
    return (!slide || slide.classList.contains('Transition_slide-active') ||
      slide.classList.contains('Transition_slide-to')) && visible(element);
  }

  function current() {
    const key = routeKey();
    if (key !== previousRoute) {
      listBeforeChange = previousList;
      previousRoute = key;
      routeSince = performance.now();
    }
    const middle = document.getElementById('MiddleColumn');
    if (!key || !middle) return null;
    const lists = [...middle.querySelectorAll('.MessageList:not(.type-pinned):not(.is-animating):not(.hide-on-print):not(.select-mode-active)')]
      .filter(selectedList);
    const list = lists.length === 1 ? lists[0] : null;
    if (!list || (listBeforeChange && list === listBeforeChange) || performance.now() - routeSince < 220) return null;
    previousList = list;
    listBeforeChange = null;
    const parent = list.closest('.messages-layout') || middle;
    const header = middle.querySelector('.MiddleHeader:not(.search-active)');
    const name = header?.querySelector('.fullName, .chat-title, .title, h2, [data-peer-title]')?.textContent?.trim();
    const inputs = [...parent.querySelectorAll('#editable-message-text[contenteditable="true"]')].filter(selectedList);
    return { key, title: name?.slice(0, 100) || 'Диалог Telegram', list, composer: inputs.length === 1 ? inputs[0] : null };
  }

  function textOf(element) {
    const text = element.querySelector('.text-content');
    if (!text) return '';
    const copy = text.cloneNode(true);
    copy.querySelectorAll('.MessageMeta, .message-meta, [aria-hidden="true"], .MessageReactions, button').forEach((item) => item.remove());
    return copy.textContent.trim().slice(0, 800);
  }

  function within(element, list) {
    const pane = list.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return visible(element) && rect.bottom > Math.max(0, pane.top) && rect.top < Math.min(innerHeight, pane.bottom) &&
      rect.left < Math.min(innerWidth, pane.right) && rect.right > Math.max(0, pane.left);
  }

  function selection(context) {
    const selected = document.getSelection();
    if (!context || !selected || selected.isCollapsed) return null;
    const enclosing = (node) => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('.text-content');
    const anchor = enclosing(selected.anchorNode);
    const focus = enclosing(selected.focusNode);
    if (!anchor || anchor !== focus) return null;
    const element = anchor.closest(messageSelector);
    if (!element || !context.list.contains(element) || !within(element, context.list)) return null;
    const text = selected.toString().trim().slice(0, 800);
    return text ? { element, text } : null;
  }

  function capture(context, selected, includeContext) {
    if (!context || context.key !== routeKey()) return null;
    const elements = [...context.list.querySelectorAll(messageSelector)].filter((element) => within(element, context.list));
    const validSelection = selected?.element && elements.includes(selected.element);
    const incoming = elements.findLast((element) => !element.classList.contains('own') && textOf(element));
    const target = validSelection ? selected.element : (incoming || (OT_CONFIG.telegramDemo && elements.findLast((element) => textOf(element))));
    if (!target) return null;
    const message = (element, text = textOf(element)) => ({ id: element.dataset.messageId, text });
    const recent = includeContext ? elements.slice(Math.max(0, elements.indexOf(target) - 3), elements.indexOf(target))
      .map((item) => message(item)).filter((item) => item.text) : [];
    const primary = message(target, validSelection ? selected.text : textOf(target));
    return { messages: [...recent.filter(({ id }) => id !== primary.id), primary], targetId: primary.id, text: primary.text };
  }

  function history(context) {
    if (!context || context.key !== routeKey()) return [];
    return [...context.list.querySelectorAll(messageSelector)].slice(-30).filter(visible)
      .map((item) => ({ role: item.classList.contains('own') ? 'staff' : 'buyer', text: textOf(item).slice(0, 500) }))
      .filter(({ text }) => text).slice(-16);
  }

  function hasChatHistory(context) {
    return !!context && context.key === routeKey() && !!context.list.querySelector(historySelector);
  }

  function isEmptyDirect(context) {
    if (!context?.composer || context.key !== routeKey() || !visible(context.composer) || !selectedList(context.list)) return false;
    const peer = /^([1-9]\d{0,19})(?:\?|$)/u.exec(location.hash.slice(1))?.[1];
    if (!peer || peer === '777000') return false;
    const list = context.list;
    const header = list.closest('#MiddleColumn')?.querySelector('.MiddleHeader:not(.search-active)');
    if (!header || header.querySelector('.saved-dialog-avatar, .saved-messages, .replies-bot-account, .status.DotAnimation, [data-is-bot="true"]')) return false;
    if (!fixture) {
      const avatar = header.querySelector('.ChatInfo .Avatar[data-peer-id]');
      // Web A displays the phone action only for supported person-to-person chats.
      if (avatar?.dataset.peerId !== peer || !header.querySelector('.header-tools .icon-phone')) return false;
    }
    if (hasChatHistory(context) || list.querySelector('.Loading, [aria-busy="true"]') ||
        list.querySelector(':scope > .Transition_slide-from, :scope > .Transition_slide-to')) return false;
    const content = list.querySelector(':scope > .Transition_slide-active') || list;
    for (const marker of content.querySelectorAll('.empty > span, p[dir="auto"]')) {
      if (visible(marker) && emptyLabel.test(marker.textContent.trim().replace(/\s+/gu, ' '))) return true;
    }
    // The standalone first-contact profile belongs to the loaded no-message branch.
    const contactInfo = content.querySelector('.empty > div > h3:first-child + p');
    return !fixture && visible(contactInfo);
  }

  function attachment(context) {
    if (!context || context.key !== routeKey()) return null;
    const selector = '.media-inner img, .media-inner video, img.full-media, video.full-media, .sticker-media img, .sticker-media video, .sticker-media canvas, .animated-sticker canvas';
    return [...context.list.querySelectorAll(selector)].findLast((element) =>
      element.closest(messageSelector) && within(element, context.list)) || null;
  }

  function latestIncoming(context) {
    if (!context || context.key !== routeKey()) return null;
    const element = [...context.list.querySelectorAll(messageSelector)].findLast((item) =>
      !item.classList.contains('own') && within(item, context.list) && textOf(item));
    return element ? capture(context, { element, text: textOf(element) }, true) : null;
  }

  function insert(context, text) {
    const chat = current();
    if (!chat || chat.key !== context.key || chat.list !== context.list || !chat.composer ||
        document.visibilityState !== 'visible' || !document.hasFocus()) return 'Сверьте открытый диалог или скопируйте черновик.';
    if (chat.composer.textContent.trim() || chat.composer.querySelector('img, video, audio, canvas, svg, [data-document-id]')) {
      return 'В поле уже есть черновик. Скопируйте ответ для ручной вставки.';
    }
    chat.composer.focus({ preventScroll: true });
    if (routeKey() !== chat.key || !chat.composer.isConnected) return 'Диалог изменился. Откройте нужную переписку.';
    if (!document.execCommand('insertText', false, text)) {
      return 'Редактор не принял черновик. Используйте кнопку «Копировать».';
    }
    return '';
  }

  function changeWidth(app, width, priority, motion) {
    const from = motion && app.getBoundingClientRect().width;
    dockAnimation?.cancel();
    if (width) app.style.setProperty('width', width, priority);
    else app.style.removeProperty('width');
    if (!motion?.duration || !from) return;
    const to = app.getBoundingClientRect().width;
    dockAnimation = Math.abs(to - from) > 1 ? app.animate({ width: [from + 'px', to + 'px'] }, motion) : undefined;
  }

  function dock(open, width, motion) {
    const app = document.getElementById('Main');
    if (dockedApp && (!open || dockedApp !== app || innerWidth < 1040)) {
      changeWidth(dockedApp, savedWidth.value, savedWidth.priority, dockedApp === app && innerWidth >= 1040 ? motion : undefined);
      dockedApp = null;
    }
    if (!open || !app || innerWidth < 1040) return;
    if (!dockedApp) savedWidth = { value: app.style.getPropertyValue('width'), priority: app.style.getPropertyPriority('width') };
    dockedApp = app;
    const next = 'calc(100% - ' + width + 'px)';
    if (app.style.getPropertyValue('width') !== next) changeWidth(app, next, '', motion);
  }

  const colorNames = {
    bg: '--color-background', surface: '--color-background-secondary', selected: '--color-background-selected',
    text: '--color-text', muted: '--color-text-secondary', border: '--color-borders', accent: '--color-primary',
    link: '--color-links', ink: '--color-primary-foreground', shade: '--color-primary-shade',
    press: '--color-primary-shade-darker', good: '--color-text-green', danger: '--color-error'
  };

  function theme() {
    const base = document.getElementById('Main') || document.body;
    const style = getComputedStyle(base);
    const result = {};
    for (const [key, css] of Object.entries(colorNames)) {
      const value = style.getPropertyValue(css).trim();
      if (value && CSS.supports('color', value)) result[key] = value;
    }
    const button = base.querySelector('.MiddleHeader button.Button');
    const radius = button ? getComputedStyle(button).borderRadius : style.getPropertyValue('--border-radius-default');
    if (/^\d+(?:\.\d+)?(?:px|rem)$/.test(radius) && parseFloat(radius) <= 16) result.radius = radius;
    result.font = style.fontFamily || getComputedStyle(document.body).fontFamily;
    result.scheme = document.documentElement.classList.contains('theme-dark') || document.body.classList.contains('theme-dark') ||
      style.colorScheme === 'dark' ? 'dark' : 'light';
    return result;
  }

  async function chatHash(key) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  globalThis.otmetkaWebA = { fixture, current, routeKey, selection, capture, history, hasChatHistory, isEmptyDirect,
    attachment, latestIncoming, insert, dock, theme, chatHash };
})();
