import assert from 'node:assert/strict';
import test from 'node:test';
import { markScreenAndLocationRenderChanged } from '../src/services/screen-render-notifier.js';

function fixture(locations, failId = null) {
  const reads = [], writes = [];
  const store = {
    async listScreensByLocation(id) {
      reads.push(id);
      return locations[id] || [];
    },
    async markScreenRenderChanged(ids, components, reason, actor) {
      writes.push({ ids, components, reason, actor });
      if (ids.includes(failId)) throw new Error('revision failed');
      return ids.map(screen_id => ({ screen_id, revision: 8, components }));
    }
  };
  return { store, reads, writes };
}
const screen = (id, location_id) => ({ id, location_id });
const peers = (...ids) => ids.map(id => ({ id }));
const mark = (f, before, after, components) => markScreenAndLocationRenderChanged(
  f.store, before, after, components, 'test', 'admin'
);

test('new or cloned screen invalidates existing screens in its target location', async () => {
  for (const components of [['screen', 'menu'], ['screen', 'menu', 'scene']]) {
    const f = fixture({ 2: peers(9, '4', 9, 7) });
    const result = await mark(f, null, screen(9, 2), components);
    assert.deepEqual(f.reads, [2]);
    assert.deepEqual(result.map(x => x.screen_id), [4, 7, 9]);
    assert.deepEqual(result.map(x => x.components), [['screen'], ['screen'], components]);
    assert.ok(f.writes.every(x => x.reason === 'test' && x.actor === 'admin'));
  }
});

test('relocation invalidates both locations with one revision per affected screen', async () => {
  const f = fixture({ 1: peers(12, 4), 2: peers('7', 9, 12) });
  const result = await mark(f, screen(7, 1), screen(7, 2), ['screen', 'menu', 'scene']);
  assert.deepEqual(f.reads, [1, 2]);
  assert.deepEqual(result.map(x => x.screen_id), [4, 7, 9, 12]);
  assert.deepEqual(result.map(x => x.components), [['screen'], ['screen', 'menu', 'scene'], ['screen'], ['screen']]);
});

test('ordinary edits keep their existing single-screen revision and do not read peers', async () => {
  const f = fixture({ 2: peers(4, 7) });
  assert.deepEqual(await mark(f, screen(7, '2'), screen(7, 2), ['menu']), [
    { screen_id: 7, revision: 8, components: ['menu'] }
  ]);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(await mark(f, screen(7, 2), screen(7, 2), []), []);
  assert.equal(f.writes.length, 1);
});

test('empty target still receives a revision and a peer failure propagates to the transaction', async () => {
  const empty = fixture({});
  assert.deepEqual((await mark(empty, null, screen(7, 2), ['menu'])).map(x => x.screen_id), [7]);
  const failing = fixture({ 2: peers(4, 7, 9) }, 7);
  await assert.rejects(mark(failing, null, screen(9, 2), ['screen', 'menu']), /revision failed/);
  assert.deepEqual(failing.writes.map(x => x.ids[0]), [4, 7]);
});
