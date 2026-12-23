import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const COMPONENTS = ['screen', 'menu', 'scene', 'content_manifest', 'runtime'];

function hashes(suffix = 'a') {
  return Object.fromEntries(COMPONENTS.map((name) => [name, `${name}-${suffix}-012345678901234567890123456789`]));
}

function contentManifest(revision, draft, scene) {
  const assets = [
    draft?.settings?.background_image_url,
    ...(Array.isArray(scene?.elements) ? scene.elements
      .filter((element) => element?.enabled !== false && ['image', 'logo'].includes(element?.type))
      .map((element) => element?.media?.source_url) : [])
  ].filter(Boolean);
  return { version: 1, revision, assets: [...new Set(assets)].map((url) => ({ url, required: true })) };
}

function playerContext({ revision = 'revision-a', hashSuffix = 'a', scene = { version: 1, elements: [] }, fallbackMs = 60_000 } = {}) {
  const stateHashes = hashes(hashSuffix);
  const draft = { rows: [], settings: { background_color: '#101828' }, revision: 1 };
  return {
    schema_version: 7,
    revision,
    render_revision: 1,
    hashes: stateHashes,
    screen: { id: 17, name: 'Экран 1', resolution: '1920x1080', status: 'active', location_id: 3, location_name: 'Точка 1', location_number: 1 },
    draft,
    products: [], packaging: [],
    scene,
    content_manifest: contentManifest(revision, draft, scene),
    app_version: '1.10.2',
    fallback_poll_interval_ms: fallbackMs, log_batch_size: 100, log_local_max_entries: 5000, log_local_max_bytes: 10 * 1024 * 1024
  };
}

async function seedLastKnownGood(page, context) {
  await page.goto('/signin');
  await page.evaluate(async (value) => {
    const store = await import('/js/player/player-store.js');
    await store.saveLastKnownGood({ schema_version: value.schema_version, revision: value.revision, hashes: value.hashes, screen_id: value.screen.id, saved_at: new Date().toISOString(), context: value });
  }, context);
}

async function installFailingWebSocket(page, { accelerateTimers = false } = {}) {
  await page.addInitScript(({ accelerate }) => {
    if (accelerate) {
      const nativeSetTimeout = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay = 0, ...args) => {
        const numeric = Number(delay) || 0;
        const effective = numeric >= 50_000 ? 1200 : Math.min(numeric, 300);
        return nativeSetTimeout(callback, effective, ...args);
      };
    }
    class FailingWebSocket {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      constructor() {
        this.readyState = FailingWebSocket.CONNECTING; this.listeners = new Map();
        window.setTimeout(() => {
          if (this.readyState === FailingWebSocket.CLOSED) return;
          this.readyState = FailingWebSocket.CLOSED;
          this.emit('close', { code: 1006 });
        }, 20);
      }
      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) || [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
      }
      emit(type, event) { for (const listener of this.listeners.get(type) || []) listener.call(this, event); }
      close() {
        if (this.readyState === FailingWebSocket.CLOSED) return;
        this.readyState = FailingWebSocket.CLOSED;
        this.emit('close', { code: 1000 });
      }
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: FailingWebSocket });
  }, { accelerate: accelerateTimers });
}

async function mockAuthorizedSession(page) {
  await page.route('**/api/device/session', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ device_key: 'mira-device-key-1234567890', screen_id: 17 }) }));
  await page.route('**/api/device/player-logs', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accepted_through: 1000000 }) }));
}

const menuVector = (page) => page.locator('[data-player-menu-layer] svg.menu-table-svg');

test('Last Known Good renders before a slow or unavailable server session check', async ({ page }) => {
  const context = playerContext();
  await seedLastKnownGood(page, context);
  await installFailingWebSocket(page);
  await page.route('**/api/device/session', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.abort('failed');
  });
  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1, { timeout: 1000 });
  await expect(page.locator('[data-tv-player]')).not.toHaveClass(/is-hidden/);
  await expect(page.locator('[data-player-message]')).toContainText(/последнему рабочему состоянию|Нет связи/);
});

