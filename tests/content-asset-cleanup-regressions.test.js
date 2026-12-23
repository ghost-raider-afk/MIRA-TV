import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cleanupUnreferencedContentAssets, commitContentAssetTemporary, deleteContentAsset,
  sha256Hex, writeContentAsset
} from '../src/services/content-addressed-assets.js';

import { assertNewAssetReferences, removeLegacyAsset } from '../src/services/asset-cleanup.js';
import { withRenderReferenceWrite } from '../src/services/render-reference-write.js';

const DAY = 24 * 60 * 60 * 1000;
const bytes = Buffer.from('content fixture');

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'mira-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { siteAssetsRoot: root };
  const store = {
    async listContentAssetReferences() { return []; },
    async isContentAssetReferenced() { return false; }
  };
  const asset = await writeContentAsset(bytes, { extension: 'png', config });
  const old = new Date(Date.now() - 2 * DAY);
  await utimes(asset.target, old, old);
  return { config, store, asset };
}

test('asset cleanup fails closed without a reference checker', async (t) => {
  const { config, asset } = await fixture(t);
  assert.equal(await deleteContentAsset(asset.publicUrl, { store: {}, config }), false);
  await access(asset.target);
});

test('reference lookup failure cannot turn a committed save into a failed cleanup response', async (t) => {
  const { config, asset, store } = await fixture(t);
  store.isContentAssetReferenced = async () => { throw new Error('test database unavailable'); };
  assert.equal(await deleteContentAsset(asset.publicUrl, { store, config }), false);
  await access(asset.target);
});

test('repeat upload renews the grace period of an existing content hash', async (t) => {
  const { config, asset, store } = await fixture(t);
  const renewed = await writeContentAsset(bytes, { extension: 'png', config });
  assert.equal(renewed.publicUrl, asset.publicUrl);
  assert.ok(Date.now() - (await stat(asset.target)).mtimeMs < DAY);
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 0);
  assert.deepEqual(await readFile(asset.target), bytes);
});

test('stream upload renews the grace period when bytes already exist', async (t) => {
  const { config, asset, store } = await fixture(t);
  const temporary = path.join(config.siteAssetsRoot, 'incoming.tmp');
  await writeFile(temporary, bytes);
  const reused = await commitContentAssetTemporary(temporary, { hash: sha256Hex(bytes), extension: 'png', config });
  assert.equal(reused.publicUrl, asset.publicUrl);
  assert.ok(Date.now() - (await stat(asset.target)).mtimeMs < DAY);
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 0);
  await assert.rejects(access(temporary), { code: 'ENOENT' });
});

test('a normal drop defers physical deletion rather than removing an asset pending another save', async (t) => {
  const { config, asset, store } = await fixture(t);
  assert.equal(await deleteContentAsset(asset.publicUrl, { store, config }), false);
  await access(asset.target);
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 0);
  assert.equal(await cleanupUnreferencedContentAssets({ store, config, now: Date.now() + 2 * DAY }), 1);
  await assert.rejects(access(asset.target), { code: 'ENOENT' });
});

test('collection rechecks references after taking its initial reference snapshot', async (t) => {
  const { config, asset, store } = await fixture(t);
  store.isContentAssetReferenced = async (url) => url === asset.publicUrl;
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 0);
  await access(asset.target);
});

test('collection is conservative when the live reference check fails', async (t) => {
  const { config, asset, store } = await fixture(t);
  store.isContentAssetReferenced = async () => { throw new Error('test database unavailable'); };
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 0);
  await access(asset.target);
});

test('collection still removes old, unreferenced files', async (t) => {
  const { config, asset, store } = await fixture(t);
  assert.equal(await cleanupUnreferencedContentAssets({ store, config }), 1);
  await assert.rejects(access(asset.target), { code: 'ENOENT' });
});

test('explicit deletion reports whether an unlink actually happened', async (t) => {
  const { config, asset } = await fixture(t);
  assert.equal(await deleteContentAsset(asset.publicUrl, { config, force: true }), true);
  assert.equal(await deleteContentAsset(asset.publicUrl, { config, force: true }), false);
});

