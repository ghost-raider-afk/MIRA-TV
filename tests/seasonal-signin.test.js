import assert from 'node:assert/strict';
import test from 'node:test';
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
