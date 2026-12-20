import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newDb } from 'pg-mem';
import { migrateMenuThemeTemplates } from '../src/db/migrations/menu-theme-templates.js';
import { createScreensRepository } from '../src/db/screens.js';
import { cleanupUnreferencedSceneAssets, deleteSceneAsset } from '../src/services/scene-assets-service.js';
import { deleteScreenBackground } from '../src/services/screen-background-service.js';

const LOGO = '/site-assets/scene/scene-11111111-1111-4111-8111-111111111111.webp';
const DECOR = '/site-assets/scene/scene-22222222-2222-4222-8222-222222222222.png';
const BACKGROUND = '/site-assets/screens/background-33333333-3333-4333-8333-333333333333.jpg';
const UNUSED = '/site-assets/scene/scene-44444444-4444-4444-8444-444444444444.png';
const EMPTY_SCENE = JSON.stringify({ version: 1, elements: [] });

test('legacy assets remain protected when moved from scene elements into theme settings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mira-legacy-theme-assets-'));
  const memory = newDb();
  const { Pool } = memory.adapters.createPg();
  const pool = new Pool();
  try {
    await pool.query(`
      CREATE TABLE screen_drafts (
        screen_id BIGINT PRIMARY KEY,
        settings_json TEXT NOT NULL DEFAULT '{}',
        scene_json TEXT NOT NULL DEFAULT '{"version":1,"elements":[]}'
      )
    `);
    await migrateMenuThemeTemplates(pool);
    const store = createScreensRepository(pool);
    const config = { siteAssetsRoot: root };
    const fileFor = url => path.join(root, url.slice('/site-assets/'.length));
    for (const url of [LOGO, DECOR, BACKGROUND, UNUSED]) {
      await mkdir(path.dirname(fileFor(url)), { recursive: true });
      await writeFile(fileFor(url), 'asset fixture');
    }

    await pool.query('INSERT INTO screen_drafts(screen_id, settings_json, scene_json) VALUES (1,$1,$2)', [
      JSON.stringify({ theme: { brand: { logo_url: LOGO }, decor: { source_url: BACKGROUND } } }),
      EMPTY_SCENE
    ]);
    await pool.query('INSERT INTO menu_theme_templates(name, settings_json, scene_json) VALUES ($1,$2,$3)', [
      'Saved theme',
      JSON.stringify({ theme: { decor: { source_url: DECOR } } }),
      EMPTY_SCENE
    ]);

    assert.equal(await store.isSceneAssetReferenced(LOGO), true);
    assert.equal(await store.isSceneAssetReferenced(DECOR), true);
    assert.equal(await store.isScreenBackgroundReferenced(BACKGROUND), true);
    assert.deepEqual(new Set(await store.listSceneAssetReferences()), new Set([LOGO, DECOR]));
    assert.equal(await deleteSceneAsset(LOGO, { store, config }), false);
    assert.equal(await deleteSceneAsset(DECOR, { store, config }), false);
    assert.equal(await deleteScreenBackground(BACKGROUND, { store, config }), false);
    assert.equal(await cleanupUnreferencedSceneAssets({
      store, config, olderThanMs: 0, now: Date.now() + 1000
    }), 1);
    for (const url of [LOGO, DECOR, BACKGROUND]) await access(fileFor(url));
    await assert.rejects(access(fileFor(UNUSED)), { code: 'ENOENT' });

    // A reference in another saved scene must also protect a legacy background.
    await pool.query('UPDATE screen_drafts SET settings_json=$1, scene_json=$2 WHERE screen_id=1', [
      '{}',
      JSON.stringify({ version: 1, elements: [{ type: 'image', media: { source_url: BACKGROUND } }] })
    ]);
    assert.equal(await deleteScreenBackground(BACKGROUND, { store, config }), false);

    // Cleanup remains functional when the last reference is removed.
    await pool.query('UPDATE screen_drafts SET scene_json=$1 WHERE screen_id=1', [EMPTY_SCENE]);
    await pool.query('DELETE FROM menu_theme_templates');
    assert.equal(await cleanupUnreferencedSceneAssets({
      store, config, olderThanMs: 0, now: Date.now() + 1000
    }), 2);
    assert.equal(await deleteScreenBackground(BACKGROUND, { store, config }), true);
    for (const url of [LOGO, DECOR, BACKGROUND]) {
      await assert.rejects(access(fileFor(url)), { code: 'ENOENT' });
    }
  } finally {
    await pool.end();
    await rm(root, { recursive: true, force: true });
  }
});