test('generic unauthorized response preserves the stored scene until administrative revocation is confirmed', async ({ page }) => {
  const cached = playerContext();
  await seedLastKnownGood(page, cached);
  await installFailingWebSocket(page);
  await page.route('**/api/device/session', (route) => route.fulfill({
    status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized' })
  }));
  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1);
  await expect(page.locator('[data-tv-player]')).not.toHaveClass(/is-hidden/);
  const lkg = await page.evaluate(async () => (await import('/js/player/player-store.js')).loadLastKnownGood());
  expect(lkg?.revision).toBe(cached.revision);
});

test('confirmed revoked TV session clears Last Known Good and returns to pairing', async ({ page }) => {
  await seedLastKnownGood(page, playerContext());
  await installFailingWebSocket(page);
  await page.route('**/api/device/session', (route) => route.fulfill({
    status: 401, contentType: 'application/json',
    headers: { 'X-MIRA-Device-Revoked': '1' },
    body: JSON.stringify({ error: 'device revoked' })
  }));
  await page.goto('/player');
  await expect(page.locator('[data-activation-view]')).not.toHaveClass(/is-hidden/);
  await expect(page.getByRole('button', { name: 'Показать QR-код' })).toBeVisible();
  const lkg = await page.evaluate(async () => (await import('/js/player/player-store.js')).loadLastKnownGood());
  expect(lkg).toBeNull();
});

