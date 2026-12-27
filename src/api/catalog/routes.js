import express from 'express';
import { packagingInput, positiveId, productInput } from '../../contracts/input.js';
import { applyProductsImport, importProductsCsv, previewProductsImport, productsToCsv } from '../../services/catalog-csv-service.js';
import { markCatalogScreensChanged, markCatalogEntityChanged, notifyCatalogRevisions } from '../../services/catalog-render-notifier.js';
import { affectedProductScreens, changeLocationPrices, priceChangesInput } from '../../services/location-price-service.js';
import { withRenderReferenceTransaction } from '../../services/render-reference-write.js';
import { activity, conflict, notFound } from '../helpers.js';

async function catalogWrite(operation, entity, name) {
  try { return await operation(); }
  catch (error) {
    if (error?.code !== '23505') throw error;
    throw conflict(`${entity} «${name}» уже существует.`);
  }
}

async function withProductActor(store, username, operation) {
  return withRenderReferenceTransaction(store, async (tx) => {
    await tx.setProductHistoryActor(username);
    return operation(tx);
  });
}

function trackedProductImportStore(store, actor, revisions) {
  return {
    transaction(run) {
      return withProductActor(store, actor, async (tx) => {
        const affectedRows = [];
        const result = await run(new Proxy(tx, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver);
            if (property === 'updateProduct') {
              return async (id, product) => {
                const before = await target.getProductForUpdate(id);
                const updated = await value.call(target, id, product);
                if (updated) affectedRows.push(...await affectedProductScreens(target, before, updated));
                return updated;
              };
            }
            return typeof value === 'function' ? value.bind(target) : value;
          }
        }));
        revisions.push(...await markCatalogScreensChanged(tx, affectedRows, 'catalog.products.imported', actor));
        return result;
      });
    }
  };
}

