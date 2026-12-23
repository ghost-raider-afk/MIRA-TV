import { test, expect } from '@playwright/test';
import fs from 'node:fs';

test.use({ serviceWorkers: 'block' });
const appVersion = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

// These scenarios drive the synchronizer explicitly, without a real socket
// racing the controlled HTTP responses.
async function isolateRealtime(page) {
  await page.evaluate(() => {
    class OfflineSocket extends EventTarget {
      static OPEN = 1;
      readyState = 0;
      close() { this.readyState = 3; }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: OfflineSocket });
  });
}

test('LKG and resource manifest promote together; aborted commit preserves both generations', async ({ page }) => {
  await page.goto('/signin');
  const result = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const record = (revision) => ({ revision, context: { revision } });
    const manifest = (revision) => ({ revision, assets: [] });
    await store.commitPlayerSnapshot(record('a'), manifest('a'));
    await store.stageAssetManifest(manifest('b'));
    await store.commitPlayerSnapshot(record('b'), manifest('b'));
    const before = await store.loadPlayerRecoverySnapshot();

    // Inject an error after scene promotion is queued but before its matching
    // asset manifest write. IndexedDB must roll back the entire transaction.
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
      if (value?.key === 'asset-manifest-active' && value?.value?.revision === 'c') {
        throw new DOMException('simulated manifest write failure', 'QuotaExceededError');
      }
      return original.call(this, value, ...args);
    };
    let failed = false;
    try {
      await store.commitPlayerSnapshot(record('c'), manifest('c'));
    } catch { failed = true; }
    finally { IDBObjectStore.prototype.put = original; }

    const after = await store.loadPlayerRecoverySnapshot();
    return { before, after, failed };
  });
  expect(result.failed).toBe(true);
  expect(result.before.current.revision).toBe('b');
  expect(result.before.previous.revision).toBe('a');
  expect(result.before.manifests.active.revision).toBe('b');
  expect(result.before.manifests.previous.revision).toBe('a');
  expect(result.after).toEqual(result.before);
});

test('concurrent log writes remain within configured bounds and preserve warnings', async ({ page }) => {
  await page.goto('/signin');
  const logs = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const limits = { maxEntries: 4, maxBytes: 100000 };
    await Promise.all(Array.from({ length: 16 }, (_, i) => store.appendPlayerLog({
      boot_id: 'test', seq: i + 1, level: i === 0 ? 'warn' : 'info', type: 'test.event', data: {}
    }, limits)));
    return store.pendingPlayerLogs(100);
  });
  expect(logs).toHaveLength(4);
  expect(logs.some((event) => event.level === 'warn')).toBe(true);
});

test('timed-out log response keeps durable events and allows subsequent delivery', async ({ page }) => {
  await page.goto('/signin');
  const result = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    const { createPlayerTelemetry } = await import('/js/player/player-telemetry.js');
    await store.appendPlayerLog({ boot_id: 'test', seq: 1, level: 'warn', type: 'test.event', data: {} },
      { maxEntries: 100, maxBytes: 100000 });
    const runtime = { logBatchSize: 100, logMaxEntries: 100, logMaxBytes: 100000 };
    const telemetry = createPlayerTelemetry({ getRevision: () => 'a', getRuntime: () => runtime });
    let attempts = 0;
    const nativeFetch = window.fetch;
    window.fetch = async (input, options) => {
      if (input !== '/api/device/player-logs') return nativeFetch(input, options);
      attempts++;
      if (attempts === 1) return { status: 200, ok: true, json: () => new Promise(() => {}) };
      return { status: 200, ok: true, json: async() => ({ accepted_through: 1 }) };
    };
    try {
      await telemetry.flushLogs();
      const retained = (await store.pendingPlayerLogs(100)).length;
      await telemetry.flushLogs();
      return { attempts, retained, remaining: (await store.pendingPlayerLogs(100)).length };
    } finally {
      window.fetch = nativeFetch;
      telemetry.stop();
    }
  });
  expect(result).toEqual({ attempts: 2, retained: 1, remaining: 0 });
});

