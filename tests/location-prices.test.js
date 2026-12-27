import test from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { migrateCatalogLocationPrices } from '../src/db/migrations/catalog-location-prices.js';
import { createCatalogRepository } from '../src/db/catalog.js';
import { changeLocationPrices, productsAtLocation, priceChangesInput } from '../src/services/location-price-service.js';
import { prepareWorkflowRequest, reviewWorkflowRequest } from '../src/services/crm-request-service.js';

const product = { id: 1, name: 'Чай', price_primary: '200', price_secondary: '300', active: true };
const points = [{ id: 1, name: 'Первая', active: true }, { id: 2, name: 'Вторая', active: true }];
const access = { all_locations: false, location_ids: [1], catalog_enabled: true };

async function harness() {
  const db = newDb({ noAstCoverageCheck: true });
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  await pool.query(`
    CREATE TABLE catalog_products (id BIGINT PRIMARY KEY);
    CREATE TABLE locations (id BIGINT PRIMARY KEY);
    INSERT INTO catalog_products VALUES (1);
    INSERT INTO locations VALUES (1), (2);
    CREATE TABLE catalog_product_history (
      product_id BIGINT, action TEXT, actor_username TEXT, changes JSONB
    );
  `);
  await migrateCatalogLocationPrices(pool);
  await migrateCatalogLocationPrices(pool);
  const repo = createCatalogRepository(pool);
  const revisions = [];
  let proposal;
  const store = {
    ...repo,
    getProduct: async() => product,
    getProductForUpdate: async() => product,
    getLocation: async(id) => points.find((point) => point.id === Number(id)),
    getManagerAccess: async() => access,
    screensUsingCatalog: async() => [{ screen_id: 10, location_id: 1 }, { screen_id: 11, location_id: 1 }, { screen_id: 20, location_id: 2 }],
    markScreenRenderChanged: async(ids) => {
      revisions.push(ids);
      return ids.map(screen_id => ({ screen_id, revision: 2 }));
    },
    transaction: async(run) => run(store),
    createWorkflowRequest: async(data) => (proposal = { ...data, id: 1, entity_type: 'request',
      status: 'pending', request_type: data.requestType, manager_username: data.managerUsername }),
    getCatalogProposalForUpdate: async() => proposal,
    updateWorkflowRequest: async(_id, data) => (proposal = { ...proposal, ...data }),
    recordProposalEvent: async() => {}
  };
  return { pool, store, revisions };
}

test('migration starts empty; point price overrides only local screens and uses exact 1.5 l calculation; reset restores common', async() => {
  const { pool, store, revisions } = await harness();
  try {
    assert.deepEqual(await store.listLocationPrices(), []);
    await changeLocationPrices(store, product, [{ location_id: 1, price_primary: '195.01' }], 'admin');
    const [local] = await productsAtLocation(store, [product], 1);
    const [other] = await productsAtLocation(store, [product], 2);
    assert.equal(local.price_primary, '195.01');
    assert.equal(local.price_secondary, '292.52');
    assert.equal(other.price_primary, '200');
    assert.deepEqual(revisions, [[10, 11]]);
    assert.equal((await productsAtLocation(store, [{ ...product, price_primary: '220' }], 1))[0].price_primary, '195.01');
    await changeLocationPrices(store, product, [{ location_id: 1, price_primary: null }], 'admin');
    assert.equal((await productsAtLocation(store, [product], 1))[0].price_primary, '200');
    const history = await pool.query('SELECT actor_username, changes FROM catalog_product_history');
    assert.equal(history.rows.length, 2);
    assert.equal(history.rows[0].actor_username, 'admin');
    assert.equal(history.rows[1].changes.location_price.after, null);
  } finally { await pool.end(); }
});

test('CRM price request is point-scoped, denies unauthorised points, applies only after approval', async() => {
  const { pool, store } = await harness();
  const submit = (items) => prepareWorkflowRequest(store, { managerUsername: 'manager', requestType: 'price_change',
    rawItems: items, access });
  try {
    await assert.rejects(submit([{ product_id: 1, location_id: 2, value: '210' }]), /не назначена/);
    const proposal = await submit([{ product_id: 1, location_id: 1, value: '210' }]);
    assert.deepEqual(await store.listLocationPrices(), []);
    await reviewWorkflowRequest(store, { proposalId: proposal.id, reviewerUsername: 'admin',
      decisions: [{ key: 1, decision: 'approved' }] });
    assert.equal((await store.listLocationPrices())[0].price_primary, '210');
    assert.equal(product.price_primary, '200');
    const reset = await submit([{ product_id: 1, location_id: 1, price_mode: 'inherit' }]);
    await reviewWorkflowRequest(store, { proposalId: reset.id, reviewerUsername: 'admin',
      decisions: [{ key: 1, decision: 'approved' }] });
    assert.deepEqual(await store.listLocationPrices(), []);
  } finally { await pool.end(); }
});

