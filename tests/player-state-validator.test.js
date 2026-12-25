import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PLAYER_COMPONENTS, PLAYER_STATE_SCHEMA_VERSION, buildPlayerState, deltaPlayerContext,
  playerContextEtag, playerRuntimeHash, unchangedPlayerContext
} from '../src/services/player-context-service.js';

const config = {
  appVersion: '1.18.32', screenMaxWidth: 3840, screenMaxHeight: 2160,
  siteAssetsRoot: '/tmp', playerFallbackPollSeconds: 60, playerLogBatchSize: 100,
  playerLogLocalMaxEntries: 5000, playerLogLocalMaxBytes: 10485760,
  playerMetricsIntervalSeconds: 60, tvPreviewCaptureSeconds: 30, tvPreviewMaxBytes: 262144
};

const store = {
  async getScreen(id) { return { id, name: `TV ${id}`, resolution: '1920×1080', active: true }; },
  async getScreenDraft() { return { rows: [], settings: {}, scene: { version: 1, elements: [] } }; },
  async listProductsByIds() { return []; },
  async listPackagingByIds() { return []; },
  async getScreenRenderRevision() { return 41; }
};

const stateFor = id => buildPlayerState(store, { screen_id: id }, config);
const known = state => ({ schema_version: state.schema_version, hashes: { ...state.hashes } });

test('a complete validator for the same screen and revision retains the fast path', async () => {
  const state = await stateFor(7);
  assert.deepEqual(Object.keys(state.hashes), PLAYER_COMPONENTS);
  assert.equal(state.hashes.runtime, playerRuntimeHash(config, 41, 7));
  assert.deepEqual(unchangedPlayerContext(config, 7, 41, known(state)), {
    schema_version: PLAYER_STATE_SCHEMA_VERSION, revision: '7:41', render_revision: 41,
    hashes: state.hashes, changed: {}, unchanged: true
  });
  assert.equal(unchangedPlayerContext(config, 7, 42, known(state)), null);
  assert.equal(unchangedPlayerContext({ ...config, appVersion: '1.18.33' }, 7, 41, known(state)), null);
});

test('missing or malformed component hashes never enter the unchanged fast path', async () => {
  const state = await stateFor(7);
  for (const name of PLAYER_COMPONENTS) {
    const partial = known(state);
    delete partial.hashes[name];
    assert.equal(unchangedPlayerContext(config, 7, 41, partial), null);
    const recovered = deltaPlayerContext(state, partial);
    assert.equal(recovered.full_snapshot_required, true);
    assert.equal(recovered.context.screen.id, 7);
    assert.deepEqual(recovered.context.hashes, state.hashes);
    partial.hashes[name] = 'invalid';
    assert.equal(unchangedPlayerContext(config, 7, 41, partial), null);
    assert.equal(deltaPlayerContext(state, partial).full_snapshot_required, true);
  }
  assert.equal(unchangedPlayerContext(config, 7, 41, null), null);
});

test('different screens at equal revisions do not share runtime or HTTP validators', async () => {
  const first = await stateFor(7);
  const second = await stateFor(8);
  assert.equal(first.revision, second.revision);
  assert.notEqual(first.hashes.runtime, second.hashes.runtime);
  assert.notEqual(playerContextEtag(7, 41), playerContextEtag(8, 41));
  assert.notEqual(playerContextEtag(7, 41), playerContextEtag(7, 42));
  assert.equal(playerContextEtag(7, 41), playerContextEtag('7', 41));
  assert.equal(unchangedPlayerContext(config, 8, 41, known(first)), null);
  const delta = deltaPlayerContext(second, known(first));
  assert.equal(delta.unchanged, false);
  assert.equal(delta.changed.screen.id, 8);
  assert.deepEqual(Object.keys(delta.changed).sort(), ['runtime', 'screen']);
});

test('schema mismatch remains a full snapshot and unchanged complete state remains a delta', async () => {
  const state = await stateFor(7);
  assert.equal(deltaPlayerContext(state, { ...known(state), schema_version: 0 }).full_snapshot_required, true);
  assert.equal(deltaPlayerContext(state, known(state)).unchanged, true);
});

test('Player rebuilds menu, scene, manifest and runtime when a catalog commit interrupts state assembly', async () => {
  let revision = 41;
  let draftReads = 0;
  let catalogReads = 0;
  const racingStore = {
    ...store,
    async getScreenRenderRevision() { return revision; },
    async getScreenDraft() {
      draftReads++;
      const current = revision;
      return {
        rows: [{ id: 'row-1', kind: 'item', product_id: 7, name: `Menu ${current}` }],
        settings: {},
        scene: { version: 1, elements: [], winter_snow_percent: current }
      };
    },
    async listProductsByIds(ids) {
      assert.deepEqual(ids, [7]);
      catalogReads++;
      revision = 42;
      return [{ id: 7, name: 'Updated product', price_primary: '150' }];
    }
  };
  const state = await buildPlayerState(racingStore, { screen_id: 7 }, config, { renderRevision: 41 });
  assert.equal(draftReads, 2);
  assert.equal(catalogReads, 2);
  assert.equal(state.render_revision, 42);
  assert.equal(state.revision, '7:42');
  assert.equal(state.components.menu.draft.rows[0].name, 'Menu 42');
  assert.equal(state.components.menu.products[0].price_primary, '150');
  assert.equal(state.components.scene.winter_snow_percent, 42);
  assert.equal(state.components.content_manifest.revision, '42');
  assert.equal(state.components.runtime.render_revision, 42);
  assert.equal(state.hashes.runtime, playerRuntimeHash(config, 42, 7));
});
