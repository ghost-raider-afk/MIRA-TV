import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const source = await readFile(new URL('../src/web/admin-ui/public/player-sw.js', import.meta.url), 'utf8');
const shellVersion = Number(source.match(/^const SHELL_CACHE = 'mira-tv-player-shell-v(\d+)';$/m)?.[1]);
const shell = (version) => 'mira-tv-player-shell-v' + version;

function serviceWorkerHarness(cacheNames, overrides = {}) {
  const handlers = new Map();
  const navigated = [];
  const deleted = [];
  let claimed = 0;
  let updateChecks = 0;

  const context = {
    URL,
    crypto: webcrypto,
    AbortController,
    Request,
    Response,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => new Response('', { status: 200 }),
    caches: {
      async keys() { return [...cacheNames]; },
      async delete(name) {
        deleted.push(name);
        return true;
      },
      async open() {
        return {
          async addAll() {},
          async match() { return null; },
          async put() {},
          async keys() { return []; },
          async delete() { return false; }
        };
      }
    },
    self: {
      location: { origin: 'https://tv.example' },
      registration: {
        async update() { updateChecks += 1; }
      },
      skipWaiting() {},
      clients: {
        async claim() { claimed += 1; },
        async matchAll() {
          return [
            { id: 'player-1', url: 'https://tv.example/player', async navigate(url) { navigated.push(url); } },
            { url: 'https://tv.example/signin', async navigate(url) { navigated.push(url); } }
          ];
        }
      },
      addEventListener(type, handler) { handlers.set(type, handler); }
    }
  };

  Object.assign(context, overrides);
  vm.runInNewContext(source, context, { filename: 'player-sw.js' });
  return { handlers, navigated, deleted, clients: context.self.clients, claimed: () => claimed, updateChecks: () => updateChecks };
}

async function activate(harness) {
  let work = null;
  harness.handlers.get('activate')({ waitUntil(promise) { work = promise; } });
  await work;
}

async function sendMessage(harness, type, data = {}, clientId = 'player-1') {
  let work = null;
  let reply = null;
  harness.handlers.get('message')({
    data: { type, ...data },
    source: { id: clientId },
    ports: [{ postMessage(value) { reply = value; } }],
    waitUntil(promise) { work = promise; }
  });
  if (work) await work;
  return reply;
}

test('upgraded Offline Player shell keeps active clients and the previous working shell', async () => {
  const harness = serviceWorkerHarness([
    shell(shellVersion - 4),
    shell(shellVersion - 3),
    shell(shellVersion - 2),
    shell(shellVersion - 1),
    shell(shellVersion),
    'mira-tv-player-data-v18'
  ]);
  await activate(harness);
  assert.equal(harness.claimed(), 1);
  assert.deepEqual(harness.navigated, []);
  assert.equal(harness.deleted.includes(shell(shellVersion)), false, 'active shell must survive activation');
  assert.equal(harness.deleted.includes(shell(shellVersion - 1)), false, 'previous shell must survive activation');
  assert.equal(harness.deleted.includes(shell(shellVersion - 2)), true, 'outdated previous shell is retired');
  assert.equal(harness.deleted.includes(shell(shellVersion - 3)), true, 'older shell is retired');
  assert.equal(harness.deleted.includes(shell(shellVersion - 4)), true, 'older shell is retired');
});

test('first Offline Player shell install does not reload the Player', async () => {
  const harness = serviceWorkerHarness([
    'mira-tv-player-data-v18'
  ]);
  await activate(harness);
  assert.equal(harness.claimed(), 1);
  assert.deepEqual(harness.navigated, []);
});

test('Local-first handshake checks for a newer shell without a polling loop', async () => {
  const harness = serviceWorkerHarness([
    shell(shellVersion),
    'mira-tv-player-data-v18'
  ]);
  const first = await sendMessage(harness, 'mira:player-cache-capabilities');
  assert.equal(first?.local_first, true);
  assert.equal(harness.updateChecks(), 1);

  await sendMessage(harness, 'mira:player-cache-capabilities');
  assert.equal(harness.updateChecks(), 1);
});


