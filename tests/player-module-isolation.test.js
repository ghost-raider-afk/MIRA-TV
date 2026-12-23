import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fetchWithTimeout } from '../src/web/admin-ui/public/js/player/fetch-timeout.js';

const storeUrl = new URL('../src/web/admin-ui/public/js/player/player-store.js', import.meta.url);

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

function timers(t) {
  const pending = new Map();
  let next = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const id = ++next;
    pending.set(id, { callback, delay });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => pending.delete(id));
  return {
    pending,
    run(delay) {
      const match = [...pending].find(([, timer]) => timer.delay === delay);
      assert.ok(match, 'expected deadline ' + delay);
      pending.delete(match[0]);
      match[1].callback();
    }
  };
}

test('stalled IndexedDB open rejects, avoids a burst of repeated opens, and closes late success', async (t) => {
  const clock = timers(t);
  const request = {};
  let opens = 0;
  let closed = 0;
  replaceGlobal(t, 'indexedDB', { open() {
    opens++;
    return request;
  } });
  const store = await import(storeUrl.href + '?open-timeout');
  const first = store.openPlayerStore();
  assert.equal(first, store.openPlayerStore());
  const rejected = assert.rejects(first, { name: 'TimeoutError' });
  clock.run(3000);
  await rejected;
  await assert.rejects(store.openPlayerStore(), { name: 'TimeoutError' });
  assert.equal(opens, 1);
  request.result = { close() { closed++; } };
  request.onsuccess();
  assert.equal(closed, 1, 'an expired open must not install a stale connection');
  assert.equal(clock.pending.size, 0);
});

test('blocked IndexedDB open promptly releases the caller', async (t) => {
  const clock = timers(t);
  const request = {};
  replaceGlobal(t, 'indexedDB', { open: () => request });
  const store = await import(storeUrl.href + '?open-blocked');
  const opened = store.openPlayerStore();
  const rejected = assert.rejects(opened, /open blocked/);
  request.onblocked();
  await rejected;
  assert.equal(clock.pending.size, 0);
});

test('a stalled write aborts the underlying IndexedDB transaction', async (t) => {
  const clock = timers(t);
  const request = {};
  let aborted = false;
  const tx = {
    objectStore: () => ({ get: () => ({}), put() { throw new Error('must never reach put'); } }),
    abort() {
      if (aborted) throw new Error('already aborted');
      aborted = true;
      this.onabort?.();
    }
  };
  replaceGlobal(t, 'indexedDB', { open: () => request });
  const store = await import(storeUrl.href + '?transaction-timeout');
  const saving = store.saveLastKnownGood({ revision: 'test' });
  const rejected = assert.rejects(saving, { name: 'TimeoutError' });
  request.result = { transaction: () => tx, close() {} };
  request.onsuccess();
  await Promise.resolve();
  clock.run(5000);
  await rejected;
  assert.equal(aborted, true);
  assert.equal(clock.pending.size, 0);
});

test('deadline also bounds response body parsing and aborts a hung request', async (t) => {
  const clock = timers(t);
  let signal;
  let bodyStarted = false;
  t.mock.method(globalThis, 'fetch', async (_input, options) => {
    signal = options.signal;
    return { json() {
      bodyStarted = true;
      return new Promise(() => {});
    } };
  });
  const result = fetchWithTimeout('/api/device/player-logs', {}, 5000, (response) => response.json());
  const rejected = assert.rejects(result, { name: 'TimeoutError' });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(bodyStarted, true);
  clock.run(5000);
  await rejected;
  assert.equal(signal.aborted, true);
  assert.equal(clock.pending.size, 0);
});

test('offline shell includes each extracted runtime module and diagnostics are not awaited by state sync', async () => {
  const root = new URL('../src/web/admin-ui/public/', import.meta.url);
  const [worker, sync] = await Promise.all([
    readFile(new URL('player-sw.js', root), 'utf8'),
    readFile(new URL('js/player/player-state-sync.js', root), 'utf8')
  ]);
  assert.match(worker, /'\/js\/player\/player-telemetry\.js'/);
  assert.match(worker, /'\/js\/player\/player-asset-cache\.js'/);
  assert.match(sync, /createPlayerTelemetry\(/);
  assert.match(sync, /from '\.\/player-asset-cache\.js'/);
  assert.doesNotMatch(sync, /await flushLogs\(/);
  assert.match(sync, /if \(!started \|\| revoked \|\| busyProbePromise\) return;/);
  assert.match(sync, /function probeWhileSyncBusy\(reason\) \{[\s\S]*?fetchWithTimeout\('\/api\/device\/session'/);
  assert.match(sync, /if \(syncPromise\) \{[\s\S]*?probeWhileSyncBusy\(reason\);[\s\S]*?return syncPromise;/);
});
