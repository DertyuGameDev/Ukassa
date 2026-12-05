(() => {
  const fixture = OT_CONFIG.fixture && location.origin === OT_CONFIG.origin && location.pathname === '/demo/';
  const permitted = fixture || (location.origin === 'https://web.telegram.org' && location.pathname.startsWith('/a/'));
  if (!permitted) return;

  const listSelector = '.MessageList:not(.type-pinned):not(.is-animating)';
  const messageSelector = '.Message[data-message-id], [data-testid="message"][data-message-id], .message-list-item[data-message-id]:not(.ActionMessage)';
  const historySelector = '.Message, .ActionMessage, .message-list-item[data-message-id], .messages-container, .local-action-message';
  const textSelector = '.text-content, [data-testid="message-text"], .message-text, .message-caption, .media-caption';
  const messageChrome = '.MessageMeta, .message-meta, .message-time, .MessageReactions, .message-reactions, .Reactions, .FactCheck, .fact-check, .Reply, .reply, .reply-wrapper, .WebPage, .web-page, .message-summary, .unsupported-plate, [aria-hidden="true"], [hidden], [inert], [data-entity-type="MessageEntitySpoiler"], .spoiler, .spoiler-text, .spoiler-word, button';
  const nonReadable = '.is-protected, .hide-on-print, .is-deleting';
  const mediaSelector = '.media-inner :is(img, video, canvas), :is(img, video, canvas):is(.full-media, .sticker-media), :is(.sticker-media, .animated-sticker, .round-video) :is(img, video, canvas)';
  const mediaMarker = '.media-inner, .sticker-media, .animated-sticker, .round-video, .File, .Document, .Audio, .Voice, .unsupported-plate';
  const historyIds = messageSelector + ', .ActionMessage[data-message-id]';
  const historyScanMs = 20_000;
  const historyIdleMs = 2_200;
  const restoreScanMs = 8_000;
  const scans = new WeakSet();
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

  function cleanText(copy, limit = 800) {
    copy.querySelectorAll(messageChrome).forEach((item) => item.remove());
    copy.querySelectorAll('br').forEach((item) => item.replaceWith('\n'));
    copy.querySelectorAll('img.emoji[alt]').forEach((item) => item.replaceWith(item.alt));
    return copy.textContent.trim().slice(0, limit);
  }

  function textOf(element, list, limit) {
    for (const body of element.querySelectorAll(textSelector)) {
      if (body.closest(messageSelector) !== element || body.closest(messageChrome) ||
          !(list ? within(body, list) : visible(body))) continue;
      const text = cleanText(body.cloneNode(true), limit);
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

  function historyRows(context) {
    return [...listContent(context.list).querySelectorAll(historyIds)]
      .filter((element) => !element.matches(nonReadable) && visible(element) && /^[A-Za-z0-9:_.-]{1,80}$/u.test(element.dataset.messageId));
  }

  function historyMarker(context, { atNewest = false } = {}) {
    if (!activeContext(context) || context.list.matches(nonReadable)) return null;
    const rows = historyRows(context);
    const { scrollHeight, scrollTop, clientHeight } = context.list;
    if (atNewest && (scrollHeight - scrollTop - clientHeight > 6 || !historyEnd(context, rows, 1))) return null;
    return rows.at(-1)?.dataset.messageId ?? null;
  }

  function historyMedia(root) {
    const kinds = [
      ['sticker', '.sticker-media, .animated-sticker, .sticker, [data-media-type="sticker"]'],
      ['voice', '.voice, .Voice, [data-media-type="voice"]'],
      ['audio', '.audio, .Audio, audio, [data-media-type="audio"]'],
      ['file', '.document, .Document, .File, [data-media-type="document"]'],
      ['video', '.video, .round-video, .message-media-duration, video, [data-media-type="video"]'],
      ['photo', 'img.full-media, .media-inner img, [data-media-type="photo"]'],
      ['other', mediaMarker + ', ' + mediaSelector]
    ];
    for (const [kind, selector] of kinds) {
      if (root.matches(selector) || [...root.querySelectorAll(selector)].some((node) => !node.closest(messageChrome))) return kind;
    }
    return undefined;
  }

  function storeHistory(rows, messages, readNodes) {
    for (const element of rows) {
      if (element.matches('.ActionMessage')) continue;
      const id = element.dataset.messageId;
      if (readNodes.get(element) === id && messages.get(id)?.text) continue;
      const role = isOutgoing(element) ? 'staff' : 'buyer';
      const text = textOf(element, undefined, Infinity);
      const media = historyMedia(element);
      if (text || media) messages.set(id, { id, role, text, ...(media && { media }) });
      readNodes.set(element, id);
      for (const item of element.querySelectorAll('.album-item [id^="album-media-message"]')) {
        const albumId = /^album-media-message-?(\d+)$/u.exec(item.id)?.[1];
        const kind = historyMedia(item);
        if (albumId && albumId !== id && kind && !messages.has(albumId)) {
          messages.set(albumId, { id: albumId, role, text: '', media: kind });
        }
      }
    }
  }

  function historyWait(signal, time = 80) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, time);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  function scrollHistory(list, direction) {
    const top = list.scrollTop;
    const range = Math.max(0, list.scrollHeight - list.clientHeight);
    const step = Math.max(1, Math.floor(list.clientHeight * 0.8));
    const next = Math.min(range, Math.max(0, top + direction * step));
    if (Math.abs(top - next) < 1) return false;
    list.scrollTo({ top: next, behavior: 'instant' });
    return true;
  }

  function historyPosition(list, rows) {
    const bounds = list.getBoundingClientRect();
    const top = list.scrollTop;
    const first = rows.find((element) => {
      const message = element.getBoundingClientRect();
      return message.bottom > bounds.top && message.top < bounds.bottom;
    });
    return {
      top, bottomGap: Math.max(0, list.scrollHeight - list.clientHeight - top),
      id: first?.dataset.messageId, offset: first ? first.getBoundingClientRect().top - bounds.top : 0
    };
  }

  function historyEnd(context, rows, direction) {
    const content = listContent(context.list);
    if (!rows.length && isEmptyDirect(context)) return true;
    const staticDemo = fixture && !content.querySelector('.messages-container, .backwards-trigger, .forwards-trigger');
    if (direction > 0) return !!content.querySelector('.list-bottom-marker') || staticDemo;
    const thread = context.key.split(':').at(-1);
    return rows.some((element) => element.dataset.messageId === '1' || element.dataset.messageId === thread) ||
      staticDemo;
  }

  async function restoreHistoryPosition(context, position, canRestore, signal) {
    const { list } = context;
    const deadline = performance.now() + restoreScanMs;
    let lastMove = performance.now();
    while (canRestore() && performance.now() < deadline) {
      const rows = historyRows(context);
      const anchor = rows.find((element) => element.dataset.messageId === position.id);
      if (anchor) {
        const offset = anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
        if (Math.abs(offset - position.offset) < 2) return;
        const top = Math.min(Math.max(0, list.scrollHeight - list.clientHeight),
          Math.max(0, list.scrollTop + offset - position.offset));
        if (Math.abs(top - list.scrollTop) < 1) return;
        list.scrollTo({ top, behavior: 'instant' });
      } else if (!position.id || (position.bottomGap < 3 && historyEnd(context, rows, 1))) {
        list.scrollTo({ top: position.id ? list.scrollHeight - list.clientHeight - position.bottomGap : position.top, behavior: 'instant' });
        return;
      } else {
        const firstId = rows[0]?.dataset.messageId;
        const direction = /^\d+$/u.test(position.id) && /^\d+$/u.test(firstId || '') &&
          BigInt(position.id) < BigInt(firstId) ? -1 : 1;
        if (scrollHistory(list, direction)) lastMove = performance.now();
        if (performance.now() - lastMove >= historyIdleMs) break;
      }
      await historyWait(signal);
    }
    if (canRestore()) list.scrollTo({ top: position.top, behavior: 'instant' });
  }

  function historyForeground() {
    return document.visibilityState === 'visible' && document.hasFocus();
  }

  function watchHistoryInterruption(signal, onInterrupt) {
    const userEvents = ['pointerdown', 'wheel', 'touchstart', 'keydown'];
    const stop = (event) => {
      if (!event.isTrusted || (event.type === 'blur' && event.target !== window) ||
          (event.type === 'visibilitychange' && historyForeground())) return;
      onInterrupt(userEvents.includes(event.type) ? 'user' : 'context');
    };
    const events = { capture: true, passive: true, signal };
    for (const type of [...userEvents, 'blur', 'hashchange']) window.addEventListener(type, stop, events);
    document.addEventListener('visibilitychange', stop, events);
  }

  async function collectHistory(context, { signal, onProgress } = {}) {
    if (!activeContext(context) || context.list.matches(nonReadable) || signal?.aborted ||
        !historyForeground() || scans.has(context.list)) {
      return { messages: [], complete: false };
    }
    const { list } = context;
    const controller = new AbortController();
    const scanSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const messages = new Map();
    const readNodes = new WeakMap();
    const initialRows = historyRows(context);
    const position = historyPosition(list, initialRows);
    const sameList = () => activeContext(context) && current()?.list === list;
    const canRestore = () => !controller.signal.aborted && historyForeground() && sameList() && !list.matches(nonReadable);
    const canScan = () => !scanSignal.aborted && canRestore();
    let interrupted;
    watchHistoryInterruption(controller.signal, (reason) => {
      interrupted = reason;
      controller.abort();
    });
    scans.add(list);
    const deadline = performance.now() + historyScanMs;
    let reported = -1;
    let moved = false;
    function ingest(rows) {
      storeHistory(rows, messages, readNodes);
      if (reported === messages.size) return;
      reported = messages.size;
      try { onProgress?.({ count: reported }); } catch { /* Keep the scroll transaction intact. */ }
    }
    async function scan(direction) {
      let lastChange = performance.now();
      let previousSize = messages.size;
      let windowIds = '';
      while (canScan() && performance.now() < deadline) {
        const rows = historyRows(context);
        ingest(rows);
        if (historyEnd(context, rows, direction)) return true;
        const stamp = [rows[0]?.dataset.messageId, rows.at(-1)?.dataset.messageId, rows.length].join(':');
        const wentFurther = scrollHistory(list, direction);
        if (wentFurther || stamp !== windowIds || previousSize !== messages.size) lastChange = performance.now();
        moved ||= wentFurther;
        if (performance.now() - lastChange >= historyIdleMs) return false;
        windowIds = stamp;
        previousSize = messages.size;
        await historyWait(scanSignal);
      }
      return false;
    }
    let complete = false;
    try {
      ingest(initialRows);
      const newest = await scan(1);
      const oldest = await scan(-1);
      complete = newest && oldest && canScan();
    } finally {
      try {
        if (moved && canRestore()) await restoreHistoryPosition(context, position, canRestore, controller.signal);
      } finally {
        controller.abort();
        scans.delete(list);
      }
    }
    const ordered = [...messages.values()];
    if (ordered.every(({ id }) => /^\d+$/u.test(id))) ordered.sort((first, second) =>
      BigInt(first.id) < BigInt(second.id) ? -1 : BigInt(first.id) > BigInt(second.id) ? 1 : 0);
    return { messages: ordered, complete: complete && !interrupted && !signal?.aborted && historyForeground() && sameList(),
      ...(interrupted && { interrupted }) };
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

  globalThis.otmetkaWebA = { fixture, current, routeKey, selection, capture, history, collectHistory, watchHistoryInterruption, historyMarker, hasChatHistory, isEmptyDirect,
    preview, attachment, latestIncoming, insert, theme, chatHash };
})();
