import assert from 'node:assert/strict';
import test from 'node:test';
import { siteSettingsInput } from '../src/contracts/input.js';
import { buildParticleData, TIMELINE } from '../src/web/admin-ui/public/js/pages/signin/seasonal/geometry.js';

test('approved seasonal geometry and phase ordering remain deterministic', () => {
  const mask = new Uint8ClampedArray(640 * 180 * 4).fill(255);
  const points = buildParticleData(mask);
  assert.equal(points.length / 10, 59100);
  assert.deepEqual(points, buildParticleData(mask));
  const ranges = new Map();
  for (let i = 0; i < points.length; i += 10) {
    assert.ok(points.subarray(i, i + 10).every(Number.isFinite));
    const kind = points[i + 8], time = points[i + 6];
    const range = ranges.get(kind) || { min: Infinity, max: -Infinity };
    range.min = Math.min(range.min, time);
    range.max = Math.max(range.max, time);
    ranges.set(kind, range);
  }
  assert.ok(ranges.get(5).min >= TIMELINE.garlandEnd + .41);
  assert.ok(ranges.get(5).max + .42 < ranges.get(3).min);
  assert.ok(ranges.get(3).max < ranges.get(4).min);
  assert.ok(ranges.get(4).max + .85 < ranges.get(6).min);
  assert.ok(ranges.get(6).max + .42 < TIMELINE.login);
  assert.ok(TIMELINE.end < TIMELINE.deadline);
});

test('empty greeting leaves the original tree and timings untouched', () => {
  const tree = buildParticleData(null);
  const withGreeting = buildParticleData(new Uint8ClampedArray(640 * 180 * 4).fill(255));
  assert.equal(tree.length / 10, 51500);
  assert.deepEqual(tree, withGreeting.slice(0, tree.length));
  assert.equal(buildParticleData(new Uint8ClampedArray(640 * 180 * 4)).length, tree.length);
});

test('seasonal greeting settings accept plain text, blank and legacy omission', () => {
  const body = { application_name: 'MIRA-TV', accent_color: '#FFFFFF', timezone: 'Europe/Moscow', date_format: 'DD.MM.YYYY', dashboard_refresh_seconds: 45, default_screen_resolution: '1920×1080' };
  const config = { dashboardRefreshMinSeconds: 15, dashboardRefreshMaxSeconds: 300, screenMaxWidth: 1920, screenMaxHeight: 1080 };
  assert.equal(Object.hasOwn(siteSettingsInput(body, config), 'signin_seasonal_text'), false);
  for (const value of ['2028', 'С Новым годом!', '', 'А'.repeat(32), '<b>2028</b>']) {
    assert.equal(siteSettingsInput({ ...body, signin_seasonal_text: value }, config).signin_seasonal_text, value);
  }
  assert.equal(siteSettingsInput({ ...body, signin_seasonal_text: ' 2028 ' }, config).signin_seasonal_text, '2028');
  for (const value of [null, 2028, 'А'.repeat(33), '2028\n2029', '2028\u0000']) {
    assert.throws(() => siteSettingsInput({ ...body, signin_seasonal_text: value }, config), /Надпись под ёлкой/);
  }
});
