import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = new URL('../src/web/admin-ui/public/js/player/', import.meta.url);
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'mira-asset-lifecycle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ['player-asset-cache.js', 'fetch-timeout.js']) await copyFile(new URL(name, source), join(dir, name));
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  const requests = [];
  const messages = [];
  const payloads = [];
  const hooks = {
    stage: options.stage || (async () => undefined),
    commit: options.commit || (async (record, manifest) => ({ active: manifest, previous: null, previousRecord: null, staging: null }))
  };
  const globals = {
    __miraAssetLifecycleFixture: hooks,
    navigator: options.worker ? { serviceWorker: { controller: {
      postMessage(message, ports) {
        messages.push(message.type);
        payloads.push(message);
        if (message.type === 'mira:player-cache-capabilities' && options.capabilities) {
          options.capabilities(ports[0]);
          return;
        }
        ports[0].postMessage(options.workerResponse?.(message) || { ok: true, local_first: true, protocol: 1 });
        ports[0].close();
      }
    } } } : {},
    location: { origin: 'https://mira.example' },
    fetch: async (url) => {
      requests.push(url);
      if (options.fetch) return options.fetch(url);
      return new Response(new Uint8Array([1, 2, 3]));
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  await writeFile(join(dir, 'player-store.js'), `export const stageAssetManifest = (...args) => globalThis.__miraAssetLifecycleFixture.stage(...args); export const commitPlayerSnapshot = (...args) => globalThis.__miraAssetLifecycleFixture.commit(...args);`);
  return { cache: await import(pathToFileURL(join(dir, 'player-asset-cache.js')).href), requests, messages, payloads };
}
const manifest = { version: 1, revision: 'r2', assets: [{ url: '/site-assets/a.png', size_bytes: 3 }, { url: '/site-assets/b.png', size_bytes: 3 }] };
const context = { revision: 'r2', content_manifest: manifest };

test('cancelled staging does not fetch assets after delayed STAGING metadata', async (t) => {
  const stage = deferred();
  const f = await fixture(t, { stage: () => stage.promise });
  let current = true;
  const pending = f.cache.stageCandidateAssets(context, {}, () => {}, () => current);
  const result = pending.then(() => 'staged', error => error.name);
  current = false;
  stage.resolve();
  assert.equal(await result, 'AbortError');
  assert.deepEqual(f.requests, []);
});

test('stopping fallback staging prevents additional downloads', async (t) => {
  let current = true;
  const f = await fixture(t, { fetch: async () => {
    current = false;
    return new Response(new Uint8Array([1, 2, 3]));
  } });
  await assert.rejects(f.cache.stageCandidateAssets(context, {}, () => {}, () => current), { name: 'AbortError' });
  assert.equal(f.requests.length, 1);
});

test('stopping during a durable commit skips the outdated worker cleanup', async (t) => {
  const commit = deferred();
  const f = await fixture(t, { worker: true, commit: () => commit.promise });
  let current = true;
  const pending = f.cache.commitCandidateAssets({ revision: 'r2' }, manifest, () => current);
  current = false;
  commit.resolve({ active: manifest, previous: null, previousRecord: null, staging: null });
  assert.deepEqual((await pending).manifests.active, manifest);
  assert.deepEqual(f.messages, []);
});

test('stopping during worker capability negotiation skips the stale cleanup message', async (t) => {
  const entered = deferred();
  const f = await fixture(t, { worker: true, capabilities: (port) => entered.resolve(port) });
  let current = true;
  const pending = f.cache.serviceWorkerRequest({ type: 'mira:player-commit-assets' }, 1000, () => current);
  const port = await entered.promise;
  current = false;
  port.postMessage({ ok: true, local_first: true, protocol: 1 });
  port.close();
  await pending;
  assert.deepEqual(f.messages, ['mira:player-cache-capabilities']);
});

test('current fallback staging downloads all required resources', async (t) => {
  const f = await fixture(t);
  const staged = await f.cache.stageCandidateAssets(context, {}, () => {}, () => true);
  assert.equal(staged.assets.length, 2);
  assert.equal(f.requests.length, 2);
});

test('current worker stage ticket accompanies the durable commit cleanup', async (t) => {
  const f = await fixture(t, { worker: true, workerResponse(message) {
    if (message.type === 'mira:player-stage-assets') return { ok: true, stage_id: 'current-ticket' };
  } });
  const staged = await f.cache.stageCandidateAssets(context, {}, () => {});
  assert.equal(Object.hasOwn(staged, 'stage_id'), false, 'worker ticket is not durable snapshot metadata');
  await f.cache.commitCandidateAssets({ revision: 'r2' }, staged);
  assert.deepEqual(f.messages, ['mira:player-cache-capabilities', 'mira:player-stage-assets', 'mira:player-commit-assets']);
  assert.equal(f.payloads.at(-1).stage_id, 'current-ticket');
});

test('legacy worker without a stage ticket still allows a durable commit but no destructive cleanup', async (t) => {
  let committed = false;
  const f = await fixture(t, { worker: true, async commit(record, manifest) {
    committed = true;
    return { active: manifest, previous: null, previousRecord: null, staging: null };
  } });
  const staged = await f.cache.stageCandidateAssets(context, {}, () => {});
  const result = await f.cache.commitCandidateAssets({ revision: 'r2' }, staged);
  assert.equal(committed, true);
  assert.equal(result.cleanupError, null);
  assert.deepEqual(f.messages, ['mira:player-cache-capabilities', 'mira:player-stage-assets']);
});

test('a replacement worker cannot receive a cleanup ticket from the previous worker', async (t) => {
  const f = await fixture(t, { worker: true, workerResponse(message) {
    if (message.type === 'mira:player-stage-assets') return { ok: true, stage_id: 'old-ticket' };
  } });
  const staged = await f.cache.stageCandidateAssets(context, {}, () => {});
  const replacementMessages = [];
  navigator.serviceWorker.controller = {
    postMessage(message, ports) {
      replacementMessages.push(message.type);
      ports[0].postMessage({ ok: true, local_first: true, protocol: 1 });
      ports[0].close();
    }
  };
  await f.cache.commitCandidateAssets({ revision: 'r2' }, staged);
  assert.deepEqual(replacementMessages, []);
  assert.deepEqual(f.messages, ['mira:player-cache-capabilities', 'mira:player-stage-assets']);
});

test('recovery commit forwards preservation of PREVIOUS to durable storage', async t => {
  let received;
  const f = await fixture(t, { async commit(record, manifest, isCurrent, options) {
    received = options;
    return { active: manifest, previous: null, previousRecord: null, staging: null };
  } });
  await f.cache.commitCandidateAssets({ revision: 'r2' }, manifest, () => true, { preservePrevious: true });
  assert.deepEqual(received, { preservePrevious: true });
});
