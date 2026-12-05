(() => {
  if (location.pathname === '/style-bridge.html') {
    try {
      if (window.parent === window || window.parent.location.origin !== location.origin ||
          window.parent.location.pathname !== '/options.html') return;
    } catch { return; }
  }
  const limit = 10_000;
  const bodyLimit = 3_800_000;
  const encoder = new TextEncoder();
  const disconnected = 'Не удалось подключиться к локальному Bratan. Проверьте подключение и повторите сбор.';
  const nativeErrors = {
    'Specified native messaging host not found.':
      'Адаптер Bratan не установлен в этом профиле Chrome. Установите его для Watson.ai и повторите сбор.',
    'Access to the specified native messaging host is forbidden.':
      'Адаптер Bratan привязан к другому ID расширения. Зарегистрируйте его с текущим ID Watson.ai.',
    'Failed to start native messaging host.':
      'Chrome не смог запустить локальный адаптер Bratan. Проверьте установку адаптера.',
    'Native host has exited.':
      'Chrome остановил адаптер Bratan. Переустановите адаптер для этого профиля и повторите сбор.'
  };
  const errors = {
    not_configured: 'Локальный адаптер Bratan не настроен. Проверьте его установку и повторите сбор.',
    unavailable: 'Локальный Bratan недоступен. Запустите Bratan и повторите сбор.',
    session_not_ready: 'Сначала войдите в Telegram через Bratan.',
    busy: 'Bratan уже собирает сообщения. Дождитесь окончания другого сбора.',
    cancelled: 'Сбор сообщений отменён.',
    protocol: 'Обновите локальный адаптер Bratan и повторите сбор.'
  };
  const jsonBytes = (value) => encoder.encode(JSON.stringify(value)).byteLength;

  function toRequestSamples(samples, org) {
    if (jsonBytes({ org, action: 'generate', samples }) <= bodyLimit) return samples;
    const bytesPerSample = Math.floor((bodyLimit - 2_048) / samples.length) - 1;
    return samples.map((sample) => {
      if (jsonBytes(sample) <= bytesPerSample) return sample;
      const characters = Array.from(sample);
      let low = 1;
      let high = bytesPerSample;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (jsonBytes(characters.slice(0, middle).join('')) <= bytesPerSample) low = middle;
        else high = middle - 1;
      }
      return characters.slice(0, low).join('').trimEnd();
    });
  }

  function readNative({ signal, progress }) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      let port;
      try { port = chrome.runtime.connectNative('ai.watson.telegram_style'); }
      catch { reject(new Error(disconnected)); return; }
      const samples = [];
      const abort = () => finish(signal.reason);

      function finish(error, reason) {
        signal.removeEventListener('abort', abort);
        port.onMessage.removeListener(accept);
        port.onDisconnect.removeListener(disconnect);
        port.disconnect();
        if (error) reject(error);
        else resolve({ samples, reason });
      }

      function disconnect() {
        const error = chrome.runtime.lastError?.message;
        finish(new Error(nativeErrors[error] || disconnected));
      }

      function accept(message) {
        if (message?.kind === 'error') {
          finish(new Error(errors[message.code] || disconnected));
          return;
        }
        if (message?.kind === 'batch') {
          const batch = message.samples;
          if (!Array.isArray(batch) || !batch.length || samples.length + batch.length > limit ||
              batch.some((text) => typeof text !== 'string' || text.length > 16_384 || !text.trim())) {
            finish(new Error(errors.protocol));
            return;
          }
          samples.push(...batch);
        }
        if (message?.kind === 'done') {
          const reason = message.reason;
          const complete = reason === 'limit' && samples.length === limit;
          if (message.count !== samples.length || message.complete !== complete ||
              (!complete && !['exhausted', 'rate_limited', 'timeout'].includes(reason))) finish(new Error(errors.protocol));
          else if (!samples.length) {
            const unavailable = { rate_limited: 'Telegram ограничил чтение. Попробуйте позже.',
              timeout: 'Время сбора истекло. Попробуйте ещё раз.' }[reason];
            finish(new Error(unavailable || 'В подключённом аккаунте нет доступных исходящих текстов.'));
          } else finish(null, reason);
          return;
        }
        if (message?.kind === 'batch' || message?.kind === 'progress') progress(samples.length);
      }

      signal.addEventListener('abort', abort, { once: true });
      port.onMessage.addListener(accept);
      port.onDisconnect.addListener(disconnect);
      try { port.postMessage({ kind: 'collectStyle', limit }); }
      catch { finish(new Error(disconnected)); }
    });
  }

  async function read(options) {
    if (typeof chrome.runtime.connectNative === 'function') return readNative(options);
    if (location.pathname === '/style-bridge.html') throw new Error(disconnected);
    const { signal } = options;
    signal.throwIfAborted();
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.title = 'Подключение к Bratan';
    const loaded = Promise.withResolvers();
    const abort = () => loaded.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    frame.addEventListener('load', loaded.resolve, { once: true });
    frame.src = chrome.runtime.getURL('style-bridge.html');
    document.body.append(frame);
    try {
      await loaded.promise;
      signal.throwIfAborted();
      const reader = frame.contentDocument && frame.contentWindow.watsonTelegramStyle;
      if (!reader) throw new Error(disconnected);
      return await reader.read(options);
    } finally {
      signal.removeEventListener('abort', abort);
      frame.remove();
    }
  }

  globalThis.watsonTelegramStyle = { read, toRequestSamples };
})();
