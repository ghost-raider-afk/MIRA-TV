const RETIRED_SHELL_CACHE = 'mira-tv-player-shell-v93';
const LEGACY_SHELL_CACHE = 'mira-tv-player-shell-v42';
const SHELL_CACHE = 'mira-tv-player-shell-v94';
const DATA_CACHE = 'mira-tv-player-data-v18';
const SHELL_UPDATE_CHECK_MIN_MS = 60 * 60 * 1000;
const ASSET_CACHE_TIMEOUT_MS = 5000;
const ASSET_DOWNLOAD_TIMEOUT_MS = 30_000;
const ASSET_STAGE_TIMEOUT_MS = 120_000;
const SHELL_DOWNLOAD_CONCURRENCY = 4;
// Install the versioned Player bootstrap atomically; retain the previous offline shell.
const CORE_SHELL_ASSETS = [
  '/player.html',
  '/player.webmanifest',
  '/css/fonts.css',
  '/css/player.css',
  '/css/player-scene.css',
  '/css/weather-widget.css',
  '/js/player/player.js',
  '/js/player/player-fullscreen.js',
  '/js/player/player-background-services.js',
  '/js/core/dom-compat.js',
  '/js/player/player-boot.js',
  '/js/player/fetch-timeout.js',
  '/js/player/player-preview-capture.js',
  '/js/player/player-metrics.js',
  '/js/player/player-scene-renderer.js',
  '/js/player/winter-effect-renderer.js',
  '/brand/winter/snow1.png',
  '/brand/winter/snow2.png',
  '/brand/winter/snow3.png',
  '/brand/winter/snow4.png',
  '/brand/winter/frost1.webp',
  '/brand/winter/frost2.webp',
  '/js/player/menu-theme-runtime.js',
  '/js/player/menu-theme-renderer.js',
  '/js/themes/menu-theme-registry.js',
  '/js/themes/weather-ownership.js',
  '/js/player/scene-element-renderer.js',
  '/js/player/player-store.js',
  '/js/player/player-realtime-client.js',
  '/js/player/player-state-sync.js',
  '/js/player/player-telemetry.js',
  '/js/player/player-asset-cache.js',
  '/js/player/weather-bootstrap.js',
  '/js/player/weather-widget.js',
  '/js/player/flat-menu-renderer.js',
  '/js/player/scene-layer-composer.js',
  '/js/editor/renderer.js',
  '/js/editor/renderer-model.js',
  '/js/editor/renderer-lines.js',
  '/js/editor/renderer-layout.js',
  '/js/editor/renderer-svg.js',
];
const OPTIONAL_SHELL_ASSETS = [
  '/brand/player-icon-192.png',
  '/brand/player-icon-512.png',
  '/brand/themes/premium-background.svg',
  '/brand/themes/chalk-background.svg',
  '/brand/themes/brand-premium-background.svg',
  '/brand/themes/premium-side.svg',
  '/brand/themes/chalk-side.svg',
  '/brand/themes/brand-premium-side.svg',
  '/fonts/DejaVuSans.ttf',
  '/fonts/DejaVuSans-Bold.ttf',
  '/fonts/DejaVuSansCondensed.ttf',
  '/fonts/DejaVuSansCondensed-Bold.ttf',
  '/fonts/DejaVuSerif.ttf',
  '/fonts/DejaVuSerif-Bold.ttf',
  '/fonts/DejaVuSansMono.ttf',
  '/fonts/DejaVuSansMono-Bold.ttf',
  '/fonts/DejaVuSerifCondensed.ttf',
  '/fonts/DejaVuSerifCondensed-Bold.ttf',
  '/fonts/theme/montserrat-cyrillic-700-normal.woff2',
  '/fonts/theme/montserrat-cyrillic-900-normal.woff2',
  '/fonts/theme/roboto-condensed-cyrillic-400-normal.woff2',
  '/fonts/theme/roboto-condensed-cyrillic-700-normal.woff2',
  '/fonts/theme/oswald-cyrillic-700-normal.woff2',
  '/fonts/theme/russo-one-cyrillic-400-normal.woff2',
  '/fonts/theme/neucha-cyrillic-400-normal.woff2',
  '/fonts/theme/pt-sans-narrow-cyrillic-400-normal.woff2',
  '/fonts/theme/pt-sans-narrow-cyrillic-700-normal.woff2',
  '/fonts/theme/yanone-kaffeesatz-cyrillic-400-normal.woff2',
  '/fonts/theme/yanone-kaffeesatz-cyrillic-700-normal.woff2',
  '/fonts/theme/underdog-cyrillic-400-normal.woff2',
];
const SHELL_ASSETS = [...CORE_SHELL_ASSETS, ...OPTIONAL_SHELL_ASSETS];

