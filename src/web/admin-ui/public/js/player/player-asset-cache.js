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
      version:Number(supplied.version) || 1,
      revision:String(supplied.revision || revision || context?.revision || ''),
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
    version:1,
    revision:String(revision || context?.revision || ''),
    assets:[...new Set(assets)].map((url) => ({ url, required:true }))
  };
}

async function requireAsset(url) {
  const response = await fetchWithTimeout(url, {
    cache: 'force-cache',
    credentials: 'include'
  }, 15_000);
  if (!response.ok) throw new Error(`Critical Player asset unavailable: HTTP ${response.status}`);
}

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
    const result = await postWorkerRequest(target, { type:'mira:player-cache-capabilities' }, 350);
    const supported = result?.local_first === true && Number(result?.protocol || 0) >= 1;
    (supported ? localFirstWorkers : unsupportedLocalFirstWorkers).add(target);
    return supported;
  } catch {
    // A transient worker timeout must not permanently disable Local-first.
    return false;
  }
}

export async function serviceWorkerRequest(message, timeoutMs = 10 * 60_000) {
  if (typeof MessageChannel !== 'function') return null;
  const target = await activePlayerServiceWorker();
  if (!target || !await supportsLocalFirstProtocol(target)) return null;
  return postWorkerRequest(target, message, timeoutMs);
}

export async function stageCandidateAssets(context, metadata, onStorageError) {
  const manifest = activeAssetManifest(context, metadata?.revision);
  // Failure to record STAGING metadata must not prevent validation of
  // actual resources. ACTIVE/PREVIOUS are untouched until the atomic commit.
  await stageAssetManifest(manifest).catch(onStorageError);
  const workerResult = await serviceWorkerRequest({ type:'mira:player-stage-assets', manifest }, 125_000);
  if (workerResult) {
    if (workerResult.ok !== true) {
      const error = new Error(`Player asset staging incomplete: ${workerResult.failed?.length || 0} asset(s) unavailable.`);
      error.failedAssets = workerResult.failed || [];
      throw error;
    }
    return manifest;
  }

  await Promise.all(manifest.assets.map((asset) => requireAsset(asset.url)));
  return manifest;
}

export async function commitCandidateAssets(record, manifest) {
  const { previousRecord, ...manifests } = await commitPlayerSnapshot(record, manifest);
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
      type:'mira:player-commit-assets',
      active:manifests.active,
      previous
    }, 30_000);
    if (result && result.ok !== true) throw new Error('Player asset cache commit was not confirmed.');
  } catch (error) {
    // The durable snapshot is committed. A failed cleanup must not discard it.
    cleanupError = error;
  }
  return { manifests, cleanupError };
}

export function publishActiveAssets(context) {
  if (!('serviceWorker' in navigator)) return;
  const manifest = activeAssetManifest(context);
  // Restore is not a commit. Even older workers support additive staging;
  // never send the legacy single-generation destructive message.
  void serviceWorkerRequest({ type:'mira:player-stage-assets', manifest }).catch(() => undefined);
}

