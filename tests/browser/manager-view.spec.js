import { test, expect } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:8080';
const adminPassword = process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!';

async function login(page, username, password, expectedPath) {
  await page.goto('/signin');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await Promise.all([
    page.waitForURL((url) => url.pathname === expectedPath),
    page.getByRole('button', { name: /войти/i }).click()
  ]);
}

async function createScreen(adminPage, locationId) {
  const response = await adminPage.request.post(`/api/locations/${locationId}/screens`, { data: {} });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function publishScreen(adminPage, screen) {
  const editorResponse = await adminPage.request.get(`/api/screens/${screen.id}/editor`);
  expect(editorResponse.ok()).toBeTruthy();
  const editor = await editorResponse.json();
  const response = await adminPage.request.put(`/api/screens/${screen.id}/draft`, {
    data: {
      revision: editor.draft.revision,
      rows: editor.draft.rows,
      settings: editor.draft.settings,
      screen: {
        location_id: screen.location_id,
        name: screen.name,
        resolution: screen.resolution,
        status: 'published',
        active: true
      }
    }
  });
  expect(response.ok()).toBeTruthy();
  const saved = await response.json();
  expect(saved.screen.status).toBe('published');
  return saved.screen;
}

test('manager uses the common sign-in and can inspect every saved active screen without edit access', async ({ browser }) => {
  const adminContext = await browser.newContext({ baseURL });
  const managerContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const adminPage = await adminContext.newPage();
  const managerPage = await managerContext.newPage();
  let screenshotRequests = 0;
  await managerPage.route('**/api/manager/screens/*/preview', (route) => {
    screenshotRequests += 1;
    return route.abort();
  });

  const stamp = Date.now();
  const managerUsername = `manager-${stamp}`;
  const initialPassword = 'Manager-Create1!';
  const managerPassword = 'Manager-View2!';
  let locationId = null;
  let excludedLocationId = null;
  const screenIds = [];

  try {
    await login(adminPage, 'admin', adminPassword, '/');

    const locationResponse = await adminPage.request.post('/api/locations', {
      data: { name: `Manager View ${stamp}`, address: 'Контрольная точка', active: true }
    });
    expect(locationResponse.ok()).toBeTruthy();
    const location = await locationResponse.json();
    locationId = location.id;

    const published = await createScreen(adminPage, locationId);
    screenIds.push(published.id);
    const draft = await createScreen(adminPage, locationId);
    screenIds.push(draft.id);
    await publishScreen(adminPage, published);

    // Hold hydration so the early-interaction race is exercised deterministically.
    let releaseSettingsContext;
    const settingsContextReady = new Promise((resolve) => { releaseSettingsContext = resolve; });
    await adminPage.route('**/api/session/context', async (route) => {
      await settingsContextReady;
      await route.continue();
    }, { times: 1 });
    try {
      await adminPage.goto('/settings');
      await expect(adminPage.locator('#manager-create-username')).toBeDisabled();
      await expect(adminPage.locator('#manager-create-password')).toBeDisabled();
      await expect(adminPage.locator('#manager-create-submit')).toBeDisabled();
    } finally {
      releaseSettingsContext();
    }
    await expect(adminPage.locator('#manager-create-form')).toHaveAttribute('data-hydrated', 'true');
    await expect(adminPage.locator('#manager-create-form')).toBeVisible();
    await adminPage.locator('#manager-create-username').fill(managerUsername);
    await adminPage.locator('#manager-create-password').fill(initialPassword);
    await adminPage.locator('#manager-create-submit').click();

    const managerRow = adminPage.locator(`[data-manager-username="${managerUsername}"]`);
    await expect(managerRow).toBeVisible();
    await managerRow.getByLabel(`Новый пароль менеджера ${managerUsername}`).fill(managerPassword);
    await managerRow.getByRole('button', { name: 'Сменить пароль' }).click();
    await expect(adminPage.locator('#manager-settings-message')).toContainText('Активные сессии завершены');

    await login(managerPage, managerUsername, managerPassword, '/manager');
    const defaultAccess = await managerPage.request.get('/api/manager/access');
    expect(defaultAccess.ok()).toBeTruthy();
    expect(await defaultAccess.json()).toMatchObject({
      all_locations: false, catalog_enabled: false, location_ids: []
    });
    expect(await (await managerPage.request.get('/api/manager/overview')).json()).toEqual([]);
    expect((await managerPage.request.get('/api/manager/catalog')).status()).toBe(403);
    expect((await managerPage.request.get(`/api/manager/screens/${published.id}/context`)).status()).toBe(404);

    await managerRow.getByText('Все торговые точки').click();
    await managerRow.getByText('Показывать каталог продукции и тары').click();
    await managerRow.getByRole('button', { name: 'Сохранить доступ' }).click();
    await expect(adminPage.locator('#manager-settings-message')).toContainText('сохранён');
    await managerPage.reload();

    await expect(managerPage.locator('.ui-rail')).toHaveCount(0);
    await expect(managerPage.locator('.ui-context')).toHaveCount(0);
    await expect(managerPage.locator('.manager-brand span')).toHaveCount(0);
    await expect(managerPage.locator('body')).not.toContainText('Контроль сохранённых экранов');
    await expect(managerPage.locator('body')).not.toContainText('Все сохранённые экраны, включая неопубликованные. Изменение настроек недоступно.');
    await expect(managerPage.locator('#manager-locations')).toContainText(location.name);

    const locationGroup = managerPage.locator('.manager-location').filter({ hasText: location.name });
    await expect(locationGroup).toHaveCount(1);
    const toggle = locationGroup.locator('.manager-location-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(locationGroup.locator('[data-manager-screen-id]')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const cards = locationGroup.locator('[data-manager-screen-id]');
    await expect(cards).toHaveCount(2);
    await expect(locationGroup.locator('.manager-location-count')).toHaveText('2 телевизора');
    await expect(locationGroup.locator(`[data-manager-screen-id="${published.id}"]`)).toContainText(published.name);
    await expect(locationGroup.locator(`[data-manager-screen-id="${draft.id}"]`)).toContainText(draft.name);
    await expect(locationGroup.locator(`[data-manager-screen-id="${published.id}"] svg.menu-table-svg`)).toHaveCount(1, { timeout: 5000 });
    await expect(locationGroup.locator(`[data-manager-screen-id="${draft.id}"] svg.menu-table-svg`)).toHaveCount(1, { timeout: 5000 });

    const forbiddenScreens = await managerPage.request.get('/api/screens');
    expect(forbiddenScreens.status()).toBe(403);
    const forbiddenWrite = await managerPage.request.post('/api/locations', {
      data: { name: 'Forbidden manager write', address: '', active: true }
    });
    expect(forbiddenWrite.status()).toBe(403);
    const savedDraft = await managerPage.request.get(`/api/manager/screens/${draft.id}/context`);
    expect(savedDraft.status()).toBe(200);
    const draftContext = await savedDraft.json();
    expect(draftContext.screen.id).toBe(draft.id);
    expect(draftContext.screen.status).toBe('draft');

    await managerPage.goto('/settings');
    await expect(managerPage).toHaveURL(/\/manager$/);
    await expect(managerPage.locator('#manager-create-form')).toHaveCount(0);
    await locationGroup.locator('.manager-location-toggle').click();

    await managerPage.locator(`[data-manager-screen-id="${published.id}"]`).click();
    const fullscreen = managerPage.locator('#manager-fullscreen');
    const previous = managerPage.getByRole('button', { name: 'Предыдущий телевизор' });
    const next = managerPage.getByRole('button', { name: 'Следующий телевизор' });
    await expect(fullscreen).not.toHaveClass(/is-hidden/);
    await expect(managerPage.locator('#manager-fullscreen-stage svg.menu-table-svg')).toHaveCount(1, { timeout: 5000 });
    await expect(managerPage.locator('#manager-fullscreen-title')).toHaveText(published.name);
    await expect(previous).toBeVisible();
    await expect(next).toBeVisible();
    // Check actual fullscreen controls at each viewport size without resizing
    // a fullscreen browser window (Chromium rejects Browser.setWindowBounds).
    const checkArrowGeometry = async (width) => {
      for (const [button, glyph] of [[previous, '‹'], [next, '›']]) {
        await expect(button.locator('span')).toHaveText(glyph);
        const geometry = await button.evaluate((control) => {
          const body = control.getBoundingClientRect();
          const label = control.querySelector('span').getBoundingClientRect();
          return {
            width: body.width, height: body.height,
            size: getComputedStyle(control).fontSize,
            offsetX: ((label.left + label.right) - (body.left + body.right)) / 2,
            offsetY: ((label.top + label.bottom) - (body.top + body.bottom)) / 2
          };
        });
        expect(geometry.width).toBe(width <= 900 ? 52 : 64);
        expect(geometry.height).toBe(width <= 900 ? 74 : 90);
        expect(geometry.size).toBe(width <= 900 ? '60px' : '78px');
        expect(Math.abs(geometry.offsetX)).toBeLessThanOrEqual(1);
        expect(geometry.offsetY).toBeLessThan(-3);
        expect(geometry.offsetY).toBeGreaterThan(-8);
      }
    };
    await checkArrowGeometry(1440);

    await next.click();
    await expect(managerPage.locator('#manager-fullscreen-title')).toHaveText(draft.name);
    await expect(managerPage.locator('#manager-fullscreen-stage svg.menu-table-svg')).toHaveCount(1, { timeout: 5000 });

    await managerPage.keyboard.press('ArrowLeft');
    await expect(managerPage.locator('#manager-fullscreen-title')).toHaveText(published.name);

    await managerPage.keyboard.press('ArrowRight');
    await expect(managerPage.locator('#manager-fullscreen-title')).toHaveText(draft.name);
    expect(screenshotRequests).toBe(0);
    await managerPage.locator('#manager-fullscreen-close').click();
    await managerPage.setViewportSize({ width: 390, height: 844 });
    await managerPage.locator(`[data-manager-screen-id="${published.id}"]`).click();
    await expect(fullscreen).not.toHaveClass(/is-hidden/);
    await checkArrowGeometry(390);
    await managerPage.locator('#manager-fullscreen-close').click();
    await locationGroup.getByRole('button', { name: /свернуть/i }).click();
    await expect(locationGroup.locator('[data-manager-screen-id]')).toHaveCount(0);
    await expect(managerPage.locator('.manager-screen-stage img')).toHaveCount(0);

    await managerPage.setViewportSize({ width: 390, height: 844 });
    await locationGroup.locator('.manager-location-toggle').click();
    await expect(locationGroup.locator('[data-manager-screen-id]')).toHaveCount(2);
    const horizontalOverflow = await managerPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(horizontalOverflow).toBe(false);
    await locationGroup.locator('.manager-location-toggle').click();

    // A late response from an earlier expansion must not overwrite the new preview cache.
    let releaseOld;
    let markOldStarted;
    const oldStarted = new Promise((resolve) => { markOldStarted = resolve; });
    const oldGate = new Promise((resolve) => { releaseOld = resolve; });
    let contextRequests = 0;
    const contextPattern = `**/api/manager/screens/${draft.id}/context`;
    await managerPage.route(contextPattern, async (route) => {
      contextRequests += 1;
      if (contextRequests === 1) {
        const original = await route.fetch();
        const stale = await original.json();
        stale.screen.resolution = '640×480';
        markOldStarted();
        await oldGate;
        await route.fulfill({ response: original, json: stale });
      } else {
        await route.continue();
      }
    });
    await locationGroup.locator('.manager-location-toggle').click();
    await oldStarted;
    await locationGroup.locator('.manager-location-toggle').click();
    await locationGroup.locator('.manager-location-toggle').click();
    await expect(locationGroup.locator(`[data-manager-screen-id="${draft.id}"] svg.menu-table-svg`)).toHaveCount(1);
    const lateResponse = managerPage.waitForResponse((response) =>
      response.url().includes(`/api/manager/screens/${draft.id}/context`) && response.ok()
    );
    releaseOld();
    await lateResponse;
    await managerPage.waitForTimeout(30);
    await locationGroup.locator(`[data-manager-screen-id="${draft.id}"]`).click();
    const originalWidth = Number(String(draft.resolution).match(/\d+/)?.[0]) || 1920;
    await expect(managerPage.locator('#manager-fullscreen-stage .player-scene-stage'))
      .toHaveAttribute('data-scene-viewport-width', String(originalWidth));
    await managerPage.locator('#manager-fullscreen-close').click();
    await locationGroup.locator('.manager-location-toggle').click();
    await managerPage.unroute(contextPattern);

    // The existing access UI must let an admin select exact points, not only all/none.
    const otherLocationResponse = await adminPage.request.post('/api/locations', {
      data: { name: `Excluded Manager Point ${stamp}`, address: 'Hidden to manager', active: true }
    });
    expect(otherLocationResponse.status()).toBe(201);
    const excludedLocation = await otherLocationResponse.json();
    excludedLocationId = excludedLocation.id;
    const excludedScreen = await createScreen(adminPage, excludedLocationId);
    screenIds.push(excludedScreen.id);

    await adminPage.goto('/settings');
    const permissions = adminPage.locator(`[data-manager-username="${managerUsername}"]`);
    await expect(permissions.getByText('Какие торговые точки показывать менеджеру')).toBeVisible();
    await permissions.getByRole('checkbox', { name: 'Все торговые точки', exact: true }).uncheck();
    const assigned = permissions.locator('.manager-access-locations label').filter({ hasText: location.name });
    const excluded = permissions.locator('.manager-access-locations label').filter({ hasText: excludedLocation.name });
    await assigned.locator('input[type="checkbox"]').check();
    await excluded.locator('input[type="checkbox"]').uncheck();
    await expect(permissions.locator('.manager-access-location-summary')).toContainText('Выбрано 1 из');
    await permissions.getByRole('button', { name: 'Сохранить доступ' }).click();
    const granted = await managerPage.request.get('/api/manager/access');
    expect(await granted.json()).toMatchObject({ all_locations: false, location_ids: [Number(locationId)] });
    await managerPage.reload();
    await expect(managerPage.locator('.manager-location').filter({ hasText: location.name })).toHaveCount(1);
    await expect(managerPage.locator('.manager-location').filter({ hasText: excludedLocation.name })).toHaveCount(0);
    expect((await managerPage.request.get(`/api/manager/screens/${excludedScreen.id}/context`)).status()).toBe(404);

    const restrict = await adminPage.request.put(`/api/admin/managers/${managerUsername}/access`, {
      data: { all_locations: false, catalog_enabled: false, location_ids: [] }
    });
    expect(restrict.ok()).toBeTruthy();
    await managerPage.reload();
    await expect(managerPage.locator('.manager-location')).toHaveCount(0);
    await expect(managerPage.locator('#manager-catalog-list')).toBeHidden();
    expect((await managerPage.request.get('/api/manager/catalog')).status()).toBe(403);
    expect((await managerPage.request.get(`/api/manager/screens/${published.id}/context`)).status()).toBe(404);
    expect((await managerPage.request.get(`/api/manager/screens/${draft.id}/weather`)).status()).toBe(404);
    expect((await managerPage.request.get('/api/manager/proposals')).status()).toBe(200);
  } finally {
    await managerContext.close();
    if (adminPage.isClosed() === false) {
      await adminPage.request.delete(`/api/admin/managers/${encodeURIComponent(managerUsername)}`).catch (() => undefined);
      for (const id of screenIds) await adminPage.request.delete(`/api/screens/${id}`).catch (() => undefined);
      if (locationId) await adminPage.request.delete(`/api/locations/${locationId}`).catch (() => undefined);
      if (excludedLocationId) await adminPage.request.delete(`/api/locations/${excludedLocationId}`).catch (() => undefined);
    }
    await adminContext.close();
  }
});
