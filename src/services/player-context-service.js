import { productsAtLocation } from './location-price-service.js';
import crypto from 'node:crypto';
import { menuSettingsInput } from '../contracts/menu-settings.js';
import { buildPlayerContentManifest } from './player-content-manifest-service.js';
import { readStablePlayerSnapshot } from './player-state-snapshot.js';

export const PLAYER_STATE_SCHEMA_VERSION = 7;
export const PLAYER_COMPONENTS = Object.freeze(['screen', 'menu', 'scene', 'content_manifest', 'runtime']);

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}

function catalogIds(draft) {
  const productIds = new Set();
  const packagingIds = new Set();
  for (const row of draft?.rows || []) {
    const productId = Number(row?.product_id ?? row?.productId);
    const packagingId = Number(row?.packaging_id ?? row?.packagingId);
    if (Number.isSafeInteger(productId) && productId > 0) productIds.add(productId);
    if (Number.isSafeInteger(packagingId) && packagingId > 0) packagingIds.add(packagingId);
  }
  return { productIds: [...productIds], packagingIds: [...packagingIds] };
}

function screenComponent(screen) {
  return {
    id: screen.id,
    name: screen.name,
    resolution: screen.resolution,
    status: screen.status,
    location_id: screen.location_id,
    location_name: screen.location_name,
    location_number: screen.location_number,
    location_screen_count: Number(screen.location_screen_count) || 1
  };
}

export function playerRuntimeComponent(config, renderRevision = 1) {
  return {
    app_version: config.appVersion,
    fallback_poll_interval_ms: config.playerFallbackPollSeconds * 1000,
    log_batch_size: config.playerLogBatchSize,
    log_local_max_entries: config.playerLogLocalMaxEntries,
    log_local_max_bytes: config.playerLogLocalMaxBytes,
    metrics_interval_ms: config.playerMetricsIntervalSeconds * 1000,
    preview_capture_interval_ms: config.tvPreviewCaptureSeconds * 1000,
    preview_max_bytes: config.tvPreviewMaxBytes,
    render_revision: Number(renderRevision) || 1
  };
}

// Runtime hashes are opaque validators for the complete state of one screen.
// Two screens may have the same revision and runtime settings.
function runtimeDigest(runtime, screenId) {
  return digest({ screen_id: Number(screenId), runtime });
}

export function playerRuntimeHash(config, renderRevision, screenId) {
  return runtimeDigest(playerRuntimeComponent(config, renderRevision), screenId);
}

export function playerContextEtag(screenId, renderRevision) {
  return `"${PLAYER_STATE_SCHEMA_VERSION}:${Number(screenId)}:${renderRevision}"`;
}

function hasCompletePlayerHashes(known) {
  return PLAYER_COMPONENTS.every((name) =>
    Object.hasOwn(known?.hashes || {}, name) && typeof known.hashes[name] === 'string'
      && /^[A-Za-z0-9_-]{20,128}$/.test(known.hashes[name]));
}

export function unchangedPlayerContext(config, screenId, renderRevision, known) {
  if (known?.schema_version !== PLAYER_STATE_SCHEMA_VERSION || !hasCompletePlayerHashes(known)
      || known.hashes.runtime !== playerRuntimeHash(config, renderRevision, screenId)) return null;
  return {
    schema_version: PLAYER_STATE_SCHEMA_VERSION,
    revision: `${PLAYER_STATE_SCHEMA_VERSION}:${renderRevision}`,
    render_revision: renderRevision,
    hashes: known.hashes,
    changed: {},
    unchanged: true
  };
}

export async function buildPlayerState(store, session, config, { renderRevision = null } = {}) {
  return readStablePlayerSnapshot(store, session.screen_id,
    revision => buildPlayerStateAtRevision(store, session, config, revision), renderRevision);
}

async function buildPlayerStateAtRevision(store, session, config, currentRenderRevision) {
  const [screen, draft] = await Promise.all([
    store.getScreen(session.screen_id),
    store.getScreenDraft(session.screen_id)
  ]);
  if (!screen || screen.active === false) return null;

  const { productIds, packagingIds } = catalogIds(draft);
  const [globalProducts, packaging] = await Promise.all([
    store.listProductsByIds(productIds),
    store.listPackagingByIds(packagingIds)
  ]);

  const products = await productsAtLocation(store, globalProducts, screen.location_id);
  const canonicalMenuSettings = menuSettingsInput(draft.settings || {}, {
    allowBackgroundImage: true,
    maxWidth: config.screenMaxWidth,
    maxHeight: config.screenMaxHeight
  });
  const canonicalScene = draft.scene || { version: 1, elements: [] };
  const canonicalDraft = { rows: draft.rows || [], settings: canonicalMenuSettings };
  const contentManifest = await buildPlayerContentManifest({
    draft: canonicalDraft,
    scene: canonicalScene,
    renderRevision: currentRenderRevision,
    config
  });

  const components = {
    screen: screenComponent(screen),
    menu: { draft: canonicalDraft, products, packaging },
    scene: canonicalScene,
    content_manifest: contentManifest,
    runtime: playerRuntimeComponent(config, currentRenderRevision)
  };
  const hashes = Object.fromEntries(Object.entries(components).map(([name, value]) => [
    name, name === 'runtime' ? runtimeDigest(value, session.screen_id) : digest(value)
  ]));
  const revision = `${PLAYER_STATE_SCHEMA_VERSION}:${currentRenderRevision}`;
  return { schema_version: PLAYER_STATE_SCHEMA_VERSION, revision, render_revision: currentRenderRevision, draft_revision: draft.revision, hashes, components };
}

export function fullPlayerContext(state) {
  const { components } = state;
  return {
    schema_version: state.schema_version,
    revision: state.revision,
    render_revision: state.render_revision,
    hashes: state.hashes,
    screen: components.screen,
    draft: components.menu.draft,
    products: components.menu.products,
    packaging: components.menu.packaging,
    scene: components.scene,
    content_manifest: components.content_manifest,
    ...components.runtime
  };
}

export function deltaPlayerContext(state, known = {}) {
  const knownSchema = Number(known?.schema_version);
  const knownHashes = known?.hashes && typeof known.hashes === 'object' && !Array.isArray(known.hashes) ? known.hashes : {};
  if (knownSchema !== PLAYER_STATE_SCHEMA_VERSION || !hasCompletePlayerHashes(known)) {
    return { full_snapshot_required: true, context: fullPlayerContext(state) };
  }
  const changed = {};
  for (const [name, hash] of Object.entries(state.hashes)) {
    if (knownHashes[name] !== hash) changed[name] = state.components[name];
  }
  return {
    schema_version: state.schema_version,
    revision: state.revision,
    render_revision: state.render_revision,
    hashes: state.hashes,
    changed,
    unchanged: Object.keys(changed).length === 0
  };
}
