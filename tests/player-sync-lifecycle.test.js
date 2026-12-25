import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Exercise the real synchronizer, isolating network, renderer and durable storage.
const source = new URL('../src/web/admin-ui/public/js/player/player-state-sync.js', import.meta.url);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const snapshot = (revision = 'r1') => ({
  schema_version: 7, revision, hashes: { menu: revision }, screen: { id: 1 },
  draft: { rows: [], settings: {} }, scene: { version: 1, elements: [] }
});
const full = (context) => ({ full_snapshot_required: true, context });

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mira-sync-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await copyFile(source, join(directory, 'player-state-sync.js'));
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  const calls = { requests: [], renders: [], commits: [], commitOptions: [], connectivity: [], restored: [], logs: [], warm: [], published: [] };
  const hooks = {
    fetch: async (_input, request, _timeout, consume) => {
      calls.requests.push(JSON.parse(request.body || '{}'));
      const body = await (options.fetch?.() ?? full(snapshot()));
      return consume(body?.status ? body : { ok: true, json: async () => body });
    },
    stage: options.stage || (async () => ({ assets: [] })),
    commit: async (record, _manifest, isCurrent, commitOptions) => {
      calls.commitOptions.push(commitOptions);
      await options.commit?.(record);
      if (!isCurrent || isCurrent()) calls.commits.push(record.revision);
      return {};
    },
    recover: options.recover || (async () => ({ current: null, previous: null })),
    publish: (context) => calls.published.push(context.revision),
    log: (event) => calls.logs.push(event)
  };
  // The modules are test doubles in a temporary directory, never production files.
  const key = '__miraSyncLifecycleFixture';
  const globals = { [key]: hooks, navigator: { onLine: true }, window: { dispatchEvent() {} }, CustomEvent: class {} };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  await Promise.all(Object.entries({
    'fetch-timeout.js': `export const fetchWithTimeout = (...args) => globalThis.${key}.fetch(...args);`,
    'player-realtime-client.js': 'export const createPlayerRealtimeClient = () => ({ start() {}, stop() {}, verifyTransport() {} });',
    'player-telemetry.js': `export const createPlayerTelemetry = () => ({ log:globalThis.${key}.log, reportDiagnostic() {}, flushLogs() {}, start() {}, stop() {} });`,
    'player-asset-cache.js': `export const stageCandidateAssets = (...args) => globalThis.${key}.stage(...args); export const commitCandidateAssets = (...args) => globalThis.${key}.commit(...args); export const publishActiveAssets = (...args) => globalThis.${key}.publish(...args);`,
    'player-store.js': `export const loadPlayerRecoverySnapshot = () => globalThis.${key}.recover(); export async function clearLastKnownGood() {} export async function clearAssetManifests() {}`
  }).map(([name, code]) => writeFile(join(directory, name), code)));
  const { createPlayerStateSync } = await import(pathToFileURL(join(directory, 'player-state-sync.js')).href);
  const sync = createPlayerStateSync({
    async applyContext(context, _names, metadata) {
      await options.render?.(context);
      if (!metadata.isCurrent || metadata.isCurrent()) calls.renders.push(context.revision);
    },
    onLastKnownGood: (context) => calls.restored.push(context.revision),
    onConnectivity: (value) => calls.connectivity.push(value),
    warmAssets: (context) => calls.warm.push(context.revision)
  });
  t.after(() => sync.stop());
  return { sync, calls };
}

test('stopped Player ignores a late delta and does not render or persist it', async (t) => {
  const response = deferred();
  const { sync, calls } = await fixture(t, { fetch: () => response.promise });
  sync.start();
  const pending = sync.syncNow();
  sync.stop();
  response.resolve(full(snapshot()));
  assert.equal((await pending).ok, false);
  assert.deepEqual(calls.renders, []);
  assert.deepEqual(calls.commits, []);
  assert.deepEqual(calls.connectivity, []);
});

test('stop during staging never applies the abandoned scene', async (t) => {
  const entered = deferred();
  const stage = deferred();
  const { sync, calls } = await fixture(t, { stage: () => {
    entered.resolve();
    return stage.promise;
  } });
  sync.start();
  const pending = sync.syncNow();
  await entered.promise;
  sync.stop();
  stage.resolve({ assets: [] });
  assert.equal((await pending).ok, false);
  assert.deepEqual(calls.renders, []);
  assert.deepEqual(calls.commits, []);
});

