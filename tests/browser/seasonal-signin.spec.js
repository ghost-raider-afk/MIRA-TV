import { test, expect } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:8080';
// CI Chromium uses software WebGL; the production fallback remains independent.
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });

async function seasonalConfig(page, enabled) {
  await page.route('**/api/public/config', async (route) => {
    const response = await route.fetch();
    const site = await response.json();
    await route.fulfill({ response, json: { ...site, signin_seasonal_enabled: enabled } });
  });
}

test('disabled seasonal sign-in retains the hydrated classic form and loads no seasonal assets', async ({ page }) => {
  const requested = [];
  page.on('request', request => {
    if (request.url().includes('/signin/seasonal/') || request.url().includes('/seasonal-signin.css')) requested.push(request.url());
  });
  await seasonalConfig(page, false);
  await page.goto('/signin');
  await expect(page.locator('html')).toHaveAttribute('data-signin-presentation', 'ready');
  await expect(page.locator('#signin-submit')).toBeEnabled();
  await expect(page.locator('.seasonal-signin')).toHaveCount(0);
  expect(requested).toEqual([]);
});

test('seasonal transition retains the entire decoration above the real sign-in card', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    window.seasonalDraws = 0;
    window.seasonalHidden = false;
    const draw = WebGLRenderingContext.prototype.drawArrays;
    WebGLRenderingContext.prototype.drawArrays = function(...args) {
      window.seasonalDraws++;
      return draw.apply(this, args);
    };
    Object.defineProperty(document, 'hidden', { get: () => window.seasonalHidden });
  });
  await seasonalConfig(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/signin');
  await expect(page.locator('body')).toHaveClass(/signin-seasonal-intro/);
  await page.clock.fastForward(19050);
  await expect(page.locator('body')).toHaveClass(/signin-seasonal-transition/);
  await page.clock.fastForward(1900);
  await expect(page.locator('body')).not.toHaveClass(/signin-seasonal-intro/);
  await expect(page.locator('#signin-submit')).toBeEnabled();
  for (const [width, height] of [[320, 568], [390, 844], [852, 393], [768, 1024], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => page.evaluate(() => {
      const tree = document.querySelector('.seasonal-signin').getBoundingClientRect();
      const card = document.querySelector('.signin-card').getBoundingClientRect();
      return Math.round(card.top - tree.bottom);
    })).toBeGreaterThanOrEqual(20);
    await expect(page.locator('#signin-submit')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  }
  expect(await page.locator('.seasonal-signin__canvas').evaluate(canvas => canvas.width <= canvas.clientWidth * 1.65 + 1 && canvas.height <= canvas.clientHeight * 1.65 + 1)).toBe(true);
  const draws = await page.evaluate(() => {
    window.seasonalHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    return window.seasonalDraws;
  });
  await page.clock.fastForward(1000);
  expect(await page.evaluate(() => window.seasonalDraws)).toBe(draws);
  await page.evaluate(() => {
    window.seasonalHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('.seasonal-signin__canvas').evaluate(canvas => canvas.dispatchEvent(new Event('webglcontextlost')));
  await expect(page.locator('.seasonal-signin')).toHaveCount(0);
  await expect(page.locator('#signin-submit')).toBeEnabled();
});

test('skip, reduced motion and unavailable WebGL never block sign-in', async ({ browser }) => {
  for (const mode of ['skip', 'reduced', 'unavailable']) {
    const context = await browser.newContext({ baseURL, reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference' });
    try {
      const page = await context.newPage();
      await seasonalConfig(page, true);
      if (mode === 'unavailable') await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, ...args) {
          return type === 'webgl' ? null : get.call(this, type, ...args);
        };
      });
      await page.goto('/signin');
      if (mode === 'skip') await page.getByRole('button', { name: 'Пропустить заставку' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-signin-presentation', 'ready');
      await expect(page.locator('#signin-submit')).toBeEnabled();
      await expect(page.locator('#signin-form')).toBeVisible();
      if (mode !== 'skip') await expect(page.locator('.seasonal-signin')).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});

test('administrator can enable and restore classic sign-in through existing site settings', async ({ page }) => {
  await seasonalConfig(page, false);
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([
    page.waitForURL(url => url.pathname === '/'),
    page.getByRole('button', { name: /войти/i }).click()
  ]);
  await page.unroute('**/api/public/config');
  await page.goto('/settings');
  const selector = page.locator('#site-signin-seasonal');
  await expect(selector).toBeEnabled();
  const original = await selector.inputValue();
  async function save(value) {
    await selector.selectOption(value);
    const [response] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === '/api/settings/site' && res.request().method() === 'PUT'),
      page.locator('#site-settings-submit').click()
    ]);
    expect(response.ok()).toBe(true);
    await expect(page.locator('#site-settings-submit')).toBeEnabled();
    const publicResponse = await page.request.get('/api/public/config');
    expect((await publicResponse.json()).signin_seasonal_enabled).toBe(value === 'true');
  }
  try {
    await save('true');
    await page.reload();
    await expect(selector).toHaveValue('true');
    await save('false');
    await page.reload();
    await expect(selector).toHaveValue('false');
  } finally {
    if (await selector.inputValue() !== original) await save(original);
  }
});
