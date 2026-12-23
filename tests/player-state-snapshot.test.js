import assert from 'node:assert/strict';
import test from 'node:test';
import { readStablePlayerSnapshot } from '../src/services/player-state-snapshot.js';

function fixture(initial = 41) {
  let revision = initial;
  let reads = 0;
  return {
    store: { async getScreenRenderRevision(id) {
      assert.equal(id, 7);
      reads++;
      return revision;
    } },
    change(value) { revision = value; },
    reads: () => reads
  };
}

test('stable snapshot reuses the initial route revision and performs one confirmation', async () => {
  const f = fixture();
  const state = { render_revision: 41 };
  assert.equal(await readStablePlayerSnapshot(f.store, 7, revision => {
    assert.equal(revision, 41);
    return state;
  }, 41), state);
  assert.equal(f.reads(), 1);
});

test('revision is read before data when no initial revision is available', async () => {
  const f = fixture();
  const result = await readStablePlayerSnapshot(f.store, 7, revision => {
    assert.equal(f.reads(), 1);
    return { render_revision: revision };
  });
  assert.deepEqual(result, { render_revision: 41 });
  assert.equal(f.reads(), 2);
});

test('a commit during state assembly discards the entire mixed candidate and rereads all components', async () => {
  const f = fixture();
  const attempts = [];
  const result = await readStablePlayerSnapshot(f.store, 7, async revision => {
    attempts.push(revision);
    const menu = revision === 41 ? 'old menu' : 'new menu';
    if (revision === 41) f.change(42);
    return { render_revision: revision, menu, scene: 'new scene' };
  }, 41);
  assert.deepEqual(attempts, [41, 42]);
  assert.deepEqual(result, { render_revision: 42, menu: 'new menu', scene: 'new scene' });
  assert.equal(f.reads(), 2);
});

test('an outdated route revision cannot label a newer state as current', async () => {
  const f = fixture(42);
  const result = await readStablePlayerSnapshot(f.store, 7, revision => ({ render_revision: revision }), 41);
  assert.deepEqual(result, { render_revision: 42 });
  assert.equal(f.reads(), 2);
});

test('continuous edits stop after three attempts and return a retryable 503', async () => {
  const f = fixture();
  let attempts = 0;
  await assert.rejects(readStablePlayerSnapshot(f.store, 7, revision => {
    attempts++;
    f.change(revision + 1);
    return { render_revision: revision };
  }, 41), { status: 503, code: 'player_state_busy' });
  assert.equal(attempts, 3);
  assert.equal(f.reads(), 3);
});

test('unavailable screens or revisions do not produce a synthetic revision', async () => {
  const absent = fixture(null);
  assert.equal(await readStablePlayerSnapshot(absent.store, 7, () => assert.fail('unexpected read')), null);
  const removed = fixture();
  assert.equal(await readStablePlayerSnapshot(removed.store, 7, () => null, 41), null);
  assert.equal(removed.reads(), 0);
  assert.equal(await readStablePlayerSnapshot(removed.store, 7, revision => {
    removed.change(null);
    return { render_revision: revision };
  }, 41), null);
  assert.equal(removed.reads(), 1);
});

test('database failures propagate instead of publishing an unconfirmed candidate', async () => {
  const store = { async getScreenRenderRevision() { throw new Error('database unavailable'); } };
  await assert.rejects(readStablePlayerSnapshot(store, 7, revision => ({ render_revision: revision }), 41), /database unavailable/);
});
