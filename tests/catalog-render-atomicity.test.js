import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { createCatalogRouter } from '../src/api/catalog/routes.js';
import { createTrashRouter } from '../src/api/trash/routes.js';
import { createEditorHistory } from '../src/web/admin-ui/public/js/editor/history.js';
import { createEditorState } from '../src/web/admin-ui/public/js/editor/state.js';

function fixture({ failRevision = false, failCommit = false, archived = false, deleted = false } = {}) {
  let committed = { product: { id: 7, name: 'Old', price_primary: '100', active: !archived, archived_at: archived ? '2026-12-01' : null, deleted_at: deleted ? '2026-12-01' : null }, packaging: { id: 8, name: 'Old', unit_price: '10' }, revision: 3 };
  const calls = [];
  function operations(data, tx = false) {
    return {
      async setProductHistoryActor() {},
      async listProducts() { return [data.product]; },
      async getProductForUpdate() { return data.product; },
      async listLocationPrices() { return []; },
      async updateProduct(id, input) {
        calls.push(['product', tx]);
        data.product = { ...data.product, ...input, id };
        return data.product;
      },
      async updatePackaging(id, input) {
        calls.push(['packaging', tx]);
        data.packaging = { ...data.packaging, ...input, id };
        return data.packaging;
      },
      async archiveProduct() {
        calls.push(['archive', tx]);
        data.product.archived_at = '2026-12-20';
        data.product.active = false;
        return true;
      },
      async unarchiveProduct() {
        calls.push(['unarchive', tx]);
        data.product.archived_at = null;
        data.product.active = true;
        return true;
      },
      async restoreTrash() {
        calls.push(['restore', tx]);
        data.product.deleted_at = null;
        return data.product;
      },
      async screensUsingCatalog() { return [{ screen_id: 12 }, { screen_id: 2 }, { screen_id: 12 }]; },
      async screensUsingCatalogIds() { return [{ screen_id: 12 }, { screen_id: 2 }, { screen_id: 12 }]; },
      async markScreenRenderChanged(ids, components, reason, actor) {
        calls.push(['revision', tx, ids, components, reason, actor]);
        if (failRevision) throw new Error('revision failed');
        data.revision++;
        return ids.map(screen_id => ({ screen_id, revision: data.revision }));
      }
    };
  }
  const store = {
    async transaction(run) {
      calls.push(['begin']);
      const next = structuredClone(committed);
      try {
        const result = await run(operations(next, true));
        if (failCommit) throw new Error('commit failed');
        committed = next;
        calls.push(['commit']);
        return result;
      } catch (error) {
        calls.push(['rollback']);
        throw error;
      }
    },
    async getProduct() { return committed.product; },
    async recordActivity() { calls.push(['activity']); },
    get updatePackaging() { return operations(committed).updatePackaging; },
    get screensUsingCatalog() { return operations(committed).screensUsingCatalog; },
    get screensUsingCatalogIds() { return operations(committed).screensUsingCatalogIds; },
    get markScreenRenderChanged() { return operations(committed).markScreenRenderChanged; }
  };
  const realtime = { notifyScreen(id, rev) { calls.push(['notify', id, rev, committed.revision]); } };
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.session = { sub: 'admin' };
    next();
  });
  app.use('/catalog', createCatalogRouter({ store, realtime }));
  app.use('/trash', createTrashRouter({ store, realtime }));
  app.use((error, _request, response, _next) => response.status(error.status || 500).json({ error: error.message }));
  return { calls, get data() { return committed; }, async call(key, body = {}, params = { id: '7' }, isTrash = false) {
    const [method, pattern] = key.split(' ');
    const path = pattern.replace(/:([a-z]+)/g, (_match, name) => encodeURIComponent(params[name]));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/${isTrash ? 'trash' : 'catalog'}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    } finally {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    }
  } };
}
const cases = [
  ['product', 'PUT /products/:id', { name: 'New', price_primary: '150' }, { id: '7' }, {}],
  ['packaging', 'PUT /packaging/:id', { name: 'New', unit_price: '20' }, { id: '8' }, {}],
  ['import', 'POST /products/import', { rows: [{ values: { id: 7, name: 'New', price_primary: '150', alcoholic: false, beverage_color: 'none', filtration: 'none', active: true } }] }, {}, {}],
  ['import-csv', 'POST /products/import', { csv: 'ID;Название;Цена 1 л;Алкогольная;Активна\r\n7;New;150;нет;да' }, {}, {}],
  ['archive', 'POST /products/:id/archive', {}, { id: '7' }, {}],
  ['unarchive', 'POST /products/:id/unarchive', {}, { id: '7' }, { archived: true }],
  ['restore', 'POST /:type/:id/restore', {}, { type: 'product', id: '7' }, { deleted: true }]
];
for (const [name, key, body, params, options] of cases) {
  test(`${name}: revision failure rolls back the catalog and emits no notification`, async() => {
    const f = fixture({ ...options, failRevision: true });
    const before = structuredClone(f.data);
    await assert.rejects(f.call(key, body, params, name === 'restore'), /revision failed/);
    assert.deepEqual(f.data, before);
    assert.ok(f.calls.some(x => x[0] === 'revision' && x[1] === true));
    assert.ok(f.calls.some(x => x[0] === 'rollback'));
    assert.equal(f.calls.some(x => x[0] === 'notify'), false);
  });
  test(`${name}: one committed revision batch before WebSocket notification`, async() => {
    const f = fixture(options);
    await f.call(key, body, params, name === 'restore');
    const revisions = f.calls.filter(x => x[0] === 'revision');
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0][1], true);
    assert.deepEqual(revisions[0][2], [2, 12]);
    assert.deepEqual(revisions[0][3], ['menu']);
    assert.deepEqual(f.calls.filter(x => x[0] === 'notify'), [['notify', 2, 4, 4], ['notify', 12, 4, 4]]);
    assert.ok(f.calls.findIndex(x => x[0] === 'commit') < f.calls.findIndex(x => x[0] === 'notify'));
  });
}
test('failed commit never publishes pending revision', async() => {
  const f = fixture({ failCommit: true });
  await assert.rejects(f.call('POST /products/import', { rows: [{ values: { id: 7, name: 'New', price_primary: '150', alcoholic: false, beverage_color: 'none', filtration: 'none', active: true } }] }), /commit failed/);
  assert.equal(f.data.revision, 3);
  assert.equal(f.calls.some(x => x[0] === 'notify'), false);
});
test('undo and redo preserve the latest server draft revision', () => {
  const state = createEditorState({ screen: { id: 7 }, rows: [{ id: 'section', kind: 'section', enabled: true }], settings: { background_color: '#000000' }, draftRevision: 5 });
  const history = createEditorHistory(state);
  history.checkpoint();
  state.settings.background_color = '#ffffff';
  state.draftRevision = 6;
  assert.ok(history.undo());
  assert.equal(state.settings.background_color, '#000000');
  assert.equal(state.draftRevision, 6);
  assert.ok(history.redo());
  assert.equal(state.settings.background_color, '#ffffff');
  assert.equal(state.draftRevision, 6);
});
