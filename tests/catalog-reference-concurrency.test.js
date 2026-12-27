import assert from 'node:assert/strict';
import test from 'node:test';
import { createCatalogRouter } from '../src/api/catalog/routes.js';
import { withRenderReferenceTransaction } from '../src/services/render-reference-write.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const calls = [], refs = [];
  let deleted = false;
  const item = { id: 7, name: 'Original', active: true };
  const tx = {
    async setProductHistoryActor() {},
    async getProduct() { return item; },
    async getProductForUpdate() { return item; },
    async getPackaging() { return item; },
    async screensUsingCatalog(kind, id) {
      calls.push(['scan', kind, id]);
      return [...refs];
    },
    async deleteProduct() {
      deleted = true;
      return true;
    },
    async deletePackaging() {
      deleted = true;
      return true;
    },
    async updateProduct(id, input) {
      calls.push(['update', id]);
      return { ...item, ...input };
    },
    async updatePackaging(id, input) {
      calls.push(['update', id]);
      return { ...item, ...input };
    },
    async markScreenRenderChanged(ids, components) {
      calls.push(['revision', ids, components]);
      return ids.map(screen_id => ({ screen_id, revision: 8 }));
    }
  };
  const store = {
    async transaction(run) {
      calls.push(['begin']);
      try {
        const result = await run(tx);
        calls.push(['commit']);
        return result;
      }
      catch (error) {
        calls.push(['rollback']);
        throw error;
      }
    },
    async recordActivity() { calls.push(['activity']); }
  };
  const realtime = { notifyScreen(id, revision) { calls.push(['notify', id, revision]); } };
  const router = createCatalogRouter({ store, realtime });
  function invoke(method, path, body = {}) {
    const handler = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack[0].handle;
    const response = { status() { return this; }, end() {}, json() {} };
    return handler({ params: { id: '7' }, session: { sub: 'admin' }, body }, response);
  }
  async function pendingDraft() {
    const written = deferred(), commit = deferred();
    const saving = withRenderReferenceTransaction({
      async transaction(run) {
        const pending = [];
        await run(pending);
        written.resolve();
        await commit.promise;
        refs.push(...pending);
        calls.push(['draft.commit']);
      }
    }, tx => tx.push({ screen_id: 12 }));
    await written.promise;
    return { async finish() {
      commit.resolve();
      await saving;
    } };
  }
  return { calls, invoke, pendingDraft, isDeleted: () => deleted };
}

for (const [kind, path, body] of [
  ['product', '/products/:id', { name: 'New', price_primary: '150' }],
  ['packaging', '/packaging/:id', { name: 'New', unit_price: '20' }]
]) {
  test(`${kind}: delete cannot race with a pending menu reference`, async () => {
    const f = fixture();
    const draft = await f.pendingDraft();
    const rejected = assert.rejects(f.invoke('delete', path), { status: 409 });
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(f.calls, []);
    } finally { await draft.finish(); }
    await rejected;
    assert.equal(f.isDeleted(), false);
    assert.deepEqual(f.calls, [['draft.commit'], ['begin'], ['scan', kind, 7], ['rollback']]);
  });

  test(`${kind}: catalog update invalidates a concurrently saved menu after its commit`, async () => {
    const f = fixture();
    const draft = await f.pendingDraft();
    const updating = f.invoke('put', path, body);
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(f.calls, []);
    } finally { await draft.finish(); }
    await updating;
    assert.deepEqual(f.calls, [
      ['draft.commit'], ['begin'], ['update', 7], ['scan', kind, 7],
      ['revision', [12], ['menu']], ['commit'], ['notify', 12, 8], ['activity']
    ]);
  });
}
