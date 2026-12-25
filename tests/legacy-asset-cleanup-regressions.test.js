import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupUnreferencedSceneAssets, deleteSceneAsset } from '../src/services/scene-assets-service.js';
import { deleteScreenBackground } from '../src/services/screen-background-service.js';

const LEGACY = [
  [deleteSceneAsset, 'scene/scene-11111111-1111-4111-8111-111111111111.png', 'isSceneAssetReferenced'],
  [deleteScreenBackground, 'screens/background-22222222-2222-4222-8222-222222222222.png', 'isScreenBackgroundReferenced']
];

async function fixture(t, relative) {
  const root = await mkdtemp(path.join(tmpdir(), 'mira-legacy-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'fixture');
  await utimes(file, new Date(0), new Date(0));
  return { file, url: `/site-assets/${relative}`, config: { siteAssetsRoot: root } };
}

for (const [remove, relative, referenceMethod] of LEGACY) {
  test(`${relative}: cleanup defers when the reference lookup fails`, async (t) => {
    const { file, url, config } = await fixture(t, relative);
    const store = { [referenceMethod]: async () => { throw new Error('test database unavailable'); } };
    assert.equal(await remove(url, { store, config }), false);
    await access(file);
  });

  test(`${relative}: missing reference checker retains the file`, async (t) => {
    const { file, url, config } = await fixture(t, relative);
    assert.equal(await remove(url, { store: {}, config }), false);
    await access(file);
  });

  test(`${relative}: referenced files survive and unreferenced files can still be removed`, async (t) => {
    const { file, url, config } = await fixture(t, relative);
    assert.equal(await remove(url, { store: { [referenceMethod]: async () => true }, config }), false);
    await access(file);
    const store = { [referenceMethod]: async () => false };
    assert.equal(await remove(url, { store, config }), true);
    await assert.rejects(access(file), { code: 'ENOENT' });
    assert.equal(await remove(url, { store, config }), false);
  });
}

test('legacy scene collector rechecks a reference acquired after the initial snapshot', async (t) => {
  const { file, url, config } = await fixture(t, LEGACY[0][1]);
  const store = {
    async listSceneAssetReferences() { return []; },
    async isSceneAssetReferenced(candidate) { return candidate === url; }
  };
  assert.equal(await cleanupUnreferencedSceneAssets({ store, config, olderThanMs: 0 }), 0);
  await access(file);
});