export function createCatalogRouter({ store, realtime }) {
  const router = express.Router();

  router.get('/products', async (_request, response) => response.json(await store.listProducts()));
  router.get('/products/:id/location-prices', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const product = await store.getProduct(id);
    if (!product) throw notFound();
    const [locations, overrides] = await Promise.all([store.listLocations(), store.listLocationPrices({ productId: id })]);
    response.json({ locations, overrides });
  });
  router.put('/products/:id/location-prices', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const changes = priceChangesInput(request.body);
    const revisions = await withProductActor(store, request.session.sub, async (tx) => {
      const product = await tx.getProductForUpdate(id);
      if (!product) throw notFound();
      return changeLocationPrices(tx, product, changes, request.session.sub);
    });
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, {
      action: 'catalog.location_price.updated', entity_type: 'catalog_product', entity_id: id,
      message: 'Изменены индивидуальные цены продукции.'
    });
    response.json({ overrides: await store.listLocationPrices({ productId: id }) });
  });
  router.get('/products/:id/history', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    if (!await store.getProduct(id)) throw notFound();
    const cursor = request.query.before ? positiveId(request.query.before, 'before') : null;
    response.json(await store.listProductHistory(id, cursor));
  });
  router.get('/products/:id/usage', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    if (!await store.getProduct(id)) throw notFound();
    response.json(await store.screensUsingCatalog('product', id));
  });
  router.get('/products/export.csv', async (_request, response) => {
    const csv = productsToCsv(await store.listProducts());
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="products.csv"');
    response.setHeader('Cache-Control', 'no-store');
    response.send(csv);
  });
  router.post('/products/import/preview', async (request, response) => {
    response.json(await previewProductsImport(store, request.body));
  });
  router.post('/products/import', async (request, response) => {
    const revisions = [];
    const trackedStore = trackedProductImportStore(store, request.session.sub, revisions);
    const result = Array.isArray(request.body?.rows)
      ? await applyProductsImport(trackedStore, request.body.rows)
      : await importProductsCsv(trackedStore, request.body?.csv);
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, {
      action: 'catalog.products.imported', entity_type: 'catalog_product', entity_id: null,
      message: `Импортирована продукция: создано ${result.created}, обновлено ${result.updated}.`
    });
    response.json(result);
  });
  router.post('/products', async (request, response) => {
    const input = productInput(request.body);
    const product = await catalogWrite(() => withProductActor(store, request.session.sub, (tx) => tx.createProduct(input)), 'Продукция', input.name);
    await activity(store, request, { action: 'catalog.product.created', entity_type: 'catalog_product', entity_id: product.id, message: `Добавлена продукция «${product.name}».` });
    response.status(201).json(product);
  });
  router.put('/products/:id', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const input = productInput(request.body);
    const { product, revisions } = await catalogWrite(() => withProductActor(store, request.session.sub, async (tx) => {
      const before = await tx.getProductForUpdate(id);
      if (!before) throw notFound();
      const product = await tx.updateProduct(id, input);
      if (!product) throw notFound();
      const affected = await affectedProductScreens(tx, before, product);
      const revisions = await markCatalogScreensChanged(tx, affected, 'catalog.product.updated', request.session.sub);
      return { product, revisions };
    }), 'Продукция', input.name);
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, { action: 'catalog.product.updated', entity_type: 'catalog_product', entity_id: product.id, message: `Обновлена продукция «${product.name}».` });
    response.json(product);
  });
  router.post('/products/:id/archive', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const product = await store.getProduct(id);
    if (!product) throw notFound();
    if (product.archived_at) throw conflict('Продукция уже архивирована.');
    const revisions = await withProductActor(store, request.session.sub, async (tx) => {
      if (!await tx.archiveProduct(id, request.session.sub)) throw conflict('Продукция изменена другим пользователем.');
      return markCatalogEntityChanged(tx, 'product', id, 'catalog.product.archived', request.session.sub);
    });
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, { action: 'catalog.product.archived', entity_type: 'catalog_product', entity_id: id, message: `Архивирована продукция «${product.name}».` });
    response.json(await store.getProduct(id));
  });
  router.post('/products/:id/unarchive', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const product = await store.getProduct(id);
    if (!product) throw notFound();
    if (!product.archived_at) throw conflict('Продукция не архивирована.');
    const revisions = await withProductActor(store, request.session.sub, async (tx) => {
      if (!await tx.unarchiveProduct(id)) throw conflict('Продукция изменена другим пользователем.');
      return markCatalogEntityChanged(tx, 'product', id, 'catalog.product.unarchived', request.session.sub);
    });
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, { action: 'catalog.product.unarchived', entity_type: 'catalog_product', entity_id: id, message: `Возвращена из архива продукция «${product.name}».` });
    response.json(await store.getProduct(id));
  });
  router.delete('/products/:id', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const product = await withProductActor(store, request.session.sub, async (tx) => {
      const current = await tx.getProduct(id);
      if (!current) throw notFound();
      const affected = await tx.screensUsingCatalog('product', id);
      if (affected.length) throw conflict('Продукция используется в меню мониторов и не может быть удалена.', affected);
      if (!await tx.deleteProduct(id, request.session.sub)) throw notFound();
      return current;
    });
    await activity(store, request, { action: 'catalog.product.deleted', entity_type: 'catalog_product', entity_id: id, message: `Продукция «${product.name}» перемещена в корзину.` });
    response.status(204).end();
  });

  router.get('/packaging', async (_request, response) => response.json(await store.listPackaging()));
  router.post('/packaging', async (request, response) => {
    const input = packagingInput(request.body);
    const packaging = await catalogWrite(() => store.createPackaging(input), 'Тара', input.name);
    await activity(store, request, { action: 'catalog.packaging.created', entity_type: 'catalog_packaging', entity_id: packaging.id, message: `Добавлена тара «${packaging.name}».` });
    response.status(201).json(packaging);
  });
  router.put('/packaging/:id', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const input = packagingInput(request.body);
    const { packaging, revisions } = await catalogWrite(() => withRenderReferenceTransaction(store, async (tx) => {
      const packaging = await tx.updatePackaging(id, input);
      if (!packaging) throw notFound();
      const revisions = await markCatalogEntityChanged(tx, 'packaging', id, 'catalog.packaging.updated', request.session.sub);
      return { packaging, revisions };
    }), 'Тара', input.name);
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, { action: 'catalog.packaging.updated', entity_type: 'catalog_packaging', entity_id: packaging.id, message: `Обновлена тара «${packaging.name}».` });
    response.json(packaging);
  });
  router.delete('/packaging/:id', async (request, response) => {
    const id = positiveId(request.params.id, 'id');
    const packaging = await withRenderReferenceTransaction(store, async (tx) => {
      const current = await tx.getPackaging(id);
      if (!current) throw notFound();
      const affected = await tx.screensUsingCatalog('packaging', id);
      if (affected.length) throw conflict('Тара используется в меню мониторов и не может быть удалена.', affected);
      if (!await tx.deletePackaging(id)) throw notFound();
      return current;
    });
    await activity(store, request, { action: 'catalog.packaging.deleted', entity_type: 'catalog_packaging', entity_id: id, message: `Удалена тара «${packaging.name}».` });
    response.status(204).end();
  });

  return router;
}
