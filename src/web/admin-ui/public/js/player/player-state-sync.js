import { createPlayerRealtimeClient } from './player-realtime-client.js';
import { fetchWithTimeout } from './fetch-timeout.js';
import {
  acknowledgePlayerLogs,
  appendPlayerLog,
  clearAssetManifests,
  clearLastKnownGood,
  commitAssetManifest,
  loadAssetManifests,
  loadLastKnownGood,
  loadPreviousKnownGood,
  openPlayerStore,
  pendingPlayerLogs,
  saveLastKnownGood,
  stageAssetManifest
} from './player-store.js';

const ALL_COMPONENTS = Object.freeze([
  'screen', 'menu', 'scene', 'content_manifest', 'runtime'
]);
const DEFAULT_FALLBACK_POLL_MS = 60_000;
const CONNECTED_HEALTH_POLL_MS = 10 * 60_000;
const DEFAULT_LOG_BATCH_SIZE = 100;
const DEFAULT_LOG_MAX_ENTRIES = 5000;
const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024;
const MAX_LOG_BATCHES_PER_FLUSH = 4;

function bootId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `boot-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

function stateFromRecord(record) {
  if (!record?.context || typeof record.context !== 'object') return null;
  const schemaVersion = Number(record.schema_version ?? record.context.schema_version);
  const hashes = record.hashes && typeof record.hashes === 'object' ? record.hashes : record.context.hashes;
  return {
    schema_version: Number.isSafeInteger(schemaVersion) ? schemaVersion : 0,
    revision: String(record.revision || record.context.revision || ''),
    hashes: hashes && typeof hashes === 'object' && !Array.isArray(hashes) ? hashes : {},
    context: record.context
  };
}

function mergeDelta(context, changed, metadata) {
  const next = { ...(context || {}) };
  for (const [name, value] of Object.entries(changed || {})) {
    if (name === 'menu') {
      next.draft = value?.draft || { rows: [], settings: {}, revision: 0 };
      next.products = value?.products || [];
      next.packaging = value?.packaging || [];
    } else if (name === 'runtime') {
      Object.assign(next, value || {});
    } else {
      next[name] = value;
    }
  }
  next.schema_version = metadata.schema_version;
  next.revision = metadata.revision;
  next.hashes = metadata.hashes;
  return next;
}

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
  const response = await fetch(url, {
    cache: 'force-cache',
    credentials: 'include'
  });
  if (!response.ok) throw new Error(`Critical Player asset unavailable: HTTP ${response.status}`);
}

const localFirstWorkers = new WeakSet();
const unsupportedLocalFirstWorkers = new WeakSet();

async function activePlayerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  if (typeof navigator.serviceWorker.getRegistration === 'function') {
    try {
      const registration = await navigator.serviceWorker.getRegistration('/player');
      if (registration?.active) return registration.active;
    } catch {}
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
    target.postMessage(message, [channel.port2]);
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
    unsupportedLocalFirstWorkers.add(target);
    return false;
  }
}

async function serviceWorkerRequest(message, timeoutMs = 10 * 60_000) {
  if (typeof MessageChannel !== 'function') return null;
  const target = await activePlayerServiceWorker();
  if (!target || !await supportsLocalFirstProtocol(target)) return null;
  return postWorkerRequest(target, message, timeoutMs);
}

async function stageCandidateAssets(context, metadata) {
  const manifest = activeAssetManifest(context, metadata?.revision);
  await stageAssetManifest(manifest);
  const workerResult = await serviceWorkerRequest({ type:'mira:player-stage-assets', manifest });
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

async function commitCandidateAssets(manifest) {
  const manifests = await commitAssetManifest(manifest);
  await serviceWorkerRequest({
    type:'mira:player-commit-assets',
    active:manifests.active,
    previous:manifests.previous
  }, 30_000).catch(() => undefined);
  return manifests;
}

function publishActiveAssets(context) {
  if (!('serviceWorker' in navigator)) return;
  const manifest = activeAssetManifest(context);
  const message = { type: 'mira:player-active-assets', assets: manifest.assets.map((asset) => asset.url) };
  void activePlayerServiceWorker()
    .then((target) => target?.postMessage(message))
    .catch(() => undefined);
}

function publicLogRecord(record) {
  return {
    seq: record.seq,
    level: record.level,
    type: record.type,
    revision: record.revision || '',
    device_timestamp: record.device_timestamp || null,
    data: record.data || {}
  };
}

export function createPlayerStateSync({
  applyContext,
  prepareAssets,
  warmAssets,
  onLastKnownGood,
  onUnauthorized,
  onRevoked,
  onConnectivity
} = {}) {
  if (typeof applyContext !== 'function') throw new TypeError('applyContext is required');

  let active = null;
  let started = false;
  let fallbackTimer = null;
  let syncPromise = null;
  let syncQueued = false;
  let logFlushPromise = null;
  let logFlushTimer = null;
  let logFlushNeeded = true;
  let sequence = 0;
  let diagnosticSequence = 0;
  let websocketConnected = false;
  let httpFallbackReported = false;
  let syncRetryTimer = null;
  let syncRetryDelayMs = 5000;
  let syncFailed = false;
  let revoked = false;
  let cacheStageInProgress = false;
  let cachePersistInProgress = false;
  let lastHttpOkAt = null;
  const currentBootId = bootId();
  const diagnosticBootId = `${currentBootId.slice(0, 57)}-diag`;
  let runtime = {
    fallbackPollMs: DEFAULT_FALLBACK_POLL_MS,
    logBatchSize: DEFAULT_LOG_BATCH_SIZE,
    logMaxEntries: DEFAULT_LOG_MAX_ENTRIES,
    logMaxBytes: DEFAULT_LOG_MAX_BYTES
  };

  function updateRuntime(context) {
    const previousFallbackPollMs = runtime.fallbackPollMs;
    runtime = {
      fallbackPollMs: positiveInteger(context?.fallback_poll_interval_ms, DEFAULT_FALLBACK_POLL_MS),
      logBatchSize: positiveInteger(context?.log_batch_size, DEFAULT_LOG_BATCH_SIZE),
      logMaxEntries: positiveInteger(context?.log_local_max_entries, DEFAULT_LOG_MAX_ENTRIES),
      logMaxBytes: positiveInteger(context?.log_local_max_bytes, DEFAULT_LOG_MAX_BYTES)
    };
    if (started && previousFallbackPollMs !== runtime.fallbackPollMs) {
      clearFallbackTimer();
      scheduleFallbackPoll();
    }
  }

  function diagnosticData(error, extra = {}) {
    const message = String(error?.message || '').slice(0, 180);
    return {
      ...extra,
      kind: String(error?.name || 'Error').slice(0, 48),
      ...(message ? { message } : {})
    };
  }

  function reportDiagnostic(type, data = {}, level = 'warn') {
    diagnosticSequence += 1;
    const event = {
      seq: diagnosticSequence,
      level,
      type,
      revision: active?.revision || '',
      device_timestamp: new Date().toISOString(),
      data
    };
    void fetch('/api/device/player-logs', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boot_id: diagnosticBootId, events: [event] })
    }).catch(() => undefined);
  }

  function noteHttpFallbackSuccess(reason) {
    if (websocketConnected && (reason === 'fallback' || reason === 'network-online' || reason === 'resume')) {
      // Existing HTTP check succeeded: verify the WebSocket also delivers an
      // application reply instead of trusting old Chromium's stale OPEN flag.
      realtime.verifyTransport();
      return;
    }
    if (reason !== 'fallback' || websocketConnected || httpFallbackReported) return;
    httpFallbackReported = true;
    log('connection.http_fallback_ok', { websocket:'unavailable', http:'ok' });
  }

  function log(type, data = {}, level = 'info') {
    sequence += 1;
    logFlushNeeded = true;
    void appendPlayerLog({
      boot_id: currentBootId,
      seq: sequence,
      level,
      type,
      revision: active?.revision || '',
      device_timestamp: new Date().toISOString(),
      data
    }, {
      maxEntries: runtime.logMaxEntries,
      maxBytes: runtime.logMaxBytes
    }).catch(() => undefined);
  }

  function clearFallbackTimer() {
    if (fallbackTimer) clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }

  function clearLogFlushTimer() {
    if (logFlushTimer) clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }

  function scheduleFallbackPoll() {
    if (!started || fallbackTimer) return;
    // Chromium on old Android TV can leave WebSocket OPEN after a network outage.
    // Keep a rare HTTP safety check even when realtime looks connected.
    const delay = websocketConnected
      ? Math.max(CONNECTED_HEALTH_POLL_MS, runtime.fallbackPollMs)
      : runtime.fallbackPollMs;
    fallbackTimer = setTimeout(async () => {
      fallbackTimer = null;
      if (!started) return;
      await syncNow('fallback').catch(() => undefined);
      scheduleFallbackPoll();
    }, delay);
  }

  function clearSyncRetry() {
    if (syncRetryTimer) clearTimeout(syncRetryTimer);
    syncRetryTimer = null;
    syncRetryDelayMs = 5000;
    syncFailed = false;
  }

  function scheduleSyncRetry() {
    syncFailed = true;
    if (!started || !active?.context || syncRetryTimer || revoked) return;
    const delay = syncRetryDelayMs;
    syncRetryDelayMs = Math.min(300_000, delay * 2);
    syncRetryTimer = setTimeout(() => {
      syncRetryTimer = null;
      void syncNow('retry');
    }, delay);
  }

  function scheduleLogFlush(delay = 1500) {
    clearLogFlushTimer();
    if (!started || !navigator.onLine || !logFlushNeeded) return;
    logFlushTimer = setTimeout(() => {
      logFlushTimer = null;
      void flushLogs();
    }, delay);
  }

  async function flushLogs() {
    if (logFlushPromise || !navigator.onLine || !logFlushNeeded) return logFlushPromise;
    logFlushPromise = (async () => {
      for (let index = 0; index < MAX_LOG_BATCHES_PER_FLUSH; index += 1) {
        const pending = await pendingPlayerLogs(runtime.logBatchSize);
        if (!pending.length) {
          logFlushNeeded = false;
          return;
        }
        const batchBootId = pending[0].boot_id;
        const batch = pending.filter((record) => record.boot_id === batchBootId);
        const response = await fetch('/api/device/player-logs', {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ boot_id: batchBootId, events: batch.map(publicLogRecord) })
        });
        if (response.status === 401 || response.status === 403) return;
        if (!response.ok) throw new Error(`Player log upload failed: HTTP ${response.status}`);
        const body = await response.json();
        await acknowledgePlayerLogs(batchBootId, body.accepted_through);
      }
      scheduleLogFlush(2000);
    })().catch(() => undefined).finally(() => {
      logFlushPromise = null;
    });
    return logFlushPromise;
  }

  async function persistLastKnownGood() {
    if (!active?.context) return;
    await saveLastKnownGood({
      schema_version: active.schema_version,
      revision: active.revision,
      hashes: active.hashes,
      screen_id: active.context.screen?.id || null,
      saved_at: new Date().toISOString(),
      context: active.context
    });
  }

  async function applyCandidate(context, metadata, changedNames, source) {
    let stagedManifest;
    const stageStartedAt = performance.now();
    cacheStageInProgress = true;
    log('cache.stage.started', { revision:String(metadata.revision || '').slice(0, 80) });
    try {
      stagedManifest = await stageCandidateAssets(context, metadata);
      log('cache.stage.ready', {
        revision:String(metadata.revision || '').slice(0, 80),
        assets:stagedManifest.assets.length,
        duration_ms:Math.round(performance.now()-stageStartedAt)
      });
    } catch (error) {
      error.miraPhase = 'critical-assets';
      log('cache.stage.failed', diagnosticData(error, { phase:'critical-assets' }), 'warn');
      throw error;
    } finally {
      cacheStageInProgress = false;
    }
    if (revoked) return;

    try {
      await prepareAssets?.(context, changedNames);
    } catch (error) {
      error.miraPhase = 'prepare-assets';
      throw error;
    }

    try {
      await applyContext(context, changedNames, { source });
    } catch (error) {
      error.miraPhase = 'render';
      throw error;
    }
    if (revoked) return;

    active = {
      schema_version: metadata.schema_version,
      revision: metadata.revision,
      hashes: metadata.hashes,
      context
    };
    updateRuntime(context);

    cachePersistInProgress = true;
    try {
      await persistLastKnownGood();
      await commitCandidateAssets(stagedManifest);
      onLastKnownGood?.(context);
      log('cache.commit.ready', { revision:String(metadata.revision || '').slice(0, 80) });
    } catch (error) {
      // The visible TV scene is already applied; preserve it and expose the
      // storage failure instead of misclassifying it as a network outage.
      log('cache.persist.failed', diagnosticData(error, { phase:'persist-local-first' }), 'warn');
      reportDiagnostic('cache.persist.failed', diagnosticData(error, { phase:'persist-local-first' }), 'warn');
      console.warn('MIRA-TV could not persist Local-first Player state', error);
    } finally {
      cachePersistInProgress = false;
    }

    log('state.applied', {
      source,
      changed: changedNames.slice(0, 12),
      local_first: Boolean(stagedManifest)
    });
    void warmAssets?.(context, changedNames);
    if (source !== 'last-known-good' && changedNames.length > 0) {
      window.dispatchEvent(new CustomEvent('mira:player-preview-request', { detail:{ reason:'state-applied' } }));
    }
  }

  async function fetchDelta(forceFullSnapshot = false) {
    const response = await fetchWithTimeout('/api/device/player-delta', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schema_version: forceFullSnapshot ? 0 : active?.schema_version || 0,
        hashes: forceFullSnapshot ? {} : active?.hashes || {}
      })
    }, 5000);
    if (response.status === 401 || response.status === 403) return {
      unauthorized: true,
      revoked: response.headers.get('x-mira-device-revoked') === '1'
    };
    if (!response.ok) throw new Error(`Player delta failed: HTTP ${response.status}`);
    return { body: await response.json() };
  }

  async function performSync(reason) {
    if (revoked) return { ok:false, unauthorized:true, revoked:true, hasContext:false };
    try {
      const result = await fetchDelta(reason === 'reprovision');
      if (revoked) return { ok:false, unauthorized:true, revoked:true, hasContext:false };
      if (result.unauthorized) {
        if (result.revoked) {
          revoked = true;
          stop();
          active = null;
          void onRevoked?.();
          return { ok:false, unauthorized:true, revoked:true, hasContext:false };
        }
        // Expired sessions and transient authorization failures never erase the LKG.
        if (!active?.context) onUnauthorized?.();
        else {
          onUnauthorized?.({ preserveContext:true });
          onConnectivity?.('degraded');
        }
        return { ok:false, unauthorized:true, revoked:false, hasContext:Boolean(active?.context) };
      }

      const body = result.body || {};
      if (body.full_snapshot_required) {
        const context = body.context;
        const metadata = {
          schema_version: Number(context?.schema_version) || 0,
          revision: String(context?.revision || ''),
          hashes: context?.hashes || {}
        };
        await applyCandidate(context, metadata, [...ALL_COMPONENTS], reason === 'boot' ? 'snapshot' : reason);
        onConnectivity?.('online');
        lastHttpOkAt = new Date().toISOString();
        noteHttpFallbackSuccess(reason);
        void flushLogs();
        return { ok: true, changed: true, hasContext: true };
      }

      const metadata = {
        schema_version: Number(body.schema_version) || active?.schema_version || 0,
        revision: String(body.revision || active?.revision || ''),
        hashes: body.hashes || active?.hashes || {}
      };
      const changedNames = Object.keys(body.changed || {});
      if (body.unchanged || changedNames.length === 0) {
        if (active) active = { ...active, ...metadata };
        onConnectivity?.('online');
        lastHttpOkAt = new Date().toISOString();
        noteHttpFallbackSuccess(reason);
        void flushLogs();
        return { ok: true, changed: false, hasContext: Boolean(active?.context) };
      }

      const context = mergeDelta(active?.context, body.changed, metadata);
      await applyCandidate(context, metadata, changedNames, reason);
      onConnectivity?.('online');
      lastHttpOkAt = new Date().toISOString();
      noteHttpFallbackSuccess(reason);
      void flushLogs();
      return { ok: true, changed: true, hasContext: true };
    } catch (error) {
      if (error?.name !== 'AbortError') console.warn('MIRA-TV Player synchronization failed', error);
      const phase = String(error?.miraPhase || 'player-delta');
      const data = diagnosticData(error, { reason, phase });
      log('sync.failed', data, 'warn');
      reportDiagnostic('sync.failed', data, 'warn');
      if (!navigator.onLine) onConnectivity?.('offline');
      else if (active?.context) onConnectivity?.('degraded');
      return { ok: false, unauthorized: false, hasContext: Boolean(active?.context), error };
    }
  }

  async function syncNow(reason = 'manual') {
    if (revoked) return { ok:false, unauthorized:true, revoked:true, hasContext:false };
    if (syncPromise) {
      syncQueued = true;
      return syncPromise;
    }
    syncPromise = performSync(reason).then((result) => {
      if (result.ok) clearSyncRetry();
      else if (!result.revoked && active?.context) scheduleSyncRetry();
      return result;
    }).finally(() => {
      syncPromise = null;
      if (syncQueued) {
        syncQueued = false;
        void syncNow('coalesced');
      }
    });
    return syncPromise;
  }

  const realtime = createPlayerRealtimeClient({
    onChanged(message) {
      if (message?.revision && message.revision === active?.revision) return;
      void syncNow('websocket-change');
    },
    onNetworkOnline() {
      void syncNow('network-online');
    },
    onConnected() {
      const wasConnected = websocketConnected;
      websocketConnected = true;
      clearFallbackTimer();
      scheduleFallbackPoll();
      if (!wasConnected) log('websocket.connected');
      httpFallbackReported = false;
      // WebSocket OPEN alone does not prove that the current menu revision is synchronized.
      void syncNow('websocket-reconcile');
      void flushLogs();
    },
    onRevoked() {
      if (revoked) return;
      revoked = true;
      stop();
      active = null;
      void onRevoked?.();
    },
    onDisconnected(details = {}) {
      const wasConnected = websocketConnected;
      websocketConnected = false;
      if (wasConnected) log('websocket.disconnected', details, 'warn');
      if (wasConnected) log('connection.snapshot', {
        navigator_online:navigator.onLine === true,
        visibility_state:document.visibilityState || 'unknown',
        sw_controller:Boolean(navigator.serviceWorker?.controller),
        cache_stage_in_progress:cacheStageInProgress,
        cache_persist_in_progress:cachePersistInProgress,
        sync_in_progress:Boolean(syncPromise),
        last_http_ok_at:lastHttpOkAt
      });
      if (!navigator.onLine) onConnectivity?.('offline');
      // Repeated failed handshakes must not postpone an already-scheduled REST fallback.
      if (wasConnected) clearFallbackTimer();
      scheduleFallbackPoll();
    }
  });

  async function restoreStoredRecord(record, source, manifests) {
    if (!record) return false;
    active = record;
    updateRuntime(record.context);
    await applyContext(record.context, [...ALL_COMPONENTS], { source });
    if (manifests?.active) {
      void serviceWorkerRequest({
        type:'mira:player-commit-assets',
        active:manifests.active,
        previous:manifests.previous
      }, 30_000).catch(() => undefined);
    } else {
      publishActiveAssets(record.context);
    }
    onLastKnownGood?.(record.context);
    log('state.restored', { saved:true, source });
    onConnectivity?.('offline');
    return true;
  }

  async function restoreLastKnownGood() {
    await openPlayerStore().catch(() => null);
    const manifests = await loadAssetManifests().catch(() => ({ active:null, previous:null }));
    const current = stateFromRecord(await loadLastKnownGood().catch(() => null));
    try {
      if (await restoreStoredRecord(current, 'last-known-good', manifests)) return true;
    } catch (error) {
      log('cache.restore.failed', diagnosticData(error, { source:'active' }), 'warn');
      console.warn('MIRA-TV active Last Known Good state could not be restored', error);
    }

    const previous = stateFromRecord(await loadPreviousKnownGood().catch(() => null));
    try {
      if (await restoreStoredRecord(previous, 'previous-known-good', manifests)) {
        reportDiagnostic('state.rollback.previous', { revision:previous.revision }, 'warn');
        return true;
      }
    } catch (error) {
      log('cache.restore.failed', diagnosticData(error, { source:'previous' }), 'warn');
      console.warn('MIRA-TV previous Last Known Good state could not be restored', error);
    }
    active = null;
    return false;
  }

  function start() {
    if (started) return;
    started = true;
    realtime.start();
    scheduleFallbackPoll();
    scheduleLogFlush(250);
    if (syncFailed) scheduleSyncRetry();
  }

  function stop() {
    if (!started && !fallbackTimer && !logFlushTimer) return;
    started = false;
    websocketConnected = false;
    clearFallbackTimer();
    clearLogFlushTimer();
    clearSyncRetry();
    realtime.stop();
  }

  async function reset() {
    stop();
    active = null;
    await clearLastKnownGood().catch(() => undefined);
    await clearAssetManifests().catch(() => undefined);
  }

  function note(type, data = {}, level = 'info') {
    log(type, data, level);
    if (started && navigator.onLine) scheduleLogFlush(250);
  }

  return Object.freeze({
    restoreLastKnownGood,
    syncNow,
    start,
    stop,
    reset,
    note,
    flushLogs,
    get hasContext() { return Boolean(active?.context); },
    get revision() { return active?.revision || ''; },
    get connected() { return websocketConnected; },
    get context() { return active?.context || null; }
  });
}
