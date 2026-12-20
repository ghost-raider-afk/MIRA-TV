import path from 'node:path';
import { stat, unlink } from 'node:fs/promises';
import { collectAssetUrls, isManagedAssetReference, MANAGED_ASSET_PREFIXES } from '../shared/asset-references.js';
import { ConflictError } from '../shared/errors.js';
import { logger } from '../logger/index.js';

// The production app has one writer process. Keep a reference-writing DB
// transaction (including COMMIT) and the final check/unlink mutually exclusive.
// Player reads and asset uploads do not enter this queue.
let referenceOperations = Promise.resolve();

export function withAssetReferenceWrite(work) {
  const operation = referenceOperations.then(work);
  referenceOperations = operation.then(() => undefined, () => undefined);
  return operation;
}

// Call inside the reference-write guard. Existing references are not
// revalidated: a historical missing file must not prevent unrelated edits.
export async function assertNewAssetReferences(config, previous, next) {
  const before = collectAssetUrls([previous?.settings, previous?.scene], MANAGED_ASSET_PREFIXES);
  const after = collectAssetUrls([next?.settings, next?.scene], MANAGED_ASSET_PREFIXES);
  for (const url of after) {
    if (before.has(url) || !isManagedAssetReference(url)) continue;
    const file = path.join(config.siteAssetsRoot, url.slice('/site-assets/'.length));
    let info;
    try {
      info = await stat(file);
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
    }
    if (!info?.isFile()) {
      throw new ConflictError('Ресурс сцены больше недоступен. Загрузите файл повторно и сохраните сцену.');
    }
  }
}

// Cleanup is ancillary to a saved document. Retain the file when its
// ownership cannot be checked, and never report a failed unlink as success.
export async function bestEffortAssetCleanup(url, work) {
  try { return await work(); }
  catch (error) {
    if (error?.code !== 'ENOENT') logger.warn('Asset cleanup deferred', { url, error });
    return false;
  }
}

export async function removeLegacyAsset(file, url, { store, referenceMethod, force = false }) {
  return withAssetReferenceWrite(() => bestEffortAssetCleanup(url, async () => {
    if (!force) {
      if (typeof store?.[referenceMethod] !== 'function') return false;
      if (await store[referenceMethod](url)) return false;
    }
    await unlink(file);
    return true;
  }));
}
