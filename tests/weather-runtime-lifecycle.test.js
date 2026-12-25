import assert from 'node:assert/strict';
import test from 'node:test';
import { PlayerWeatherRuntime } from '../src/web/admin-ui/public/js/player/weather-bootstrap.js';

const city = (name = 'A', latitude = 60) => ({
  enabled: true, location_name: name, latitude, longitude: 24, timezone: 'Europe/Helsinki', refresh_minutes: 15
});
const snapshot = (temperature = 12) => ({ temperature });
const response = (settings, temperature = 12) => ({
  ok: true, status: 200, json: async () => ({ settings, snapshot: snapshot(temperature) })
});

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

function fixture(t) {
  const runtimes = [];
  t.after(() => runtimes.forEach(runtime => runtime.destroy()));
  class Element extends EventTarget {
    constructor() {
      super();
      this.dataset = { playerActive: 'true' };
      this.style = { setProperty() {} };
      this.isConnected = true;
      this.children = [];
      this.queries = 0;
    }
    querySelector() {
      this.queries++;
      return null;
    }
    replaceChildren(...children) { this.children = children; }
  }
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const storage = new Map();
  const calls = { read: 0, write: 0, remove: 0 };
  replaceGlobal(t, 'HTMLElement', Element);
  replaceGlobal(t, 'document', document);
  replaceGlobal(t, 'window', { location: { origin: 'https://tv.example' } });
  replaceGlobal(t, 'localStorage', {
    getItem(key) {
      calls.read++;
      return storage.get(key) || null;
    },
    setItem(key, value) {
      calls.write++;
      storage.set(key, value);
    },
    removeItem(key) {
      calls.remove++;
      storage.delete(key);
    }
  });
  const timers = new Map();
  let id = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    timers.set(++id, { callback, delay });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise((resolve, reject) => {
    requests.push({ url, options, resolve, reject });
  }));
  const create = (options = {}) => {
    const stage = new Element();
    const layer = options.layer === false ? null : new Element();
    const runtime = new PlayerWeatherRuntime(stage, {
      autoDiscoverLayer: false, ...options, layer,
      renderWidget(target, _settings, data) { target.replaceChildren(data); }
    });
    runtimes.push(runtime);
    return { runtime, stage, layer };
  };
  const activity = (stage, active) => stage.dispatchEvent(new CustomEvent('mira:player-active', { detail: { active } }));
  function fireDeadline() {
    const match = [...timers].find(([, timer]) => timer.delay === 65_000);
    assert.ok(match, 'weather timeout includes both provider attempts');
    timers.delete(match[0]);
    match[1].callback();
  }
  return { create, document, storage, calls, timers, requests, activity, fireDeadline };
}

test('disabled weather does not perform palette lookups, storage writes, requests or schedule refresh', async t => {
  const f = fixture(t);
  const { runtime, stage } = f.create({ layer: false });
  for (let i = 0; i < 10; i++) {
    runtime.applyContext(null, 7, { menuChanged: true, configurationChanged: true });
    f.activity(stage, true);
  }
  await runtime.refresh();
  assert.equal(stage.queries, 0);
  assert.deepEqual(f.calls, { read: 0, write: 0, remove: 0 });
  assert.equal(f.requests.length, 0);
  assert.equal(f.timers.size, 0);
});

test('repeated active events and unchanged context preserve the scheduled weather deadline', async t => {
  const f = fixture(t);
  const { runtime, stage } = f.create();
  runtime.applyContext(city(), 7);
  const pending = runtime.refresh();
  f.requests[0].resolve(response(city()));
  await pending;
  const timer = runtime.timer;
  assert.equal(f.timers.get(timer).delay, 900_000);
  f.activity(stage, true);
  runtime.applyContext({ ...city(), width_px: 500 }, 7, { menuChanged: true });
  assert.equal(runtime.timer, timer);
  assert.equal(f.requests.length, 1);
  runtime.applyContext({ ...city(), refresh_minutes: 5 }, 7);
  assert.equal(f.timers.get(runtime.timer).delay, 300_000);
});

test('weather refresh is single-flight while a request for the same source is pending', async t => {
  const f = fixture(t);
  const { runtime, stage } = f.create();
  runtime.applyContext(city(), 7);
  const pending = runtime.refresh();
  const duplicate = runtime.refresh();
  runtime.applyContext(city(), 7, { configurationChanged: true });
  f.activity(stage, true);
  assert.equal(f.requests.length, 1);
  assert.equal(runtime.timer, null);
  f.requests[0].resolve(response(city()));
  await Promise.all([pending, duplicate]);
  assert.equal(f.timers.get(runtime.timer).delay, 900_000);
});

