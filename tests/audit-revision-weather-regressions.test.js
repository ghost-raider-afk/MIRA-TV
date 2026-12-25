import assert from 'node:assert/strict';
import test from 'node:test';
import { createScreenRenderJournalRepository } from '../src/db/screen-render-journal.js';
import { buildPlayerState } from '../src/services/player-context-service.js';
import { PlayerWeatherRuntime } from '../src/web/admin-ui/public/js/player/weather-bootstrap.js';

test('an existing render revision requires only one read and no INSERT', async () => {
  const calls = [];
  const repo = createScreenRenderJournalRepository({ async query(sql, params) {
    calls.push({ sql, params });
    return { rows: sql.startsWith('SELECT') ? [{ revision: '41' }] : [] };
  } });
  assert.equal(await repo.getScreenRenderRevision(7), 41);
  assert.deepEqual(calls, [{ sql: 'SELECT revision FROM screen_render_state WHERE screen_id = $1', params: [7] }]);
});

test('missing render state is created without changing an existing revision', async () => {
  let revision = null;
  const calls = [];
  const repo = createScreenRenderJournalRepository({ async query(sql) {
    calls.push(sql);
    if (sql.startsWith('INSERT')) {
      revision = 1;
      return { rows: [] };
    }
    return { rows: revision === null ? [] : [{ revision }] };
  } });
  assert.equal(await repo.getScreenRenderRevision(7), 1);
  assert.equal(await repo.getScreenRenderRevision(7), 1);
  assert.equal(calls.filter(sql => sql.startsWith('INSERT')).length, 1);
  const before = calls.length;
  assert.equal(await repo.getScreenRenderRevision(0), null);
  assert.equal(calls.length, before);
});

test('Player state confirms the real revision before publishing even with a supplied hint', async () => {
  let reads = 0;
  const store = {
    getScreen: async () => ({ id: 7, name: 'TV 7', resolution: '1920×1080', active: true }),
    getScreenDraft: async () => ({ rows: [], settings: {}, scene: { version: 1, elements: [] } }),
    listProductsByIds: async () => [],
    listPackagingByIds: async () => [],
    getScreenRenderRevision: async id => {
      assert.equal(id, 7);
      reads++;
      return 41;
    }
  };
  const config = {
    appVersion: '1.18.32', screenMaxWidth: 3840, screenMaxHeight: 2160,
    siteAssetsRoot: '/tmp', playerFallbackPollSeconds: 60, playerLogBatchSize: 100,
    playerLogLocalMaxEntries: 5000, playerLogLocalMaxBytes: 10485760,
    playerMetricsIntervalSeconds: 60, tvPreviewCaptureSeconds: 30, tvPreviewMaxBytes: 262144
  };
  for (const options of [undefined, { renderRevision: null }, { renderRevision: 0 }, { renderRevision: -1 }]) {
    const state = await buildPlayerState(store, { screen_id: 7 }, config, options);
    assert.equal(state.render_revision, 41);
    assert.equal(state.revision, '7:41');
    assert.equal(state.components.runtime.render_revision, 41);
    assert.equal(state.components.content_manifest.revision, '41');
  }
  assert.equal(reads, 8);
  assert.equal((await buildPlayerState(store, { screen_id: 7 }, config, { renderRevision: 41 })).render_revision, 41);
  assert.equal(reads, 9);
  assert.equal((await buildPlayerState(store, { screen_id: 7 }, config, { renderRevision: 23 })).render_revision, 41);
  assert.equal(reads, 11);
});

function replaceGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
}

