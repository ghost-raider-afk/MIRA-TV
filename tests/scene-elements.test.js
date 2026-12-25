import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneInput } from '../src/contracts/scene.js';

test('scene contract normalizes canonical geometry and rich-text runs', () => {
  const scene = sceneInput({
    elements: [{
      id: 'element-1',
      type: 'text',
      x: 100,
      y: 200,
      width: 800,
      height: 300,
      text: {
        runs: [
          { value: 'СВЕЖЕЕ ', color: '#ffffff', font_size_px: 48 },
          { value: 'ПИВО', color: '#f4c915', font_size_px: 96, font_weight: 700, tracking_px: 2 }
        ],
        paragraph: { align: 'center', vertical_align: 'center', wrap: true },
        effects: { stroke: { enabled: true, width_px: 2, color: '#000000' } }
      }
    }]
  });

  assert.equal(scene.version, 1);
  assert.equal(scene.elements.length, 1);
  assert.equal(scene.elements[0].text.runs[1].value, 'ПИВО');
  assert.equal(scene.elements[0].text.runs[1].font_weight, 700);
  assert.equal(scene.elements[0].text.paragraph.align, 'center');
  assert.equal(scene.elements[0].text.effects.stroke.enabled, true);
  assert.equal(scene.elements[0].content_auto_scale, true);
  assert.equal(scene.elements[0].content_scale_percent, 100);
  assert.equal(scene.elements[0].content_reference_width, 800);
  assert.equal(scene.elements[0].content_reference_height, 300);
});

test('scene contract strips incompatible type-specific data', () => {
  const scene = sceneInput({
    elements: [{
      id: 'element-2',
      type: 'image',
      width: 640,
      height: 360,
      text: { runs: [{ value: 'legacy' }] },
      weather: { mode: 'current-and-forecast' },
      media: { source_url: '/site-assets/scene/photo.webp', fit: 'cover' }
    }]
  });

  const element = scene.elements[0];
  assert.equal(element.type, 'image');
  assert.equal(element.media.fit, 'cover');
  assert.equal('text' in element, false);
  assert.equal('weather' in element, false);
});

test('scene contract rejects duplicate ids and geometry outside canonical bounds', () => {
  assert.throws(() => sceneInput({
    elements: [
      { id: 'same', type: 'logo', width: 100, height: 100 },
      { id: 'same', type: 'logo', width: 100, height: 100 }
    ]
  }), /уникальными/);

  assert.throws(() => sceneInput({
    elements: [{ id: 'overflow', type: 'image', x: 1800, width: 200, height: 100 }]
  }), /правую границу/);
});

test('scene image media only accepts same-origin site assets', () => {
  assert.throws(() => sceneInput({
    elements: [{ id: 'external', type: 'image', width: 640, height: 360, media: { source_url: 'https://example.com/photo.webp' } }]
  }), /внутренний ресурс/);
});

test('scene contract rejects retired video elements', () => {
  assert.throws(() => sceneInput({
    elements: [{ id: 'retired-video', type: 'video', width: 640, height: 360, media: { source_url: '/site-assets/scene/video.mp4' } }]
  }), /неподдерживаемое значение/);
});


test('weather scene element owns location and presentation settings', () => {
  const scene = sceneInput({
    elements: [{
      id: 'weather-1', type: 'weather', width: 520, height: 360,
      weather: { location_name: 'Хельсинки', latitude: 60.1699, longitude: 24.9384, timezone: 'Europe/Helsinki', refresh_minutes: 10, show_forecast: true, forecast_items: 4, temperature_font_family: 'tahoma-bold', temperature_size_percent: 132, location_size_percent: 118 }
    }]
  });
  const weather = scene.elements[0].weather;
  assert.equal(weather.location_name, 'Хельсинки');
  assert.equal(weather.latitude, 60.1699);
  assert.equal(weather.longitude, 24.9384);
  assert.equal(weather.timezone, 'Europe/Helsinki');
  assert.equal(weather.forecast_items, 4);
  assert.equal(weather.temperature_font_family, 'tahoma-bold');
  assert.equal(weather.temperature_size_percent, 132);
  assert.equal(weather.location_size_percent, 118);
  for (const key of ['animation_enabled', 'animation_speed', 'animation_intensity', 'widget_motion_enabled']) {
    assert.equal(Object.hasOwn(weather, key), false, key);
  }
});


test('scene contract persists independent content scaling controls', () => {
  const scene = sceneInput({
    elements: [{
      id: 'scaled-logo',
      type: 'logo',
      width: 420,
      height: 240,
      content_auto_scale: false,
      content_scale_percent: 135,
      content_reference_width: 520,
      content_reference_height: 360,
      media: { source_url: '', fit: 'contain' }
    }]
  });

  const element = scene.elements[0];
  assert.equal(element.content_auto_scale, false);
  assert.equal(element.content_scale_percent, 135);
  assert.equal(element.content_reference_width, 520);
  assert.equal(element.content_reference_height, 360);
});

test('optional winter decoration is validated and legacy scenes stay unchanged', () => {
  assert.deepEqual(sceneInput({}), { version: 1, elements: [] });
  assert.deepEqual(sceneInput({ winter_effect: 'off' }), { version: 1, elements: [] });
  for (const mode of ['snowbanks', 'snowbanks-and-snow']) {
    assert.equal(sceneInput({ winter_effect: mode }).winter_effect, mode);
  }
  assert.throws(() => sceneInput({ winter_effect: 'unbounded' }), /неподдерживаемое значение/);
});

test('winter intensity is independently bounded and omitted from disabled/default scenes', () => {
  const scene = sceneInput({ winter_effect: 'snowbanks-and-snow', winter_snow_percent: 0, winter_frost_percent: 45 });
  assert.equal(scene.winter_snow_percent, 0);
  assert.equal(scene.winter_frost_percent, 45);
  assert.deepEqual(sceneInput({ winter_effect: 'off', winter_snow_percent: 30, winter_frost_percent: 40 }), { version: 1, elements: [] });
  for (const key of ['winter_snow_percent', 'winter_frost_percent']) {
    assert.throws(() => sceneInput({ winter_effect: 'snowbanks', [key]: 101 }), /от 0 до 100/);
    assert.throws(() => sceneInput({ winter_effect: 'snowbanks', [key]: -1 }), /от 0 до 100/);
  }
});

test('winter pile count is optional, defaults to midpoint and is persisted independently', () => {
  assert.deepEqual(sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: 50, winter_snow_percent: 50, winter_frost_percent: 50 }), { version: 1, elements: [], winter_effect: 'snowbanks' });
  assert.equal(sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: 85 }).winter_piles_percent, 85);
  assert.equal(sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: 0 }).winter_piles_percent, 0);
});

test('snow pile density supports 0–400 while the other controls remain 0–100', () => {
  assert.equal(sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: 200 }).winter_piles_percent, 200);
  assert.equal(sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: 400 }).winter_piles_percent, 400);
  for (const amount of [-1, 401]) assert.throws(() => sceneInput({ winter_effect: 'snowbanks', winter_piles_percent: amount }), /от 0 до 400/);
});
