import { test, expect } from '@playwright/test';

async function login(page) {
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByRole('button', { name:/войти/i }).click()
  ]);
}

test('the Monitors page provides one fleet-wide TXT report, not per-TV exports',async ({page}) => {
  await login(page);
  await page.goto('/screens');
  await expect(page.locator('.main-content')).toHaveAttribute('data-route-state','ready');
  await page.route('**/api/device-admin/self-test?*',async (route) => {
    const hours=new URL(route.request().url()).searchParams.get('hours');
    await route.fulfill({
      status:200,contentType:'text/plain; charset=utf-8',
      headers:{'content-disposition':'attachment; filename="mira-tv-self-test-all-tv-2026-11-29.txt"'},
      body:`MIRA-TV SELF-TEST — ОБЩИЙ ОТЧЁТ по всем ТВ. Часы 10:00–22:00. Период: ${hours}`
    });
  });
  const button=page.locator('#self-test-download');
  await expect(button).toHaveAttribute('href','/api/device-admin/self-test?hours=168');
  const select=page.locator('#self-test-period');
  await select.selectOption('24');
  await expect(button).toHaveAttribute('href','/api/device-admin/self-test?hours=24');
  const wait=page.waitForEvent('download');
  await button.click();
  const download=await wait;
  expect(download.suggestedFilename()).toBe('mira-tv-self-test-all-tv-2026-11-29.txt');

  await page.setViewportSize({width:390,height:844});
  const size=await page.locator('#self-test-download').boundingBox();
  expect(size.x).toBeGreaterThanOrEqual(0);
  expect(size.x+size.width).toBeLessThanOrEqual(391);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});
