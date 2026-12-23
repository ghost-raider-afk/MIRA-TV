import { fetchWithTimeout } from './fetch-timeout.js';

const OUTPUT_WIDTH = 720;
const OUTPUT_QUALITY = 0.76;
const PREVIEW_ATTEMPTS = Object.freeze([
  Object.freeze({ width: OUTPUT_WIDTH, quality: OUTPUT_QUALITY }),
  Object.freeze({ width: OUTPUT_WIDTH, quality: 0.68 }),
  Object.freeze({ width: 640, quality: 0.68 }),
  Object.freeze({ width: 560, quality: 0.64 }),
  Object.freeze({ width: 480, quality: 0.60 })
]);
const CAPTURE_TIMEOUT_MS = 25_000;
const ASSET_TIMEOUT_MS = 5000;
const RENDER_STEP_TIMEOUT_MS = 5000;
const PREVIEW_UPLOAD_TIMEOUT_MS = 5000;

function timeoutError() {
  const error = new Error('TV preview operation timed out.');
  error.name = 'TimeoutError';
  return error;
}

function requireCurrent(isCurrent) {
  if (!isCurrent()) {
    const error = new Error('TV preview is no longer current.');
    error.name = 'AbortError';
    throw error;
  }
}

async function withDeadline(work, timeoutMs, onTimeout = () => {}) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError());
      try { onTimeout(); } catch {}
    }, timeoutMs);
  });
  try { return await Promise.race([Promise.resolve().then(work), deadline]); }
  finally { clearTimeout(timer); }
}