function weatherFixture(t) {
  class Element extends EventTarget {
    dataset = { playerActive: 'true' };
    isConnected = true;
    style = { setProperty() {} };
    querySelector() { return null; }
    replaceChildren() {}
  }
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const storage = new Map();
  replaceGlobal(t, 'HTMLElement', Element);
  replaceGlobal(t, 'document', document);
  replaceGlobal(t, 'window', { location: { origin: 'https://mira.test' } });
  replaceGlobal(t, 'localStorage', {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  });
  const timers = new Map();
  let seq = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    timers.set(++seq, { callback, delay });
    return seq;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  const requests = [];
  t.mock.method(globalThis, 'fetch', () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const create = options => new PlayerWeatherRuntime(new Element(), { autoDiscoverLayer: false, ...options });
  return { create, storage, requests, timers };
}

const city = (name, latitude) => ({ enabled: true, location_name: name, latitude, longitude: 24, timezone: 'Europe/Helsinki', refresh_minutes: 15 });
const weather = temperature => ({ status: 200, ok: true, json: async () => ({ snapshot: { temperature } }) });

test('a stale HTTP 204 cannot clear newer weather, cache or its refresh timer', async t => {
  const { create, storage, requests, timers } = weatherFixture(t);
  const runtime = create();
  runtime.applyContext(city('A', 60), 7);
  const first = runtime.refresh();
  runtime.applyContext(city('B', 61), 7);
  const second = runtime.refresh();
  requests[1].resolve(weather(12));
  await second;
  const timer = runtime.timer;
  const cached = storage.get(runtime.cacheKey());
  requests[0].resolve({ status: 204, ok: true });
  await first;
  assert.deepEqual(runtime.snapshot, { temperature: 12 });
  assert.equal(storage.get(runtime.cacheKey()), cached);
  assert.equal(runtime.timer, timer);
  assert.equal(timers.get(timer).delay, 900000);
  runtime.destroy();
});

test('a late network rejection cannot reschedule a newer weather refresh', async t => {
  const { create, requests } = weatherFixture(t);
  const runtime = create();
  runtime.applyContext(city('A', 60), 7);
  const first = runtime.refresh();
  runtime.applyContext(city('B', 61), 7);
  const second = runtime.refresh();
  requests[1].resolve(weather(12));
  await second;
  const timer = runtime.timer;
  requests[0].reject(new Error('late failure'));
  await first;
  assert.equal(runtime.timer, timer);
  runtime.destroy();
});

test('disabling weather invalidates an in-flight response even for the same coordinates', async t => {
  const { create, storage, requests } = weatherFixture(t);
  const runtime = create();
  const settings = city('A', 60);
  runtime.applyContext(settings, 7);
  const pending = runtime.refresh();
  runtime.applyContext({ ...settings, enabled: false }, 7);
  requests[0].resolve(weather(12));
  await pending;
  assert.equal(runtime.snapshot, null);
  assert.equal(runtime.timer, null);
  assert.equal(storage.has(runtime.cacheKey()), false);
  runtime.destroy();
});

test('theme and scene weather have independent caches and preserve a matching legacy snapshot', t => {
  const { create, storage } = weatherFixture(t);
  const settings = city('A', 60);
  const legacy = JSON.stringify({ settings: { ...settings, screen_id: 7 }, snapshot: { temperature: 12 } });
  storage.set('mira-tv.weather.last.v2.7', legacy);
  const generic = create();
  const theme = create({ cacheOwner: 'theme' });
  generic.applyContext(null, 7);
  theme.applyContext(settings, 7);
  assert.notEqual(generic.cacheKey(), theme.cacheKey());
  assert.deepEqual(theme.snapshot, { temperature: 12 });
  assert.equal(storage.get(theme.cacheKey()), legacy);
  generic.applyContext(city('B', 61), 7);
  generic.applyContext(null, 7);
  assert.equal(storage.get(theme.cacheKey()), legacy);
  generic.destroy();
  theme.destroy();
  const genericPreview = create({ preview: true });
  const themePreview = create({ preview: true, cacheOwner: 'theme' });
  assert.notEqual(genericPreview.cacheKey(), themePreview.cacheKey());
  genericPreview.destroy();
  themePreview.destroy();
});

test('current 204 and temporary 401 do not stop future weather refresh or erase LKG', async t => {
  const { create, storage, requests, timers } = weatherFixture(t);
  const runtime = create();
  runtime.applyContext(city('A', 60), 7);
  const first = runtime.refresh();
  requests[0].resolve(weather(12));
  await first;
  const cached = storage.get(runtime.cacheKey());
  const empty = runtime.refresh();
  requests[1].resolve({ status: 204, ok: true });
  await empty;
  assert.equal(runtime.snapshot, null);
  assert.equal(storage.get(runtime.cacheKey()), cached);
  assert.equal(timers.get(runtime.timer).delay, 900000);
  const unauthorized = runtime.refresh();
  requests[2].resolve({ status: 401, ok: false });
  await unauthorized;
  assert.equal(timers.get(runtime.timer).delay, 900000);
  assert.equal(storage.get(runtime.cacheKey()), cached);
  runtime.destroy();
});
