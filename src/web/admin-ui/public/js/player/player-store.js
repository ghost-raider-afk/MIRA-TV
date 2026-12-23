const DB_NAME = 'mira-tv-player';
const DB_VERSION = 1;
const STATE_STORE = 'state';
const LOG_STORE = 'logs';
const LAST_KNOWN_GOOD_KEY = 'last-known-good';
const PREVIOUS_KNOWN_GOOD_KEY = 'previous-known-good';
const LOG_TOTALS_KEY = 'log-totals';
const ACTIVE_ASSET_MANIFEST_KEY = 'asset-manifest-active';
const PREVIOUS_ASSET_MANIFEST_KEY = 'asset-manifest-previous';
const STAGING_ASSET_MANIFEST_KEY = 'asset-manifest-staging';

// Bound real database operations, not just their callers: a timed-out write
// must abort rather than commit over a newer revision later.
const STORE_OPEN_TIMEOUT_MS = 3000;
const STORE_TRANSACTION_TIMEOUT_MS = 5000;
let databasePromise = null;
let openRequestPending = false;
let reopenAfter = 0;
let openFailure = null;

function requireCurrent(isCurrent) {
  if (!isCurrent()) {
    const error = new Error('Player operation no longer current.');
    error.name = 'AbortError';
    throw error;
  }
}

function storageTimeout(operation) {
  const error = new Error('Player IndexedDB ' + operation + ' timed out.');
  error.name = 'TimeoutError';
  return error;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
  });
}

function runTransaction(db, stores, mode, work) {
  const tx = db.transaction(stores, mode);
  const completion = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
  });
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(storageTimeout('transaction')), STORE_TRANSACTION_TIMEOUT_MS);
  });
  let result;
  try { result = Promise.resolve(work(tx)); }
  catch (error) { result = Promise.reject(error); }
  // Both the requests and transaction completion must finish. On timeout,
  // abort the transaction itself so a stale write cannot commit afterwards.
  return Promise.race([Promise.all([result, completion]), deadline])
    .then(([value]) => value)
    .catch ((error) => {
      try { tx.abort(); } catch {}
      throw error;
    })
    .finally(() => clearTimeout(timer));
}

export function openPlayerStore() {
  if (!('indexedDB' in globalThis)) return Promise.resolve(null);
  if (databasePromise) return databasePromise;
  if (openRequestPending || Date.now() < reopenAfter) return Promise.reject(openFailure);
  const opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    openRequestPending = true;
    let expired = false;
    const fail = (error) => {
      if (expired) return;
      expired = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => fail(storageTimeout('open')), STORE_OPEN_TIMEOUT_MS);
    request.onblocked = () => fail(new Error('Player IndexedDB open blocked.'));
    request.onupgradeneeded = () => {
      if (expired) {
        try { request.transaction.abort(); } catch {}
        return;
      }
      const db = request.result;
      if (!db.objectStoreNames.contains(STATE_STORE)) db.createObjectStore(STATE_STORE, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(LOG_STORE)) {
        const logs = db.createObjectStore(LOG_STORE, { keyPath: 'id', autoIncrement: true });
        logs.createIndex('boot_seq', ['boot_id', 'seq'], { unique: true });
      }
    };
    request.onsuccess = () => {
      openRequestPending = false;
      const db = request.result;
      if (expired) {
        db.close();
        reopenAfter = 0;
        return;
      }
      clearTimeout(timer);
      const invalidate = () => {
        if (databasePromise === opening) databasePromise = null;
      };
      db.onversionchange = () => {
        db.close();
        invalidate();
      };
      db.onclose = invalidate;
      reopenAfter = 0;
      openFailure = null;
      resolve(db);
    };
    request.onerror = () => {
      openRequestPending = false;
      fail(request.error || new Error('MIRA-TV IndexedDB could not be opened.'));
    };
  });
  databasePromise = opening;
  void opening.catch ((error) => {
    if (databasePromise !== opening) return;
    databasePromise = null;
    // Do not repeatedly queue open requests while a browser database is blocked.
    openFailure = error;
    reopenAfter = Date.now() + STORE_TRANSACTION_TIMEOUT_MS;
  });
  return opening;
}

async function stateValue(key) {
  const db = await openPlayerStore();
  if (!db) return null;
  return runTransaction(db, STATE_STORE, 'readonly', async (tx) => {
    const record = await requestResult(tx.objectStore(STATE_STORE).get(key));
    return record?.value ?? null;
  });
}

async function setStateValue(key, value, isCurrent = () => true) {
  requireCurrent(isCurrent);
  const db = await openPlayerStore();
  requireCurrent(isCurrent);
  if (!db) return;
  await runTransaction(db, STATE_STORE, 'readwrite', (tx) => {
    requireCurrent(isCurrent);
    tx.objectStore(STATE_STORE).put({ key, value });
  });
}