function captureScope(isCurrent) {
  const expiresAt = performance.now() + CAPTURE_TIMEOUT_MS;
  return {
    assetCache: new Map(),
    remaining(limit) {
      requireCurrent(isCurrent);
      const remaining = Math.floor(expiresAt - performance.now());
      if (remaining < 1000) throw timeoutError();
      return Math.min(limit, remaining);
    }
  };
}
const BACKGROUND_URL_PATTERN = /url\((['"]?)(?!data:|blob:|#)([^'")]+)\1\)/gi;

function canonicalSize(stage) {
  const width = Math.max(1, Number(stage?.dataset?.sceneViewportWidth) || Number.parseFloat(stage?.style?.width) || 1920);
  const height = Math.max(1, Number(stage?.dataset?.sceneViewportHeight) || Number.parseFloat(stage?.style?.height) || 1080);
  return { width, height };
}

function absoluteCssUrls(value, base) {
  return String(value || '').replace(/url\((['"]?)(?!data:|blob:|#)([^'")]+)\1\)/gi, (_match, _quote, source) => {
    try { return `url("${new URL(source, base).href}")`; }
    catch { return _match; }
  });
}

function styleSheetText() {
  const chunks = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = [...sheet.cssRules]; }
    catch { continue; }
    const base = sheet.href || document.baseURI;
    for (const rule of rules) {
      if (rule.type === CSSRule.FONT_FACE_RULE) continue;
      chunks.push(absoluteCssUrls(rule.cssText, base));
    }
  }
  return chunks.join('\n').replace(/<\/style/gi, '<\\/style');
}

async function blobAsDataUrl(blob, capture) {
  const reader = new FileReader();
  try {
    return await withDeadline(() => new Promise((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('asset data URL failed'));
      reader.onabort = () => reject(new Error('asset data URL aborted'));
      reader.readAsDataURL(blob);
    }), capture.remaining(RENDER_STEP_TIMEOUT_MS), () => reader.abort());
  } finally {
    reader.onload = null;
    reader.onerror = null;
    reader.onabort = null;
  }
}

async function assetDataUrl(source, capture) {
  const timeoutMs = capture.remaining(ASSET_TIMEOUT_MS);
  const url = String(source || '').trim();
  if (!url) return '';
  if (/^data:/i.test(url)) return url;
  let resolved;
  try { resolved = new URL(url, location.href); }
  catch { return ''; }
  if (resolved.origin !== location.origin) return '';
  const key = resolved.href;
  const { assetCache } = capture;
  if (!assetCache.has(key)) {
    const request = fetchWithTimeout(key, { credentials: 'same-origin', cache: 'force-cache' }, timeoutMs,
      (response) => response.ok ? response.blob() : null)
      .then((blob) => blob ? blobAsDataUrl(blob, capture) : '')
      .catch (() => '');
    assetCache.set(key, request);
  }
  return assetCache.get(key);
}

function canvasBlob(canvas, type, quality, capture) {
  return withDeadline(() => new Promise((resolve) => canvas.toBlob(resolve, type, quality)),
    capture.remaining(RENDER_STEP_TIMEOUT_MS));
}

async function inlineBackgroundImages(value, capture) {
  const source = String(value || '');
  const matches = [...source.matchAll(BACKGROUND_URL_PATTERN)];
  if (!matches.length) return { value: source, complete: true };
  let result = source;
  let complete = true;
  for (const match of matches) {
    const data = await assetDataUrl(match[2], capture);
    if (!data) {
      complete = false;
      continue;
    }
    result = result.replace(match[0], `url("${data}")`);
  }
  return { value: result, complete };
}

async function waitForStageImages(stage, timeoutMs) {
  const pending = [...stage.querySelectorAll('img')].filter((image) => image.currentSrc || image.src);
  if (!pending.length) return;
  const listeners = [];
  const settle = Promise.all(pending.map((image) => {
    if (image.complete) return Promise.resolve();
    if (typeof image.decode === 'function') return image.decode().catch (() => undefined);
    return new Promise((resolve) => {
      const done = () => {
        image.removeEventListener('load', done);
        image.removeEventListener('error', done);
        resolve();
      };
      listeners.push(done);
      image.addEventListener('load', done, { once: true });
      image.addEventListener('error', done, { once: true });
    });
  }));
  try { await withDeadline(() => settle, timeoutMs); }
  catch {}
  finally { for (const done of listeners) done(); }
}

async function inlineStaticAssets(stage, clone, capture) {
  const originals = [stage, ...stage.querySelectorAll('*')];
  const copies = [clone, ...clone.querySelectorAll('*')];
  const tasks = [];

  for (let index = 0; index < originals.length && index < copies.length; index += 1) {
    const original = originals[index];
    const copy = copies[index];
    if (original instanceof HTMLImageElement && copy instanceof HTMLImageElement) {
      const source = original.currentSrc || original.src;
      if (source) {
        tasks.push(() => assetDataUrl(source, capture).then((data) => {
          if (!data) return false;
          copy.src = data;
          return true;
        }));
      }
    }
    if (original instanceof HTMLElement && copy instanceof HTMLElement) {
      const background = getComputedStyle(original).backgroundImage;
      if (background && background !== 'none' && background.includes('url(')) {
        tasks.push(() => inlineBackgroundImages(background, capture).then((result) => {
          copy.style.backgroundImage = result.value;
          return result.complete;
        }));
      }
    }
  }

  // Deduplicate only within this capture; do not retain Base64 across scenes.
  // Read one resource at a time to limit simultaneous Blob allocations.
  try {
    for (const task of tasks) {
      capture.remaining(ASSET_TIMEOUT_MS);
      await task();
    }
  } finally { capture.assetCache.clear(); }
}

async function encodedPreview(image, sceneWidth, sceneHeight, maxBytes, capture) {
  const byteLimit = Number(maxBytes);
  const bounded = Number.isFinite(byteLimit) && byteLimit > 0;

  for (const attempt of PREVIEW_ATTEMPTS) {
    capture.remaining(RENDER_STEP_TIMEOUT_MS);
    const outputHeight = Math.max(1, Math.round(attempt.width * sceneHeight / sceneWidth));
    const canvas = document.createElement('canvas');
    canvas.width = attempt.width;
    canvas.height = outputHeight;
    try {
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) return null;
      context.fillStyle = '#090d14';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const frame = await canvasBlob(canvas, 'image/webp', attempt.quality, capture);
      if (!(frame instanceof Blob) || frame.size < 1) continue;
      if (!bounded || frame.size <= byteLimit) return frame;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  return null;
}

async function capturePlayerPreview(stage, maxBytes, isCurrent) {
  if (!(stage instanceof HTMLElement) || !stage.isConnected) return null;
  const capture = captureScope(isCurrent);
  try { await withDeadline(() => document.fonts?.ready, capture.remaining(1200)); } catch {}
  await waitForStageImages(stage, capture.remaining(1200));
  capture.remaining(RENDER_STEP_TIMEOUT_MS);

  const { width, height } = canonicalSize(stage);
  const clone = stage.cloneNode(true);
  if (!(clone instanceof HTMLElement)) return null;
  clone.style.position = 'relative';
  clone.style.left = '0';
  clone.style.top = '0';
  clone.style.right = 'auto';
  clone.style.bottom = 'auto';
  clone.style.width = `${width}px`;
  clone.style.height = `${height}px`;
  clone.style.transform = 'none';
  clone.style.transformOrigin = 'top left';

  await inlineStaticAssets(stage, clone, capture);
  capture.remaining(RENDER_STEP_TIMEOUT_MS);

  const serialized = new XMLSerializer().serializeToString(clone);
  const css = styleSheetText();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${height}px;overflow:hidden;background:#090d14"><style>${css}</style>${serialized}</div></foreignObject></svg>`;
  const imageSource = await blobAsDataUrl(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), capture);
  const image = new Image();
  image.decoding = 'async';
  try {
    await withDeadline(() => {
      if (typeof image.decode === 'function') {
        image.src = imageSource;
        return image.decode();
      }
      return new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('TV preview image could not load.'));
        image.src = imageSource;
      });
    }, capture.remaining(RENDER_STEP_TIMEOUT_MS));
    return await encodedPreview(image, width, height, maxBytes, capture);
  } finally {
    image.onload = null;
    image.onerror = null;
    image.removeAttribute('src');
  }
}

export async function publishPlayerPreview(stage, { maxBytes, isCurrent = () => true } = {}) {
  if (!isCurrent()) return false;
  const frame = await capturePlayerPreview(stage, maxBytes, isCurrent);
  if (!isCurrent() || !(frame instanceof Blob) || frame.size < 1) return false;
  const response = await fetchWithTimeout('/api/device/preview', {
    method: 'POST',
    credentials: 'include',
    cache: 'no-store',
    headers: { 'content-type': frame.type || 'image/webp' },
    body: frame
  }, PREVIEW_UPLOAD_TIMEOUT_MS);
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok) throw new Error(`TV preview publish failed: HTTP ${response.status}`);
  return true;
}