test('failed WebSocket reconnects never starve the rare REST fallback', async ({ page }) => {
  await installFailingWebSocket(page, { accelerateTimers: true });
  await mockAuthorizedSession(page);
  const context = playerContext({ fallbackMs: 60_000 });
  let deltaRequests = 0;
  await page.route('**/api/device/player-delta', async (route) => {
    deltaRequests += 1;
    const body = deltaRequests === 1 ? { full_snapshot_required: true, context } : { schema_version: 7, revision: context.revision, hashes: context.hashes, changed: {}, unchanged: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1);
  await expect.poll(() => deltaRequests, { timeout: 4000 }).toBeGreaterThanOrEqual(2);
});

test('unchanged delta leaves the already rendered vector menu untouched', async ({ page }) => {
  await installFailingWebSocket(page, { accelerateTimers: true });
  await mockAuthorizedSession(page);
  const context = playerContext({ fallbackMs: 60_000 });
  let deltaRequests = 0;
  await page.route('**/api/device/player-delta', async (route) => {
    deltaRequests += 1;
    const body = deltaRequests === 1 ? { full_snapshot_required: true, context } : { schema_version: 7, revision: context.revision, hashes: context.hashes, changed: {}, unchanged: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/player');
  const menu = menuVector(page);
  await expect(menu).toHaveCount(1);
  await menu.evaluate((node) => { node.dataset.identityProbe = 'same-vector'; });
  await expect.poll(() => deltaRequests, { timeout: 4000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('[data-player-menu-layer] svg.menu-table-svg[data-identity-probe="same-vector"]')).toHaveCount(1);
});

test('menu-only delta does not recreate an unchanged generic scene media node', async ({ page }) => {
  await installFailingWebSocket(page, { accelerateTimers: true });
  await mockAuthorizedSession(page);
  const scene = {
    version: 1,
    elements: [{
      id: 'stable-media', type: 'image', enabled: true,
      x: 1500, y: 300, width: 240, height: 180, z_index: 10, opacity: 1, rotation_deg: 0,
      media: { source_url: '/site-assets/scene/test.png', fit: 'contain', position_x_percent: 50, position_y_percent: 50 }
    }]
  };
  const first = playerContext({ revision: 'revision-a', hashSuffix: 'a', scene, fallbackMs: 60_000 });
  const secondHashes = { ...first.hashes, menu: 'menu-b-012345678901234567890123456789' };
  let deltaRequests = 0;
  await page.route('**/site-assets/scene/test.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') }));
  await page.route('**/api/device/player-delta', async (route) => {
    deltaRequests += 1;
    const body = deltaRequests === 1 ? { full_snapshot_required: true, context: first } : {
      schema_version: 7, revision: 'revision-b', render_revision: 2, hashes: secondHashes,
      changed: { menu: { draft: { rows: [], settings: { background_color: '#111827' }, revision: 2 }, products: [], packaging: [] } }, unchanged: false
    };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto('/player');
  const media = page.locator('[data-scene-element-id="stable-media"] img');
  await expect(media).toHaveCount(1);
  await media.evaluate((node) => { node.dataset.identityProbe = 'same-media'; });
  await expect.poll(() => deltaRequests, { timeout: 4000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('[data-scene-element-id="stable-media"] img[data-identity-probe="same-media"]')).toHaveCount(1);
});
test('first boot keeps LKG empty until critical background recovers', async ({ page }) => {
  await installFailingWebSocket(page);
  await page.route('**/api/device/session', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ device_key: 'mira-device-key-first-boot-1234567890', screen_id: 17 })
  }));

  const context = playerContext({ revision: 'revision-first-boot', hashSuffix: 'first-boot' });
  context.draft.settings.background_color = '#264653';
  context.draft.settings.background_image_url = '/site-assets/backgrounds/critical-missing.png';
  context.content_manifest = contentManifest(context.revision, context.draft, context.scene);

  const diagnostics = [];
  let backgroundReady = false;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  await page.route('**/site-assets/backgrounds/critical-missing.png', (route) =>
    backgroundReady
      ? route.fulfill({ status: 200, contentType: 'image/png', body: png })
      : route.fulfill({ status: 503, body: 'unavailable' })
  );
  await page.route('**/api/device/player-delta', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ full_snapshot_required: true, context })
  }));
  await page.route('**/api/device/player-logs', async (route) => {
    const payload = route.request().postDataJSON();
    diagnostics.push(...(payload?.events || []));
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 1000000 }) });
  });

  await page.goto('/player');
  await expect.poll(() => diagnostics.some((event) =>
    event.type === 'sync.failed' && event.data?.phase === 'critical-assets'
  ), { timeout: 10000 }).toBe(true);
  await expect(menuVector(page)).toHaveCount(0);
  expect(await page.evaluate(async () => (await import('/js/player/player-store.js')).loadLastKnownGood())).toBeNull();

  backgroundReady = true;
  await expect(menuVector(page)).toHaveCount(1, { timeout: 12000 });
  await expect(page.locator('[data-player-stage]')).toHaveCSS('background-color', 'rgb(38, 70, 83)');
  await expect.poll(() => page.evaluate(async () => {
    const lkg = await (await import('/js/player/player-store.js')).loadLastKnownGood();
    return lkg?.revision || '';
  })).toBe(context.revision);
});

test('failed critical background never replaces the previous Last Known Good state', async ({ page }) => {
  const previous = playerContext({ revision: 'revision-lkg', hashSuffix: 'lkg' });
  previous.draft.settings.background_color = '#123456';
  const candidate = playerContext({ revision: 'revision-candidate', hashSuffix: 'candidate' });
  candidate.draft = { rows: [], revision: 2, settings: { background_color: '#dc2626', background_image_url: '/site-assets/backgrounds/critical-missing.png' } };
  candidate.content_manifest = contentManifest(candidate.revision, candidate.draft, candidate.scene);
  await seedLastKnownGood(page, previous);
  await installFailingWebSocket(page);
  await mockAuthorizedSession(page);
  let deltaRequests = 0;
  await page.route('**/site-assets/backgrounds/critical-missing.png', (route) => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.route('**/api/device/player-delta', (route) => {
    deltaRequests += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ full_snapshot_required: true, context: candidate }) });
  });
  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1);
  await expect.poll(() => deltaRequests).toBeGreaterThanOrEqual(1);
  await expect(page.locator('[data-player-stage]')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  const lkg = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    return store.loadLastKnownGood();
  });
  expect(lkg?.revision).toBe('revision-lkg');
  expect(lkg?.context?.draft?.settings?.background_color).toBe('#123456');
  expect(lkg?.context?.draft?.settings?.background_image_url || '').toBe('');
});