test('individual price input rejects duplicate points and zero is a valid explicit price', () => {
  assert.throws(() => priceChangesInput({ changes: [{ location_id: 1, price_primary: '1' },
    { location_id: 1, price_primary: '2' }] }), /повторяться/);
  assert.deepEqual(priceChangesInput({ changes: [{ location_id: 1, price_primary: '0' }] }),
    [{ location_id: 1, price_primary: '0' }]);
});

test('existing themed menus retain price-column appearance during migration', async() => {
  const { preserveSecondaryPrice } = await import('../src/db/migrations/explicit-secondary-price.js');
  const current = { theme: { preset_id: 'brand-premium' }, table_style: 'legacy', show_secondary_price: false };
  assert.equal(preserveSecondaryPrice(current).show_secondary_price, true);
  const readable = { ...current, table_style: 'readable' };
  const legacy = { ...current, theme: { preset_id: 'legacy' } };
  assert.strictEqual(preserveSecondaryPrice(readable), readable);
  assert.strictEqual(preserveSecondaryPrice(legacy), legacy);
});

test('CRM menu addition uses the requested television, column and anchor; stale or duplicate changes are rejected', async() => {
  const { store, pool } = await harness();
  try {
    const draft = { revision: 5, rows: [
      { id: 'left', kind: 'section', name: 'Чай', column: 'left' },
      { id: 'right', kind: 'section', name: 'Другое', column: 'right' },
      { id: 'after', kind: 'packaging', name: 'Тара', column: 'left' }
    ], settings: { table_style: 'readable' }, scene: { version: 1, elements: [{ id: 'logo' }] } };
    const screen1 = { id: 10, location_id: 1, active: true, status: 'published' };
    const screen2 = { id: 11, location_id: 1, active: true, status: 'published' };
    const other = { revision: 3, rows: [], settings: {}, scene: {} };
    const drafts = new Map([[10, draft], [11, other]]);
    store.listScreens = async() => [screen1, screen2];
    store.getScreen = async(id) => [screen1, screen2].find((screen) => screen.id === id);
    store.getScreenDraft = async(id) => drafts.get(id);
    store.lockScreen = async() => true;
    store.saveScreenDraft = async(id, next, revision) => {
      assert.equal(drafts.get(id).revision, revision);
      const saved = { ...next, revision: revision + 1 };
      drafts.set(id, saved);
      return saved;
    };
    await changeLocationPrices(store, product, [{ location_id: 1, price_primary: '180' }], 'admin');
    const data = { product_id: 1, location_id: 1, screen_id: 10, revision: 5, column: 'left', after_row_id: 'left' };
    const submit = (item) => prepareWorkflowRequest(store, { managerUsername: 'manager', requestType: 'menu_add', rawItems: [item], access });
    await assert.rejects(submit({ ...data, revision: 4 }), /Меню изменилось/);
    await assert.rejects(submit({ ...data, after_row_id: 'right' }), /Место добавления/);
    const proposal = await submit(data);
    assert.deepEqual(drafts.get(10), draft);
    await reviewWorkflowRequest(store, { proposalId: proposal.id, reviewerUsername: 'admin',
      decisions: [{ key: 1, decision: 'approved' }] });
    const updated = drafts.get(10);
    assert.deepEqual(updated.rows.map(row => row.kind), ['section', 'item', 'section', 'packaging']);
    assert.equal(updated.rows[1].product_id, 1);
    assert.equal(updated.rows[1].price_primary, '180');
    assert.equal(updated.rows[1].column, 'left');
    assert.deepEqual(updated.settings, draft.settings);
    assert.deepEqual(updated.scene, draft.scene);
    assert.deepEqual(drafts.get(11), other);
    await assert.rejects(submit({ ...data, screen_id: 11, revision: 3, after_row_id: null }), /уже размещён/);
  } finally { await pool.end(); }
});
