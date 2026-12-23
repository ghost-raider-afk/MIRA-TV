import { acknowledgePlayerLogs, appendPlayerLog, pendingPlayerLogs } from './player-store.js';
import { fetchWithTimeout } from './fetch-timeout.js';

const MAX_LOG_BATCHES_PER_FLUSH = 4;
const LOG_REQUEST_TIMEOUT_MS = 5000;

function bootId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'boot-' + Date.now() + '-' + Math.random().toString(36).slice(2);
}

function publicLogRecord(record) {
  return {
    seq: record.seq, level: record.level, type: record.type,
    revision: record.revision || '',
    device_timestamp: record.device_timestamp || null,
    data: record.data || {}
  };
}

// A single owner for diagnostic sequencing, persistence, batching and retry.
// No renderer, cache or WebSocket operation waits for diagnostic delivery.
export function createPlayerTelemetry({ getRevision, getRuntime } = {}) {
  const currentBootId = bootId();
  const diagnosticBootId = currentBootId.slice(0, 57) + '-diag';
  let started = false;
  let sequence = 0;
  let diagnosticSequence = 0;
  let dirty = true;
  let writes = 0;
  let writeGeneration = 0;
  let flushPromise = null;
  let flushTimer = null;

  function clearTimer() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
  }

  function scheduleFlush(delay = 1500) {
    if (!started || !navigator.onLine || !dirty || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushLogs();
    }, delay);
  }

  function log(type, data = {}, level = 'info') {
    const runtime = getRuntime();
    const event = {
      boot_id: currentBootId, seq: ++sequence, level, type,
      revision: getRevision() || '',
      device_timestamp: new Date().toISOString(), data
    };
    writes += 1;
    dirty = true;
    writeGeneration += 1;
    void appendPlayerLog(event, {
      maxEntries: runtime.logMaxEntries, maxBytes: runtime.logMaxBytes
    }).then(() => {
      // The record may have been written after an earlier empty read.
      dirty = true;
    }).catch (() => undefined).finally(() => {
      writes -= 1;
      scheduleFlush(250);
    });
  }

  function reportDiagnostic(type, data = {}, level = 'warn') {
    const event = {
      seq: ++diagnosticSequence, level, type, revision: getRevision() || '',
      device_timestamp: new Date().toISOString(), data
    };
    // Direct error evidence remains available if IndexedDB itself is broken.
    void fetchWithTimeout('/api/device/player-logs', {
      method: 'POST', credentials: 'include', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ boot_id: diagnosticBootId, events: [event] })
    }, LOG_REQUEST_TIMEOUT_MS).catch (() => undefined);
  }

  function flushLogs() {
    if (flushPromise || !navigator.onLine || !dirty) return flushPromise;
    clearTimer();
    let continueBatch = false;
    flushPromise = (async () => {
      for (let index = 0; index < MAX_LOG_BATCHES_PER_FLUSH; index += 1) {
        const generation = writeGeneration;
        const pending = await pendingPlayerLogs(getRuntime().logBatchSize);
        if (!pending.length) {
          // A concurrent append must not be hidden by an earlier empty read.
          dirty = writes > 0 || generation !== writeGeneration;
          continueBatch = dirty;
          return;
        }
        const batchBootId = pending[0].boot_id;
        const batch = pending.filter((record) => record.boot_id === batchBootId);
        const acceptedThrough = await fetchWithTimeout('/api/device/player-logs', {
          method: 'POST', credentials: 'include', cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ boot_id: batchBootId, events: batch.map(publicLogRecord) })
        }, LOG_REQUEST_TIMEOUT_MS, async (response) => {
          if (response.status === 401 || response.status === 403) return null;
          if (!response.ok) throw new Error('Player log upload failed: HTTP ' + response.status);
          const body = await response.json();
          return body.accepted_through;
        });
        const acknowledged = Number(acceptedThrough);
        const firstSeq = Math.min(...batch.map((record) => record.seq));
        const lastSeq = Math.max(...batch.map((record) => record.seq));
        if (!Number.isSafeInteger(acknowledged) || acknowledged < firstSeq) return;
        // A server response must never delete events outside this upload.
        await acknowledgePlayerLogs(batchBootId, Math.min(acknowledged, lastSeq));
      }
      continueBatch = true;
    })().catch (() => undefined).finally(() => {
      flushPromise = null;
      // Preserve the queue on failure. Retry on the existing next sync,
      // reconnect or new event; no permanent background polling is added.
      if (continueBatch) scheduleFlush(2000);
    });
    return flushPromise;
  }

  function start() {
    if (started) return;
    started = true;
    scheduleFlush(250);
  }
  function stop() {
    started = false;
    clearTimer();
  }

  return Object.freeze({ log, reportDiagnostic, flushLogs, start, stop });
}
