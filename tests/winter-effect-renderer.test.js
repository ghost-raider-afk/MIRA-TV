import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { winterDecorPlan } from '../src/web/admin-ui/public/js/player/winter-effect-renderer.js';
const viewport = { width: 1920, height: 1080 };
const column = { left: 92, tableWidth: 1240 };
const layout = { frame: { y: 200, height: 600 }, columns: [column], horizontal: column, vertical: { scale: 1, boxes: Array.from({ length: 100 }, (_, i) => ({ height: 5, bottom: 205 + i * 5 })) } };
test('winter geometry follows canonical table and is bounded, independent of row count', () => {
  const plan = winterDecorPlan({ winter_effect: 'snowbanks-and-snow' }, viewport, layout, null);
  assert.equal(plan.flakes, 18);
  assert.ok(plan.textures.some(t => t[0] === 'snow1' && t[1] === 88 && t[2] < 200));
  assert.ok(plan.textures.length <= 7 + 16 + 32 * 3);
  assert.deepEqual(plan, winterDecorPlan({ winter_effect: 'snowbanks-and-snow' }, viewport, layout, null));
});
test('winter intensities independently remove textures and bound flakes', () => {
  const plan = winterDecorPlan({ winter_effect: 'snowbanks-and-snow', winter_snow_percent: 25, winter_frost_percent: 0 }, viewport, layout, null);
  assert.equal(plan.flakes, 9);
  assert.ok(plan.textures.every(t => t[0].startsWith('snow')));
  const frost = winterDecorPlan({ winter_effect: 'snowbanks-and-snow', winter_snow_percent: 0 }, viewport, layout, null);
  assert.equal(frost.flakes, 0);
  assert.ok(frost.textures.every(t => t[0].startsWith('frost')));
  assert.equal(winterDecorPlan({ winter_effect: 'off' }, viewport, layout, null), null);
  assert.equal(winterDecorPlan({ winter_effect: 'snowbanks', winter_snow_percent: 0, winter_frost_percent: 0 }, viewport, layout, null), null);
});
test('snow PNG and frost WebP assets are in the offline Player shell', async() => {
  const root = new URL('../src/web/admin-ui/public/', import.meta.url);
  const worker = await readFile(new URL('player-sw.js', root), 'utf8');
  for (const name of ['snow1', 'snow2', 'snow3', 'snow4', 'frost1', 'frost2']) {
    const isSnow = name.startsWith('snow');
    const url = 'brand/winter/' + name + (isSnow ? '.png' : '.webp');
    const data = await readFile(new URL(url, root));
    if (isSnow) assert.deepEqual([...data.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    else assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    assert.ok(worker.includes('/' + url));
  }
});

test('scene without objects has snow only at the lower screen edge, never at arbitrary background positions', () => {
  const plan = winterDecorPlan({ winter_effect: 'snowbanks' }, viewport, null, null);
  const snow = plan.textures.filter(t => t[0].startsWith('snow'));
  assert.equal(snow.length, 3);
  assert.ok(snow.every(t => t[2] + t[4] >= viewport.height && t[2] >= viewport.height - 65));
});

test('table edges have seven upper and five lower snow groups without increasing snowfall', () => {
  const roomy = { ...layout, vertical: { scale: 1, boxes: [{ height: 80, bottom: 280 }] } };
  const plan = winterDecorPlan({ winter_effect: 'snowbanks-and-snow' }, viewport, roomy, null);
  const snow = plan.textures.filter(t => t[0].startsWith('snow'));
  assert.equal(snow.filter(t => t[2] < 200 && t[2] + t[4] >= 200).length, 7);
  assert.equal(snow.filter(t => t[2] < 800 && t[2] + t[4] >= 800).length, 5);
  assert.equal(snow.filter(t => t[2] > 260 && t[2] < 280).length, 4);
  assert.equal(plan.flakes, 18);
  assert.ok(plan.textures.length <= 7 + 16 + 32 * 5);
});

test('all three controls preserve the approved 50% appearance and vary independently', () => {
  const roomy = { ...layout, vertical: { scale: 1, boxes: [{ height: 80, bottom: 280 }] } };
  const scene = { winter_effect: 'snowbanks-and-snow' };
  const make = patch => winterDecorPlan({ ...scene, ...patch }, viewport, roomy, null);
  const snow = p => p.textures.filter(t => t[0].startsWith('snow'));
  const frost = p => p.textures.filter(t => t[0].startsWith('frost'));
  const base = make({});
  assert.deepEqual(base, make({ winter_snow_percent: 50, winter_frost_percent: 50, winter_piles_percent: 50 }));
  assert.equal(base.flakes, 18);
  const fewer = make({ winter_piles_percent: 25 }), more = make({ winter_piles_percent: 100 }), none = make({ winter_piles_percent: 0 });
  assert.ok(snow(fewer).length < snow(base).length);
  assert.ok(snow(more).length > snow(base).length);
  assert.equal(snow(none).length, 0);
  for (const p of [fewer, more, none]) {
    assert.equal(p.flakes, 18);
    assert.deepEqual(frost(p), frost(base));
  }
  const thicker = make({ winter_snow_percent: 100 });
  assert.equal(snow(thicker).length, snow(base).length);
  assert.ok(snow(thicker)[0][4] > snow(base)[0][4]);
  assert.equal(thicker.flakes, 24);
  assert.deepEqual(frost(thicker), frost(base));
  const stronger = make({ winter_frost_percent: 100 });
  assert.deepEqual(snow(stronger), snow(base));
  assert.ok(frost(stronger)[0][4] > frost(base)[0][4]);
  assert.equal(stronger.flakes, 18);
  const max = winterDecorPlan({ ...scene, winter_piles_percent: 100, winter_snow_percent: 100, winter_frost_percent: 100 }, viewport, { ...roomy, vertical: { scale: 1, boxes: Array.from({ length: 100 }, (_, i) => ({ height: 80, bottom: 280 + i * 5 })) } }, null);
  assert.ok(max.textures.length <= 7 + 16 + 32 * 5 + 120);
});

test('extra piles retain base texture aspect ratio and material up to 200% density', () => {
  const roomy = { ...layout, vertical: { scale: 1, boxes: [{ height: 80, bottom: 280 }] } };
  const scene = { winter_effect: 'snowbanks-and-snow' };
  const get = amount => winterDecorPlan({ ...scene, winter_piles_percent: amount }, viewport, roomy, null);
  const piles = plan => plan.textures.filter(t => t[0].startsWith('snow'));
  const frost = plan => plan.textures.filter(t => t[0].startsWith('frost'));
  const base = get(50), medium = get(100), maximum = get(200);
  assert.ok(piles(base).length < piles(medium).length);
  assert.ok(piles(medium).length < piles(maximum).length);
  assert.ok(piles(get(250)).length > piles(maximum).length);
  assert.equal(maximum.flakes, base.flakes);
  assert.deepEqual(frost(maximum), frost(base));
  for (const original of piles(base)) assert.ok(piles(maximum).some(t => JSON.stringify(t) === JSON.stringify(original)));
  for (const t of piles(maximum)) assert.ok(piles(base).some(s =>
    t[0] === s[0] && t[5] === s[5] && t[6] === s[6] && t[7] === s[7] &&
    Math.abs(t[3] / t[4] - s[3] / s[4]) < 1e-8 && Math.abs(t[2] + t[4] - s[2] - s[4]) < 1e-8
  ));
  const dense = { ...roomy, vertical: { scale: 1, boxes: Array.from({ length: 100 }, (_, i) => ({ height: 80, bottom: 280 + i * 5 })) } };
  const denseBase = winterDecorPlan(scene, viewport, dense, null);
  const denseMax = winterDecorPlan({ ...scene, winter_piles_percent: 200 }, viewport, dense, null);
  assert.ok(denseMax.textures.length - denseBase.textures.length <= 120);
});

test('200% remains the existing density and 400% adds bounded proportional copies', () => {
  const roomy = { ...layout, vertical: { scale: 1, boxes: [{ height: 80, bottom: 280 }] } };
  const scene = { winter_effect: 'snowbanks-and-snow' };
  const get = amount => winterDecorPlan({ ...scene, winter_piles_percent: amount }, viewport, roomy, null);
  const snow = plan => plan.textures.filter(t => t[0].startsWith('snow'));
  const frost = plan => plan.textures.filter(t => t[0].startsWith('frost'));
  const base = get(50), midpoint = get(200), high = get(300), max = get(400);
  assert.ok(snow(midpoint).length < snow(high).length);
  assert.ok(snow(high).length < snow(max).length);
  assert.deepEqual(get(450), max);
  assert.equal(midpoint.flakes, max.flakes);
  assert.deepEqual(frost(midpoint), frost(max));
  for (const t of snow(midpoint)) assert.ok(snow(max).some(s => JSON.stringify(s) === JSON.stringify(t)));
  for (const t of snow(max)) assert.ok(snow(base).some(s => t[0] === s[0] && t[5] === s[5] && t[6] === s[6] && t[7] === s[7] &&
    Math.abs(t[3] / t[4] - s[3] / s[4]) < 1e-8 && Math.abs(t[2] + t[4] - s[2] - s[4]) < 1e-8));
  const dense = { ...roomy, vertical: { scale: 1, boxes: Array.from({ length: 100 }, (_, i) => ({ height: 80, bottom: 280 + i * 5 })) } };
  const denseMid = winterDecorPlan({ ...scene, winter_piles_percent: 200 }, viewport, dense, null);
  const denseMax = winterDecorPlan({ ...scene, winter_piles_percent: 400 }, viewport, dense, null);
  assert.ok(denseMax.textures.length > denseMid.textures.length);
  assert.ok(denseMax.textures.length - denseMid.textures.length <= 60);
});