test('legacy asset warming never removes either working generation', async () => {
  const active = 'https://tv.example/site-assets/scene/active.png';
  const previous = 'https://tv.example/site-assets/scene/previous.png';
  const entries = new Set([active, previous]);
  const cache = {
    async match(request) { return entries.has(request.url) ? new Response('image') : null; },
    async put(request) { entries.add(request.url); },
    async keys() { return [...entries].map(url => new Request(url)); },
    async delete(request) { return entries.delete(request.url); }
  };
  const harness = serviceWorkerHarness([], { caches: { open: async() => cache } });
  await sendMessage(harness, 'mira:player-active-assets', { assets: [active] });
  assert.deepEqual([...entries], [active, previous]);
  const staged = await sendMessage(harness, 'mira:player-stage-assets', { manifest: { assets: [{ url: active }] } });
  assert.equal(staged.ok, true);
  assert.deepEqual([...entries], [active, previous]);
  const invalid = await sendMessage(harness, 'mira:player-commit-assets', { previous: { assets: [{ url: previous }] } });
  assert.equal(invalid.ok, false);
  assert.deepEqual([...entries], [active, previous]);
  const obsolete = 'https://tv.example/site-assets/scene/obsolete.png';
  entries.add(obsolete);
  const committed = await sendMessage(harness, 'mira:player-commit-assets', {
    stage_id: staged.stage_id, active: { assets: [{ url: active }] }, previous: { assets: [{ url: previous }] }
  });
  assert.equal(committed.ok, true);
  assert.deepEqual([...entries], [active, previous]);
});

test('asset staging fails promptly and aborts a hung download without deleting cached resources', async() => {
  const existing = 'https://tv.example/site-assets/scene/previous.png';
  const missing = 'https://tv.example/site-assets/scene/new.png';
  const entries = new Set([existing]);
  const timers = new Map();
  let next = 0, signal;
  const harness = serviceWorkerHarness([], {
    setTimeout(callback, delay) {
      const id = ++next;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    fetch: (_request, options) => {
      signal = options.signal;
      return new Promise(() => {});
    },
    caches: { open: async() => ({
      async match(request) { return entries.has(request.url) ? new Response('image') : null; },
      async put() { throw new Error('must not write incomplete download'); },
      async delete() { throw new Error('staging must not delete'); }
    }) }
  });
  const result = sendMessage(harness, 'mira:player-stage-assets', { manifest: { assets: [{ url: missing }] } });
  for (let i = 0; i < 30 && !signal; i++)await Promise.resolve();
  assert.ok(signal, 'download must start');
  const deadline = [...timers.values()].find(timer => timer.delay === 30000);
  assert.ok(deadline, 'download has its own deadline');
  deadline.callback();
  const staged = await result;
  assert.equal(staged.ok, false);
  assert.equal(staged.failed[0], missing);
  assert.equal(signal.aborted, true);
  assert.deepEqual([...entries], [existing]);
  assert.equal(timers.size, 0);
});

test('cache failure reports incomplete staging instead of leaving the message unanswered', async() => {
  const url = 'https://tv.example/site-assets/scene/new.png';
  const harness = serviceWorkerHarness([], {
    caches: { open: async() => { throw new Error('storage unavailable'); } }
  });
  const result = await sendMessage(harness, 'mira:player-stage-assets', { manifest: { assets: [{ url }] } });
  assert.equal(result.ok, false);
  assert.equal(result.failed[0], url);
});


test('shell installation caps concurrent downloads and tolerates optional failures', async() => {
  let inflight = 0, peak = 0, skipped = 0, installed = 0;
  const harness = serviceWorkerHarness([], {
    Request: class extends Request{
      constructor(input, options) { super(new URL(input, 'https://tv.example'), options); }
    },
    fetch: async request => {
      inflight++; peak = Math.max(peak, inflight);
      await new Promise(resolve => setImmediate(resolve));
      inflight--;
      const path = new URL(request.url).pathname;
      if (path === '/brand/player-icon-192.png')return new Response('', { status: 404 });
      const type = path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html';
      return new Response('asset', { headers: { 'content-type': type } });
    },
    caches: { open: async() => ({ async put() { installed++; } }) }
  });
  let work;
  harness.handlers.get('install')({ waitUntil(promise) { work = promise; } });
  await work;
  assert.equal(peak, 4);
  assert.ok(installed > 30);
});

const assetUrl = (name) => `https://tv.example/site-assets/scene/${name}.png`;
const manifest = (revision, ...urls) => ({ revision, assets: urls.map((url) => ({ url })) });

function assetHarness(urls, options = {}) {
  const entries = new Set(urls);
  const fetched = [];
  const deletes = [];
  const cache = {
    async match(request) { return entries.has(request.url) ? new Response('asset') : null; },
    async put(request) { entries.add(request.url); },
    async keys() { return [...entries].map((url) => new Request(url)); },
    async delete(request) {
      deletes.push(request.url);
      await options.beforeDelete?.(request.url);
      return entries.delete(request.url);
    }
  };
  const harness = serviceWorkerHarness([], {
    caches: { open: async () => cache },
    fetch: async (request) => {
      fetched.push(request.url);
      return new Response('asset');
    },
    ...options.overrides
  });
  return { harness, entries, fetched, deletes };
}

async function stage(harness, value, clientId) {
  return sendMessage(harness, 'mira:player-stage-assets', { manifest: value }, clientId);
}

async function commit(harness, ticket, active, previous, clientId) {
  return sendMessage(harness, 'mira:player-commit-assets', { stage_id: ticket.stage_id, active, previous }, clientId);
}

test('stale cleanup after a newer stage preserves that candidate and both working generations', async () => {
  const a = assetUrl('a'), b = assetUrl('b'), p = assetUrl('p');
  const { harness, entries } = assetHarness([a, p, b]);
  const active = manifest('r1', a), previous = manifest('r0', p), next = manifest('r2', b);
  const first = await stage(harness, active);
  const second = await stage(harness, next);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const stale = await commit(harness, first, active, previous);
  assert.deepEqual([...entries], [a, p, b]);
  assert.equal(stale.removed, 0);
  const current = await commit(harness, second, next, active);
  assert.equal(current.ok, true);
  assert.equal(current.removed, 1);
  assert.deepEqual([...entries], [a, b]);
});

test('new staging waits for an in-flight deletion and refetches the resource before reporting ready', async () => {
  const a = assetUrl('a'), p = assetUrl('p'), b = assetUrl('b'), orphan = assetUrl('orphan');
  let release, entered;
  const deletion = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const { harness, entries, fetched, deletes } = assetHarness([a, p, b, orphan], {
    beforeDelete(url) { if (url === b) {
      entered();
      return deletion;
    } }
  });
  const active = manifest('r1', a), previous = manifest('r0', p), next = manifest('r2', b);
  const ticket = await stage(harness, active);
  const cleaning = commit(harness, ticket, active, previous);
  await started;
  let completed = false;
  const staging = stage(harness, next).then((result) => {
    completed = true;
    return result;
  });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(completed, false, 'a pending delete cannot be treated as a durable cache hit');
  } finally {
    release();
    await cleaning;
    await staging;
  }
  assert.equal((await staging).ok, true);
  assert.deepEqual(fetched, [b]);
  assert.deepEqual(deletes, [b], 'superseded cleanup must stop starting deletions');
  assert.ok(entries.has(a) && entries.has(p) && entries.has(b) && entries.has(orphan));
});

