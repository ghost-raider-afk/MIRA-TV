import assert from 'node:assert/strict';
import test from 'node:test';
import { WeatherService } from '../src/services/weather-service.js';
import { createWeatherRepository } from '../src/db/weather.js';

const settings = { location_name: 'Helsinki', latitude: 60, longitude: 24, timezone: 'Europe/Helsinki', refresh_minutes: 15 };
const config = {
  metNoWeatherBaseUrl: 'https://met.test', weatherProviderBaseUrl: 'https://open.test',
  weatherFetchTimeoutMs: 1000, weatherProviderCooldownSeconds: 300, weatherCollectorIntervalSeconds: 60,
  weatherCacheSeconds: 600, appVersion: '1.18.32', domain: 'tv.example'
};
const scene = (weather = settings) => ({ version: 1, elements: [{ id: 'weather', type: 'weather', enabled: true, width: 420, weather }] });
const theme = (weather = settings, mode = 'weather') => ({ preset_id: 'premium', utility_slot: { mode, weather } });
const document = (id, currentScene, currentTheme) => ({ screen_id: id, scene: currentScene, settings: { theme: currentTheme } });
const emptyScene = { version: 1, elements: [] };
function makeStore(documents = []) {
  const records = new Map();
  return {
    records,
    async listWeatherSceneDocuments() { return documents; },
    async getWeatherSnapshotRecord(key) { return records.get(key); },
    async upsertWeatherSnapshotRecord(record) {
      records.set(record.source_key, record);
      return record;
    }
  };
}
const metBody = temperature => ({ properties: { timeseries: [{
  time: '2026-12-20T08:00:00Z', data: { instant: { details: { air_temperature: temperature } } }
}] } });
const openBody = temperature => ({ current: { time: '2026-12-20T10:00', temperature_2m: temperature } });

function mockProvider(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(String(url));
    return Response.json(metBody(12));
  });
  return calls;
}

test('collector warms theme-only weather and deduplicates a city shared with a generic scene', async t => {
  const store = makeStore([
    document(1, emptyScene, theme({ ...settings, refresh_minutes: 5 })),
    document(2, scene(settings), undefined),
    document(3, emptyScene, theme({ ...settings, latitude: 61 }, 'clock'))
  ]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 1);
  assert.equal(store.records.size, 1);
  const record = [...store.records.values()][0];
  assert.equal(Date.parse(record.fresh_until) - Date.parse(record.fetched_at), 300_000);
});

test('theme-only weather is collected even without a generic weather element', async t => {
  const store = makeStore([document(1, emptyScene, theme())]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 1);
  assert.equal(store.records.size, 1);
});

test('unconfigured theme and disabled generic weather do not call providers', async t => {
  const store = makeStore([
    document(1, emptyScene, theme({ ...settings, latitude: null })),
    document(2, emptyScene, theme(settings, 'none')),
    document(3, { version: 1, elements: [{ ...scene().elements[0], enabled: false }] }, undefined)
  ]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 0);
  assert.equal(store.records.size, 0);
});

test('collector serializes overlapping ticks even while the database read is stalled', async t => {
  let release;
  let reads = 0;
  const store = makeStore();
  store.listWeatherSceneDocuments = () => {
    reads++;
    return new Promise(resolve => { release = resolve; });
  };
  const service = new WeatherService({ store, config });
  const first = service.refreshConfiguredSources();
  const second = service.refreshConfiguredSources();
  assert.equal(reads, 1);
  release([]);
  await Promise.all([first, second]);
  const third = service.refreshConfiguredSources();
  assert.equal(reads, 2);
  release([]);
  await third;
});

test('an invalid source timezone cannot stop the remaining configured cities', async t => {
  const store = makeStore([
    document(1, scene({ ...settings, timezone: 'Invalid/Zone' }), undefined),
    document(2, scene(settings), undefined)
  ]);
  const calls = mockProvider(t);
  const warnings = [];
  await new WeatherService({ store, config, logger: { warn(...args) { warnings.push(args); } } }).refreshConfiguredSources();
  assert.equal(warnings.length, 1);
  assert.equal(calls.length, 1);
});

test('weather collector query returns theme settings and excludes inactive and deleted screens', async () => {
  const currentTheme = theme();
  const repo = createWeatherRepository({ async query(sql) {
    assert.match(sql, /d\.settings_json/);
    assert.match(sql, /JOIN screens s ON s\.id = d\.screen_id/);
    assert.match(sql, /JOIN locations l ON l\.id = s\.location_id/);
    assert.match(sql, /s\.active = TRUE AND s\.deleted_at IS NULL AND l\.deleted_at IS NULL/);
    return { rows: [{ screen_id: '1', scene_json: emptyScene, settings_json: JSON.stringify({ theme: currentTheme }) }] };
  } });
  assert.deepEqual(await repo.listWeatherSceneDocuments(), [document(1, emptyScene, currentTheme)]);
});

test('invalid provider payload falls back to the second provider and persists only valid data', async t => {
  const store = makeStore();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.origin);
    return Response.json(url.origin === 'https://met.test' ? metBody(null) : openBody(-6));
  });
  const result = await new WeatherService({ store, config }).getSnapshot(settings);
  assert.deepEqual(calls, ['https://met.test', 'https://open.test']);
  assert.equal(result.temperature, -6);
  assert.equal(result.provider, 'open-meteo');
  assert.equal([...store.records.values()][0].snapshot.temperature, -6);
});

test('invalid payloads from both providers keep the last-known-good snapshot', async t => {
  const store = makeStore();
  const service = new WeatherService({ store, config });
  t.mock.method(globalThis, 'fetch', async () => Response.json(metBody(12)));
  await service.getSnapshot(settings);
  const record = [...store.records.values()][0];
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.origin === 'https://met.test' ? metBody(null) : openBody(null)));
  const result = await service.getSnapshot(settings, { force: true });
  assert.equal(result.temperature, 12);
  assert.equal(result.stale, true);
  assert.equal([...store.records.values()][0], record);
});

test('configured theme suppresses the different generic city on the same screen', async t => {
  const store = makeStore([document(1, scene({ ...settings, latitude: 61 }), theme())]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 1);
  assert.equal(store.records.size, 1);
  assert.equal([...store.records.values()][0].latitude, settings.latitude);
});

test('collector uses the old scene city when built-in weather is not configured', async t => {
  const store = makeStore([document(1, scene(settings), theme({ ...settings, latitude: null }))]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 1);
  assert.equal([...store.records.values()][0].latitude, settings.latitude);
});

test('collector treats a migration-bound weather element as one source', async t => {
  const bound = { preset_id: 'premium', utility_slot: { mode: 'weather', weather_element_id: 'weather', weather: {} } };
  const store = makeStore([document(1, scene(settings), bound)]);
  const calls = mockProvider(t);
  await new WeatherService({ store, config }).refreshConfiguredSources();
  assert.equal(calls.length, 1);
  assert.equal(store.records.size, 1);
});
