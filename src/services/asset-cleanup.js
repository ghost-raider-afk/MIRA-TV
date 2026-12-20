import { unlink } from 'node:fs/promises';
import { logger } from '../logger/index.js';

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
  return bestEffortAssetCleanup(url, async () => {
    if (!force) {
      if (typeof store?.[referenceMethod] !== 'function') return false;
      if (await store[referenceMethod](url)) return false;
    }
    await unlink(file);
    return true;
  });
}
