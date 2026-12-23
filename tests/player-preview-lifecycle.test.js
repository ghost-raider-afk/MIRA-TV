import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayerBackgroundServices } from '../src/web/admin-ui/public/js/player/player-background-services.js';
import { publishPlayerPreview } from '../src/web/admin-ui/public/js/player/player-preview-capture.js';

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

async function until(predicate, message) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.ok(predicate(), message);
}

function observe(promise) {
  const result = { done: false };
  promise.then(value => Object.assign(result, { done: true, value }),
    error => Object.assign(result, { done: true, error }));
  return result;
}

function harness(t, { urls = [], hang = '', legacyImage = false } = {}) {
  const calls = [];
  const timers = new Map();
  const canvases = [];
  const readers = [];
  const images = [];
  let next = 0;
  let now = 0;
  let assetActive = 0;
  let assetPeak = 0;
  let aborted = 0;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    timers.set(++next, { callback, delay });
    return next;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  class Element {
    constructor(children = []) {
      this.children = children;
      this.dataset = {};
      this.style = {};
      this.isConnected = true;
    }
    querySelectorAll(selector) {
      return selector === 'img' ? this.children.filter(x => x instanceof ImageElement) : this.children;
    }
    cloneNode() { return new Element(this.children.map(x => x.cloneNode())); }
  }
  class ImageElement extends Element {
    constructor(src) {
      super();
      this.src = src;
      this.complete = true;
    }
    cloneNode() { return new ImageElement(this.src); }
  }
  class Reader extends EventTarget {
    constructor() {
      super();
      readers.push(this);
    }
    readAsDataURL(blob) {
      if (hang === 'reader') return;
      this.result = 'data:' + blob.type + ';base64,YWJj';
      queueMicrotask(() => {
        this.onload?.();
        this.dispatchEvent(new Event('load'));
      });
    }
    abort() {
      aborted += 1;
      this.onabort?.();
    }
  }
  class CaptureImage {
    constructor() {
      images.push(this);
      if (!legacyImage) this.decode = () => hang === 'decode' ? pending : Promise.resolve();
    }
    set src(value) {
      this.source = value;
      if (legacyImage) queueMicrotask(() => this.onload?.());
    }
    removeAttribute() { this.source = ''; }
  }
  replaceGlobal(t, 'HTMLElement', Element);
  replaceGlobal(t, 'HTMLImageElement', ImageElement);
  replaceGlobal(t, 'FileReader', Reader);
  replaceGlobal(t, 'Image', CaptureImage);
  replaceGlobal(t, 'XMLSerializer', class { serializeToString() { return '<div/>'; } });
  replaceGlobal(t, 'getComputedStyle', () => ({ backgroundImage: 'none' }));
  replaceGlobal(t, 'location', new URL('https://tv.example/player'));
  replaceGlobal(t, 'navigator', { onLine: true });
  replaceGlobal(t, 'PerformanceObserver', undefined);
  replaceGlobal(t, 'performance', { now: () => now });
  replaceGlobal(t, 'document', {
    fonts: { ready: hang === 'fonts' ? pending : Promise.resolve() },
    styleSheets: [],
    createElement() {
      const canvas = {
        width: 0, height: 0,
        getContext: () => ({ fillRect() {}, drawImage() {} }),
        toBlob(callback) { if (hang !== 'canvas') queueMicrotask(() => callback(new Blob(['frame'], { type: 'image/webp' }))); }
      };
      canvases.push(canvas);
      return canvas;
    }
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options });
    if (url === '/api/device/preview') return hang === 'upload' ? pending : { ok: true, status: 200 };
    assetActive += 1;
    assetPeak = Math.max(assetPeak, assetActive);
    return { ok: true, status: 200, async blob() {
      if (hang === 'asset') await pending;
      await Promise.resolve();
      assetActive -= 1;
      return new Blob(['image'], { type: 'image/png' });
    } };
  });
  return {
    stage: new Element(urls.map(url => new ImageElement(url))), calls, timers, canvases, readers, images, release,
    get peak() { return assetPeak; }, get aborted() { return aborted; },
    fire(delay) {
      const timer = [...timers].find(([, v]) => v.delay === delay);
      assert.ok(timer, 'expected deadline ' + delay);
      timers.delete(timer[0]);
      now += delay;
      timer[1].callback();
    }
  };
}

const asset = name => 'https://tv.example/site-assets/' + name + '.png';

test('preview deduplicates a resource only within a single capture', async t => {
  const h = harness(t, { urls: [asset('repeat'), asset('repeat')] });
  assert.equal(await publishPlayerPreview(h.stage), true);
  assert.equal(await publishPlayerPreview(h.stage), true);
  assert.equal(h.calls.filter(c => c.url === asset('repeat')).length, 2);
  assert.equal(h.calls.filter(c => c.url === '/api/device/preview').length, 2);
});

test('preview limits resource body reads to one at a time', async t => {
  const h = harness(t, { urls: [asset('one'), asset('two'), asset('three')] });
  assert.equal(await publishPlayerPreview(h.stage), true);
  assert.equal(h.peak, 1);
});