export async function loadLastKnownGood() {
  return stateValue(LAST_KNOWN_GOOD_KEY);
}

export async function loadPreviousKnownGood() {
  return stateValue(PREVIOUS_KNOWN_GOOD_KEY);
}

async function promoteRevision(state, activeKey, previousKey, value, isCurrent = () => true,
    shouldRotate = current => current && String(current.revision || '') !== String(value?.revision || '')) {
  const [activeRecord, previousRecord] = await Promise.all([
    requestResult(state.get(activeKey)), requestResult(state.get(previousKey))
  ]);
  requireCurrent(isCurrent);
  const current = activeRecord?.value || null;
  let previous = previousRecord?.value || null;
  const rotated = Boolean(shouldRotate(current));
  if (rotated) {
    previous = current;
    if (current) state.put({ key: previousKey, value: current });
    else state.delete(previousKey);
  }
  state.put({ key: activeKey, value });
  return { previous, rotated };
}

export async function saveLastKnownGood(record) {
  const db = await openPlayerStore();
  if (!db) return;
  await runTransaction(db, STATE_STORE, 'readwrite', (tx) =>
    promoteRevision(tx.objectStore(STATE_STORE), LAST_KNOWN_GOOD_KEY, PREVIOUS_KNOWN_GOOD_KEY, record));
}

// The scene and its asset manifest describe the same revision. Commit them
// together so an interruption cannot advance one without the other.
export async function commitPlayerSnapshot(record, manifest, isCurrent = () => true, { preservePrevious = false } = {}) {
  requireCurrent(isCurrent);
  const db = await openPlayerStore();
  requireCurrent(isCurrent);
  if (!db) throw new Error('Player IndexedDB unavailable.');
  return runTransaction(db, STATE_STORE, 'readwrite', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    // A recovered PREVIOUS is the known-good generation, not the failed ACTIVE.
    // Use the scene's generation decision for both records; manifest revisions
    // have a different format and may coincide across different screens.
    const screenId = value => String(value?.screen_id ?? value?.context?.screen?.id ?? '');
    const { previous: previousRecord, rotated } = await promoteRevision(
      state, LAST_KNOWN_GOOD_KEY, PREVIOUS_KNOWN_GOOD_KEY, record, isCurrent,
      current => !preservePrevious && current && (
        String(current.revision || '') !== String(record?.revision || '') || screenId(current) !== screenId(record)
      )
    );
    const { previous } = await promoteRevision(
      state, ACTIVE_ASSET_MANIFEST_KEY, PREVIOUS_ASSET_MANIFEST_KEY, manifest, isCurrent, () => rotated
    );
    requireCurrent(isCurrent);
    state.delete(STAGING_ASSET_MANIFEST_KEY);
    return { active: manifest, previous, staging: null, previousRecord };
  });
}

// Read both recovery generations and manifests in one consistent snapshot.
export async function loadPlayerRecoverySnapshot() {
  const db = await openPlayerStore();
  if (!db) return { current: null, previous: null, manifests: { active: null, previous: null } };
  return runTransaction(db, STATE_STORE, 'readonly', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    const [current, previous, activeManifest, previousManifest] = await Promise.all([
      requestResult(state.get(LAST_KNOWN_GOOD_KEY)),
      requestResult(state.get(PREVIOUS_KNOWN_GOOD_KEY)),
      requestResult(state.get(ACTIVE_ASSET_MANIFEST_KEY)),
      requestResult(state.get(PREVIOUS_ASSET_MANIFEST_KEY))
    ]);
    return {
      current: current?.value || null, previous: previous?.value || null,
      manifests: { active: activeManifest?.value || null, previous: previousManifest?.value || null }
    };
  });
}

export async function clearLastKnownGood() {
  const db = await openPlayerStore();
  if (!db) return;
  await runTransaction(db, STATE_STORE, 'readwrite', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    state.delete(LAST_KNOWN_GOOD_KEY);
    state.delete(PREVIOUS_KNOWN_GOOD_KEY);
  });
}


export async function loadAssetManifests() {
  const db = await openPlayerStore();
  if (!db) return { active: null, previous: null, staging: null };
  return runTransaction(db, STATE_STORE, 'readonly', async (tx) => {
    const store = tx.objectStore(STATE_STORE);
    const [active, previous, staging] = await Promise.all([
      requestResult(store.get(ACTIVE_ASSET_MANIFEST_KEY)),
      requestResult(store.get(PREVIOUS_ASSET_MANIFEST_KEY)),
      requestResult(store.get(STAGING_ASSET_MANIFEST_KEY))
    ]);
    return {
      active: active?.value || null,
      previous: previous?.value || null,
      staging: staging?.value || null
    };
  });
}