let shellUpdateCheckInFlight = null;
let shellUpdateCheckedAt = 0;
let latestAssetStage = null;
const pendingAssetDeletes = new Map();

async function cacheShellAsset(cache, path, required) {
  try {
    const request = new Request(path, { method: 'GET', credentials: 'same-origin', cache: 'reload' });
    await networkWithTimeout(request, ASSET_DOWNLOAD_TIMEOUT_MS, 'reload', async (response) => {
      const type = response.headers.get('content-type') || '';
      const executable = path.endsWith('.js') || path.endsWith('.css') || path.endsWith('.html');
      const expectedType = path.endsWith('.js') ? /javascript|ecmascript/
        : path.endsWith('.css') ? /text\/css/ : /text\/html/;
      if (!response.ok || (executable && !expectedType.test(type))) {
        throw new Error(`Player shell asset unavailable or invalid: ${path} HTTP ${response.status}`);
      }
      await cache.put(path, response);
    });
    return true;
  } catch (error) {
    if (required) throw error;
    return false;
  }
}

async function cacheShellAssets(cache, paths, required) {
  // Avoid a burst of simultaneous downloads when a fleet upgrades.
  for (let offset = 0; offset < paths.length; offset += SHELL_DOWNLOAD_CONCURRENCY) {
    await Promise.all(paths.slice(offset, offset + SHELL_DOWNLOAD_CONCURRENCY)
      .map((path) => cacheShellAsset(cache, path, required)));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cacheShellAssets(cache, CORE_SHELL_ASSETS, true);
    await cacheShellAssets(cache, OPTIONAL_SHELL_ASSETS, false);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const older = names.filter((name) => /^mira-tv-player-shell-v\d+$/.test(name) && name !== SHELL_CACHE)
      .sort((a, b) => Number(b.split('-v').pop()) - Number(a.split('-v').pop()));
    // Retain one previous complete shell for offline rollback, and never navigate a live screen.
    const keep = new Set([SHELL_CACHE, DATA_CACHE, older[0]]);
    await Promise.all(names.filter((name) => name.startsWith('mira-tv-player-shell-') && !keep.has(name))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function maybeCheckForShellUpdate() {
  const now = Date.now();
  if (shellUpdateCheckInFlight) return shellUpdateCheckInFlight;
  if (shellUpdateCheckedAt && now - shellUpdateCheckedAt < SHELL_UPDATE_CHECK_MIN_MS) return Promise.resolve(false);
  shellUpdateCheckedAt = now;
  shellUpdateCheckInFlight = Promise.resolve()
    .then(() => self.registration?.update?.())
    .then(() => true)
    .catch (() => false)
    .finally(() => { shellUpdateCheckInFlight = null; });
  return shellUpdateCheckInFlight;
}

function manifestAssetEntries(manifest) {
  const values = Array.isArray(manifest)
    ? manifest
    : Array.isArray(manifest?.assets) ? manifest.assets : [];
  const assets = new Map();
  for (const asset of values) {
    try {
      const url = new URL(String((typeof asset === 'string' ? asset : asset?.url) || ''), self.location.origin);
      if (url.origin !== self.location.origin || !url.pathname.startsWith('/site-assets/')) continue;
      const size = asset?.size_bytes;
      const expected = Number.isSafeInteger(size) && size >= 0 ? size : null;
      if (!assets.has(url.href) || expected !== null) assets.set(url.href, expected);
    } catch {}
  }
  return assets;
}

function manifestAssetSet(manifest) {
  return new Set(manifestAssetEntries(manifest).keys());
}

async function validateAssetResponse(response, expectedSize) {
  if (response.status !== 200) throw new Error('Player asset unavailable: HTTP ' + response.status);
  const body = await response.blob();
  if (!body.size || (expectedSize !== null && body.size !== expectedSize)) {
    throw new Error('Player asset body is empty or has an unexpected size.');
  }
}

// Bound the whole operation, including cache writes/response bodies.
// A late additive CacheStorage put is harmless; it cannot promote a scene.
async function withDeadline(work, timeoutMs, onTimeout = () => {}) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Player cache operation timed out');
      error.name = 'TimeoutError';
      reject(error);
      try { onTimeout(); } catch {}
    }, Math.max(1, timeoutMs));
  });
  try { return await Promise.race([Promise.resolve().then(work), deadline]); }
  finally { clearTimeout(timer); }
}

