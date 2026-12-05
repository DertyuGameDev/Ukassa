(() => {
  globalThis.otmetkaCelebrate = (list, isCurrent) => {
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) return;
    const bounds = list.getBoundingClientRect();
    if (bounds.width < 100 || bounds.height < 100) return;
    const canvas = document.createElement('canvas');
    canvas.id = 'otmetka-celebration';
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      position: 'fixed', inset: 'auto', zIndex: '2147483000', pointerEvents: 'none',
      left: bounds.left + 'px', top: bounds.top + 'px',
      width: bounds.width + 'px', height: bounds.height + 'px'
    });
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = Math.ceil(bounds.width * scale);
    canvas.height = Math.ceil(bounds.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    document.body.append(canvas);
    ctx.scale(scale, scale);

    const palette = ['#49bcf4', '#fa78a8', '#ffc663', '#9d84fa', '#56d5a5', '#f09567'];
    const particles = Array.from({ length: 68 }, (_, index) => {
      const side = index % 2;
      return {
        x: side ? bounds.width - 10 : 10,
        y: bounds.height * (.62 + Math.random() * .24),
        vx: (side ? -1 : 1) * (190 + Math.random() * Math.min(420, bounds.width / 2)),
        vy: -(190 + Math.random() * 290),
        w: 4 + Math.random() * 5,
        h: 5 + Math.random() * 9,
        rate: (Math.random() - .5) * 9,
        angle: Math.random() * Math.PI,
        color: palette[index % palette.length]
      };
    });
    const started = performance.now();
    let frame;
    function cleanup() {
      cancelAnimationFrame(frame);
      canvas.remove();
      window.removeEventListener('pagehide', cleanup);
    }
    function draw(now) {
      const t = (now - started) / 1000;
      if (t > 1.85 || reducedMotion.matches || !isCurrent() || document.visibilityState !== 'visible') return cleanup();
      ctx.clearRect(0, 0, bounds.width, bounds.height);
      const drift = (1 - Math.exp(-1.65 * t)) / 1.65;
      const fade = Math.max(0, Math.min(1, (1.85 - t) / .86));
      for (const p of particles) {
        ctx.save();
        ctx.translate(p.x + p.vx * drift, p.y + p.vy * drift + 84 * t * t);
        ctx.rotate(p.angle + p.rate * t);
        ctx.scale(Math.cos(p.angle + t * 7), 1);
        ctx.globalAlpha = fade * fade;
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      frame = requestAnimationFrame(draw);
    }
    window.addEventListener('pagehide', cleanup, { once: true });
    frame = requestAnimationFrame(draw);
  };
})();
