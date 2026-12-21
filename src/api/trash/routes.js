import express from 'express';
import { positiveId } from '../../contracts/input.js';
import { activity, conflict, notFound } from '../helpers.js';
import { markCatalogEntityChanged, notifyCatalogRevisions } from '../../services/catalog-render-notifier.js';
import { withRenderReferenceTransaction } from '../../services/render-reference-write.js';

const TYPES = new Set(['product', 'screen', 'location']);
const TYPE_NAMES = Object.freeze({
  product: 'Продукция',
  screen: 'Монитор',
  location: 'Торговая точка'
});

export function createTrashRouter({ store, realtime }) {
  const router = express.Router();
  router.get('/', async (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.json(await store.listTrash());
  });
  router.post('/:type/:id/restore', async (request, response) => {
    const type = String(request.params.type || '');
    if (!TYPES.has(type)) throw notFound();
    const id = positiveId(request.params.id, 'id');
    const { restored, revisions } = await withRenderReferenceTransaction(store, async (tx) => {
      if (type === 'product') await tx.setProductHistoryActor(request.session.sub);
      const restored = await tx.restoreTrash(type, id);
      if (!restored) return { restored, revisions: [] };
      let revisions = [];
      if (type === 'product') {
        revisions = await markCatalogEntityChanged(tx, 'product', id, 'trash.product.restored', request.session.sub);
      } else {
        const ids = type === 'screen' ? [id] : (await tx.listScreensByLocation(id)).map((screen) => screen.id);
        // Catalog or scene data may have changed while the TV was in the trash.
        if (ids.length) {
          revisions = await tx.markScreenRenderChanged(ids, ['screen', 'menu', 'scene', 'content_manifest'],
            `trash.${type}.restored`, request.session.sub);
        }
      }
      return { restored, revisions };
    });
    if (!restored) {
      if (type === 'screen') throw conflict('Сначала восстановите торговую точку, если она находится в корзине.');
      throw notFound();
    }
    notifyCatalogRevisions(realtime, revisions);
    await activity(store, request, {
      action: `trash.${type}.restored`,
      entity_type: type === 'product' ? 'catalog_product' : type,
      entity_id: id,
      message: `Из корзины восстановлено: ${TYPE_NAMES[type]} «${restored.name}».`
    });
    response.json({ type, ...restored });
  });
  return router;
}
