import { normalisePrice, positiveId, priceForOneAndHalf } from '../contracts/input.js';
import { ConflictError, ValidationError } from '../shared/errors.js';
import { markCatalogScreensChanged } from './catalog-render-notifier.js';

export function locationPrice(product, override) {
  const price = override ?? product.price_primary;
  return { ...product, price_primary: price, price_secondary: priceForOneAndHalf(price) };
}

export async function productsAtLocation(store, products, locationId) {
  // Plain catalog fixtures and older callers may have no location context.
  if (!locationId || !store.listLocationPrices) return products;
  const overrides = new Map((await store.listLocationPrices({ locationId }))
    .map((row) => [row.product_id, row.price_primary]));
  return products.map((product) => overrides.has(Number(product.id))
    ? locationPrice(product, overrides.get(Number(product.id))) : product);
}

export async function getLocationPrice(store, productId, locationId) {
  const rows = await store.listLocationPrices({ productId, locationId });
  return rows[0]?.price_primary ?? null;
}

export function priceChangesInput(body) {
  if (!Array.isArray(body?.changes) || !body.changes.length || body.changes.length > 500) {
    throw new ValidationError('Выберите от 1 до 500 торговых точек.');
  }
  const changes = body.changes.map((item) => ({
    location_id: positiveId(item?.location_id, 'Торговая точка'),
    price_primary: item?.price_primary === null ? null : normalisePrice(item?.price_primary, 'Цена за 1 л')
  }));
  if (new Set(changes.map((item) => item.location_id)).size !== changes.length) {
    throw new ValidationError('Торговые точки не должны повторяться.');
  }
  return changes;
}

// The caller holds the product row lock and owns the transaction.
export async function changeLocationPrices(tx, product, changes, actor) {
  const current = new Map((await tx.listLocationPrices({ productId: product.id }))
    .map((row) => [row.location_id, row.price_primary]));
  const changed = new Set();
  for (const change of changes) {
    const point = await tx.getLocation(change.location_id);
    if (!point || (point.active === false && change.price_primary !== null)) {
      throw new ConflictError('Торговая точка недоступна.');
    }
    const before = current.get(change.location_id) ?? null;
    if (await tx.setLocationPrice(product.id, change.location_id, change.price_primary, actor, before, point.name)) {
      if ((before ?? product.price_primary) !== (change.price_primary ?? product.price_primary)) {
        changed.add(change.location_id);
      }
    }
  }
  if (!changed.size) return [];
  const affected = await tx.screensUsingCatalog('product', product.id);
  return markCatalogScreensChanged(tx, affected.filter((row) => changed.has(row.location_id)), 'catalog.location_price.updated', actor);
}

export async function affectedProductScreens(tx, before, after) {
  const affected = await tx.screensUsingCatalog('product', after.id);
  if (!before) return affected;
  const fields = ['name', 'producer', 'address', 'characteristics', 'strength', 'alcoholic',
    'beverage_color', 'filtration', 'active'];
  if (fields.some((key) => before[key] !== after[key])) return affected;
  if (before.price_primary === after.price_primary) return [];
  const overrides = new Set((await tx.listLocationPrices({ productId: after.id }))
    .map((row) => row.location_id));
  return affected.filter((row) => !overrides.has(row.location_id));
}
