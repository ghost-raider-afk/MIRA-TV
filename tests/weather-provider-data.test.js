import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchMetNo } from '../src/services/weather/providers/met-no.js';
import { fetchOpenMeteo } from '../src/services/weather/providers/open-meteo.js';
import { normalisedSnapshot } from '../src/services/weather/providers/common.js';

const settings = { location_name: 'Helsinki', latitude: 60, longitude: 24, timezone: 'Europe/Helsinki' };
const config = {
  metNoWeatherBaseUrl: 'https://met.test', weatherProviderBaseUrl: 'https://open.test',
  weatherFetchTimeoutMs: 1000, appVersion: '1.18.32', domain: 'tv.example'
};

const metBody = temperature => ({ properties: { timeseries: [{
  time: '2026-12-20T08:00:00Z', data: { instant: { details: { air_temperature: temperature } } }
}] } });
const openBody = temperature => ({ current: { time: '2026-12-20T10:00', temperature_2m: temperature } });

for (const [name, provider, makeBody] of [
  ['MET Norway', fetchMetNo, metBody], ['Open-Meteo', fetchOpenMeteo, openBody]
]) {
  test(`${name} rejects successful HTTP responses with absent or null temperature`, async t => {
    for (const value of [undefined, null, '', false, 'bad']) {
      t.mock.method(globalThis, 'fetch', async () => Response.json(makeBody(value)));
      await assert.rejects(provider(settings, config), /valid current temperature/);
    }
  });
  test(`${name} accepts valid zero and negative temperatures and preserves city timezone`, async t => {
    for (const value of [0, -18.5]) {
      t.mock.method(globalThis, 'fetch', async () => Response.json(makeBody(value)));
      const snapshot = await provider(settings, config);
      assert.equal(snapshot.temperature, value);
      assert.equal(snapshot.timezone, settings.timezone);
    }
  });
}

test('shared snapshot normalization rejects non-finite temperatures before persistence', () => {
  for (const temperature of [NaN, Infinity, -Infinity]) {
    assert.throws(() => normalisedSnapshot(settings, { temperature }), /valid current temperature/);
  }
});
