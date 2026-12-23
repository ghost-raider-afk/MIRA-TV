import { createPlayerRealtimeClient } from './player-realtime-client.js';
import { fetchWithTimeout } from './fetch-timeout.js';
import { createPlayerTelemetry } from './player-telemetry.js';
import { stageCandidateAssets, commitCandidateAssets, publishActiveAssets } from './player-asset-cache.js';
import {
  clearAssetManifests,
  clearLastKnownGood,
  loadPlayerRecoverySnapshot
} from './player-store.js';

const ALL_COMPONENTS = Object.freeze([
  'screen', 'menu', 'scene', 'content_manifest', 'runtime'
]);
const DEFAULT_FALLBACK_POLL_MS = 60_000;
const CONNECTED_HEALTH_POLL_MS = 10 * 60_000;
const DEFAULT_LOG_BATCH_SIZE = 100;
const DEFAULT_LOG_MAX_ENTRIES = 5000;
const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024;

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
  let syncEpoch = 0;
  let needsFullSnapshot = false;
  let syncQueued = false;
  let websocketConnected = false;
  let httpFallbackReported = false;
  let syncRetryTimer = null;
  let syncRetryDelayMs = 5000;
  let syncFailed = false;
  let revoked = false;
  let cacheStageInProgress = false;
  let cachePersistInProgress = false;
  let pendingPersist = null;
  let preservePrevious = false;
  let lastHttpOkAt = null;
  let busyProbePromise = null;
  let busyProbeFailed = false;
  let lifecycleEpoch = 0;
  let runtime = {
    fallbackPollMs: DEFAULT_FALLBACK_POLL_MS,
    logBatchSize: DEFAULT_LOG_BATCH_SIZE,
    logMaxEntries: DEFAULT_LOG_MAX_ENTRIES,
    logMaxBytes: DEFAULT_LOG_MAX_BYTES
  };

  const telemetry = createPlayerTelemetry({
    getRevision: () => active?.revision || '',
    getRuntime: () => runtime
  });
  const { log, reportDiagnostic, flushLogs } = telemetry;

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

  function noteHttpFallbackSuccess(reason, verifySocket = true) {
    if (websocketConnected && (reason === 'fallback' || reason === 'network-online' || reason === 'resume')) {
      // Existing HTTP check succeeded: verify the WebSocket also delivers an
      // application reply instead of trusting old Chromium's stale OPEN flag.
      if (verifySocket) realtime.verifyTransport();
      return;
    }
    if (reason !== 'fallback' || websocketConnected || httpFallbackReported) return;
    httpFallbackReported = true;
    log('connection.http_fallback_ok', { websocket: 'unavailable', http: 'ok' });
  }

  function revokePlayer() {
    if (revoked) return;
    revoked = true;
    syncQueued = false;
    pendingPersist = null;
    stop();
    active = null;
    void onRevoked?.();
  }

  // A blocked asset transaction must never block the authenticated HTTP
  // safety check. Reuse the session endpoint only when delta is already busy.
  // This is a single-flight request, not an additional polling loop.
  function probeWhileSyncBusy(reason) {
    if (!started || revoked || busyProbePromise) return;
    const epoch = lifecycleEpoch;
    const isCurrent = () => started && !revoked && epoch === lifecycleEpoch;
    // The two transports can fail independently. Do not wait for HTTP
    // before challenging an apparently OPEN WebSocket.
    if (websocketConnected) realtime.verifyTransport();
    busyProbePromise = fetchWithTimeout('/api/device/session', {
      method: 'GET', credentials: 'include', cache: 'no-store'
    }, 5000, async (response) => {
      if ((response.status === 401 || response.status === 403) &&
          response.headers.get('x-mira-device-revoked') === '1') {
        return { revoked: true };
      }
      if (!response.ok) throw new Error('Player session probe failed: HTTP ' + response.status);
      const body = await response.json();
      if (body?.authorized !== true) throw new Error('Player session probe was not authorized');
      return { revoked: false };
    }).then((result) => {
      if (!isCurrent()) return;
      if (result.revoked) {
        revokePlayer();
        return;
      }
      lastHttpOkAt = new Date().toISOString();
      noteHttpFallbackSuccess(reason, false);
      if (busyProbeFailed) {
        busyProbeFailed = false;
        log('connection.http_probe_ok', { reason, phase: 'session-probe' });
      }
      void flushLogs();
      // HTTP reachability is not proof that the new scene was applied.
    }).catch ((error) => {
      if (!isCurrent() || busyProbeFailed) return;
      busyProbeFailed = true;
      const data = diagnosticData(error, { reason, phase: 'session-probe' });
      log('connection.http_probe_failed', data, 'warn');
      // A generic 401 can race session rotation. Never revoke or erase LKG.
    }).finally(() => {
      busyProbePromise = null;
    });
  }

  function clearFallbackTimer() {
    if (fallbackTimer) clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }

  function scheduleFallbackPoll() {
    if (!started || fallbackTimer) return;
    // Chromium on old Android TV can leave WebSocket OPEN after a network outage.
    // Keep a rare HTTP safety check even when realtime looks connected.
    const delay = websocketConnected
      ? Math.max(CONNECTED_HEALTH_POLL_MS, runtime.fallbackPollMs)
      : runtime.fallbackPollMs;
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (!started) return;
      // The safety timer belongs to connectivity, not the content promise.
      void syncNow('fallback').catch (() => undefined);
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

  function lastKnownGoodRecord() {
    return {
      schema_version: active.schema_version,
      revision: active.revision,
      hashes: active.hashes,
      screen_id: active.context.screen?.id || null,
      saved_at: new Date().toISOString(),
      context: active.context
    };
  }

  function cancelledSyncResult() {
    return { ok: false, cancelled: true, unauthorized: revoked, revoked, hasContext: Boolean(active?.context) };
  }

  async function persistPendingSnapshot(isCurrent) {
    const pending = pendingPersist;
    if (!pending || !isCurrent()) return;
    cachePersistInProgress = true;
    try {
      const result = await commitCandidateAssets(pending.record, pending.manifest, isCurrent, {
        preservePrevious: pending.preservePrevious
      });
      if (!isCurrent()) return;
      if (pendingPersist === pending) {
        pendingPersist = null;
        preservePrevious = false;
      }
      onLastKnownGood?.(pending.record.context);
      if (result.cleanupError) {
        const data = diagnosticData(result.cleanupError, { phase: 'worker-commit' });
        log('cache.commit.degraded', data, 'warn');
        reportDiagnostic('cache.commit.degraded', data, 'warn');
      } else {
        log('cache.commit.ready', { revision: String(pending.record.revision || '').slice(0, 80) });
      }
    } catch (error) {
      if (!isCurrent()) return;
      // Keep the visible scene and previous disk snapshot. Retry on the next
      // existing successful delta, even when that delta contains no changes.
      const data = diagnosticData(error, { phase: 'persist-local-first' });
      log('cache.persist.failed', data, 'warn');
      reportDiagnostic('cache.persist.failed', data, 'warn');
      console.warn('MIRA-TV could not persist Local-first Player state', error);
    } finally {
      cachePersistInProgress = false;
    }
  }

  async function applyCandidate(context, metadata, changedNames, source, isCurrent) {
    if (!isCurrent()) return;
    let stagedManifest;
    const stageStartedAt = performance.now();
    cacheStageInProgress = true;
    log('cache.stage.started', { revision: String(metadata.revision || '').slice(0, 80) });
    try {
      stagedManifest = await stageCandidateAssets(context, metadata, (error) => {
        if (!isCurrent()) return;
        const data = diagnosticData(error, { phase: 'stage-metadata' });
        log('cache.persist.failed', data, 'warn');
        reportDiagnostic('cache.persist.failed', data, 'warn');
      }, isCurrent);
      if (!isCurrent()) return;
      log('cache.stage.ready', {
        revision: String(metadata.revision || '').slice(0, 80),
        assets: stagedManifest.assets.length,
        duration_ms: Math.round(performance.now() - stageStartedAt)
      });
    } catch (error) {
      if (!isCurrent()) return;
      error.miraPhase = 'critical-assets';
      log('cache.stage.failed', diagnosticData(error, { phase: 'critical-assets' }), 'warn');
      throw error;
    } finally {
      cacheStageInProgress = false;
    }
    if (!isCurrent()) return;

    try {
      await prepareAssets?.(context, changedNames);
    } catch (error) {
      error.miraPhase = 'prepare-assets';
      throw error;
    }

    if (!isCurrent()) return;

    try {
      await applyContext(context, changedNames, { source, isCurrent });
    } catch (error) {
      error.miraPhase = 'render';
      throw error;
    }
    if (!isCurrent()) return;

    active = {
      schema_version: metadata.schema_version,
      revision: metadata.revision,
      hashes: metadata.hashes,
      context
    };
    needsFullSnapshot = false;
    updateRuntime(context);

    pendingPersist = { record: lastKnownGoodRecord(), manifest: stagedManifest, preservePrevious };
    await persistPendingSnapshot(isCurrent);
    if (!isCurrent()) return;

    log('state.applied', {
      source,
      changed: changedNames.slice(0, 12),
      local_first: Boolean(stagedManifest)
    });
    void warmAssets?.(context, changedNames);
    if (source !== 'last-known-good' && changedNames.length > 0) {
      window.dispatchEvent(new CustomEvent('mira:player-preview-request', { detail: { reason: 'state-applied' } }));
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
    }, 5000, async (response) => {
      if (response.status === 401 || response.status === 403) return {
        unauthorized: true,
        revoked: response.headers.get('x-mira-device-revoked') === '1'
      };
      if (!response.ok) throw new Error(`Player delta failed: HTTP ${response.status}`);
      return { body: await response.json() };
    });
    return response;
  }

  async function performSync(reason, isCurrent) {
    if (!isCurrent()) return cancelledSyncResult();
    try {
      const result = await fetchDelta(needsFullSnapshot || reason === 'reprovision');
      if (!isCurrent()) return cancelledSyncResult();
      if (result.unauthorized) {
        if (result.revoked) {
          revokePlayer();
          return { ok: false, unauthorized: true, revoked: true, hasContext: false };
        }
        // Expired sessions and transient authorization failures never erase the LKG.
        if (!active?.context) onUnauthorized?.();
        else {
          onUnauthorized?.({ preserveContext: true });
          onConnectivity?.('degraded');
        }
        return { ok: false, unauthorized: true, revoked: false, hasContext: Boolean(active?.context) };
      }

      lastHttpOkAt = new Date().toISOString();
      noteHttpFallbackSuccess(reason);
      void flushLogs();
      const body = result.body || {};
      if (body.full_snapshot_required) {
        const context = body.context;
        const metadata = {
          schema_version: Number(context?.schema_version) || 0,
          revision: String(context?.revision || ''),
          hashes: context?.hashes || {}
        };
        await applyCandidate(context, metadata, [...ALL_COMPONENTS], reason === 'boot' ? 'snapshot' : reason, isCurrent);
        if (!isCurrent()) return cancelledSyncResult();
        onConnectivity?.('online', { isCurrent });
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
        await persistPendingSnapshot(isCurrent);
        if (!isCurrent()) return cancelledSyncResult();
        onConnectivity?.('online', { isCurrent });
        return { ok: true, changed: false, hasContext: Boolean(active?.context) };
      }

      const context = mergeDelta(active?.context, body.changed, metadata);
      await applyCandidate(context, metadata, changedNames, reason, isCurrent);
      if (!isCurrent()) return cancelledSyncResult();
      onConnectivity?.('online', { isCurrent });
      return { ok: true, changed: true, hasContext: true };
    } catch (error) {
      if (!isCurrent()) return cancelledSyncResult();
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
    if (revoked || !started) return cancelledSyncResult();
    const epoch = lifecycleEpoch;
    const isCurrent = () => started && !revoked && epoch === lifecycleEpoch;
    if (syncPromise) {
      if (syncEpoch !== epoch) {
        // Do not run two asset transactions concurrently or report the old
        // lifecycle's result as the new lifecycle's successful synchronization.
        if (reason === 'fallback' || reason === 'network-online' || reason === 'resume') probeWhileSyncBusy(reason);
        await syncPromise;
        return isCurrent() ? syncNow(reason) : cancelledSyncResult();
      }
      syncQueued = true;
      if (reason === 'fallback' || reason === 'network-online' || reason === 'resume') probeWhileSyncBusy(reason);
      return syncPromise;
    }
    syncEpoch = epoch;
    syncPromise = performSync(reason, isCurrent).then((result) => {
      if (!isCurrent()) return result;
      if (result.ok) clearSyncRetry();
      else if (!result.revoked && active?.context) scheduleSyncRetry();
      return result;
    }).finally(() => {
      syncPromise = null;
      if (syncQueued && isCurrent()) {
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
      revokePlayer();
    },
    onDisconnected(details = {}) {
      const wasConnected = websocketConnected;
      websocketConnected = false;
      if (wasConnected) log('websocket.disconnected', details, 'warn');
      if (wasConnected) log('connection.snapshot', {
        navigator_online: navigator.onLine === true,
        visibility_state: document.visibilityState || 'unknown',
        sw_controller: Boolean(navigator.serviceWorker?.controller),
        cache_stage_in_progress: cacheStageInProgress,
        cache_persist_in_progress: cachePersistInProgress,
        sync_in_progress: Boolean(syncPromise),
        last_http_ok_at: lastHttpOkAt
      });
      if (!navigator.onLine) onConnectivity?.('offline');
      // Repeated failed handshakes must not postpone an already-scheduled REST fallback.
      if (wasConnected) clearFallbackTimer();
      scheduleFallbackPoll();
    }
  });

  async function restoreStoredRecord(record, source, isCurrent) {
    if (!record || !isCurrent()) return false;
    await applyContext(record.context, [...ALL_COMPONENTS], { source, isCurrent });
    if (!isCurrent()) return false;
    active = record;
    preservePrevious = source === 'previous-known-good';
    // Even an unchanged server revision must repair failed durable ACTIVE.
    if (preservePrevious) needsFullSnapshot = true;
    updateRuntime(record.context);
    publishActiveAssets(record.context, isCurrent);
    onLastKnownGood?.(record.context);
    log('state.restored', { saved: true, source });
    onConnectivity?.('offline');
    return true;
  }

  async function restoreLastKnownGood() {
    const epoch = lifecycleEpoch;
    const isCurrent = () => !revoked && epoch === lifecycleEpoch;
    let snapshot;
    try {
      snapshot = await loadPlayerRecoverySnapshot();
    } catch (error) {
      if (!isCurrent()) return false;
      const data = diagnosticData(error, { source: 'indexeddb' });
      log('cache.restore.failed', data, 'warn');
      // Keep direct evidence even when the persistent log store is unusable.
      reportDiagnostic('cache.restore.failed', data, 'warn');
      return false;
    }
    if (!isCurrent()) return false;
    const current = stateFromRecord(snapshot.current);
    try {
      if (await restoreStoredRecord(current, 'last-known-good', isCurrent)) return true;
    } catch (error) {
      if (!isCurrent()) return false;
      log('cache.restore.failed', diagnosticData(error, { source: 'active' }), 'warn');
      console.warn('MIRA-TV active Last Known Good state could not be restored', error);
    }

    if (!isCurrent()) return false;
    const previous = stateFromRecord(snapshot.previous);
    try {
      if (await restoreStoredRecord(previous, 'previous-known-good', isCurrent)) {
        reportDiagnostic('state.rollback.previous', { revision: previous.revision }, 'warn');
        return true;
      }
    } catch (error) {
      if (!isCurrent()) return false;
      log('cache.restore.failed', diagnosticData(error, { source: 'previous' }), 'warn');
      console.warn('MIRA-TV previous Last Known Good state could not be restored', error);
    }
    if (isCurrent()) active = null;
    return false;
  }

  function start() {
    if (started || revoked) return;
    started = true;
    realtime.start();
    scheduleFallbackPoll();
    telemetry.start();
    if (syncFailed) scheduleSyncRetry();
  }

  function stop() {
    // Invalidate even a boot-time recovery read before start(). The caller
    // resets the renderer; the next authorized start must render a full state.
    lifecycleEpoch += 1;
    needsFullSnapshot = true;
    pendingPersist = null;
    if (!started && !fallbackTimer) return;
    started = false;
    busyProbeFailed = false;
    syncQueued = false;
    websocketConnected = false;
    clearFallbackTimer();
    telemetry.stop();
    clearSyncRetry();
    realtime.stop();
  }

  async function reset() {
    stop();
    active = null;
    pendingPersist = null;
    preservePrevious = false;
    await clearLastKnownGood().catch (() => undefined);
    await clearAssetManifests().catch (() => undefined);
  }

  function note(type, data = {}, level = 'info') {
    log(type, data, level);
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
