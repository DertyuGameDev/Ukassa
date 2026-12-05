(() => {
  const textTypes = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'srt', 'vtt', 'ini', 'html']);
  const documents = new Set(['pdf', 'doc', 'docx', 'odt', 'rtf', 'xlsx', 'pptx']);
  const imageTypes = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'apng']);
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

  async function prepare(file) {
    const suffix = file.name?.split('.').at(-1)?.toLowerCase();
    if (textTypes.has(suffix) || file.type.startsWith('text/')) {
      const text = (await file.slice(0, 24_000).text()).trim().slice(0, 6000);
      return text && !text.includes('\0') ? { type: 'text', text } : null;
    }
    if (documents.has(suffix) && file.size <= 900_000) return { type: 'document', format: suffix, data: await base64(file) };
    if (file.type.startsWith('video/') || videoTypes.has(suffix)) return { type: 'visual', images: await videoFrames(file) };
    if (file.size <= 30_000_000 && file.type !== 'image/svg+xml' && (file.type.startsWith('image/') || imageTypes.has(suffix))) {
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
  globalThis.watsonAttachments = { prepare, fromChat };
})();