export async function stageAssetManifest(manifest, isCurrent = () => true) {
  await setStateValue(STAGING_ASSET_MANIFEST_KEY, manifest, isCurrent);
}

export async function commitAssetManifest(manifest) {
  const db = await openPlayerStore();
  if (!db) return { active: manifest, previous: null, staging: null };
  return runTransaction(db, STATE_STORE, 'readwrite', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    const { previous } = await promoteRevision(state, ACTIVE_ASSET_MANIFEST_KEY, PREVIOUS_ASSET_MANIFEST_KEY, manifest);
    state.delete(STAGING_ASSET_MANIFEST_KEY);
    return { active: manifest, previous, staging: null };
  });
}

export async function purgePlayerStore() {
  const db = await openPlayerStore();
  if (!db) return;
  await runTransaction(db, [STATE_STORE, LOG_STORE], 'readwrite', async (tx) => {
    tx.objectStore(STATE_STORE).clear();
    tx.objectStore(LOG_STORE).clear();
  });
}

export async function clearAssetManifests() {
  const db = await openPlayerStore();
  if (!db) return;
  await runTransaction(db, STATE_STORE, 'readwrite', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    state.delete(ACTIVE_ASSET_MANIFEST_KEY);
    state.delete(PREVIOUS_ASSET_MANIFEST_KEY);
    state.delete(STAGING_ASSET_MANIFEST_KEY);
  });
}

function byteSize(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function overLimit(totals, limits) {
  return totals.entries > limits.maxEntries || totals.bytes > limits.maxBytes;
}

async function trimLogLevel(logs, level, totals, limits) {
  if (!overLimit(totals, limits)) return;
  const cursorRequest = logs.openCursor();
  await new Promise((resolve, reject) => {
    cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Log trim cursor failed.'));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || !overLimit(totals, limits)) {
        resolve();
        return;
      }
      if (String(cursor.value?.level || 'info') === level) {
        totals.entries = Math.max(0, totals.entries - 1);
        totals.bytes = Math.max(0, totals.bytes - Number(cursor.value?.size || 0));
        cursor.delete();
      }
      cursor.continue();
    };
  });
}

export async function appendPlayerLog(event, limits) {
  const db = await openPlayerStore();
  if (!db) return;
  const record = { ...event, size: byteSize(event) };
  await runTransaction(db, [LOG_STORE, STATE_STORE], 'readwrite', async (tx) => {
    const state = tx.objectStore(STATE_STORE);
    const logs = tx.objectStore(LOG_STORE);
    const current = (await requestResult(state.get(LOG_TOTALS_KEY)))?.value || { entries: 0, bytes: 0 };
    const totals = { entries: Number(current.entries || 0) + 1, bytes: Number(current.bytes || 0) + record.size };
    logs.add(record);
    for (const level of ['info', 'warn', 'error']) {
      if (!overLimit(totals, limits)) break;
      await trimLogLevel(logs, level, totals, limits);
    }
    state.put({ key: LOG_TOTALS_KEY, value: totals });
  });
}

export async function pendingPlayerLogs(limit) {
  const db = await openPlayerStore();
  if (!db) return [];
  return runTransaction(db, LOG_STORE, 'readonly', async (tx) => {
    const records = await requestResult(tx.objectStore(LOG_STORE).getAll(null, Math.max(1, Number(limit) || 1)));
    if (!records.length) return [];
    const bootId = records[0].boot_id;
    return records.filter((record) => record.boot_id === bootId);
  });
}

export async function acknowledgePlayerLogs(bootId, acceptedThrough) {
  const db = await openPlayerStore();
  if (!db) return;
  const maxSeq = Number(acceptedThrough);
  if (!Number.isSafeInteger(maxSeq) || maxSeq < 1) return;
  await runTransaction(db, [LOG_STORE, STATE_STORE], 'readwrite', async (tx) => {
    const logs = tx.objectStore(LOG_STORE);
    const index = logs.index('boot_seq');
    const range = IDBKeyRange.bound([bootId, 0], [bootId, maxSeq]);
    const totalsRecord = await requestResult(tx.objectStore(STATE_STORE).get(LOG_TOTALS_KEY));
    const totals = totalsRecord?.value || { entries: 0, bytes: 0 };
    const cursorRequest = index.openCursor(range);
    await new Promise((resolve, reject) => {
      cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Log acknowledgement cursor failed.'));
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) {
          resolve();
          return;
        }
        totals.entries = Math.max(0, Number(totals.entries || 0) - 1);
        totals.bytes = Math.max(0, Number(totals.bytes || 0) - Number(cursor.value?.size || 0));
        cursor.delete();
        cursor.continue();
      };
    });
    tx.objectStore(STATE_STORE).put({ key: LOG_TOTALS_KEY, value: totals });
  });
}
