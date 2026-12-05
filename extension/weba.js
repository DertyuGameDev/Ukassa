(() => {
  const fixture = OT_CONFIG.fixture && location.origin === OT_CONFIG.origin && location.pathname === '/demo/';
  const permitted = fixture || (location.origin === 'https://web.telegram.org' && location.pathname.startsWith('/a/'));
  if (!permitted) return;

  const listSelector = '.MessageList:not(.type-pinned):not(.is-animating)';
  const messageSelector = '.Message[data-message-id], [data-testid="message"][data-message-id], .message-list-item[data-message-id]:not(.ActionMessage)';
  const historySelector = '.Message, .ActionMessage, .message-list-item[data-message-id], .messages-container, .local-action-message';
  const textSelector = '.text-content, [data-testid="message-text"], .message-text, .message-caption, .media-caption';
  const messageChrome = '.MessageMeta, .message-meta, .message-time, .MessageReactions, .message-reactions, .Reactions, .FactCheck, .fact-check, .Reply, .reply, .reply-wrapper, .WebPage, .web-page, .message-summary, .unsupported-plate, [aria-hidden="true"], button';
  const nonReadable = '.is-protected, .hide-on-print, .is-deleting';
  const mediaSelector = '.media-inner :is(img, video, canvas), :is(img, video, canvas):is(.full-media, .sticker-media), :is(.sticker-media, .animated-sticker, .round-video) :is(img, video, canvas)';
  const mediaMarker = '.media-inner, .sticker-media, .animated-sticker, .round-video, .File, .Document, .Audio, .Voice, .unsupported-plate';
  const emptyLabel = /^(?:no messages(?: (?:here|in this chat))?(?: yet)?|(?:в этом чате |здесь )?(?:сообщений (?:пока |ещ[её] )?нет|(?:пока |ещ[её] )?нет сообщений))[\s.!…]*$/iu;
  let previousRoute;
  let previousList;
  let listBeforeChange;
  let routeSince = 0;

  function chatKey(peer, thread) {
    return 'weba:' + peer + ':' + (!thread || thread === '-1' || thread === '0' ? 'main' : thread);
  }

  function routeKey() {
    const hash = location.hash.slice(1).split('?')[0];
    const parts = hash.match(/^(-?\d{1,20})(?:_(-?\d{1,20}))?(?:_thread)?$/);
    return parts ? chatKey(parts[1], parts[2]) : null;
  }

  function listKey(list) {
    const parts = list.dataset.listKey?.match(/^(-?\d{1,20})_(-?\d{1,20}|main)_thread$/u);
    return parts ? chatKey(parts[1], parts[2]) : null;
  }

  function visible(element) {
    if (!element?.isConnected || element.closest('[hidden], [inert]')) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  function selectedList(element) {
    const slide = element.closest('.messages-layout > .Transition > .Transition_slide');
    return (!slide || (slide.matches('.Transition_slide-active, .Transition_slide-to') &&
      !slide.matches('.Transition_slide-from, .Transition_slide-inactive'))) && visible(element);
  }

  function activeContext(context) {
    return !!context && context.key === routeKey() && context.list.matches(listSelector) && selectedList(context.list) &&
      (!context.list.dataset.listKey || listKey(context.list) === context.key);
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
    const lists = [...middle.querySelectorAll(listSelector)].filter(selectedList);
    const keyed = lists.filter((item) => listKey(item) === key);
    let list = keyed.length === 1 ? keyed[0] : null;
    if (!list && lists.length === 1 && !lists[0].dataset.listKey && lists[0] !== listBeforeChange &&
        performance.now() - routeSince >= 220) list = lists[0];
    if (!list) return null;
    const header = middle.querySelector('.MiddleHeader:not(.search-active)');
    const peers = [...(header?.querySelectorAll('.ChatInfo .Avatar[data-peer-id]:not(.saved-dialog-avatar)') || [])]
      .filter((avatar) => !avatar.closest('.Transition_slide-from, .Transition_slide-inactive'));
    if (peers.length === 1 && peers[0].dataset.peerId !== key.split(':')[1] &&
        !header.querySelector('.saved-dialog-avatar')) return null;
    previousList = list;
    listBeforeChange = null;
    const parent = list.closest('.messages-layout > .Transition > .Transition_slide, .messages-layout') || middle;
    const name = [...(header?.querySelectorAll('.fullName, .chat-title, .title, h2, [data-peer-title]') || [])]
      .find((element) => !element.closest('.Transition_slide-from, .Transition_slide-inactive') && visible(element))
      ?.textContent?.trim();
    const inputs = [...parent.querySelectorAll(':is(#editable-message-text, [data-testid="message-input"])[contenteditable="true"]:not([aria-readonly="true"])')]
      .filter(selectedList);
    return { key, title: name?.slice(0, 100) || 'Диалог Telegram', list, composer: inputs.length === 1 ? inputs[0] : null };
  }

  function cleanText(copy) {
    copy.querySelectorAll(messageChrome).forEach((item) => item.remove());
    copy.querySelectorAll('br').forEach((item) => item.replaceWith('\n'));
    return copy.textContent.trim().slice(0, 800);
  }

  function textOf(element, list) {
    for (const body of element.querySelectorAll(textSelector)) {
      if (body.closest(messageSelector) !== element || body.closest(messageChrome) ||
          !(list ? within(body, list) : visible(body))) continue;
      const text = cleanText(body.cloneNode(true));
      if (text) return text;
    }
    return '';
  }

  function within(element, list) {
    const pane = list.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const { offsetTop = 0, offsetLeft = 0, width = innerWidth, height = innerHeight } = window.visualViewport || {};
    return visible(element) && rect.bottom > Math.max(offsetTop, pane.top) && rect.top < Math.min(offsetTop + height, pane.bottom) &&
      rect.left < Math.min(offsetLeft + width, pane.right) && rect.right > Math.max(offsetLeft, pane.left);
  }

  function listContent(list) {
    return list.querySelector(':scope > :is(.Transition_slide-active, .Transition_slide-to):not(.Transition_slide-from, .Transition_slide-inactive)') || list;
  }

  function visibleMessages(context) {
    if (!activeContext(context) || context.list.matches(nonReadable)) return [];
    return [...listContent(context.list).querySelectorAll(messageSelector)]
      .filter((element) => !element.matches(nonReadable) && within(element, context.list));
  }

  function isOutgoing(element) {
    return element.matches('.own, [data-is-outgoing="true"]');
  }

  function selection(context) {
    const selected = document.getSelection();
    if (!activeContext(context) || context.list.matches(nonReadable) || !selected?.rangeCount || selected.isCollapsed) return null;
    const enclosing = (node) => {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return element && !element.closest(messageChrome) ? element.closest(textSelector) : null;
    };
    const anchor = enclosing(selected.anchorNode);
    const focus = enclosing(selected.focusNode);
    if (!anchor || anchor !== focus) return null;
    const element = anchor.closest(messageSelector);
    if (!element || element.matches(nonReadable) || !listContent(context.list).contains(element) || !within(anchor, context.list)) return null;
    const text = cleanText(selected.getRangeAt(0).cloneContents());
    return text ? { element, text } : null;
  }

  function textTarget(elements, selected, list) {
    if (selected?.text && elements.includes(selected.element)) return selected;
    for (let index = elements.length - 1; index >= 0; index--) {
      const element = elements[index];
      if (isOutgoing(element)) continue;
      const text = textOf(element, list);
      if (text) return { element, text };
    }
    return null;
  }

  function captured(elements, target, list, includeContext, includeOutgoing) {
    if (!target) return null;
    const index = elements.indexOf(target.element);
    const targetId = target.element.dataset.messageId;
    const primary = { id: targetId, text: target.text };
    const recent = includeContext ? elements.slice(Math.max(0, index - 3), index)
      .filter((element) => element.dataset.messageId !== targetId && (includeOutgoing || !isOutgoing(element)))
      .map((element) => ({ id: element.dataset.messageId, text: textOf(element, list) })).filter(({ text }) => text) : [];
    return { messages: [...recent, primary], targetId, text: primary.text };
  }

  function capture(context, selected, includeContext) {
    const elements = visibleMessages(context);
    if (!elements.length) return null;
    return captured(elements, textTarget(elements, selected, context.list), context.list, includeContext, true);
  }

  function history(context) {
    if (!activeContext(context) || context.list.matches(nonReadable)) return [];
    return [...listContent(context.list).querySelectorAll(messageSelector)].slice(-30)
      .filter((element) => !element.matches(nonReadable) && visible(element))
      .map((item) => ({ role: isOutgoing(item) ? 'staff' : 'buyer', text: textOf(item).slice(0, 500) }))
      .filter(({ text }) => text).slice(-16);
  }

  function hasChatHistory(context) {
    return activeContext(context) && !!context.list.querySelector(historySelector);
  }

  function isEmptyDirect(context) {
    if (!activeContext(context) || !visible(context.composer)) return false;
    const peer = /^weba:([1-9]\d{0,19}):main$/u.exec(context.key)?.[1];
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
    const content = listContent(list);
    for (const marker of content.querySelectorAll('.empty > span, p[dir="auto"]')) {
      if (visible(marker) && emptyLabel.test(marker.textContent.trim().replace(/\s+/gu, ' '))) return true;
    }
    // The standalone first-contact profile belongs to the loaded no-message branch.
    const contactInfo = content.querySelector('.empty > div > h3:first-child + p');
    return !fixture && visible(contactInfo);
  }

  function mediaIn(message, list) {
    const elements = [...message.querySelectorAll(mediaSelector)].filter((element) => {
      if (element.closest(messageSelector) !== message || element.closest(messageChrome + ', .media-spoiler, .blurred-bg') ||
          !within(element, list)) return false;
      const holder = element.closest('.media-inner');
      if (holder && [...holder.querySelectorAll('.media-spoiler, .protector')].some(visible)) return false;
      if (element instanceof HTMLImageElement) return element.complete && element.naturalWidth > 0;
      if (element instanceof HTMLVideoElement) return element.readyState >= 2 && element.videoWidth > 0;
      return element instanceof HTMLCanvasElement && element.width > 0 && element.height > 0 &&
        !element.classList.contains('thumbnail');
    });
    return elements.findLast((element) => !element.classList.contains('thumbnail')) || elements.at(-1) || null;
  }

  function attachment(context, selected) {
    const elements = visibleMessages(context);
    if (selected?.element) return elements.includes(selected.element) ? mediaIn(selected.element, context.list) : null;
    for (let index = elements.length - 1; index >= 0; index--) {
      const media = mediaIn(elements[index], context.list);
      if (media) return media;
    }
    return null;
  }

  function preview(context, selected) {
    if (!activeContext(context) || context.list.matches(nonReadable)) return { text: '', kind: 'unavailable' };
    const elements = visibleMessages(context);
    const target = textTarget(elements, selected, context.list);
    if (target) return { text: target.text, kind: 'text' };
    if (elements.some((element) => element.querySelector(mediaMarker + ', ' + mediaSelector))) return { text: '', kind: 'media' };
    if (elements.some((element) => isOutgoing(element) && textOf(element, context.list))) return { text: '', kind: 'outgoing' };
    return { text: '', kind: isEmptyDirect(context) ? 'empty' : 'unavailable' };
  }

  function latestIncoming(context) {
    const elements = visibleMessages(context);
    const element = elements.findLast((item) => !isOutgoing(item));
    const text = element && textOf(element, context.list);
    return text ? captured(elements, { element, text }, context.list, true, false) : null;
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
    preview, attachment, latestIncoming, insert, theme, chatHash };
})();
