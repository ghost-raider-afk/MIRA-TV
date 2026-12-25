import { SAFE_CONTENT_ASSET } from '../shared/asset-references.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { mkdir, readdir, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { bestEffortAssetCleanup } from './asset-cleanup.js';
import { withRenderReferenceWrite } from './render-reference-write.js';

export const CONTENT_ASSET_DIR = 'content';
export const CONTENT_ASSET_PREFIX = '/site-assets/content/';

// Only mutations of the same content file are serialized. Unrelated uploads
// and the Player's static file reads do not share this lock.
const assetOperations = new Map();

async function withAssetOperation(file, work) {
  const previous = assetOperations.get(file) || Promise.resolve();
  const current = previous.catch (() => undefined).then(work);
  assetOperations.set(file, current);
  try { return await current; }
  finally {
    if (assetOperations.get(file) === current) assetOperations.delete(file);
  }
}

async function renewExistingAsset(file) {
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('Content asset is not a regular file.');
    await utimes(file, info.atime, new Date());
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function assetReferenced(store, url) {
  if (typeof store?.isContentAssetReferenced !== 'function') return true;
  if (await store.isContentAssetReferenced(url)) return true;
  return typeof store.isBakedSceneAssetReferenced === 'function'
    && await store.isBakedSceneAssetReferenced(url);
}

export function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function contentAssetDescriptor(hash, extension, config) {
  const normalizedHash = String(hash || '').toLowerCase();
  const normalizedExtension = String(extension || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHash)) throw new TypeError('Content asset hash is invalid.');
  if (!/^(?:jpg|png|webp|mp4|webm)$/.test(normalizedExtension)) throw new TypeError('Content asset extension is invalid.');
  const filename = `asset-${normalizedHash}.${normalizedExtension}`;
  const directory = path.join(config.siteAssetsRoot, CONTENT_ASSET_DIR);
  return Object.freeze({
    hash: normalizedHash,
    filename,
    directory,
    target: path.join(directory, filename),
    publicUrl: `${CONTENT_ASSET_PREFIX}${filename}`
  });
}

export function contentAssetPathForUrl(url, config) {
  if (typeof url !== 'string' || !url.startsWith(CONTENT_ASSET_PREFIX)) return null;
  const filename = url.slice(CONTENT_ASSET_PREFIX.length);
  if (!SAFE_CONTENT_ASSET.test(filename)) return null;
  return path.join(config.siteAssetsRoot, CONTENT_ASSET_DIR, filename);
}

export function contentHashFromUrl(url) {
  if (typeof url !== 'string' || !url.startsWith(CONTENT_ASSET_PREFIX)) return '';
  const match = url.slice(CONTENT_ASSET_PREFIX.length).match(SAFE_CONTENT_ASSET);
  return match?.[1]?.toLowerCase() || '';
}

export async function writeContentAsset(bytes, { extension, config }) {
  const hash = sha256Hex(bytes);
  const descriptor = contentAssetDescriptor(hash, extension, config);
  await mkdir(descriptor.directory, { recursive: true, mode: 0o770 });
  return withAssetOperation(descriptor.target, async () => {
    if (!await renewExistingAsset(descriptor.target)) {
      const temporary = path.join(descriptor.directory, `.${descriptor.filename}.${crypto.randomUUID()}.tmp`);
      try {
        await writeFile(temporary, bytes, { mode: 0o640 });
        await rename(temporary, descriptor.target);
      } catch (error) {
        await unlink(temporary).catch (() => undefined);
        if (!await renewExistingAsset(descriptor.target)) throw error;
      }
    }
    return descriptor;
  });
}

export async function commitContentAssetTemporary(temporary, { hash, extension, config }) {
  const descriptor = contentAssetDescriptor(hash, extension, config);
  await mkdir(descriptor.directory, { recursive: true, mode: 0o770 });
  return withAssetOperation(descriptor.target, async () => {
    if (await renewExistingAsset(descriptor.target)) {
      await unlink(temporary).catch (() => undefined);
    } else {
      try {
        await rename(temporary, descriptor.target);
      } catch (error) {
        await unlink(temporary).catch (() => undefined);
        if (!await renewExistingAsset(descriptor.target)) throw error;
      }
    }
    return descriptor;
  });
}

export async function deleteContentAsset(url, { store, config, force = false } = {}) {
  const file = contentAssetPathForUrl(url, config);
  if (!file) return false;
  return withAssetOperation(file, () => bestEffortAssetCleanup(url, async () => {
    if (force) {
      await unlink(file);
      return true;
    }
    if (await assetReferenced(store, url)) return false;
    // The existing age-based collector owns physical removal. Preserve a
    // grace period for pending saves, previous scenes and deduplicated uploads.
    await renewExistingAsset(file);
    return false;
  }));
}

export function isContentAssetUrl(url) {
  return typeof url === 'string' && SAFE_CONTENT_ASSET.test(url.startsWith(CONTENT_ASSET_PREFIX) ? url.slice(CONTENT_ASSET_PREFIX.length) : '');
}


export async function cleanupUnreferencedContentAssets({
  store,
  config,
  olderThanMs = 24 * 60 * 60 * 1000,
  now = Date.now()
} = {}) {
  if (typeof store?.listContentAssetReferences !== 'function') return 0;
  const directory = path.join(config.siteAssetsRoot, CONTENT_ASSET_DIR);
  const referenced = new Set(await store.listContentAssetReferences());
  if (typeof store.listBakedSceneAssetReferences === 'function') {
    for (const url of await store.listBakedSceneAssetReferences()) referenced.add(url);
  }
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return 0;
  }

  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !SAFE_CONTENT_ASSET.test(entry.name)) continue;
    const publicUrl = CONTENT_ASSET_PREFIX + entry.name;
    if (referenced.has(publicUrl)) continue;
    const file = path.join(directory, entry.name);
    const deleted = await withAssetOperation(file, () => withRenderReferenceWrite(() => bestEffortAssetCleanup(publicUrl, async () => {
      const info = await stat(file);
      if (now - info.mtimeMs < olderThanMs || await assetReferenced(store, publicUrl)) return false;
      await unlink(file);
      return true;
    })));
    if (deleted) removed += 1;
  }
  return removed;
}