test('pending document fonts cannot block an on-demand preview', async t => {
  const h = harness(t, { hang: 'fonts' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => [...h.timers.values()].some(t => t.delay === 1200), 'font wait has deadline');
  h.fire(1200);
  await until(() => result.done, 'capture finishes after font deadline');
  assert.equal(result.value, true);
  assert.equal(h.timers.size, 0);
});

test('stalled asset body is aborted and a best-effort snapshot still publishes', async t => {
  const h = harness(t, { urls: [asset('stalled')], hang: 'asset' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => h.calls.length === 1, 'asset request starts');
  h.fire(5000);
  await until(() => result.done, 'asset timeout frees capture');
  assert.equal(h.calls[0].options.signal.aborted, true);
  assert.equal(result.value, true);
  assert.equal(h.timers.size, 0);
});

test('stalled FileReader is aborted and releases capture', async t => {
  const h = harness(t, { hang: 'reader' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => h.readers.length === 1, 'reader created');
  h.fire(5000);
  await until(() => result.done, 'reader timeout releases capture');
  assert.equal(result.error?.name, 'TimeoutError');
  assert.equal(h.aborted, 1);
  assert.equal(h.readers[0].onload, null);
  assert.equal(h.timers.size, 0);
});

test('stalled raster image decode releases the image source', async t => {
  const h = harness(t, { hang: 'decode' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => h.images.length === 1, 'decode starts');
  h.fire(5000);
  await until(() => result.done, 'decode deadline releases capture');
  assert.equal(result.error?.name, 'TimeoutError');
  assert.equal(h.images[0].source, '');
  assert.equal(h.calls.length, 0);
});

test('stalled canvas encoding is bounded and frees the backing canvas', async t => {
  const h = harness(t, { hang: 'canvas' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => h.canvases.length === 1, 'canvas created');
  h.fire(5000);
  await until(() => result.done, 'canvas timeout releases capture');
  assert.equal(result.error?.name, 'TimeoutError');
  assert.equal(h.canvases[0].width, 0);
  assert.equal(h.canvases[0].height, 0);
  assert.equal(h.calls.length, 0);
});

test('preview upload with no HTTP reply aborts at its deadline', async t => {
  const h = harness(t, { hang: 'upload' });
  const result = observe(publishPlayerPreview(h.stage));
  await until(() => h.calls.length === 1, 'upload begins');
  h.fire(5000);
  await until(() => result.done, 'upload timeout releases capture');
  assert.equal(result.error?.name, 'TimeoutError');
  assert.equal(h.calls[0].options.signal.aborted, true);
  assert.equal(h.timers.size, 0);
});

test('cancelled preview cannot POST after a late decode', async t => {
  const h = harness(t, { hang: 'decode' });
  let current = true;
  const result = observe(publishPlayerPreview(h.stage, { isCurrent: () => current }));
  await until(() => h.images.length === 1, 'decode starts');
  current = false;
  h.release();
  await until(() => result.done, 'stale decode returns');
  assert.equal(h.calls.length, 0);
  assert.ok(result.value === false || result.error?.name === 'AbortError');
});

test('preview loads raster image on browsers without Image.decode', async t => {
  const h = harness(t, { legacyImage: true });
  assert.equal(await publishPlayerPreview(h.stage), true);
  assert.equal(h.calls.length, 1);
});


test('background stop clears queued requests before a restart', async t => {
  const h = harness(t);
  const service = createPlayerBackgroundServices(h.stage);
  t.after(() => service.stop());
  service.requestPreview();
  assert.ok([...h.timers.values()].some(t => t.delay === 1500));
  service.stop();
  service.online();
  assert.ok(![...h.timers.values()].some(t => t.delay === 1500));
  assert.equal(h.calls.length, 0);
});

test('background coalesces requests before and during capture without periodic work', async t => {
  const h = harness(t, { hang: 'decode' });
  const service = createPlayerBackgroundServices(h.stage);
  t.after(() => service.stop());
  service.requestPreview();
  service.requestPreview();
  service.requestPreview();
  assert.equal([...h.timers.values()].filter(t => t.delay === 1500).length, 1);
  h.fire(1500);
  await until(() => h.images.length === 1, 'first capture decoding');
  service.requestPreview();
  service.requestPreview();
  assert.equal([...h.timers.values()].filter(timer => timer.delay === 1500).length, 0);
  h.release();
  await until(() => h.calls.length === 1 && [...h.timers.values()].filter(timer => timer.delay === 1500).length === 1,
    'first capture finishes and exactly one follow-up is scheduled');
  h.fire(1500);
  await until(() => h.calls.length === 2 && h.timers.size === 0, 'follow-up capture finishes');
  assert.ok(h.calls.every(call => call.url === '/api/device/preview'));
});

test('stop during a capture prevents an old snapshot and allows a new request', async t => {
  const h = harness(t, { hang: 'decode' });
  const service = createPlayerBackgroundServices(h.stage);
  t.after(() => service.stop());
  service.requestPreview();
  h.fire(1500);
  await until(() => h.images.length === 1, 'first capture decoding');
  service.requestPreview();
  service.stop();
  service.online();
  service.requestPreview();
  h.release();
  await until(() => [...h.timers.values()].some(t => t.delay === 1500), 'new request scheduled');
  assert.equal(h.calls.length, 0, 'old preview is not sent');
  h.fire(1500);
  await until(() => h.calls.length === 1, 'new preview sent');
  assert.equal(h.calls[0].url, '/api/device/preview');
});


test('many stalled assets cannot extend the overall capture deadline', async t => {
  const h = harness(t, { urls: Array.from({ length: 8 }, (_, i) => asset('budget-' + i)), hang: 'asset' });
  const result = observe(publishPlayerPreview(h.stage));
  for (let count = 1; count <= 5; count += 1) {
    await until(() => h.calls.length === count, 'next asset begins');
    h.fire(5000);
  }
  await until(() => result.done, 'overall budget expires');
  assert.equal(result.error?.name, 'TimeoutError');
  assert.equal(h.calls.length, 5);
  assert.equal(h.calls.some(call => call.url === '/api/device/preview'), false);
  assert.equal(h.timers.size, 0);
});