test('a permanently stalled IndexedDB open cannot prevent authorized Player displaying its online scene', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(indexedDB, 'open', { configurable: true, value: () => ({}) });
    window.__miraTransportAttempts = 0;
    class FakeWebSocket extends EventTarget {
      static OPEN = 1;
      constructor() {
        super(); this.readyState = 0; window.__miraTransportAttempts++;
        setTimeout(() => { if (this.readyState === 0) {
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        } }, 10);
      }
      send() {}
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: FakeWebSocket });
  });
  const context = {
    schema_version: 7, revision: 'online-stalled-store', hashes: {},
    screen: { id: 17, name: 'ТВ 17', resolution: '1920x1080', location_id: 3 },
    draft: { rows: [], settings: { background_color: '#123456' }, revision: 1 },
    products: [], packaging: [], scene: { version: 1, elements: [] },
    content_manifest: { version: 1, revision: 'online-stalled-store', assets: [] },
    app_version: appVersion, fallback_poll_interval_ms: 60_000
  };
  await page.route('**/api/device/session', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ device_key: 'mira-device-key-stalled-storage', screen_id: 17 })
  }));
  await page.route('**/api/device/player-delta', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ full_snapshot_required: true, context })
  }));
  await page.route('**/api/device/player-logs', route => route.fulfill({
    status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 100000 })
  }));
  await page.goto('/player');
  await expect.poll(() => page.evaluate(() => window.__miraTransportAttempts), { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  await expect(page.locator('[data-tv-player]')).not.toHaveClass(/is-hidden/, { timeout: 10000 });
  await expect(page.locator('[data-player-stage]')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
});


test('durable storage recovery retries the same scene on unchanged delta without a second render', async ({ page }) => {
  await page.goto('/signin');
  await isolateRealtime(page);
  const context = {
    schema_version: 7, revision: 'persist-retry', hashes: {},
    screen: { id: 17, name: 'TV', resolution: '1920x1080' },
    draft: { rows: [], settings: {} }, products: [], packaging: [],
    scene: { version: 1, elements: [] },
    content_manifest: { version: 1, revision: 'persist-retry', assets: [] }
  };
  let requests = 0;
  await page.route('**/api/device/player-delta', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(++requests === 1 ? { full_snapshot_required: true, context } :
      { schema_version: 7, revision: 'persist-retry', hashes: {}, changed: {}, unchanged: true })
  }));
  await page.route('**/api/device/player-logs', route => route.fulfill({
    status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 100000 })
  }));
  const outcome = await page.evaluate(async () => {
    const { createPlayerStateSync } = await import('/js/player/player-state-sync.js');
    const store = await import('/js/player/player-store.js');
    let renders = 0;
    const sync = createPlayerStateSync({ applyContext: async() => { renders++; } });
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
      if (value?.key === 'asset-manifest-active') throw new DOMException('storage full', 'QuotaExceededError');
      return original.call(this, value, ...args);
    };
    sync.start();
    let first;
    try { first = await sync.syncNow('boot'); }
    finally { IDBObjectStore.prototype.put = original; }
    const before = await store.loadLastKnownGood();
    const second = await sync.syncNow('fallback');
    const after = await store.loadPlayerRecoverySnapshot();
    sync.stop();
    return { firstOk: first.ok, secondOk: second.ok, renders, before: before?.revision || null,
      revision: after.current?.revision, manifest: after.manifests.active?.revision };
  });
  expect(outcome).toEqual({ firstOk: true, secondOk: true, renders: 1, before: null,
    revision: 'persist-retry', manifest: 'persist-retry' });
});