test('reset during render prevents old state from becoming active again', async (t) => {
  const entered = deferred();
  const render = deferred();
  const { sync, calls } = await fixture(t, { render: () => {
    entered.resolve();
    return render.promise;
  } });
  sync.start();
  const pending = sync.syncNow();
  await entered.promise;
  await sync.reset();
  render.resolve();
  assert.equal((await pending).ok, false);
  assert.equal(sync.hasContext, false);
  assert.deepEqual(calls.renders, []);
  assert.deepEqual(calls.commits, []);
});

test('stop during persistence suppresses outdated success callbacks and preview', async (t) => {
  const entered = deferred();
  const commit = deferred();
  const { sync, calls } = await fixture(t, { commit: () => {
    entered.resolve();
    return commit.promise;
  } });
  sync.start();
  const pending = sync.syncNow();
  await entered.promise;
  sync.stop();
  commit.resolve();
  assert.equal((await pending).ok, false);
  assert.deepEqual(calls.restored, []);
  assert.deepEqual(calls.warm, []);
  assert.deepEqual(calls.connectivity, []);
});

test('stop before start invalidates an outstanding boot recovery read', async (t) => {
  const recovery = deferred();
  const { sync, calls } = await fixture(t, { recover: () => recovery.promise });
  const pending = sync.restoreLastKnownGood();
  sync.stop();
  recovery.resolve({ current: { context: snapshot() }, previous: null });
  assert.equal(await pending, false);
  assert.equal(sync.hasContext, false);
  assert.deepEqual(calls.renders, []);
  assert.deepEqual(calls.published, []);
});

test('restart waits for old staging and requests a fresh snapshot', async (t) => {
  const entered = deferred();
  const stage = deferred();
  let fetches = 0;
  let stages = 0;
  const { sync, calls } = await fixture(t, {
    fetch: () => full(snapshot(`r${++fetches}`)),
    stage: () => {
      if (++stages === 1) {
      entered.resolve();
      return stage.promise;
    }
      return { assets: [] };
    }
  });
  sync.start();
  const old = sync.syncNow();
  await entered.promise;
  sync.stop();
  sync.start();
  const fresh = sync.syncNow();
  assert.equal(fetches, 1);
  stage.resolve({ assets: [] });
  assert.equal((await old).ok, false);
  assert.equal((await fresh).ok, true);
  assert.deepEqual(calls.renders, ['r2']);
  assert.deepEqual(calls.commits, ['r2']);
  assert.equal(calls.requests[1].schema_version, 0);
  assert.equal(sync.revision, 'r2');
});

test('normal boot recovery and authorized synchronization remain available', async (t) => {
  const { sync, calls } = await fixture(t, { recover: async () => ({ current: { context: snapshot('cached') }, previous: null }) });
  assert.equal(await sync.restoreLastKnownGood(), true);
  sync.start();
  assert.equal((await sync.syncNow()).ok, true);
  assert.deepEqual(calls.renders, ['cached', 'r1']);
  assert.deepEqual(calls.commits, ['r1']);
  assert.deepEqual(calls.connectivity, ['offline', 'online']);
  assert.equal(calls.requests[0].schema_version, 7);
});

test('stopped Player cannot be restarted by a visibility-triggered resume', async (t) => {
  const { sync, calls } = await fixture(t);
  sync.start();
  sync.stop();
  assert.equal((await sync.syncNow('resume')).ok, false);
  assert.equal(calls.requests.length, 0);
});

test('rollback to PREVIOUS requests a full snapshot and preserves the recovered generation until durable success', async t => {
  let fetches = 0;
  let commits = 0;
  const { sync, calls } = await fixture(t, {
    recover: async () => ({ current: { context: snapshot('failed') }, previous: { context: snapshot('recovered') } }),
    render: async context => { if (context.revision === 'failed') throw new Error('render failed'); },
    fetch: () => ++fetches === 2 ? { unchanged: true, changed: {} } : full(snapshot('r' + fetches)),
    commit: async () => { if (++commits === 1) throw new Error('temporary storage failure'); }
  });
  assert.equal(await sync.restoreLastKnownGood(), true);
  assert.equal(sync.revision, 'recovered');
  sync.start();
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(calls.requests[0].schema_version, 0);
  assert.equal(calls.commitOptions[0].preservePrevious, true);
  assert.deepEqual(calls.commits, []);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(calls.commitOptions[1].preservePrevious, true);
  assert.deepEqual(calls.commits, ['r1']);
  assert.equal((await sync.syncNow()).ok, true);
  assert.equal(calls.commitOptions[2].preservePrevious, false);
  assert.deepEqual(calls.commits, ['r1', 'r3']);
});
