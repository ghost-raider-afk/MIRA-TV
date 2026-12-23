import test from 'node:test';
import assert from 'node:assert/strict';
import { stageCandidateAssets } from '../src/web/admin-ui/public/js/player/player-asset-cache.js';

const origin = 'https://player.test';
const asset = { url: '/site-assets/scene/test.png', size_bytes: 3, required: true };
const context = (assets = [asset]) => ({ content_manifest: { version: 1, revision: '2', assets } });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function response(status, size = 3) {
  return new Response(new Uint8Array(size), { status });
}

function fallbackEnvironment(t, fetcher) {
  const descriptors = new Map(['location', 'navigator', 'fetch'].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperties(globalThis, {
    location: { configurable: true, value: { origin } },
    navigator: { configurable: true, value: {} },
    fetch: { configurable: true, writable: true, value: fetcher }
  });
  t.after(() => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test('fallback staging waits for the full response body before accepting a candidate', async (t) => {
  const body = deferred();
  fallbackEnvironment(t, async () => ({ status: 200, ok: true, blob: () => body.promise }));
  let settled = false;
  const pending = stageCandidateAssets(context(), { revision: '2' });
  pending.then(() => { settled = true; }, () => { settled = true; });
  try {
    await nextTurn();
    assert.equal(settled, false);
  } finally {
    body.resolve(new Blob([new Uint8Array(3)]));
    await pending;
  }
  assert.equal((await pending).assets[0].url, origin + asset.url);
});

test('fallback staging rejects a failed body even after successful headers', async (t) => {
  fallbackEnvironment(t, async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error('body interrupted')); }
  })));
  await assert.rejects(stageCandidateAssets(context(), {}), /body interrupted/);
});

test('fallback staging rejects an incomplete HTTP range response', async (t) => {
  fallbackEnvironment(t, async () => response(206));
  await assert.rejects(stageCandidateAssets(context(), {}), /HTTP 206/);
});

test('fallback staging rejects an empty or wrong-sized asset', async (t) => {
  fallbackEnvironment(t, async () => response(200, 0));
  await assert.rejects(stageCandidateAssets(context(), {}), /empty/i);
  globalThis.fetch = async () => response(200, 2);
  await assert.rejects(stageCandidateAssets(context(), {}), /size/i);
});

test('fallback staging accepts complete legacy assets without size metadata', async (t) => {
  fallbackEnvironment(t, async () => response(200));
  const result = await stageCandidateAssets(context([{ url: asset.url, required: true }]), {});
  assert.equal(result.assets.length, 1);
});

test('fallback body timeout aborts the request when supported', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const body = deferred();
  let signal;
  fallbackEnvironment(t, async (_url, options) => {
    signal = options.signal;
    return { status: 200, ok: true, blob: () => body.promise };
  });
  const pending = stageCandidateAssets(context(), {});
  const rejected = assert.rejects(pending, { name: 'TimeoutError' });
  // Attach the rejection handler before advancing the deadline.
  rejected.catch (() => {});
  await nextTurn();
  t.mock.timers.tick(15_000);
  try {
    await rejected;
    assert.equal(signal.aborted, true);
  } finally {
    body.resolve(new Blob([new Uint8Array(3)]));
  }
});

test('fallback stages images sequentially to bound simultaneous body allocations', async (t) => {
  const first = deferred();
  const requested = [];
  fallbackEnvironment(t, async (url) => {
    requested.push(url);
    if (requested.length === 1) return { status: 200, ok: true, blob: () => first.promise };
    return response(200);
  });
  const pending = stageCandidateAssets(context([asset, { ...asset, url: '/site-assets/scene/second.png' }]), {});
  try {
    await nextTurn();
    assert.equal(requested.length, 1);
  } finally {
    first.resolve(new Blob([new Uint8Array(3)]));
    await pending;
  }
  assert.equal(requested.length, 2);
});