for (const outcome of ['authorized', 'unauthorized', 'revoked']) {
  test('HTTP safety probe during stalled asset staging: ' + outcome, async ({ page }) => {
    await page.goto('/signin');
    const context = {
      schema_version: 7, revision: 'busy-stage', hashes: {},
      screen: { id: 17, name: 'TV', resolution: '1920x1080' },
      draft: { rows: [], settings: {} }, products: [], packaging: [],
      scene: { version: 1, elements: [] },
      content_manifest: { version: 1, revision: 'busy-stage', assets: [] }
    };
    let deltas = 0, probes = 0;
    const events = [];
    let releaseProbe;
    const probeGate = new Promise(resolve => { releaseProbe = resolve; });
    await page.route('**/api/device/player-delta', route => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(++deltas === 1 ? { full_snapshot_required: true, context } :
        { schema_version: 7, revision: 'busy-stage', hashes: {}, changed: {}, unchanged: true })
    }));
    await page.route('**/api/device/session', async route => {
      probes++;
      await probeGate;
      await route.fulfill({
        status: outcome === 'authorized' ? 200 : 401,
        contentType: 'application/json',
        headers: outcome === 'revoked' ? { 'x-mira-device-revoked': '1' } : {},
        body: JSON.stringify({ authorized: outcome === 'authorized' })
      });
    });
    await page.route('**/api/device/player-logs', route => {
      events.push(...(route.request().postDataJSON().events || []));
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 100000 }) });
    });
    await page.evaluate(async () => {
      const { createPlayerStateSync } = await import('/js/player/player-state-sync.js');
      const controller = {
        postMessage(message, ports) {
          if (message.type === 'mira:player-cache-capabilities') {
            ports[0].postMessage({ local_first: true, protocol: 1 });
          } else if (message.type === 'mira:player-stage-assets') {
            window.__releaseStage = () => ports[0].postMessage({ ok: true });
          } else {
            ports[0].postMessage({ ok: true });
          }
        }
      };
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller } });
      class OfflineSocket extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        close() { this.readyState = 3; }
      }
      Object.defineProperty(window, 'WebSocket', { configurable: true, value: OfflineSocket });
      const stats = window.__probeStats = { renders: 0, revocations: 0, unauthorized: 0, online: 0, done: false };
      const sync = window.__probeSync = createPlayerStateSync({
        applyContext: async() => { stats.renders++; },
        onRevoked: () => { stats.revocations++; },
        onUnauthorized: () => { stats.unauthorized++; },
        onConnectivity: state => { if (state === 'online')stats.online++; }
      });
      sync.start();
      void sync.syncNow('boot').then(result => {
        stats.done = true;
        stats.result = result;
      });
    });
    await expect.poll(() => page.evaluate(() => typeof window.__releaseStage === 'function')).toBe(true);
    await page.evaluate(() => {
      void window.__probeSync.syncNow('fallback');
      void window.__probeSync.syncNow('resume');
    });
    await expect.poll(() => probes).toBe(1);
    expect(deltas).toBe(1);
    expect(await page.evaluate(() => window.__probeStats.done)).toBe(false);
    await page.evaluate(() => { void window.__probeSync.syncNow('network-online'); });
    releaseProbe();
    if (outcome === 'revoked') {
      await expect.poll(() => page.evaluate(() => window.__probeStats.revocations)).toBe(1);
    } else {
      const type = outcome === 'authorized' ? 'connection.http_fallback_ok' : 'connection.http_probe_failed';
      await expect.poll(() => events.some(event => event.type === type)).toBe(true);
    }
    expect(probes).toBe(1);
    expect(await page.evaluate(() => window.__probeStats.renders)).toBe(0);
    await page.evaluate(() => window.__releaseStage());
    await expect.poll(() => page.evaluate(() => window.__probeStats.done)).toBe(true);
    if (outcome !== 'revoked') await expect.poll(() => deltas).toBe(2);
    const stats = await page.evaluate(() => {
      window.__probeSync.stop();
      return window.__probeStats;
    });
    expect(stats.unauthorized).toBe(0);
    expect(stats.revocations).toBe(outcome === 'revoked' ? 1 : 0);
    expect(stats.renders).toBe(outcome === 'revoked' ? 0 : 1);
    expect(stats.result.ok).toBe(outcome !== 'revoked');
    if (outcome === 'revoked') {
      expect(deltas).toBe(1);
      expect(stats.online).toBe(0);
    }
  });
}