test('a newer server city cannot overwrite the currently displayed scene or its cached data', async t => {
  const f = fixture(t);
  const { runtime } = f.create();
  runtime.applyContext(city(), 7);
  let pending = runtime.refresh();
  f.requests[0].resolve(response(city(), 12));
  await pending;
  const cached = f.storage.get(runtime.cacheKey());
  pending = runtime.refresh();
  f.requests[1].resolve(response(city('B', 61), 99));
  await pending;
  assert.deepEqual(runtime.snapshot, snapshot(12));
  assert.equal(f.storage.get(runtime.cacheKey()), cached);
  assert.equal(f.timers.get(runtime.timer).delay, 900_000);
});

test('a server response for a different screen cannot change the weather cache owner', async t => {
  const f = fixture(t);
  const { runtime } = f.create();
  runtime.applyContext(city(), 7);
  const pending = runtime.refresh();
  f.requests[0].resolve(response({ ...city(), screen_id: 8 }, 99));
  await pending;
  assert.equal(runtime.screenId, 7);
  assert.equal(runtime.snapshot, null);
  assert.equal(f.calls.write, 0);
});

test('hung weather HTTP releases the request, retains LKG and retries using the existing delay', async t => {
  const f = fixture(t);
  const { runtime } = f.create();
  runtime.applyContext(city(), 7);
  let pending = runtime.refresh();
  f.requests[0].resolve(response(city()));
  await pending;
  const cached = f.storage.get(runtime.cacheKey());
  pending = runtime.refresh();
  f.fireDeadline();
  await pending;
  assert.equal(f.requests[1].options.signal.aborted, true);
  assert.deepEqual(runtime.snapshot, snapshot());
  assert.equal(f.storage.get(runtime.cacheKey()), cached);
  assert.equal(f.timers.get(runtime.timer).delay, 60_000);
  assert.equal(f.timers.size, 1);
});

test('weather timeout also covers response JSON parsing, with normal preview retry', async t => {
  const f = fixture(t);
  const { runtime } = f.create({ preview: true, endpoint: '/api/weather/preview' });
  runtime.applyContext(city(), 7);
  const pending = runtime.refresh();
  let reading = false;
  f.requests[0].resolve({ ok: true, status: 200, json() {
    reading = true;
    return new Promise(() => {});
  } });
  for (let i = 0; i < 10 && !reading; i++) await Promise.resolve();
  assert.equal(reading, true);
  f.fireDeadline();
  await pending;
  assert.equal(f.requests[0].options.signal.aborted, true);
  assert.equal(f.timers.get(runtime.timer).delay, 1500);
  assert.equal(f.timers.size, 1);
});

test('invalidating coordinates removes an old visible widget without requesting a provider', async t => {
  const f = fixture(t);
  const { runtime, layer } = f.create();
  runtime.applyContext(city(), 7);
  const pending = runtime.refresh();
  f.requests[0].resolve(response(city()));
  await pending;
  assert.equal(layer.children.length, 1);
  runtime.applyContext({ ...city(), latitude: null }, 7);
  assert.equal(layer.children.length, 0);
  assert.equal(runtime.timer, null);
  assert.equal(f.requests.length, 1);
});

test('changing city allows the new request; late old response cannot disturb its timer', async t => {
  const f = fixture(t);
  const { runtime } = f.create();
  runtime.applyContext(city(), 7);
  const first = runtime.refresh();
  runtime.applyContext(city('B', 61), 7);
  const second = runtime.refresh();
  f.requests[1].resolve(response(city('B', 61), 20));
  await second;
  const timer = runtime.timer;
  f.requests[0].resolve(response(city(), 99));
  await first;
  assert.deepEqual(runtime.snapshot, snapshot(20));
  assert.equal(runtime.timer, timer);
});

test('stop and resume preserves cache; stale HTTP after disable cannot rearm weather', async t => {
  const f = fixture(t);
  const { runtime, stage } = f.create();
  runtime.applyContext(city(), 7);
  let pending = runtime.refresh();
  f.requests[0].resolve(response(city()));
  await pending;
  const cached = f.storage.get(runtime.cacheKey());
  pending = runtime.refresh();
  f.activity(stage, false);
  runtime.applyContext({ ...city(), enabled: false }, 7);
  f.requests[1].resolve(response(city(), 99));
  await pending;
  assert.equal(runtime.timer, null);
  assert.equal(runtime.snapshot, null);
  assert.equal(f.storage.get(runtime.cacheKey()), cached);
  runtime.applyContext(city(), 7);
  f.activity(stage, true);
  assert.deepEqual(runtime.snapshot, snapshot());
  assert.equal(f.timers.get(runtime.timer).delay, 1000);
});

test('out-of-range coordinates are unconfigured and do not start a weather request', async t => {
  const f = fixture(t);
  const { runtime } = f.create();
  for (const settings of [city('Invalid', 91), { ...city(), longitude: 181 }]) {
    runtime.applyContext(settings, 7);
    assert.equal(runtime.timer, null);
    await runtime.refresh();
    assert.equal(f.requests.length, 0);
  }
  assert.equal(f.timers.size, 0);
});
