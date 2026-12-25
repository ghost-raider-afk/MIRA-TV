import assert from 'node:assert/strict';
import test from 'node:test';
import { withRenderReferenceTransaction, withRenderReferenceWrite } from '../src/services/render-reference-write.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('catalog reference scans wait for the pending draft COMMIT, not just its callback', async () => {
  const written = deferred(), commit = deferred();
  const committed = new Set();
  let scanned = false;
  const draftStore = {
    async transaction(run) {
      const pending = new Set(committed);
      const result = await run(pending);
      written.resolve();
      await commit.promise;
      for (const id of pending) committed.add(id);
      return result;
    }
  };
  const catalogStore = {
    async transaction(run) {
      scanned = true;
      return run(committed);
    }
  };
  const saving = withRenderReferenceTransaction(draftStore, tx => tx.add(7));
  await written.promise;
  const updating = withRenderReferenceTransaction(catalogStore, tx => [...tx]);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scanned, false);
    assert.equal(committed.has(7), false);
  } finally {
    commit.resolve();
    await saving;
  }
  assert.deepEqual(await updating, [7]);
});

test('a catalog deletion that wins the queue is visible to the later draft validation', async () => {
  const checking = deferred(), commit = deferred();
  let exists = true;
  const store = {
    async transaction(run) {
      const next = { exists };
      const result = await run(next);
      exists = next.exists;
      return result;
    }
  };
  const deleting = withRenderReferenceTransaction(store, async tx => {
    checking.resolve();
    await commit.promise;
    tx.exists = false;
  });
  await checking.promise;
  const saving = withRenderReferenceTransaction(store, tx => {
    if (!tx.exists) throw new Error('missing catalog entity');
  });
  const rejected = assert.rejects(saving, /missing catalog entity/);
  commit.resolve();
  await deleting;
  await rejected;
});

test('failed transactions release the same queue for subsequent cleanup and writes', async () => {
  const store = { async transaction() { throw new Error('commit failed'); } };
  const failed = withRenderReferenceTransaction(store, () => {});
  const rejected = assert.rejects(failed, /commit failed/);
  const cleanup = withRenderReferenceWrite(() => 'cleanup');
  const next = withRenderReferenceTransaction({ async transaction(run) { return run('tx'); } }, tx => tx);
  await rejected;
  assert.equal(await cleanup, 'cleanup');
  assert.equal(await next, 'tx');
});
