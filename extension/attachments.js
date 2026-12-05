(() => {
  const textTypes = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'psv', 'json', 'jsonl', 'xml', 'yaml', 'yml', 'log', 'srt', 'vtt', 'ini', 'html', 'sql']);
  const documents = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'xlsx', 'pptx']);
  const imageTypes = new Set(['png', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'bmp', 'avif', 'apng', 'ico', 'heic', 'heif', 'tif', 'tiff']);
  const videoTypes = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv']);

  function base64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function jpeg(source, width, height) {
    if (!width || !height) throw new Error('Empty image');
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, 1200 / Math.max(width, height));
    for (let attempt = 0; attempt < 3; attempt++) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const value = canvas.toDataURL('image/jpeg', 0.81 - attempt * 0.06).split(',', 2)[1];
      if (value?.length <= 430_000) return value;
      scale *= .72;
    }
    throw new Error('Image exceeds limits');
  }

  function waitMedia(video, event) {
    const signal = AbortSignal.timeout(6000);
    return new Promise((resolve, reject) => {
      const done = (error) => {
        signal.removeEventListener('abort', failed);
        video.removeEventListener(event, ready);
        video.removeEventListener('error', failed);
        if (error) reject(error);
        else resolve();
      };
      const ready = () => done();
      const failed = () => done(new Error('Cannot decode media'));
      signal.addEventListener('abort', failed, { once: true });
      video.addEventListener(event, ready, { once: true });
      video.addEventListener('error', failed, { once: true });
    });
  }

  async function videoFrames(file) {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    const url = URL.createObjectURL(file);
    try {
      const ready = waitMedia(video, 'loadeddata');
      video.src = url;
      await ready;
      const times = Number.isFinite(video.duration) && video.duration > .4 ? [.14, .52, .87].map((x) => video.duration * x) : [0];
      const images = [];
      for (const time of times) {
        if (Math.abs(video.currentTime - time) > .04) {
          const seeked = waitMedia(video, 'seeked');
          video.currentTime = time;
          await seeked;
        }
        images.push(await jpeg(video, video.videoWidth, video.videoHeight));
      }
      return images;
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  async function stickerFrames(file) {
    if (file.size > 200_000) return [];
    const unpacked = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const parts = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await unpacked.read();
        if (done) break;
        length += value.length;
        if (length > 750_000) return [];
        parts.push(value);
      }
    } finally { await unpacked.cancel().catch(() => {}); }
    const data = JSON.parse(await new Blob(parts).text());
    if (![data.w, data.h].every((n) => Number.isInteger(n) && n >= 1 && n <= 1024) ||
        !Array.isArray(data.layers) || (data.assets ?? []).some((asset) => asset.p || asset.u) || data.fonts?.list?.some((font) => font.fPath)) {
      return [];
    }
    const { default: lottie } = await import(chrome.runtime.getURL('sticker-renderer.js'));
    const canvas = document.createElement('canvas');
    canvas.width = data.w;
    canvas.height = data.h;
    const animation = lottie.loadAnimation({ animationData:data, renderer:'canvas', autoplay:false, loop:false,
      rendererSettings:{ context:canvas.getContext('2d'), clearCanvas:true } });
    try {
      if (!animation.isLoaded) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Cannot render sticker')), 3500);
          animation.addEventListener('DOMLoaded', () => { clearTimeout(timer); resolve(); });
        });
      }
      const images = [];
      for (const fraction of [.15, .55, .85]) {
        animation.goToAndStop(Math.max(0, Math.round((animation.totalFrames - 1) * fraction)), true);
        images.push(await jpeg(canvas, canvas.width, canvas.height));
      }
      return images;
    } finally { animation.destroy(); }
  }

  async function imageSignature(file) {
    const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const tag = (start, end) => String.fromCharCode(...bytes.slice(start, end));
    return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ||
      bytes[0] === 137 && tag(1, 4) === 'PNG' || /^GIF8[79]a$/u.test(tag(0, 6)) ||
      tag(0, 4) === 'RIFF' && tag(8, 12) === 'WEBP' ||
      tag(4, 8) === 'ftyp' && /^(?:avif|avis|heic|heix|mif1)$/u.test(tag(8, 12));
  }

  async function visualKind(file, suffix = file.name?.split('.').at(-1)?.toLowerCase()) {
    if (suffix === 'tgs') return 'sticker';
    if (file.type.startsWith('video/') || videoTypes.has(suffix)) return 'video';
    if (file.size <= 30_000_000 && file.type !== 'image/svg+xml' && !['svg', 'svgz'].includes(suffix) &&
        (file.type.startsWith('image/') || imageTypes.has(suffix) || await imageSignature(file))) return 'image';
    return '';
  }

  async function prepare(file, { visualOnly = false } = {}) {
    const suffix = file.name?.split('.').at(-1)?.toLowerCase();
    if (!visualOnly && (textTypes.has(suffix) || file.type.startsWith('text/'))) {
      const text = (await file.slice(0, 24_000).text()).trim().slice(0, 6000);
      return text && !text.includes('\0') ? { type: 'text', text } : null;
    }
    if (!visualOnly && documents.has(suffix) && file.size <= 900_000) return { type: 'document', format: suffix, data: await base64(file) };
    const visual = await visualKind(file, suffix);
    if (visual === 'sticker') {
      const images = await stickerFrames(file);
      return images.length ? { type: 'visual', images } : null;
    }
    if (visual === 'video') return { type: 'visual', images: await videoFrames(file) };
    if (visual === 'image') {
      const bitmap = await createImageBitmap(file);
      try { return { type: 'visual', images: [await jpeg(bitmap, bitmap.width, bitmap.height)] }; }
      finally { bitmap.close(); }
    }
    return null;
  }

  async function fromChat(element) {
    if (element instanceof HTMLCanvasElement || element instanceof HTMLImageElement && element.complete) {
      const frame = await jpeg(element, element.naturalWidth || element.width, element.naturalHeight || element.height);
      return { type: 'visual', images: [frame] };
    }
    if (element instanceof HTMLVideoElement && element.readyState >= 2) {
      const frame = await jpeg(element, element.videoWidth, element.videoHeight);
      return { type: 'visual', images: [frame] };
    }
    return null;
  }
  globalThis.watsonAttachments = { prepare, fromChat, visualKind };
})();
