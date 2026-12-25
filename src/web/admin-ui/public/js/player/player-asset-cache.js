import { fetchWithTimeout } from './fetch-timeout.js';
import { commitPlayerSnapshot, stageAssetManifest } from './player-store.js';

function localAsset(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith('/site-assets/')) return '';
    return url.href;
  } catch {
    return '';
  }
}

function enabledSceneMedia(context) {
  return Array.isArray(context?.scene?.elements)
    ? context.scene.elements.filter((element) =>
        element?.enabled !== false
        && ['image', 'logo'].includes(element?.type)
        && localAsset(element?.media?.source_url)
      )
    : [];
}

function activeAssetManifest(context, revision = '') {
  const supplied = context?.content_manifest;
  if (supplied && Array.isArray(supplied.assets)) {
    const assets = supplied.assets
      .map((asset) => {
        const url = localAsset(asset?.url);
        return url ? { ...asset, url } : null;
      })
      .filter(Boolean);
    return {
      version: Number(supplied.version) || 1,
      revision: String(supplied.revision || revision || context?.revision || ''),
      assets
    };
  }

  const sceneAssets = enabledSceneMedia(context).map((element) => element.media.source_url);
  const assets = [
    context?.draft?.settings?.background_image_url,
    context?.draft?.settings?.theme?.brand?.logo_url,
    context?.draft?.settings?.theme?.decor?.source_url,
    ...sceneAssets
  ].map(localAsset).filter(Boolean);
  return {
    version: 1,
    revision: String(revision || context?.revision || ''),
    assets: [...new Set(assets)].map((url) => ({ url, required: true }))
  };
}

async function requireAsset(asset, timeoutMs) {
  await fetchWithTimeout(asset.url, {
    cache: 'force-cache',
    credentials: 'include'
  }, timeoutMs, async (response) => {
    if (response.status !== 200) throw new Error(`Critical Player asset unavailable: HTTP ${response.status}`);
    // Headers alone do not prove that the image was downloaded. Keep the
    // body read inside the existing deadline, including on legacy browsers.
    const body = await response.blob();
    if (!body.size) throw new Error('Critical Player asset is empty.');
    if (Number.isSafeInteger(asset.size_bytes) && body.size !== asset.size_bytes) {
      throw new Error('Critical Player asset size mismatch.');
    }
  });
}

function requireCurrent(isCurrent) {
  if (!isCurrent()) {
    const error = new Error('Player operation no longer current.');
    error.name = 'AbortError';
    throw error;
  }
}

const stageTickets = new WeakMap();
const localFirstWorkers = new WeakSet();
const unsupportedLocalFirstWorkers = new WeakSet();

async function activePlayerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
  if (typeof navigator.serviceWorker.getRegistration === 'function') {
    let timer;
    try {
      const registration = await Promise.race([
        navigator.serviceWorker.getRegistration('/player'),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })
      ]);
      if (registration?.active) return registration.active;
    } catch {} finally { clearTimeout(timer); }
  }
  return navigator.serviceWorker.controller || null;
}

function postWorkerRequest(target, message, timeoutMs) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('Player asset cache operation timed out.'));
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data || null);
    };
    try { target.postMessage(message, [channel.port2]); }
    catch (error) {
      clearTimeout(timer);
      channel.port1.close();
      channel.port2.close();
      reject(error);
    }
  });
}

async function supportsLocalFirstProtocol(target) {
  if (localFirstWorkers.has(target)) return true;
  if (unsupportedLocalFirstWorkers.has(target)) return false;
  try {
    const result = await postWorkerRequest(target, { type: 'mira:player-cache-capabilities' }, 350);
    const supported = result?.local_first === true && Number(result?.protocol || 0) >= 1;
    (supported ? localFirstWorkers : unsupportedLocalFirstWorkers).add(target);
    return supported;
  } catch {
    // A transient worker timeout must not permanently disable Local-first.
    return false;
  }
}

