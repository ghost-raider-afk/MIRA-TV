import assert from 'node:assert/strict';
import test from 'node:test';

const source = new URL('../src/web/admin-ui/public/js/player/player-store.js', import.meta.url);
const turn = () => new Promise((resolve) => setImmediate(resolve));
const record = { revision:'r2', context:{ screen:{ id:7 } } };
const manifest = { revision:'r2', assets:[] };

async function fixture(t, name) {
  const original = Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  const open = {};
  let transactions = 0;
  let aborted = false;
  const reads = [];
  const writes = [];
  const deleted = [];
  const state = {
    get(key) { const request = {}; reads.push({ key, request }); return request; },
    put(value) { writes.push(value); },
    delete(key) { deleted.push(key); }
  };
  const tx = {
    objectStore:() => state,
    abort() { aborted = true; this.onabort?.(); }
  };
  Object.defineProperty(globalThis,'indexedDB',{ configurable:true, value:{ open:() => open } });
  t.after(() => original ? Object.defineProperty(globalThis,'indexedDB',original) : delete globalThis.indexedDB);
  const store = await import(source.href+'?'+name);
  return {
    store, tx, reads, writes, deleted,
    get transactions() { return transactions; },
    get aborted() { return aborted; },
    finishOpen() {
      open.result = { transaction() { transactions++; return tx; }, close() {} };
      open.onsuccess();
    },
    finishReads() {
      for (const { request } of reads.splice(0)) {
        request.result = undefined;
        request.onsuccess();
      }
    }
  };
}

for (const operation of ['stage','commit']) {
  test(`invalidated ${operation} does not begin a transaction after a delayed IndexedDB open`, async (t) => {
    const f = await fixture(t,operation);
    let current = true;
    const result = operation === 'stage'
      ? f.store.stageAssetManifest(manifest, () => current)
      : f.store.commitPlayerSnapshot(record, manifest, () => current);
    // Attach the rejection observer before allowing the pending operation to finish.
    const outcome = result.then(() => 'committed', (error) => error.name);
    current = false;
    f.finishOpen();
    await turn();
    if (f.transactions) {
      // Allow the baseline implementation to finish rather than timing out.
      f.finishReads(); await turn(); f.finishReads(); await turn(); f.tx.oncomplete?.();
    }
    assert.equal(await outcome,'AbortError');
    assert.equal(f.transactions,0);
    assert.equal(f.writes.length,0);
  });
}

test('invalidated promotion aborts the transaction after the active/previous reads', async (t) => {
  const f = await fixture(t,'reads');
  let current = true;
  const result = f.store.commitPlayerSnapshot(record,manifest,() => current);
  const outcome = result.then(() => 'committed', (error) => error.name);
  f.finishOpen();
  await turn();
  assert.equal(f.reads.length,2);
  current = false;
  f.finishReads(); await turn();
  if (!f.aborted) { f.finishReads(); await turn(); f.tx.oncomplete?.(); }
  assert.equal(await outcome,'AbortError');
  assert.equal(f.aborted,true);
  assert.equal(f.writes.length,0);
  assert.equal(f.deleted.length,0);
});

test('invalidated promotion between scene and manifest writes aborts the shared transaction', async (t) => {
  const f = await fixture(t,'between');
  let current = true;
  const result = f.store.commitPlayerSnapshot(record,manifest,() => current);
  const outcome = result.then(() => 'committed', (error) => error.name);
  f.finishOpen(); await turn();
  f.finishReads(); await turn();
  assert.equal(f.writes.length,1);
  assert.equal(f.reads.length,2);
  current = false;
  f.finishReads(); await turn();
  if (!f.aborted) f.tx.oncomplete?.();
  assert.equal(await outcome,'AbortError');
  assert.equal(f.aborted,true,'the scene write must be rolled back with the manifest');
  assert.equal(f.writes.length,1);
  assert.equal(f.deleted.length,0);
});

test('current promotion still commits the scene and manifest together', async (t) => {
  const f = await fixture(t,'normal');
  const result = f.store.commitPlayerSnapshot(record,manifest,() => true);
  f.finishOpen(); await turn();
  f.finishReads(); await turn(); f.finishReads(); await turn();
  f.tx.oncomplete();
  assert.deepEqual((await result).active,manifest);
  assert.deepEqual(f.writes.map(({key}) => key),['last-known-good','asset-manifest-active']);
  assert.deepEqual(f.deleted,['asset-manifest-staging']);
  assert.equal(f.aborted,false);
});