test('a hung deletion blocks only dependent staging until its deadline; later staging recovers', async () => {
  const a = assetUrl('a'), p = assetUrl('p'), b = assetUrl('b'), c = assetUrl('c');
  let release, entered;
  const deletion = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const timers = new Map();
  let sequence = 0;
  const { harness, entries, fetched } = assetHarness([a, p, b, c], {
    beforeDelete(url) { if (url === b) {
      entered();
      return deletion;
    } },
    overrides: {
      setTimeout(callback, delay) {
        const id = ++sequence;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimeout(id) { timers.delete(id); }
    }
  });
  const active = manifest('r1', a), previous = manifest('r0', p);
  const first = await stage(harness, active);
  const cleaning = commit(harness, first, active, previous);
  await started;
  try {
    await new Promise((resolve) => setImmediate(resolve));
    const independent = await stage(harness, manifest('r2', c));
    assert.equal(independent.ok, true, 'unrelated staging must not wait for a hung delete');
    const before = new Set(timers.keys());
    const staging = stage(harness, manifest('r3', b));
    await new Promise((resolve) => setImmediate(resolve));
    const deadline = [...timers.entries()].find(([id, value]) => !before.has(id) && value.delay <= 5000);
    assert.ok(deadline, 'dependent staging must have a bounded wait');
    deadline[1].callback();
    assert.equal((await staging).ok, false);
    // Cleanup itself may time out. The actual delete must stay tracked.
    for (const [id, timer] of [...timers]) if (before.has(id)) timer.callback();
    await cleaning;
    const retry = stage(harness, manifest('r3', b));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    assert.equal((await retry).ok, true);
    assert.deepEqual(fetched, [b]);
    assert.ok(entries.has(a) && entries.has(p) && entries.has(b));
  } finally {
    release();
    await cleaning;
  }
});

test('legacy and restarted-worker cleanup is deferred without a matching stage ticket', async () => {
  const a = assetUrl('a'), p = assetUrl('p'), b = assetUrl('b');
  const { harness, entries } = assetHarness([a, p, b]);
  const active = manifest('r1', a), previous = manifest('r0', p);
  const ticket = await stage(harness, active);
  const legacy = await commit(harness, {}, active, previous);
  assert.equal(legacy.removed, 0);
  assert.ok(entries.has(b));
  const restarted = assetHarness([a, p, b]);
  const result = await commit(restarted.harness, ticket, active, previous);
  assert.equal(result.removed, 0);
  assert.ok(restarted.entries.has(b));
});

test('a ticket cannot clean a different manifest or another Player client', async () => {
  const a = assetUrl('a'), p = assetUrl('p'), b = assetUrl('b');
  const { harness, entries } = assetHarness([a, p, b]);
  const active = manifest('r1', a), previous = manifest('r0', p);
  const ticket = await stage(harness, active);
  assert.equal((await commit(harness, ticket, manifest('r1', b), previous)).removed, 0);
  assert.equal((await commit(harness, ticket, active, previous, 'player-2')).removed, 0);
  assert.deepEqual([...entries], [a, p, b]);
  assert.equal((await commit(harness, ticket, active, previous)).removed, 1);
  assert.deepEqual([...entries], [a, p]);
});

test('destructive cleanup is deferred when multiple Player windows share local storage', async () => {
  const a = assetUrl('a'), p = assetUrl('p'), b = assetUrl('b');
  const { harness, entries } = assetHarness([a, p, b]);
  harness.clients.matchAll = async () => [
    { id: 'player-1', url: 'https://tv.example/player' },
    { id: 'player-2', url: 'https://tv.example/player?reprovision=other' }
  ];
  const active = manifest('r1', a), previous = manifest('r0', p);
  const ticket = await stage(harness, active);
  const result = await commit(harness, ticket, active, previous);
  assert.equal(result.ok, true);
  assert.equal(result.removed, 0);
  assert.deepEqual([...entries], [a, p, b]);
});

test('staging validates cached bodies and replaces a wrong-sized asset only after a complete download', async () => {
  const url = assetUrl('corrupt'), previous = assetUrl('previous');
  const entries = new Map([[url, 'x'], [previous, 'keep']]);
  const writes = [], requests = [];
  const harness = serviceWorkerHarness([], {
    caches: { open: async () => ({
      async match(request) { return entries.has(request.url) ? new Response(entries.get(request.url)) : null; },
      async put(request, response) {
        writes.push(request.url);
        entries.set(request.url, await response.text());
      },
      async delete() { assert.fail('staging must not delete assets'); }
    }) },
    fetch: async (request, options) => {
      requests.push([request.url, options.cache]);
      return new Response('good');
    }
  });
  const result = await stage(harness, { revision: 'r2', assets: [{ url, size_bytes: 4 }] });
  assert.equal(result.ok, true);
  assert.equal(result.fetched, 1);
  assert.deepEqual(requests, [[url, 'reload']]);
  assert.deepEqual(writes, [url]);
  assert.equal(entries.get(url), 'good');
  assert.equal(entries.get(previous), 'keep');
  const hit = await stage(harness, { revision: 'r3', assets: [{ url, size_bytes: 4 }] });
  assert.equal(hit.cached, 1);
  assert.equal(requests.length, 1);
});

test('staging rejects empty, partial or wrong-sized downloads without overwriting existing entries', async () => {
  const url = assetUrl('invalid');
  for (const [status, body] of [[200, ''], [206, 'good'], [200, 'bad']]) {
    let writes = 0;
    const harness = serviceWorkerHarness([], {
      caches: { open: async () => ({
        async match() { return new Response('x'); },
        async put() { writes++; },
        async delete() { assert.fail('staging must not delete assets'); }
      }) },
      fetch: async () => new Response(body, { status })
    });
    const result = await stage(harness, { assets: [{ url, size_bytes: 4 }] });
    assert.equal(result.ok, false);
    assert.deepEqual(Array.from(result.failed), [url]);
    assert.equal(writes, 0);
  }
});

test('legacy assets without size metadata still require a nonempty HTTP 200 response', async () => {
  const url = assetUrl('legacy');
  let writes = 0;
  const harness = serviceWorkerHarness([], {
    caches: { open: async () => ({
      async match() { return new Response(''); },
      async put() { writes++; }
    }) },
    fetch: async () => new Response('legacy')
  });
  const result = await stage(harness, { assets: [url] });
  assert.equal(result.ok, true);
  assert.equal(result.fetched, 1);
  assert.equal(writes, 1);
});