async function ensureManifestAssets(manifest) {
  const entries = manifestAssetEntries(manifest);
  const required = [...entries.keys()];
  const expiresAt = Date.now() + ASSET_STAGE_TIMEOUT_MS;
  const remaining = (limit) => Math.min(limit, Math.max(1, expiresAt - Date.now()));
  const failed = [];
  let fetched = 0;
  let cached = 0;
  if (!required.length) return { complete: true, total: 0, fetched, cached, failed };
  let cache;
  try {
    cache = await withDeadline(() => caches.open(DATA_CACHE), remaining(ASSET_CACHE_TIMEOUT_MS));
  } catch {
    return { complete: false, total: required.length, fetched, cached, failed: required };
  }
  for (let index = 0; index < required.length; index += 1) {
    if (Date.now() >= expiresAt) {
      failed.push(...required.slice(index));
      break;
    }
    const href = required[index];
    const request = new Request(href, { method: 'GET', credentials: 'same-origin' });
    try {
      // A late deletion must settle before a candidate can rely on this URL.
      const deletion = pendingAssetDeletes.get(href);
      if (deletion) await withDeadline(() => deletion, remaining(ASSET_CACHE_TIMEOUT_MS));
      const existing = await withDeadline(() => cache.match(request), remaining(ASSET_CACHE_TIMEOUT_MS));
      if (existing) {
        try {
          await withDeadline(() => validateAssetResponse(existing, entries.get(href)), remaining(ASSET_CACHE_TIMEOUT_MS));
          cached += 1;
          continue;
        } catch {
          // Replace an invalid entry only after a complete download. Never
          // delete an existing generation during staging.
        }
      }
      await networkWithTimeout(request, remaining(ASSET_DOWNLOAD_TIMEOUT_MS), existing ? 'reload' : 'force-cache', async (response) => {
        await validateAssetResponse(response.clone(), entries.get(href));
        await cache.put(request, response);
      });
      fetched += 1;
    } catch {
      failed.push(href);
    }
  }
  return { complete: failed.length === 0, total: required.length, fetched, cached, failed };
}

function beginAssetStage(manifest, clientId) {
  const stage = {
    id: Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, '0')).join(''),
    clientId,
    revision: String(manifest?.revision || ''),
    assets: manifestAssetSet(manifest),
    complete: false,
    committed: false
  };
  latestAssetStage = stage;
  return stage;
}

async function cleanupAssetCache(manifests, stage, event) {
  const keep = new Set(stage.assets);
  for (const manifest of manifests || []) {
    for (const href of manifestAssetSet(manifest)) keep.add(href);
  }
  // Avoid destructive cleanup when several tabs share the same Player store.
  const clients = await withDeadline(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }), ASSET_CACHE_TIMEOUT_MS);
  const players = clients.filter((client) => {
    const url = new URL(client.url);
    return url.origin === self.location.origin && /^\/player(?:\.html|\/.*)?$/.test(url.pathname);
  });
  if (players.length !== 1 || players[0].id !== stage.clientId) return 0;

  const expiresAt = Date.now() + 25_000;
  const remaining = () => Math.min(ASSET_CACHE_TIMEOUT_MS, Math.max(1, expiresAt - Date.now()));
  const cache = await withDeadline(() => caches.open(DATA_CACHE), remaining());
  const requests = await withDeadline(() => cache.keys(), remaining());
  let removed = 0;
  for (const request of requests) {
    if (latestAssetStage !== stage || Date.now() >= expiresAt) break;
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/site-assets/') || keep.has(url.href)) continue;
    if (pendingAssetDeletes.has(url.href)) continue;
    // Register the actual, non-abortable delete before yielding. A later
    // staging request must wait for it, even if the cleanup deadline expires.
    const deletion = cache.delete(request).finally(() => pendingAssetDeletes.delete(url.href));
    pendingAssetDeletes.set(url.href, deletion);
    event.waitUntil(deletion.catch (() => undefined));
    if (await withDeadline(() => deletion, remaining())) removed += 1;
  }
  return removed;
}

