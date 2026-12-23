import assert from 'node:assert/strict';
import test from 'node:test';
import { applyProductsImport, previewProductsImport, productsToCsv } from '../src/services/catalog-csv-service.js';

test('protected product CSV preview and apply preserve original database values', async () => {
  const product = {
    id: 7, name: '=1+1', producer: "'=text", address: 'Город', characteristics: '@text', strength: '4,5%',
    price_primary: '240', price_secondary: '360', alcoholic: true, beverage_color: 'light', filtration: 'filtered', active: true
  };
  let writes = 0;
  const store = {
    async listProducts() { return [product]; },
    async transaction(run) { return run({
      listProducts: () => store.listProducts(),
      async updateProduct() { writes += 1; },
      async createProduct() { writes += 1; }
    }); }
  };
  const preview = await previewProductsImport(store, { csv: productsToCsv([product]) });
  assert.equal(preview.summary.unchanged, 1);
  assert.equal(preview.rows[0].values.name, product.name);
  assert.equal(preview.rows[0].values.producer, product.producer);
  assert.equal(preview.canApply, false);
  const result = await applyProductsImport(store, preview.rows);
  assert.equal(result.unchanged, 1);
  assert.equal(writes, 0);
});