test('failed critical scene image never replaces the previous Last Known Good state', async ({ page }) => {
  const previous = playerContext({ revision: 'revision-scene-lkg', hashSuffix: 'scene-lkg' });
  previous.draft.settings.background_color = '#123456';
  const candidate = playerContext({
    revision: 'revision-scene-candidate',
    hashSuffix: 'scene-candidate',
    scene: {
      version: 1,
      elements: [{
        id: 'critical-image',
        type: 'image',
        enabled: true,
        x: 100,
        y: 100,
        width: 400,
        height: 300,
        z_index: 2,
        opacity: 1,
        rotation_deg: 0,
        media: { source_url: '/site-assets/scene/critical-missing.png', fit: 'contain', position_x_percent: 50, position_y_percent: 50 }
      }]
    }
  });
  await seedLastKnownGood(page, previous);
  await installFailingWebSocket(page);
  await mockAuthorizedSession(page);
  await page.route('**/site-assets/scene/critical-missing.png', (route) => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.route('**/api/device/player-delta', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ full_snapshot_required: true, context: candidate })
  }));

  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1);
  await expect(page.locator('[data-player-stage]')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  await expect(page.locator('[data-scene-element-id="critical-image"]')).toHaveCount(0);
  const lkg = await page.evaluate(async () => {
    const store = await import('/js/player/player-store.js');
    return store.loadLastKnownGood();
  });
  expect(lkg?.revision).toBe('revision-scene-lkg');
});

test('runtime app_version mismatch updates Service Worker and reloads only once per target version', async ({ page }) => {
  await page.addInitScript(() => {
    const activeWorker = new EventTarget();
    activeWorker.state = 'activated';
    activeWorker.postMessage = () => undefined;

    const registration = {
      active: activeWorker,
      installing: null,
      waiting: null,
      async update() {
        const count = Number(sessionStorage.getItem('__miraTestSwUpdates') || 0) + 1;
        sessionStorage.setItem('__miraTestSwUpdates', String(count));
        const worker = new EventTarget();
        worker.state = 'installing';
        worker.postMessage = () => undefined;
        this.installing = worker;
        setTimeout(() => {
          worker.state = 'activated';
          this.active = worker;
          this.installing = null;
          worker.dispatchEvent(new Event('statechange'));
        }, 20);
        return this;
      }
    };

    const serviceWorker = new EventTarget();
    serviceWorker.controller = activeWorker;
    serviceWorker.ready = Promise.resolve(registration);
    serviceWorker.register = async () => registration;
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  });
  await installFailingWebSocket(page);
  await mockAuthorizedSession(page);

  const context = playerContext();
  context.app_version = '1.10.3';
  context.hashes.runtime = 'runtime-next-version-012345678901234567890123456789';

  await page.route('**/api/device/player-delta', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ full_snapshot_required: true, context })
  }));

  await page.goto('/player').catch (() => undefined);
  await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('__miraTestSwUpdates') || 0)), { timeout: 5000 }).toBe(1);
  await expect(menuVector(page)).toHaveCount(1, { timeout: 5000 });
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('mira-tv.player-reload-version.v1'))).toBe('1.10.3');
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => Number(sessionStorage.getItem('__miraTestSwUpdates') || 0))).toBe(1);
});