async function syncActiveAssets(values) {
  // Legacy warming has no commit ticket. Invalidate older cleanup work.
  latestAssetStage = null;
  return ensureManifestAssets({ assets: values });
}

function reply(event, payload) {
  try { event.ports?.[0]?.postMessage(payload); } catch {}
}

self.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'mira:player-cache-capabilities') {
    reply(event, { ok: true, local_first: true, protocol: 1 });
    event.waitUntil(maybeCheckForShellUpdate());
    return;
  }
  if (type === 'mira:player-stage-assets') {
    const stage = beginAssetStage(event.data?.manifest, event.source?.id || '');
    event.waitUntil((async () => {
      const result = await ensureManifestAssets(event.data?.manifest);
      stage.complete = result.complete;
      reply(event, { ok: result.complete, ...result, stage_id: stage.id });
    })());
    return;
  }
  if (type === 'mira:player-commit-assets') {
    event.waitUntil((async () => {
      const active = event.data?.active;
      const previous = event.data?.previous;
      if (!Array.isArray(active?.assets) || (previous != null && !Array.isArray(previous.assets))) {
        reply(event, { ok: false, removed: 0 });
        return;
      }
      const stage = latestAssetStage;
      const assets = manifestAssetSet(active);
      // A worker restart or an older Player may lack the ticket. Keep the
      // durable scene and defer cleanup until a fresh, matching stage.
      if (!stage?.complete || stage.committed || !stage.clientId || stage.clientId !== event.source?.id
          || stage.id !== event.data?.stage_id || stage.revision !== String(active.revision || '')
          || assets.size !== stage.assets.size || [...assets].some((href) => !stage.assets.has(href))) {
        reply(event, { ok: true, removed: 0, deferred: true });
        return;
      }
      stage.committed = true;
      try {
        const removed = await cleanupAssetCache([active, previous], stage, event);
        reply(event, { ok: true, removed });
      } catch {
        reply(event, { ok: false });
      }
    })());
    return;
  }
  if (type !== 'mira:player-active-assets' || !Array.isArray(event.data.assets)) return;
  event.waitUntil(syncActiveAssets(event.data.assets));
});

async function networkWithTimeout(request, timeoutMs = 5000, cache = 'no-cache', consume = (response) => response) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const options = { cache };
  if (controller) options.signal = controller.signal;
  return withDeadline(() => fetch(request, options).then(consume), timeoutMs, () => controller?.abort());
}

async function cachedShell(request, fallbackPath = null) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request) || (fallbackPath ? await cache.match(fallbackPath) : null);
  if (cached) return cached;
  // An incomplete upgrade must not strand offline TVs without CSS/JS.
  const names = (await caches.keys()).filter((name) =>
    /^mira-tv-player-shell-v\d+$/.test(name) && name !== SHELL_CACHE
  ).sort((a, b) => Number(b.split('-v').pop()) - Number(a.split('-v').pop()));
  for (const name of names) {
    const previous = await caches.open(name);
    const response = await previous.match(request) || (fallbackPath ? await previous.match(fallbackPath) : null);
    if (response) return response;
  }
  try {
    const response = await networkWithTimeout(request, 4000);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch { return Response.error(); }
}

async function cachedAsset(request) {
  let cache;
  try {
    cache = await withDeadline(() => caches.open(DATA_CACHE), ASSET_CACHE_TIMEOUT_MS);
    const cached = await withDeadline(() => cache.match(request), ASSET_CACHE_TIMEOUT_MS);
    if (cached) return cached;
  } catch {
    // CacheStorage can fail independently of a working network.
  }
  try {
    const response = await networkWithTimeout(request, 8000);
    if (response.ok && cache) {
      // A quota/write failure must not discard an otherwise usable response.
      try { await withDeadline(() => cache.put(request, response.clone()), ASSET_CACHE_TIMEOUT_MS); }
      catch {}
    }
    return response;
  } catch { return Response.error(); }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate' && url.pathname === '/player.html') {
    event.respondWith(Response.redirect(new URL('/player', self.location.origin).href, 308));
    return;
  }
  if (event.request.mode === 'navigate' && url.pathname === '/player') {
    event.respondWith(cachedShell(event.request, '/player.html'));
    return;
  }
  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(cachedShell(event.request));
    return;
  }
  if (url.pathname.startsWith('/site-assets/')) event.respondWith(cachedAsset(event.request));
});