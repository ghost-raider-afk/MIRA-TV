import { test, expect } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:8080';

async function login(page) {
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByRole('button', { name: /войти/i }).click()
  ]);
}

function textScene(value) {
  return {
    version: 1,
    elements: [{
      id: 'live-e2e-text',
      type: 'text',
      enabled: true,
      x: 1280, y: 80, width: 560, height: 160,
      z_index: 10, opacity: 1, rotation_deg: 0,
      text: {
        runs: [{
          value,
          font_family: 'system-sans',
          font_size_px: 64,
          font_weight: 800,
          color: '#FFFFFF',
          text_transform: 'none'
        }],
        paragraph: { align: 'center', vertical_align: 'center', wrap: true },
        effects: { fill: { enabled: true, mode: 'solid', color: '#FFFFFF', opacity: 1 } }
      }
    }]
  };
}

test('admin scene save reaches live Player delta and updates keyed generic DOM', async ({ browser }) => {
  const adminContext = await browser.newContext({ baseURL });
  const tvContext = await browser.newContext({ baseURL, viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
  const adminPage = await adminContext.newPage();
  const tvPage = await tvContext.newPage();
  let locationId = null;
  let screenId = null;

  await tvPage.addInitScript(() => {
    window.__miraRealtimeConnected = false;
    window.addEventListener('mira:player-realtime-connected', () => { window.__miraRealtimeConnected = true; });
  });

  try {
    await login(adminPage);
    const stamp = Date.now();

    const locationResponse = await adminPage.request.post('/api/locations', {
      data: { name: `Player E2E ${stamp}`, address: '', active: true }
    });
    expect(locationResponse.status()).toBe(201);
    const location = await locationResponse.json();
    locationId = location.id;

    const screenResponse = await adminPage.request.post(`/api/locations/${locationId}/screens`, { data: {} });
    expect(screenResponse.status()).toBe(201);
    const screen = await screenResponse.json();
    screenId = screen.id;

    const activationResponse = await tvPage.request.post('/api/device/activations', {
      data: { device_key: `mira-e2e-player-${stamp}` }
    });
    expect(activationResponse.ok()).toBeTruthy();
    const activation = await activationResponse.json();

    const authorizeResponse = await adminPage.request.post('/api/device-admin/authorize', {
      data: { activation_id: activation.activation_id, screen_id: screenId }
    });
    expect(authorizeResponse.ok()).toBeTruthy();

    const journalResponse = await adminPage.request.get('/api/notifications/events?limit=500&category=tv&q=' + encodeURIComponent(location.name));
    expect(journalResponse.ok()).toBe(true);
    const journalEntry = (await journalResponse.json()).items.find(event =>
      event.action==='device.authorized' && String(event.entity_id)===String(screenId));
    expect(journalEntry).toBeTruthy();
    expect(journalEntry.metadata).toMatchObject({location_name:location.name, screen_name:screen.name});
    expect(String(journalEntry.metadata.location_id)).toBe(String(locationId));
    expect(journalEntry.message).toContain('ID монитора: '+screenId);
    await adminPage.goto('/events');
    await adminPage.locator('#event-filter-query').fill(location.name);
    const eventLink=adminPage.getByRole('link',{name:'Открыть монитор ID '+screenId});
    await expect(eventLink).toHaveCount(1);
    await eventLink.click();
    await expect(adminPage.locator('.screen-tv-management-dialog')).toBeVisible();
    await expect(adminPage.locator('[data-tv-management-location]')).toHaveText(location.name);
    await adminPage.locator('[data-tv-management-cancel]').click();

    const pollResponse = await tvPage.request.get(`/api/device/activations/${activation.activation_id}/status`, {
      headers: { 'x-device-activation-secret': activation.poll_secret }
    });
    expect(pollResponse.ok()).toBeTruthy();
    expect((await pollResponse.json()).status).toBe('authorized');

    await tvPage.goto('/player');
    await expect(tvPage.locator('[data-tv-player]')).toBeVisible({ timeout: 5000 });
    const menu = tvPage.locator('[data-player-menu-layer] svg.menu-table-svg');
    await expect(menu).toHaveCount(1);
    await menu.evaluate((node) => { node.dataset.identityProbe = 'stable-menu'; });
    await expect.poll(() => tvPage.evaluate(() => window.__miraRealtimeConnected === true), { timeout: 5000 }).toBe(true);

    const metricResponse = await tvPage.evaluate(async () => {
      const response = await fetch('/api/device/metrics', {
        method:'POST',
        credentials:'same-origin',
        headers:{ 'content-type':'application/json' },
        body:JSON.stringify({
          sampled_at:new Date().toISOString(),
          fps_avg:48.5,
          player_load_percent:12.3,
          js_heap_used_bytes:128974848,
          device_memory_gb:4,
          hardware_concurrency:4,
          uptime_seconds:3600
        })
      });
      return { ok:response.ok, status:response.status };
    });
    expect(metricResponse).toEqual({ ok:true, status:202 });

    // Real PostgreSQL: multiple events share one insert; a retry must not
    // duplicate or overwrite any event already accepted.
    const bootId = 'batch-e2e-' + stamp;
    const batch = [1,2,3].map(seq=>({
      seq, level:'info', type:'test.batch', data:{original:seq}
    }));
    for (const events of [batch, batch.map(event=>({...event,data:{original:999}}))]) {
      const uploaded = await tvPage.request.post('/api/device/player-logs', {
        data:{boot_id:bootId,events}
      });
      expect(uploaded.status()).toBe(202);
      expect((await uploaded.json()).accepted_through).toBe(3);
    }
    const history=await adminPage.request.get(`/api/device-admin/bindings/${screenId}/diagnostics?hours=24`);
    expect(history.ok()).toBe(true);
    const saved=(await history.json()).events.filter(event=>event.boot_id===bootId)
      .sort((a,b)=>a.seq-b.seq);
    expect(saved.map(event=>[event.seq,event.metadata.original])).toEqual([[1,1],[2,2],[3,3]]);

    const dashboardMetric = async () => {
      const response = await adminPage.request.get(`/api/overview?range=1h&screen_id=${screenId}`);
      const body = await response.json();
      return {
        ok:response.ok(),
        selected:Number(body?.selected_tv?.screen_id),
        metricScreen:Number(body?.player_metrics?.screen_id),
        points:Array.isArray(body?.player_metrics?.points) ? body.player_metrics.points.length : 0,
        lastMetric:body?.selected_tv?.last_metric_at || null
      };
    };
    await expect.poll(dashboardMetric, { timeout:5000 }).toMatchObject({
      ok:true,
      selected:Number(screenId),
      metricScreen:Number(screenId)
    });
    const metricState = await dashboardMetric();
    expect(metricState.points).toBeGreaterThan(0);
    expect(metricState.lastMetric).not.toBeNull();

    const tvNetworkState = async () => {
      const response = await adminPage.request.get('/api/device-admin/bindings?measure_ping=1');
      const binding = (await response.json()).find((item) => Number(item.screen_id) === Number(screenId));
      return {
        ok:response.ok(),
        online:binding?.online === true,
        preview:binding?.preview_available === true,
        previewUpdatedAt:String(binding?.preview_updated_at || ''),
        ping:Number(binding?.ping_ms),
        address:String(binding?.remote_address || '')
      };
    };
    await expect.poll(tvNetworkState, { timeout:10000 }).toMatchObject({
      ok:true,
      online:true,
      preview:true
    });
    const measured = await tvNetworkState();
    expect(measured.previewUpdatedAt).not.toBe('');
    expect(measured.ping).toBeGreaterThanOrEqual(0);
    expect(measured.address).not.toBe('');

    await adminPage.goto('/screens');
    const tvCard = adminPage.locator(`[data-tv-unit][data-screen-id="${screenId}"]`);
    await expect(tvCard).toBeVisible();
    await expect(tvCard).toContainText('Онлайн');
    await expect(tvCard).not.toContainText('связь есть');
    await expect(tvCard).toContainText('Последняя связь');
    await expect(tvCard).not.toContainText('Контент');
    await expect(tvCard).not.toContainText('IP-адрес');

    await tvCard.getByRole('button', { name:/Управление/ }).click();
    const managementDialog = adminPage.locator('.screen-tv-management-dialog');
    await expect(managementDialog).toBeVisible();
    await expect(managementDialog.locator('[data-tv-management-device]')).toContainText('IP-адрес');
    await expect(managementDialog.locator('.screen-tv-meta-row', { hasText:'Ping' }).locator('strong')).toContainText('мс');
    await managementDialog.locator('[data-tv-management-cancel]').click();

    const previewImage = tvCard.locator('.screen-tv-face img');
    await expect(previewImage).toHaveCount(1, { timeout:5000 });
    await previewImage.evaluate((node) => { node.dataset.identityProbe = 'stable-preview-img'; });
    const previewSrc = await previewImage.getAttribute('src');
    const previewRevision = (await tvNetworkState()).previewUpdatedAt;
    await adminPage.waitForTimeout(5200);
    await expect(tvCard.locator('.screen-tv-face img[data-identity-probe="stable-preview-img"]')).toHaveCount(1);
    expect(await previewImage.getAttribute('src')).toBe(previewSrc);
    expect((await tvNetworkState()).previewUpdatedAt).toBe(previewRevision);
    await expect(tvCard.locator('.screen-tv-face')).toHaveClass(/has-player-frame/, { timeout:5000 });
    await expect.poll(tvNetworkState, { timeout:5000 }).toMatchObject({
      ok:true,
      online:true,
      preview:true
    });

    await tvCard.locator('.screen-tv-card').click();
    const previewDialog = adminPage.locator('.screen-tv-preview-dialog');
    await expect(previewDialog).toBeVisible();
    await expect(previewDialog).not.toContainText('IP-адрес');
    await expect(previewDialog.locator('.screen-tv-face img')).toHaveCount(1);
    await expect(previewDialog.locator('.screen-tv-face')).toHaveClass(/has-player-frame/, { timeout:5000 });
    await expect.poll(tvNetworkState, { timeout:5000 }).toMatchObject({
      ok:true,
      online:true,
      preview:true
    });
    await adminPage.locator('.screen-tv-preview-close').click();

    const liveText = `LIVE-E2E-${stamp}`;
    await expect(tvPage.locator('[data-scene-element-id="live-e2e-text"]')).toHaveCount(0);

    const editorResponse = await adminPage.request.get(`/api/screens/${screenId}/editor`);
    expect(editorResponse.ok()).toBeTruthy();
    const editor = await editorResponse.json();

    const deltaPromise = tvPage.waitForResponse(async (response) => {
      if (!response.url().endsWith('/api/device/player-delta') || response.request().method() !== 'POST') return false;
      try {
        const body = await response.json();
        return body?.changed?.scene?.elements?.some((element) =>
          element.id === 'live-e2e-text' && element.text?.runs?.[0]?.value === liveText
        );
      } catch {
        return false;
      }
    }, { timeout: 10000 });

    const saveResponse = await adminPage.request.put(`/api/screens/${screenId}/draft`, {
      data: {
        revision: editor.draft.revision,
        rows: editor.draft.rows,
        settings: editor.draft.settings,
        scene: textScene(liveText)
      }
    });
    expect(saveResponse.ok()).toBeTruthy();

    const deltaResponse = await deltaPromise;
    const delta = await deltaResponse.json();
    expect(delta.schema_version).toBe(7);
    expect(delta.changed.scene.elements[0].id).toBe('live-e2e-text');

    const sceneNode = tvPage.locator('[data-scene-element-id="live-e2e-text"]');
    await expect(sceneNode.locator('[data-scene-text] span')).toHaveText(liveText, { timeout: 5000 });
    await sceneNode.evaluate((node) => { node.dataset.identityProbe = 'stable-scene-node'; });

    const updatedEditor = await (await adminPage.request.get(`/api/screens/${screenId}/editor`)).json();
    const updatedText = `${liveText}-2`;
    const secondDelta = tvPage.waitForResponse(async (response) => {
      if (!response.url().endsWith('/api/device/player-delta') || response.request().method() !== 'POST') return false;
      try {
        const body = await response.json();
        return body?.changed?.scene?.elements?.[0]?.text?.runs?.[0]?.value === updatedText;
      } catch { return false; }
    }, { timeout: 10000 });
    const secondSave = await adminPage.request.put(`/api/screens/${screenId}/draft`, {
      data: {
        revision: updatedEditor.draft.revision,
        rows: updatedEditor.draft.rows,
        settings: updatedEditor.draft.settings,
        scene: textScene(updatedText)
      }
    });
    expect(secondSave.ok()).toBeTruthy();
    await secondDelta;

    await expect(sceneNode.locator('[data-scene-text] span')).toHaveText(updatedText, { timeout: 5000 });
    await expect(tvPage.locator('[data-scene-element-id="live-e2e-text"][data-identity-probe="stable-scene-node"]')).toHaveCount(1);
    await expect(tvPage.locator('[data-player-menu-layer] svg.menu-table-svg[data-identity-probe="stable-menu"]')).toHaveCount(1);
  } finally {
    if (screenId) await adminPage.request.delete(`/api/device-admin/bindings/${screenId}`).catch(() => undefined);
    if (locationId) await adminPage.request.delete(`/api/locations/${locationId}`).catch(() => undefined);
    await tvContext.close();
    await adminContext.close();
  }
});
