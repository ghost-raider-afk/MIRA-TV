import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('an authorized Player starts WebSocket while Service Worker asset staging is stalled', async ({ page }) => {
  await page.addInitScript(() => {
    window.__miraTransportAttempts = 0;
    window.__miraAssetStageStarted = false;

    const active = {
      postMessage(message, ports) {
        if (message?.type === 'mira:player-cache-capabilities') {
          ports?.[0]?.postMessage({ ok: true, local_first: true, protocol: 1 });
        } else if (message?.type === 'mira:player-stage-assets') {
          window.__miraAssetStageStarted = true;
          // Reproduce a frozen old Chromium Service Worker: no reply.
        }
      }
    };
    const worker = new EventTarget();
    worker.controller = active;
    worker.getRegistration = async () => ({ active });
    worker.register = async () => ({ active });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });

    class FakeWebSocket extends EventTarget {
      static OPEN = 1;
      constructor() {
        super();
        this.readyState = 0;
        window.__miraTransportAttempts += 1;
        setTimeout(() => {
          if (this.readyState !== 0) return;
          this.readyState = 1;
          this.dispatchEvent(new Event('open'));
        }, 10);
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
    schema_version: 7, revision: 'revision-test', hashes: {},
    screen: { id: 17, name: 'ТВ 17', resolution: '1920x1080', location_id: 3 },
    draft: { rows: [], settings: { background_color: '#101828' }, revision: 1 },
    products: [], packaging: [], scene: { version: 1, elements: [] },
    content_manifest: { version: 1, revision: 'revision-test', assets: [] },
    app_version: '1.18.28', fallback_poll_interval_ms: 60_000
  };
  await page.route('**/api/device/session', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ device_key: 'mira-device-key-valid-session-12345', screen_id: 17 })
  }));
  await page.route('**/api/device/player-delta', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ full_snapshot_required: true, context })
  }));
  await page.route('**/api/device/player-logs', (route) => route.fulfill({
    status: 202, contentType: 'application/json', body: JSON.stringify({ accepted_through: 100000 })
  }));
  await page.goto('/player');
  await expect.poll(() => page.evaluate(() => window.__miraAssetStageStarted), { timeout: 5000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__miraTransportAttempts), { timeout: 3000 }).toBeGreaterThanOrEqual(1);
  // A hung cache update must not prevent the monitor becoming reachable.
});