test('silently stale OPEN WebSocket cannot block automatic HTTP recovery of the displayed scene', async ({ page }) => {
  await page.addInitScript(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay = 0, ...args) =>
      nativeSetTimeout(callback, Number(delay) >= 600_000 ? 250 : delay, ...args);
    class SilentWebSocket extends EventTarget {
      static OPEN = 1;
      constructor() {
        super();
        this.readyState = 0;
        nativeSetTimeout(() => {
          this.readyState = SilentWebSocket.OPEN;
          this.dispatchEvent(new Event('open'));
        }, 10);
      }
      close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
      send() {}
    }
    Object.defineProperty(window, 'WebSocket', { configurable: true, value: SilentWebSocket });
  });
  await mockAuthorizedSession(page);
  const oldScene = { ...playerContext(), app_version: '1.18.27' };
  const newScene = { ...playerContext({ revision: 'revision-recovered', hashSuffix: 'recovered' }), app_version: '1.18.27' };
  let state = 'initial';
  let requestCount = 0;
  await page.route('**/api/device/player-delta', (route) => {
    requestCount += 1;
    if (state === 'lost') return route.fulfill({ status: 503, body: 'server unavailable' });
    if (state === 'restored') return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ full_snapshot_required: true, context: newScene })
    });
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(requestCount === 1
        ? { full_snapshot_required: true, context: oldScene }
        : { schema_version: 7, revision: oldScene.revision, hashes: oldScene.hashes, changed: {}, unchanged: true })
    });
  });
  await page.goto('/player');
  await expect(menuVector(page)).toHaveCount(1, { timeout: 5000 });
  state = 'lost';
  await expect(page.locator('[data-player-message]')).not.toHaveClass(/is-hidden/, { timeout: 5000 });
  await expect(menuVector(page)).toHaveCount(1);
  state = 'restored';
  await expect.poll(() => page.evaluate(async () =>
    (await (await import('/js/player/player-store.js')).loadLastKnownGood())?.revision
  ), { timeout: 7000 }).toBe('revision-recovered');
  await expect(page.locator('[data-player-message]')).toHaveClass(/is-hidden/, { timeout: 5000 });
  await expect(menuVector(page)).toHaveCount(1);
});

test('expired TV session offers re-pairing without clearing browser data or hiding the LKG scene', async ({ page }) => {
  const cached = playerContext({ revision: 'revision-retained' });
  await seedLastKnownGood(page, cached);
  await page.evaluate(() => localStorage.setItem('mira-tv.device-key.v1', 'mira-device-key-1234567890'));
  await installFailingWebSocket(page);
  await page.route('**/api/device/session', (route) => route.fulfill({
    status: 401, contentType: 'application/json', body: '{"authorized":false}'
  }));
  await page.route('**/api/device/player-delta', (route) => route.fulfill({
    status: 401, contentType: 'application/json', body: '{"authorized":false}'
  }));
  await page.goto('/player');
  const indicator = page.locator('[data-player-message]');
  await expect(menuVector(page)).toHaveCount(1);
  await expect(indicator).toHaveClass(/is-reauthorization-required/, { timeout: 4000 });
  await expect(page.locator('[data-tv-player]')).not.toHaveClass(/is-hidden/);
  const initial = await page.evaluate(async () =>
    (await (await import('/js/player/player-store.js')).loadLastKnownGood())?.revision
  );
  expect(initial).toBe('revision-retained');
  await indicator.click();
  await expect(page.locator('[data-activation-view]')).not.toHaveClass(/is-hidden/);
  await expect(page.getByRole('button', { name: 'Показать QR-код' })).toBeVisible();
  const stored = await page.evaluate(async () => ({
    revision: (await (await import('/js/player/player-store.js')).loadLastKnownGood())?.revision,
    deviceKey: localStorage.getItem('mira-tv.device-key.v1')
  }));
  expect(stored).toEqual({ revision: 'revision-retained', deviceKey: 'mira-device-key-1234567890' });
});