test('a reupload racing with collection is available when upload completes', async (t) => {
  const { config, asset, store } = await fixture(t);
  let entered, release;
  const checking = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  store.isContentAssetReferenced = async () => {
    entered(true);
    await gate;
    return false;
  };
  const collecting = cleanupUnreferencedContentAssets({ store, config });
  try {
    assert.equal(await Promise.race([checking, collecting.then(() => false)]), true);
    const upload = writeContentAsset(bytes, { extension: 'png', config });
    release();
    await collecting;
    const result = await upload;
    assert.equal(result.publicUrl, asset.publicUrl);
    assert.deepEqual(await readFile(result.target), bytes);
    assert.ok(Date.now() - (await stat(result.target)).mtimeMs < DAY);
  } finally {
    release();
    await collecting;
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('collection waits until a reference-writing transaction has committed', async (t) => {
  const { config, asset, store } = await fixture(t);
  const writing = deferred(), commit = deferred(), snapshot = deferred();
  let referenced = false;
  store.isContentAssetReferenced = async () => referenced;
  store.listContentAssetReferences = async () => {
    snapshot.resolve();
    return [];
  };
  const save = withRenderReferenceWrite(async () => {
    await assertNewAssetReferences(config, null, { scene: { media: { source_url: asset.publicUrl } } });
    writing.resolve();
    await commit.promise;
    referenced = true;
  });
  await writing.promise;
  const collecting = cleanupUnreferencedContentAssets({ store, config });
  try {
    await snapshot.promise;
    await access(asset.target);
  } finally {
    commit.resolve();
    await save;
  }
  assert.equal(await collecting, 0);
  await access(asset.target);
});

test('if collection wins, the later save rejects the missing reference before commit', async (t) => {
  const { config, asset, store } = await fixture(t);
  const checking = deferred(), allowDeletion = deferred();
  store.isContentAssetReferenced = async () => {
    checking.resolve();
    await allowDeletion.promise;
    return false;
  };
  const collecting = cleanupUnreferencedContentAssets({ store, config });
  await checking.promise;
  let committed = false;
  const save = withRenderReferenceWrite(async () => {
    await assertNewAssetReferences(config, null, { settings: { theme: { decor: { source_url: asset.publicUrl } } } });
    committed = true;
  });
  const rejected = assert.rejects(save, { status: 409 });
  allowDeletion.resolve();
  assert.equal(await collecting, 1);
  await rejected;
  assert.equal(committed, false);
  await assert.rejects(access(asset.target), { code: 'ENOENT' });
  assert.equal(await withRenderReferenceWrite(() => true), true);
});

test('legacy cleanup uses the same reference-write barrier', async (t) => {
  const { config } = await fixture(t);
  const url = '/site-assets/scene/scene-11111111-1111-4111-8111-111111111111.png';
  const file = path.join(config.siteAssetsRoot, url.slice('/site-assets/'.length));
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
  const writing = deferred(), commit = deferred();
  let referenced = false;
  const save = withRenderReferenceWrite(async () => {
    await assertNewAssetReferences(config, null, { settings: { theme: { logo_url: url } } });
    writing.resolve();
    await commit.promise;
    referenced = true;
  });
  await writing.promise;
  const cleanup = removeLegacyAsset(file, url, {
    store: { async isSceneAssetReferenced() { return referenced; } },
    referenceMethod: 'isSceneAssetReferenced'
  });
  try {
    await access(file);
  } finally {
    commit.resolve();
    await save;
  }
  assert.equal(await cleanup, false);
  await access(file);
});

test('an unchanged historical missing reference does not block unrelated edits', async (t) => {
  const { config, asset } = await fixture(t);
  await deleteContentAsset(asset.publicUrl, { config, force: true });
  const previous = { settings: { background_image_url: asset.publicUrl } };
  await withRenderReferenceWrite(() => assertNewAssetReferences(config, previous, {
    ...previous, scene: { elements: [] }
  }));
  await assert.rejects(withRenderReferenceWrite(() => assertNewAssetReferences(config, null, previous)), { status: 409 });
  await assert.rejects(withRenderReferenceWrite(() => assertNewAssetReferences(config, { rows: [asset.publicUrl] }, previous)), { status: 409 });
  await withRenderReferenceWrite(() => assertNewAssetReferences(config, null, { scene: { media: { source_url: '/site-assets/brand/logo.png' } } }));
});
