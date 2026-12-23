import assert from 'node:assert/strict';
import test from 'node:test';
import { productsFromCsv, productsToCsv } from '../src/services/catalog-csv-service.js';

const PRODUCT = Object.freeze({ id: 7, name: 'Тест', producer: 'Завод', address: 'Город', characteristics: 'Светлое', strength: '4,5%', price_primary: '240', price_secondary: '360', alcoholic: true, beverage_color: 'light', filtration: 'filtered', active: true });

test('export escapes each user-controlled text field while preserving numeric prices', () => {
  const product = { ...PRODUCT, name: '=1+1', producer: '+test', address: '-test', characteristics: '@test', strength: '＝1+1' };
  const csv = productsToCsv([product]);
  assert.match(csv, /Название \(MIRA-TV: текст\)/);
  assert.match(csv, /7;'=1\+1;'\+test;'-test;'@test;'＝1\+1;240;360;/);
  const [entry] = productsFromCsv(csv);
  const { id, ...expected } = product;
  assert.deepEqual(entry.product, expected);
});

test('spreadsheet escape handles leading whitespace, controls, quotes, delimiters and line breaks', () => {
  for (const name of ['  =1+1', '\t=1+1', '\n=1+1', '=SUM(1;2)', '=A1&"text"', '=A1\ntext']) {
    const csv = productsToCsv([{ ...PRODUCT, name }]);
    assert.match(csv, /Название \(MIRA-TV: текст\)/);
    assert.ok(csv.includes("'" + name.replaceAll('"', '""')));
    assert.equal(productsFromCsv(csv)[0].product.name, name.trim());
  }
});

test('protected export preserves literal leading apostrophes in the same file', () => {
  const products = [{ ...PRODUCT, name: '=1+1', producer: "'=literal", address: "''literal", characteristics: "'ordinary" }, { ...PRODUCT, id: 8, name: "'already text" }];
  const csv = productsToCsv(products);
  assert.match(csv, /;''=literal;'''literal;''ordinary;/);
  assert.deepEqual(productsFromCsv(csv).map(entry => entry.product), products.map(({ id, ...rest }) => rest));
});

test('unmarked external CSV imports preserve literal apostrophes and ordinary exports retain the original header', () => {
  const [entry] = productsFromCsv("Название;Цена 1 л\n'=literal;240\n");
  assert.equal(entry.product.name, "'=literal");
  assert.ok(productsToCsv([PRODUCT]).startsWith('\uFEFFID;Название;Производитель;'));
  assert.equal(productsFromCsv(productsToCsv([PRODUCT]))[0].product.price_secondary, '360');
});
