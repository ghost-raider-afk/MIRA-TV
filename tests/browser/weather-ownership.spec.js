import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

for (const preview of [true, false]) {
  test(`${preview ? 'Preview' : 'TV'} uses one configured weather owner and restores the old scene in Constructor`, async ({ page }) => {
    const themeCity = { location_name: 'Helsinki', latitude: 60.17, longitude: 24.94, timezone: 'Europe/Helsinki', refresh_minutes: 15 };
    const sceneCity = { location_name: 'Tokyo', latitude: 35.68, longitude: 139.69, timezone: 'Asia/Tokyo', refresh_minutes: 15 };
    const requests = [];
    await page.route('**/weather-owner-regression', route => route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body><div style="position:relative;width:960px;height:540px"><div id="owner-stage" data-player-active="true"></div></div></body></html>'
    }));
    const respondWeather = (route) => {
      const url = new URL(route.request().url());
      const source = preview ? (Number(url.searchParams.get('latitude')) === themeCity.latitude ? 'theme' : 'scene')
        : (url.searchParams.get('source') === 'theme' ? 'theme' : 'scene');
      requests.push(source);
      const city = source === 'theme' ? themeCity : sceneCity;
      const snapshot = {
        ...city, temperature: 12, apparent_temperature: 11, humidity: 65, wind_speed: 10,
        weather_code: 3, is_day: true, condition: 'Облачно', icon: 'cloud',
        updated_at: '2026-09-20T18:00', forecast: []
      };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(preview ? snapshot
        : { settings: { ...city, screen_id: 7 }, snapshot }) });
    };
    await page.route('**/api/weather/preview**', respondWeather);
    await page.route('**/api/device/weather**', respondWeather);
    await page.goto('/weather-owner-regression');

    await page.evaluate(async ({ preview, themeCity, sceneCity }) => {
      const { PlayerSceneRenderer } = await import('/js/player/player-scene-renderer.js');
      const stage = document.querySelector('#owner-stage');
      const renderer = new PlayerSceneRenderer(stage, { weatherPreview: preview });
      const context = {
        screen: { id: 7, name: 'Weather owner', resolution: '1920x1080' },
        draft: { rows: [], revision: 1, settings: { theme: { preset_id: 'premium', utility_slot: { mode: 'weather', weather: themeCity } } } },
        products: [], packaging: [],
        scene: { version: 1, elements: [{
          id: 'legacy-weather', type: 'weather', enabled: true, x: 700, y: 315, width: 525, height: 360,
          z_index: 5, opacity: .96, rotation_deg: 0, weather: sceneCity
        }] }
      };
      const originalScene = JSON.stringify(context.scene);
      await renderer.render(context);
      window.weatherOwnershipFixture = { renderer, context, originalScene };
    }, { preview, themeCity, sceneCity });

    const stage = page.locator('#owner-stage');
    await expect(stage.locator('.theme-weather--premium')).toBeVisible();
    await expect(stage.locator('[data-scene-element-type="weather"]')).toHaveCount(0);
    expect(requests).toEqual(['theme']);

    const preserved = await page.evaluate(async () => {
      const { renderer, context, originalScene } = window.weatherOwnershipFixture;
      context.draft.settings.theme = { preset_id: 'legacy' };
      await renderer.render(context, ['menu']);
      return JSON.stringify(context.scene) === originalScene;
    });
    expect(preserved).toBe(true);
    await expect(stage.locator('.theme-weather--premium')).toHaveCount(0);
    await expect(stage.locator('[data-scene-element-id="legacy-weather"] .weather-widget')).toBeVisible();
    expect(requests).toEqual(['theme', 'scene']);
    await page.evaluate(() => window.weatherOwnershipFixture.renderer.destroy());
  });
}
