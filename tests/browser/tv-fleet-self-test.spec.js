import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function login(page) {
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByRole('button', { name: /войти/i }).click()
  ]);
}

test('the Monitors page provides one fleet-wide TXT report, not per-TV exports', async ({ page }) => {
  await login(page);
  await page.goto('/screens');
  await expect(page.locator('.main-content')).toHaveAttribute('data-route-state', 'ready');
  const button = page.locator('#self-test-download');
  await expect(button).toHaveAttribute('href', '/api/device-admin/self-test?hours=168');
  const select = page.locator('#self-test-period');
  await select.selectOption('24');
  await expect(button).toHaveAttribute('href', '/api/device-admin/self-test?hours=24');
  // Test the actual authenticated download: browser navigation downloads
  // are not reliably intercepted by page.route.
  const before = new Date().toISOString().slice(0, 10);
  const wait = page.waitForEvent('download');
  await button.click();
  const download = await wait;
  const after = new Date().toISOString().slice(0, 10);
  expect([before, after].map(day => 'mira-tv-self-test-all-tv-' + day + '.txt')).toContain(download.suggestedFilename());
  expect(new URL(download.url()).searchParams.get('hours')).toBe('24');
  expect(await download.failure()).toBeNull();
  const report = await readFile(await download.path(), 'utf8');
  expect(report).toContain('MIRA-TV SELF-TEST — ОБЩИЙ ОТЧЁТ ПО ВСЕМ ТОРГОВЫМ ТОЧКАМ И ТВ');
  expect(report).toContain('10:00–22:00');

  await page.setViewportSize({ width: 390, height: 844 });
  const size = await page.locator('#self-test-download').boundingBox();
  expect(size.x).toBeGreaterThanOrEqual(0);
  expect(size.x + size.width).toBeLessThanOrEqual(391);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});