export async function serviceWorkerRequest(message, timeoutMs = 10 * 60_000, isCurrent = () => true, expectedWorker = null) {
  if (!isCurrent() || typeof MessageChannel !== 'function') return null;
  const target = await activePlayerServiceWorker();
  if (!isCurrent() || !target || (expectedWorker && target !== expectedWorker) || !await supportsLocalFirstProtocol(target)) return null;
  if (!isCurrent()) return null;
  const result = await postWorkerRequest(target, message, timeoutMs);
  if (message.type === 'mira:player-stage-assets' && result?.ok === true && typeof result.stage_id === 'string') {
    stageTickets.set(message.manifest, { id: result.stage_id, worker: target });
  }
  return result;
}

export async function stageCandidateAssets(context, metadata, onStorageError, isCurrent = () => true) {
  requireCurrent(isCurrent);
  const manifest = activeAssetManifest(context, metadata?.revision);
  // Failure to record STAGING metadata must not prevent validation of
  // actual resources. ACTIVE/PREVIOUS are untouched until the atomic commit.
  await stageAssetManifest(manifest, isCurrent).catch (onStorageError);
  requireCurrent(isCurrent);
  const workerResult = await serviceWorkerRequest({ type: 'mira:player-stage-assets', manifest }, 125_000, isCurrent);
  requireCurrent(isCurrent);
  if (workerResult) {
    if (workerResult.ok !== true) {
      const error = new Error(`Player asset staging incomplete: ${workerResult.failed?.length || 0} asset(s) unavailable.`);
      error.failedAssets = workerResult.failed || [];
      throw error;
    }
    return manifest;
  }

  // Bound memory and total staging time on weak TVs without an active worker.
  const expiresAt = Date.now() + 120_000;
  for (const asset of manifest.assets) {
    requireCurrent(isCurrent);
    const remaining = expiresAt - Date.now();
    if (remaining < 1000) throw new Error('Player asset staging timed out.');
    await requireAsset(asset, Math.min(15_000, remaining));
  }
  requireCurrent(isCurrent);
  return manifest;
}

export async function commitCandidateAssets(record, manifest, isCurrent = () => true, options = {}) {
  requireCurrent(isCurrent);
  const { previousRecord, ...manifests } = await commitPlayerSnapshot(record, manifest, isCurrent, options);
  const ticket = stageTickets.get(manifest);
  // A legacy or replaced worker cannot prove which stage owns the cleanup.
  if (!isCurrent() || !ticket) return { manifests, cleanupError: null };
  // A legacy LKG may have no separately stored manifest. Derive its
  // protected assets from the previous scene before allowing any cleanup.
  const previous = previousRecord?.context
    ? activeAssetManifest(previousRecord.context, previousRecord.revision)
    : manifests.previous;
  if (previous && manifests.previous) {
    const assets = new Map([...manifests.previous.assets, ...previous.assets].map(asset => [asset.url, asset]));
    previous.assets = [...assets.values()];
  }
  let cleanupError = null;
  try {
    const result = await serviceWorkerRequest({
      type: 'mira:player-commit-assets',
      stage_id: ticket.id,
      active: manifests.active,
      previous
    }, 30_000, isCurrent, ticket.worker);
    if (result && result.ok !== true) throw new Error('Player asset cache commit was not confirmed.');
  } catch (error) {
    // The durable snapshot is committed. A failed cleanup must not discard it.
    cleanupError = error;
  }
  return { manifests, cleanupError };
}

export function publishActiveAssets(context, isCurrent = () => true) {
  if (!isCurrent() || !('serviceWorker' in navigator)) return;
  const manifest = activeAssetManifest(context);
  // Restore is not a commit. Even older workers support additive staging;
  // never send the legacy single-generation destructive message.
  void serviceWorkerRequest({ type: 'mira:player-stage-assets', manifest }, undefined, isCurrent).catch (() => undefined);
}

