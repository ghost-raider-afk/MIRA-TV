import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneWeatherSettings } from '../src/contracts/scene.js';
import { themeWeatherSettings } from '../src/contracts/menu-theme.js';
import { resolveThemeWeatherSource, themeOwnsWeather } from '../src/web/admin-ui/public/js/themes/weather-ownership.js';

const coordinates = Object.freeze({ latitude: 50.55, longitude: 137.01, timezone: 'Asia/Vladivostok' });
const legacyWeather = Object.freeze({ id: 'weather-old', type: 'weather', enabled: true, weather: coordinates });
const scene = Object.freeze({ version: 1, elements: Object.freeze([legacyWeather]) });
const theme = (weather = {}, mode = 'weather', preset = 'premium', binding = '') => ({
  preset_id: preset, utility_slot: { mode, weather, weather_element_id: binding }
});

test('all three configured presets own weather without a generic element', () => {
  for (const preset of ['premium', 'chalk', 'brand-premium']) {
    assert.equal(themeOwnsWeather(resolveThemeWeatherSource(theme(coordinates, 'weather', preset), {})), true);
  }
});

test('configured theme wins over a different bound legacy source', () => {
  const configured = { latitude: 0, longitude: 0, timezone: 'UTC' };
  const source = resolveThemeWeatherSource(theme(configured, 'weather', 'premium', 'weather-old'), scene);
  assert.deepEqual(source, { ...configured, enabled: true });
  assert.equal(themeOwnsWeather(source), true);
});

test('legacy bound weather supplies coordinates without mutating the saved element', () => {
  const source = resolveThemeWeatherSource(theme({}, 'weather', 'premium', 'weather-old'), scene);
  assert.deepEqual(source, { ...coordinates, enabled: true });
  assert.equal(themeOwnsWeather(source), true);
  assert.equal(scene.elements[0].enabled, true);
  assert.equal(scene.elements[0].weather, coordinates);
});

test('constructor and other utility modes do not consume independent weather', () => {
  assert.equal(resolveThemeWeatherSource(theme(coordinates, 'weather', 'legacy'), scene), null);
  for (const mode of ['clock', 'text', 'none']) {
    assert.equal(resolveThemeWeatherSource(theme(coordinates, mode, 'premium', 'weather-old'), scene), null);
  }
});

test('unconfigured or disabled theme leaves existing generic weather available', () => {
  for (const weather of [{}, { latitude: null, longitude: 0 }, { latitude: '', longitude: 0 },
    { latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }, { ...coordinates, enabled: false }]) {
    assert.equal(themeOwnsWeather(resolveThemeWeatherSource(theme(weather), scene)), false);
  }
});

test('migration does not treat an unrelated or non-weather binding as weather', () => {
  for (const binding of ['missing', 'image']) {
    const source = resolveThemeWeatherSource(theme({}, 'weather', 'premium', binding), {
      elements: [legacyWeather, { id: 'image', type: 'image', weather: coordinates }]
    });
    assert.equal(themeOwnsWeather(source), false);
  }
});


test('server contract disables a generic endpoint when the preset owns weather', () => {
  const own = themeWeatherSettings(theme(coordinates), scene);
  assert.equal(own.enabled, true);
  assert.equal(sceneWeatherSettings(scene, 7, own), null);
  assert.equal(scene.elements[0].enabled, true);
});

test('migration binding uses the theme endpoint without consuming the saved element', () => {
  const own = themeWeatherSettings(theme({}, 'weather', 'premium', 'weather-old'), scene);
  assert.equal(own.latitude, coordinates.latitude);
  assert.equal(own.longitude, coordinates.longitude);
  assert.equal(sceneWeatherSettings(scene, 7, own), null);
  assert.equal(sceneWeatherSettings(scene, 7, null).latitude, coordinates.latitude);
});

test('unconfigured theme, clock, text and constructor keep a legacy scene usable', () => {
  for (const candidate of [theme(), theme(coordinates, 'clock'), theme(coordinates, 'text'),
    theme(coordinates, 'none'), theme(coordinates, 'weather', 'legacy')]) {
    const own = themeWeatherSettings(candidate, scene);
    const generic = sceneWeatherSettings(scene, 7, own);
    assert.equal(generic?.screen_id, 7);
    assert.equal(generic?.latitude, coordinates.latitude);
    assert.equal(generic?.width_px, 420);
  }
});
