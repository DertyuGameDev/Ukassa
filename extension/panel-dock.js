(() => {
  const defaultWidth = 336;
  const minimumWidth = 288;
  const maximumWidth = 560;
  const storageKey = 'watsonPanelDock';
  const modalSelector = 'dialog[open], [role="dialog"]:not(dialog), [aria-modal="true"]:not(dialog)';

  function mount({ host, root }) {
    const handle = root.querySelector('#dock-resize');
    const left = root.querySelector('#dock-left');
    const right = root.querySelector('#dock-right');
    let side = 'right';
    let width = defaultWidth;
    let customized = false;
    let drag;

    function maxWidth() {
      return Math.max(minimumWidth, Math.min(maximumWidth, document.documentElement.clientWidth - 36));
    }

    function visibleWidth() {
      return Math.max(minimumWidth, Math.min(width, maxWidth()));
    }

    function render() {
      const current = visibleWidth();
      root.dataset.dockSide = side;
      root.style.setProperty('--dock-width', current + 'px');
      left.setAttribute('aria-pressed', String(side === 'left'));
      right.setAttribute('aria-pressed', String(side === 'right'));
      handle.setAttribute('aria-valuemax', String(maxWidth()));
      handle.setAttribute('aria-valuenow', String(current));
      handle.setAttribute('aria-valuetext', current + ' пикселей');
    }

    function save() {
      customized = true;
      void chrome.storage.local.set({ [storageKey]: { side, width } }).catch(() => {});
    }

    function resize(value) {
      width = Math.round(Math.max(minimumWidth, Math.min(maxWidth(), value)));
      render();
    }

    function move(next) {
      side = next;
      render();
      save();
    }

    left.addEventListener('click', () => move('left'));
    right.addEventListener('click', () => move('right'));
    window.addEventListener('resize', render);
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 40 : 16;
      const outward = side === 'right' ? 'ArrowLeft' : 'ArrowRight';
      const inward = side === 'right' ? 'ArrowRight' : 'ArrowLeft';
      if (event.key === outward) resize(visibleWidth() + step);
      else if (event.key === inward) resize(visibleWidth() - step);
      else if (event.key === 'Home') resize(minimumWidth);
      else if (event.key === 'End') resize(maxWidth());
      else return;
      event.preventDefault();
      event.stopPropagation();
      save();
    });

    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault();
      customized = true;
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, width: visibleWidth() };
      root.dataset.resizing = '';
    });
    handle.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      const direction = side === 'right' ? -1 : 1;
      resize(drag.width + direction * (event.clientX - drag.x));
    });
    function endDrag(event) {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      delete root.dataset.resizing;
      save();
    }
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(event, endDrag);

    let observedPortal;
    const observer = new MutationObserver(followTelegramModal);
    function followTelegramModal() {
      const portal = document.getElementById('portals');
      if (portal !== observedPortal) {
        observedPortal = portal;
        observer.disconnect();
        observer.observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
        if (portal) observer.observe(portal, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['class', 'hidden', 'open', 'role', 'aria-hidden', 'aria-modal'] });
      }
      const dialogVisible = (node) => !node.closest('[hidden], [aria-hidden="true"]') &&
        node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
      const blocked = document.body.classList.contains('has-open-dialog') ||
        [...document.querySelectorAll(modalSelector)].some(dialogVisible);
      root.inert = blocked;
      host.toggleAttribute('data-telegram-modal', blocked);
    }
    document.addEventListener('focusin', followTelegramModal);
    followTelegramModal();

    render();
    void chrome.storage.local.get(storageKey).then(({ [storageKey]: saved }) => {
      if (customized || !saved) return;
      if (saved.side === 'left') side = 'left';
      if (Number.isFinite(saved.width)) width = Math.max(minimumWidth, Math.min(maximumWidth, Math.round(saved.width)));
      render();
    }).catch(() => {});
  }

  globalThis.watsonPanelDock = { mount };
})();