test('restore only warms assets and a legacy previous scene remains protected at commit', async({ page }) => {
  await page.goto('/signin');
  const result = await page.evaluate(async() => {
    const store = await import('/js/player/player-store.js');
    const { createPlayerStateSync } = await import('/js/player/player-state-sync.js');
    const { stageCandidateAssets, commitCandidateAssets } = await import('/js/player/player-asset-cache.js');
    const messages = [];
    const controller = { postMessage(message, ports) {
      messages.push(message);
      const response = message.type === 'mira:player-cache-capabilities'
        ? { local_first: true, protocol: 1 }
        : message.type === 'mira:player-stage-assets'
          ? { ok: true, stage_id: String(messages.length) }
          : { ok: true };
      ports?.[0]?.postMessage(response);
    } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller } });
    const url = '/site-assets/scene/legacy.png';
    const oldContext = { revision: 'legacy', schema_version: 7, hashes: {}, screen: { id: 17 },
      draft: { settings: { background_image_url: url } }, scene: { elements: [] } };
    await store.saveLastKnownGood({ revision: 'legacy', schema_version: 7, context: oldContext });
    const sync = createPlayerStateSync({ applyContext: async() => {} });
    const restored = await sync.restoreLastKnownGood();
    const next = { revision: 'new', schema_version: 7, context: { revision: 'new' } };
    const staged = await stageCandidateAssets(next.context, { revision: next.revision }, () => {});
    await commitCandidateAssets(next, staged);
    const commands = messages.filter(message => message.type !== 'mira:player-cache-capabilities');
    return { restored, commands: commands.map(m => m.type),
      previous: commands.find(m => m.type === 'mira:player-commit-assets')?.previous?.assets };
  });
  expect(result.restored).toBe(true);
  expect(result.commands.filter(type => type === 'mira:player-commit-assets')).toHaveLength(1);
  expect(result.commands).toContain('mira:player-stage-assets');
  expect(result.commands).not.toContain('mira:player-active-assets');
  expect(result.previous).toEqual([{ url: expect.stringMatching(/\/site-assets\/scene\/legacy\.png$/), required: true }]);
});


test('repeated unchanged deltas do not stage assets, write a scene or render again', async({ page }) => {
  await page.goto('/signin');
  await isolateRealtime(page);
  let deltas = 0;
  const snapshot = { schema_version: 7, revision: 'stable-scene', hashes: {},
    screen: { id: 17, name: 'TV', resolution: '1920x1080' },
    draft: { rows: [], settings: {} }, products: [], packaging: [],
    scene: { version: 1, elements: [] },
    content_manifest: { version: 1, revision: 'stable-scene', assets: [] } };
  await page.route('**/api/device/player-delta', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(++deltas === 1 ? { full_snapshot_required: true, context: snapshot } :
      { schema_version: 7, revision: 'stable-scene', hashes: {}, changed: {}, unchanged: true })
  }));
  await page.route('**/api/device/player-logs', route => route.fulfill({
    status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 100000 })
  }));
  const outcome = await page.evaluate(async() => {
    const { createPlayerStateSync } = await import('/js/player/player-state-sync.js');
    const commands = [];
    const controller = { postMessage(message, ports) {
      commands.push(message.type);
      const response = message.type === 'mira:player-cache-capabilities'
        ? { local_first: true, protocol: 1 }
        : message.type === 'mira:player-stage-assets'
          ? { ok: true, stage_id: 'current-stage' }
          : { ok: true };
      ports?.[0]?.postMessage(response);
    } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller } });
    let renders = 0, sceneWrites = 0;
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
      if (value?.key === 'last-known-good')sceneWrites++;
      return original.call(this, value, ...args);
    };
    const sync = createPlayerStateSync({ applyContext: async() => { renders++; } });
    sync.start();
    try {
      const first = await sync.syncNow('boot');
      const results = [];
      for (let i = 0; i < 30; i++)results.push(await sync.syncNow('fallback'));
      return { first: first.ok, unchanged: results.every(result => result.ok && !result.changed),
        renders, sceneWrites, stages: commands.filter(type => type === 'mira:player-stage-assets').length,
        commits: commands.filter(type => type === 'mira:player-commit-assets').length };
    } finally {
      IDBObjectStore.prototype.put = original;
      sync.stop();
    }
  });
  expect(outcome).toEqual({ first: true, unchanged: true, renders: 1, sceneWrites: 1, stages: 1, commits: 1 });
  expect(deltas).toBe(31);
});
