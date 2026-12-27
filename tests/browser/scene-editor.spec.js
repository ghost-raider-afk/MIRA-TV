import { test, expect } from '@playwright/test';

async function login(page) {
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByRole('button', { name: /войти/i }).click()
  ]);
}

async function fixture(page) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const locationResponse = await page.request.post('/api/locations', { data: { name: `Scene ${suffix}`, address: 'Visual CI' } });
  expect(locationResponse.status()).toBe(201);
  const location = await locationResponse.json();

  const productResponse = await page.request.post('/api/catalog/products', { data: {
    name: `Scene product ${suffix}`, producer: 'MIRA', characteristics: '', strength: '', price_primary: '250',
    alcoholic: false, beverage_color: 'none', filtration: 'none', active: true
  } });
  expect(productResponse.status()).toBe(201);
  const product = await productResponse.json();

  const screenResponse = await page.request.post(`/api/locations/${location.id}/screens`, { data: {} });
  expect(screenResponse.status()).toBe(201);
  const screen = await screenResponse.json();
  const editor = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const saved = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision,
    rows: [
      { id: `scene-section-${suffix}`, kind: 'section', name: 'СЦЕНА', enabled: true },
      { id: `scene-item-${suffix}`, kind: 'item', product_id: product.id, enabled: true }
    ],
    settings: { background_color: '#101828', accent_color: '#F4C915', text_color: '#F8FAFC' },
    screen: { location_id: screen.location_id, name: screen.name, resolution: '1920×1080', status: 'draft', active: true }
  } });
  expect(saved.ok()).toBeTruthy();
  return { screen, product, location };
}

async function openThemeConstructor(page) {
  const themeLayer = page.locator('#scene-editor-theme-layer');
  const layersButton = page.locator('.scene-editor-mobile-toolbar').getByRole('button', { name: /Слои/ });
  if (await layersButton.isVisible()) {
    const mobilePanel = await page.locator('body').getAttribute('data-scene-mobile-panel');
    if (mobilePanel !== 'layers') await layersButton.click();
  }
  await themeLayer.scrollIntoViewIfNeeded();
  await themeLayer.click();
  const constructor = page.locator('#scene-editor-properties .scene-theme-constructor');
  await expect(constructor).toBeVisible();
  return constructor;
}

async function addConstructorElement(page, label) {
  const constructor = await openThemeConstructor(page);
  await constructor.getByRole('button', { name: `+ ${label}`, exact: true }).click();
}

test('Scene editor keeps layers, shared Player preview and contextual properties on one desktop page', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen, product } = await fixture(page);
  await page.goto(`/scene?screen=${screen.id}`);

  await expect(page.locator('.app-header')).toBeVisible();
  await expect(page.locator('.ui-rail')).toBeHidden();
  await expect(page.locator('.app-header-nav-link[data-header-section="scene"]')).toHaveClass(/active/);
  await expect(page.locator('#scene-editor-agent-setup')).toHaveCount(0);
  await expect(page.locator('#scene-editor-agent-install')).toHaveCount(0);
  await expect(page.locator('#scene-editor-layers')).toBeVisible();
  await expect(page.locator('#scene-editor-stage')).toBeVisible();
  await expect(page.locator('#scene-editor-properties')).toBeVisible();
  await expect(page.locator('#scene-editor-screen')).toHaveValue(String(screen.id));
  await expect(page.locator('#scene-editor-resolution')).toHaveText('1920×1080');
  const backgroundLayer = page.locator('#scene-editor-background-layer');
  const promotionLayer = page.locator('#scene-editor-promotion-layer');
  const tableLayer = page.locator('#scene-editor-table-layer');
  await expect(page.locator('#scene-editor-promotion-row-layer,#scene-editor-animation-layer')).toHaveCount(0);
  for (const layer of [backgroundLayer, promotionLayer, tableLayer]) {
    await expect(layer).toBeVisible();
    await expect(layer.locator('svg')).toHaveCount(1);
    expect((await layer.boundingBox())?.height).toBeGreaterThanOrEqual(36);
  }
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Элемент не выбран');
  const inspectorWidth1600 = (await page.locator('.scene-editor-properties-panel').boundingBox())?.width || 0;
  expect(inspectorWidth1600).toBeGreaterThanOrEqual(370);
  expect(inspectorWidth1600).toBeLessThanOrEqual(400);
  const previewWidth1600 = (await page.locator('#scene-editor-stage-shell').boundingBox())?.width || 0;
  expect(previewWidth1600).toBeGreaterThan(650);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const inspectorWidth1920 = (await page.locator('.scene-editor-properties-panel').boundingBox())?.width || 0;
  expect(inspectorWidth1920).toBeGreaterThanOrEqual(370);
  expect(inspectorWidth1920).toBeLessThanOrEqual(400);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await expect(page.locator('#scene-editor-undo')).toBeDisabled();
  await expect(page.locator('#scene-editor-redo')).toBeDisabled();

  await page.locator('#scene-editor-table-layer').click();
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Таблица меню');
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await page.getByRole('button', { name: 'Редактировать содержимое', exact: true }).click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeVisible();
  const tableEditorPanel = page.locator('#scene-editor-table-edit-layer .scene-table-editor-dialog');
  await expect(tableEditorPanel).toBeVisible();
  await expect(page.locator('#scene-editor-table-edit-layer .scene-table-editor-row')).toHaveCount(2);
  await expect(page.locator('#scene-editor-table-edit-layer [data-editor-preview-row-control]')).toHaveCount(0);
  const tableProductSelect = page.locator('#scene-editor-table-edit-layer [data-preview-product-select]').first();
  await expect(tableProductSelect).toBeVisible();
  await expect(tableProductSelect).toHaveAttribute('role', 'combobox');
  expect(parseFloat(await tableProductSelect.evaluate((node) => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(11);
  const compactRowHeight = (await page.locator('#scene-editor-table-edit-layer .scene-table-editor-row').first().boundingBox())?.height || 0;
  expect(compactRowHeight).toBeGreaterThanOrEqual(24);
  expect(compactRowHeight).toBeLessThanOrEqual(26);
  expect(await page.locator('#scene-editor-table-edit-layer .scene-table-editor-scroll').evaluate((node) => getComputedStyle(node).rowGap)).toBe('0px');
  expect(await tableEditorPanel.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await expect(page.locator('#scene-editor-table-edit-layer select[data-preview-product-select]')).toHaveCount(0);
  await tableProductSelect.click();
  await expect(page.locator('#scene-editor-table-edit-layer .editor-preview-choice-popup')).toBeVisible();
  const productSearch = page.locator('#scene-editor-table-edit-layer .editor-preview-choice-search');
  await expect(productSearch).toBeFocused();
  await productSearch.fill(product.name);
  await expect(page.locator('#scene-editor-table-edit-layer [role="option"]')).toHaveCount(1);
  await expect(page.locator('#scene-editor-table-edit-layer [role="option"]').first()).toContainText(product.name);
  await productSearch.press('Escape');
  await expect(page.locator('#scene-editor-table-edit-layer .editor-preview-choice-popup')).toBeHidden();

  const promotionEditor = page.locator('#scene-editor-table-edit-layer .scene-table-editor-side .editor-preview-promotion-editor');
  await expect(promotionEditor).toBeVisible();
  await promotionEditor.locator('input[type="checkbox"]').check();
  await expect(promotionEditor.getByRole('radiogroup')).toHaveCount(0);
  await expect(page.locator('#scene-editor-stage .promotion-badge')).toBeVisible();
  await expect(page.locator('#scene-editor-stage .promotion-row-glow,#scene-editor-stage .promotion-badge-glow')).toHaveCount(0);
  await expect(page.locator('#scene-editor-stage')).toHaveAttribute('data-player-active', 'true');
  const promotionVisual = await page.locator('#scene-editor-stage .promotion-badge').first().evaluate((node) => {
    const row = node.closest('.table-item');
    const text = row?.querySelector('.promotion-badge-label .promotion');
    const path = node.querySelector('path');
    const itemName = row?.querySelector('.item-name');
    return {
      textSize: Number(text?.getAttribute('font-size') || 0),
      textWeight: Number(text?.getAttribute('font-weight') || 0),
      textTransform: text?.getAttribute('transform') || '',
      baselineDelta: Math.abs(Number(text?.getAttribute('y') || 0) - Number(itemName?.getAttribute('y') || 0)),
      badgeHeight: path?.getBBox?.().height || 0,
      badgeFill: path?.getAttribute('fill') || ''
    };
  });
  expect(promotionVisual.textSize).toBeGreaterThanOrEqual(15);
  expect(promotionVisual.textWeight).toBeGreaterThanOrEqual(900);
  expect(promotionVisual.textTransform).toContain('scale(1 1.12)');
  expect(promotionVisual.baselineDelta).toBeLessThan(.1);
  expect(promotionVisual.badgeHeight).toBeGreaterThanOrEqual(29);
  expect(promotionVisual.badgeFill).toContain('mira-promo-badge-depth');

  await page.locator('.scene-table-editor-close').click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();

  const priceSize = page.locator('#scene-editor-properties').getByLabel('Кегль цен');
  await expect(priceSize).toHaveValue('27');
  await priceSize.fill('34');
  await expect.poll(() => page.locator('#scene-editor-stage .price').first().evaluate((node) =>
    Number(node.getAttribute('font-size'))
  )).toBeCloseTo(35.7, 1);

  await promotionLayer.click();
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Акция');
  const promotionInspector = page.locator('#scene-editor-properties');
  await promotionInspector.getByLabel('Форма плашки акции').selectOption('chevron');
  await promotionInspector.getByLabel('Размер шрифта акции').fill('120');
  await promotionInspector.getByLabel('Жирность шрифта акции').selectOption('800');
  await promotionInspector.getByLabel('Высота шрифта акции').fill('125');
  await promotionInspector.getByLabel('Межбуквенный интервал акции').fill('1');
  await expect(page.locator('#scene-editor-stage .promotion-badge')).toHaveAttribute('data-promotion-badge-shape', 'chevron');
  await expect(page.locator('#scene-editor-properties').getByText(/анимац|эффект|блик|перелив/i)).toHaveCount(0);
  await expect(page.locator('#scene-editor-stage .promotion-row-glow,#scene-editor-stage .promotion-badge-glow')).toHaveCount(0);

  await page.locator('#scene-editor-background-layer').click();
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Фон');
  await expect(page.locator('#scene-editor-properties').getByLabel('Цвет фона')).toHaveValue('#101828');
  await expect(page.locator('#scene-editor-properties').getByLabel('Фоновое изображение')).toBeVisible();

  await page.locator('#scene-editor-table-layer').click();
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Таблица меню');
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await page.getByRole('button', { name: 'Редактировать содержимое', exact: true }).click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeVisible();

  const geometry = await page.evaluate(() => ({
    documentClient: document.documentElement.clientHeight,
    documentScroll: document.documentElement.scrollHeight,
    layersClient: document.querySelector('.scene-editor-layers-panel')?.clientHeight || 0,
    layersScroll: document.querySelector('.scene-editor-layers-panel')?.scrollHeight || 0,
    propertiesClient: document.querySelector('.scene-editor-properties-panel')?.clientHeight || 0,
    propertiesScroll: document.querySelector('.scene-editor-properties-panel')?.scrollHeight || 0,
    propertiesWidth: document.querySelector('.scene-editor-properties-panel')?.getBoundingClientRect().width || 0
  }));
  expect(geometry.documentScroll).toBeLessThanOrEqual(geometry.documentClient + 2);
  expect(geometry.layersScroll).toBeLessThanOrEqual(geometry.layersClient + 2);
  expect(geometry.propertiesScroll).toBeLessThanOrEqual(geometry.propertiesClient + 2);
  expect(geometry.propertiesWidth).toBeGreaterThanOrEqual(370);
  expect(geometry.propertiesWidth).toBeLessThanOrEqual(400);

  const shellBox = await page.locator('#scene-editor-stage-shell').boundingBox();
  expect(shellBox).not.toBeNull();
  const areaShare = (shellBox.width * shellBox.height) / (1600 * 900);
  expect(areaShare).toBeGreaterThan(.25);
  expect(areaShare).toBeLessThan(.55);

  await page.locator('.scene-table-editor-close').click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await page.route('**/api/weather/preview**', async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        location_name: 'Тестовый город',
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude')),
        timezone: url.searchParams.get('timezone') || 'UTC',
        temperature: 9,
        apparent_temperature: 7,
        humidity: 68,
        wind_speed: 11,
        weather_code: 3,
        is_day: true,
        condition: 'Облачно',
        icon: 'cloud',
        updated_at: '2026-09-23T18:00',
        forecast: [
          { time: '2026-09-23T19:00', temperature: 8, weather_code: 3, icon: 'cloud' }
        ]
      })
    });
  });

  const constructor = await openThemeConstructor(page);
  await expect(constructor.getByRole('button')).toHaveCount(4);
  await constructor.getByRole('button', { name: '+ Текстовое поле', exact: true }).click();
  await expect(page.locator('.scene-editor-layer')).toHaveCount(1);
  await expect(page.locator('.scene-editor-layer-select strong')).toHaveText('Текстовое поле');
  await expect(page.locator('.scene-editor-selection-box')).toHaveCount(1);
  await expect(page.locator('#scene-editor-properties-title')).toHaveText('Элемент 1');
  await expect(page.locator('#scene-editor-properties-kind')).toHaveText('T');
  await expect(page.locator('#scene-editor-properties-kind')).toHaveAttribute('aria-label', 'Текстовое поле');
  await expect(page.locator('#scene-editor-stage [data-scene-element-type="text"]')).toHaveCount(1);

  const inspector = page.locator('#scene-editor-properties');
  await inspector.getByLabel('Текст', { exact: true }).fill('бар маяк');
  await inspector.getByLabel('X', { exact: true }).fill('300');
  await inspector.getByLabel('Y', { exact: true }).fill('160');
  await inspector.getByText('Шрифт и абзац', { exact: true }).click();
  await inspector.getByLabel('Размер, px', { exact: true }).fill('96');
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Не сохранено');
  await expect(page.locator('#scene-editor-stage [data-scene-element-type="text"]')).toContainText('бар маяк');
  await expect(page.locator('#scene-editor-undo')).toBeEnabled();

  const seHandle = page.locator('.scene-editor-resize-handle[data-direction="se"]');
  await expect(seHandle).toBeVisible();
  await expect(page.locator('.scene-editor-resize-handle')).toHaveCount(8);
  const handleBox = await seHandle.boundingBox();
  expect(handleBox).not.toBeNull();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + 34, handleBox.y + 20);
  await page.mouse.up();
  expect(Number(await inspector.getByLabel('Ширина', { exact: true }).inputValue())).toBeGreaterThan(720);
  expect(Number(await inspector.getByLabel('Высота', { exact: true }).inputValue())).toBeGreaterThan(220);

  await addConstructorElement(page, 'Погода');
  await expect(page.locator('.scene-editor-layer')).toHaveCount(2);
  const weatherElement = page.locator('#scene-editor-stage [data-scene-element-type="weather"]');
  const weatherContent = weatherElement.locator('[data-scene-weather-mount]');
  await expect(weatherElement).toHaveCount(1);
  await expect(weatherContent).toHaveCount(1);
  await expect(inspector.locator('summary[aria-label^="Погода:"]')).toBeVisible();
  await expect(inspector.getByLabel('Автомасштаб при resize')).toHaveCount(0);
  await expect(inspector.getByLabel('Масштаб внутри, %')).toHaveCount(0);
  await expect(inspector.locator('summary[aria-label^="Типографика:"]')).toBeVisible();
  await expect(inspector.getByLabel('Шрифт температуры')).toHaveValue('arial');
  await inspector.getByLabel('Широта').fill('50.55034');
  await inspector.getByLabel('Долгота').fill('137.00995');
  await expect(weatherElement.locator('.weather-widget')).toBeVisible({ timeout: 5000 });

  const weatherFontOptions = await inspector.getByLabel('Шрифт температуры').locator('option').allTextContents();
  expect(weatherFontOptions).toEqual(expect.arrayContaining([
    'MIRA Sans', 'MIRA Sans Condensed', 'MIRA Sans Mono', 'MIRA Serif', 'MIRA Serif Condensed'
  ]));
  await inspector.getByLabel('Шрифт температуры').selectOption('mira-mono');
  await inspector.getByLabel('Кегль температуры, pt').fill('62');
  await inspector.getByLabel('Кегль города, pt').fill('16');
  await inspector.getByLabel('Масштаб иконок, %').fill('150');
  await expect.poll(() => weatherElement.locator('.weather-widget').evaluate((node) =>
    Number.parseFloat(node.style.getPropertyValue('--weather-icon-size-px'))
  )).toBeGreaterThan(120);

  await inspector.getByLabel('Ширина', { exact: true }).fill('260');
  await inspector.getByLabel('Высота', { exact: true }).fill('180');
  await expect.poll(() => weatherContent.evaluate((node) => ({
    scale: Number(node.dataset.sceneContentScale),
    width: node.style.width,
    height: node.style.height,
    transform: node.style.transform
  }))).toEqual({ scale: 1, width: '100%', height: '100%', transform: 'none' });

  const constructorAfterWeather = await openThemeConstructor(page);
  await expect(constructorAfterWeather.getByRole('button', { name: '+ Погода', exact: true })).toBeDisabled();
  await constructorAfterWeather.getByRole('button', { name: '+ Логотип', exact: true }).click();
  await expect(page.locator('.scene-editor-layer')).toHaveCount(3);
  await expect(page.locator('#scene-editor-stage [data-scene-element-type="logo"]')).toHaveCount(1);

  const saveResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/screens/${screen.id}/draft`) && response.request().method() === 'PUT'
  );
  await page.locator('#scene-editor-save').click();
  expect((await saveResponse).ok()).toBeTruthy();
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Сохранено');

  const stored = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  expect(stored.draft.scene.elements).toHaveLength(3);
  expect(stored.draft.scene.elements[0].text.runs[0].value).toBe('бар маяк');
  expect(stored.draft.scene.elements[0].x).toBe(300);
  expect(stored.draft.scene.elements[1].type).toBe('weather');
  expect(stored.draft.scene.elements[1].weather.temperature_font_family).toBe('mira-mono');
  expect(stored.draft.scene.elements[1].weather.temperature_font_size_pt).toBe(62);
  expect(stored.draft.scene.elements[1].weather.location_font_size_pt).toBe(16);
  expect(stored.draft.scene.elements[1].weather.icon_scale_percent).toBe(150);
  expect(stored.draft.settings.price_font_size_pt).toBe(34);
  expect(stored.draft.settings.promotion_badge_shape).toBe('chevron');
  expect(stored.draft.settings.promotion_font_size_percent).toBe(120);
  expect(stored.draft.settings.promotion_font_weight).toBe(800);
  expect(stored.draft.settings.promotion_font_height_percent).toBe(125);
  expect(stored.draft.settings.promotion_letter_spacing_px).toBe(1);
  const storedPromotion = stored.draft.rows.find((row) => row.kind === 'item');
  expect(storedPromotion.promotion).toBe(true);

  await page.goto(`/screen-editor?id=${screen.id}`);
  await expect(page).toHaveURL(new RegExp(`/screens\\?manage=${screen.id}$`));
  const management = page.locator('.screen-tv-management-dialog');
  await expect(management).toBeVisible();
  await expect(page.locator('#editor-elements-stack,#editor-add-element,#editor-background-file,#editor-table-x,#editor-menu-preview')).toHaveCount(0);
  await expect(management.locator('[data-tv-management-scene]')).toHaveAttribute('href', `/scene?screen=${screen.id}`);
});

test('background, weather and image settings apply atomically to selected monitors', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen, location } = await fixture(page);
  const targetResponse = await page.request.post(`/api/locations/${screen.location_id}/screens`, { data: {} });
  expect(targetResponse.status()).toBe(201);
  const target = await targetResponse.json();

  const targetBefore = await (await page.request.get(`/api/screens/${target.id}/editor`)).json();
  const rejected = await page.request.put(`/api/screens/${screen.id}/scene/apply`, { data: {
    kind: 'background',
    target_screen_ids: [target.id, 99999999],
    background: { background_color: '#223344', background_image_url: '' }
  } });
  expect(rejected.status()).toBe(400);
  const targetAfterRejected = await (await page.request.get(`/api/screens/${target.id}/editor`)).json();
  expect(targetAfterRejected.draft.revision).toBe(targetBefore.draft.revision);
  expect(targetAfterRejected.draft.settings.background_color || '#101828').not.toBe('#223344');

  await page.goto(`/scene?screen=${screen.id}`);
  const inspector = page.locator('#scene-editor-properties');

  await page.locator('#scene-editor-background-layer').click();
  await inspector.getByLabel('Цвет фона').evaluate((node) => {
    node.value = '#223344';
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let applyGroup = inspector.locator('.scene-editor-multi-apply');
  await expect(applyGroup.locator('summary')).toHaveText('Применить к мониторам');
  await applyGroup.locator('summary').click();
  await applyGroup.getByRole('checkbox', { name: `Применить к ${location.name} — ${target.name}`, exact: true }).check();
  await applyGroup.getByRole('button', { name: 'Применить к выбранным' }).click();
  await expect(page.locator('#scene-editor-message')).toContainText('Настройки применены');

  await addConstructorElement(page, 'Погода');
  await inspector.getByLabel('X', { exact: true }).fill('410');
  await inspector.getByLabel('Y', { exact: true }).fill('180');
  applyGroup = inspector.locator('.scene-editor-multi-apply');
  await applyGroup.locator('summary').click();
  await applyGroup.getByRole('checkbox', { name: `Применить к ${location.name} — ${target.name}`, exact: true }).check();
  await applyGroup.getByRole('button', { name: 'Применить к выбранным' }).click();
  await expect(page.locator('#scene-editor-message')).toContainText('Настройки применены');

  await addConstructorElement(page, 'Картинка');
  await inspector.getByLabel('X', { exact: true }).fill('520');
  await inspector.getByLabel('Ширина', { exact: true }).fill('360');
  applyGroup = inspector.locator('.scene-editor-multi-apply');
  await applyGroup.locator('summary').click();
  await applyGroup.getByRole('checkbox', { name: `Применить к ${location.name} — ${target.name}`, exact: true }).check();
  await applyGroup.getByRole('button', { name: 'Применить к выбранным' }).click();
  await expect(page.locator('#scene-editor-message')).toContainText('Настройки применены');

  const constructorAfterImage = await openThemeConstructor(page);
  await expect(constructorAfterImage.getByRole('button', { name: '+ Видео', exact: true })).toHaveCount(0);

  const storedTarget = await (await page.request.get(`/api/screens/${target.id}/editor`)).json();
  expect(storedTarget.draft.settings.background_color).toBe('#223344');
  const weather = storedTarget.draft.scene.elements.find((item) => item.type === 'weather');
  const image = storedTarget.draft.scene.elements.find((item) => item.type === 'image');
  expect({ x: weather.x, y: weather.y }).toEqual({ x: 410, y: 180 });
  expect({ x: image.x, width: image.width }).toEqual({ x: 520, width: 360 });
  expect(storedTarget.draft.scene.elements.some((item) => item.type === 'video')).toBe(false);
});

test('Scene table editor stays readable and scrollable with a dense menu', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen, product } = await fixture(page);
  const editor = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const rows = [];
  for (let section = 0; section < 3; section += 1) {
    rows.push({ id: `dense-section-${section}`, kind: 'section', name: `РАЗДЕЛ ${section + 1}`, enabled: true });
    for (let index = 0; index < 10; index += 1) {
      rows.push({
        id: `dense-item-${section}-${index}`,
        kind: 'item',
        product_id: product.id,
        promotion: index === 2,
        promotion_text: index === 2 ? 'АКЦИЯ' : '',
        enabled: true
      });
    }
  }
  const saved = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision,
    rows,
    settings: {
      ...editor.draft.settings,
      table_x: 56,
      table_y: 15,
      table_width_px: 1374,
      table_height_px: 925
    },
    scene: editor.draft.scene
  } });
  expect(saved.ok()).toBeTruthy();

  await page.goto(`/scene?screen=${screen.id}`);
  await page.locator('#scene-editor-table-layer').click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await page.getByRole('button', { name: 'Редактировать содержимое', exact: true }).click();

  const panel = page.locator('.scene-table-editor-dialog');
  const scroll = page.locator('.scene-table-editor-scroll');
  const editorRows = page.locator('.scene-table-editor-row');
  await expect(panel).toBeVisible();
  await expect(editorRows).toHaveCount(33);
  await expect(page.locator('#scene-editor-table-edit-layer [data-editor-preview-row-control]')).toHaveCount(0);

  const density = await page.evaluate(() => {
    const scroller = document.querySelector('.scene-table-editor-scroll');
    const rows = [...document.querySelectorAll('.scene-table-editor-row')].slice(0, 8);
    return {
      clientHeight: scroller?.clientHeight || 0,
      scrollHeight: scroller?.scrollHeight || 0,
      rowGap: parseFloat(getComputedStyle(scroller).rowGap || getComputedStyle(scroller).gap || '0'),
      fontSizes: rows.map((row) => parseFloat(getComputedStyle(row.querySelector('.editor-preview-inline-control') || row).fontSize)),
      controlHeights: rows.map((row) => (row.querySelector('.editor-preview-inline-control') || row).getBoundingClientRect().height),
      boxes: rows.map((row) => {
        const rect = row.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height };
      })
    };
  });
  expect(density.scrollHeight).toBeGreaterThan(density.clientHeight);
  expect(density.rowGap).toBeLessThanOrEqual(1);
  expect(density.fontSizes.every((size) => size >= 11)).toBe(true);
  expect(density.controlHeights.every((height) => height >= 24 && height <= 25)).toBe(true);
  expect(density.boxes.every((box) => box.height >= 24 && box.height <= 26)).toBe(true);
  for (let index = 1; index < density.boxes.length; index += 1) {
    expect(density.boxes[index].top).toBeGreaterThanOrEqual(density.boxes[index - 1].bottom);
  }

  const sectionInput = page.locator('.scene-table-editor-row.is-section .editor-preview-section-input').first();
  await sectionInput.fill('НОВОЕ НАЗВАНИЕ РАЗДЕЛА');
  await expect(sectionInput).toHaveValue('НОВОЕ НАЗВАНИЕ РАЗДЕЛА');
  await expect(sectionInput).toBeFocused();

  const productChoice = page.locator('.scene-table-editor-row.is-item [data-preview-product-select]').first();
  await productChoice.click();
  await expect(page.locator('.scene-table-editor-row.is-item .editor-preview-choice-popup').first()).toBeVisible();
  await expect(page.locator('.scene-table-editor-row.is-item .editor-preview-choice-search').first()).toBeFocused();
});

test('Glass table modal updates canonical Preview live and never changes table geometry on close', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen, product } = await fixture(page);
  const editor = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const rows = [
    { id: 'modal-section-1', kind: 'section', name: 'ИСХОДНЫЙ РАЗДЕЛ', enabled: true },
    { id: 'modal-item-1', kind: 'item', product_id: product.id, promotion: false, promotion_text: '', enabled: true }
  ];
  const saved = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision,
    rows,
    settings: {
      ...editor.draft.settings,
      table_x: 56,
      table_y: 15,
      table_width_px: 1374,
      table_height_px: 925
    },
    scene: editor.draft.scene
  } });
  expect(saved.ok()).toBeTruthy();

  await page.goto(`/scene?screen=${screen.id}`);
  const sectionRect = page.locator('#scene-editor-stage .table-section rect').first();
  await expect(sectionRect).toBeVisible();

  const before = await sectionRect.evaluate((node) => ({
    x: Number(node.getAttribute('x')),
    width: Number(node.getAttribute('width'))
  }));
  expect(before.x).toBeCloseTo(56, 1);
  expect(before.width).toBeCloseTo(1374, 1);

  await page.locator('.scene-editor-table-selection-box').click();
  const modal = page.locator('#scene-editor-table-edit-layer');
  await expect(modal).toBeHidden();
  await page.getByRole('button', { name: 'Редактировать содержимое', exact: true }).click();
  await expect(modal).toBeVisible();
  const dialog = page.locator('.scene-table-editor-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/scene-table-editor-open/);
  const glass = await dialog.evaluate((node) => {
    const style = getComputedStyle(node);
    const color = style.backgroundColor;
    const rgba = color.match(/^rgba?\(([^)]+)\)$/);
    const slash = color.match(/\/\s*([0-9.]+)\s*\)$/);
    let alpha = 1;
    if (rgba) {
      const parts = rgba[1].split(',').map((part) => part.trim());
      if (parts.length === 4) alpha = Number(parts[3]);
    } else if (slash) alpha = Number(slash[1]);
    return { alpha, backdropFilter: style.backdropFilter || style.webkitBackdropFilter || 'none' };
  });
  expect(glass.alpha).toBeLessThan(.8);
  expect(glass.backdropFilter).not.toBe('none');

  const sectionInput = modal.locator('.scene-table-editor-row.is-section .editor-preview-section-input').first();
  await sectionInput.fill('LIVE РАЗДЕЛ');
  await expect(page.locator('#scene-editor-stage .section-title').first()).toHaveText('LIVE РАЗДЕЛ');

  const sectionsBeforeAdd = await page.locator('#scene-editor-stage .table-section').count();
  await modal.getByRole('button', { name: '+ Раздел', exact: true }).click();
  await expect(page.locator('#scene-editor-stage .table-section')).toHaveCount(sectionsBeforeAdd + 1);
  const canonicalStage = await page.locator('#scene-editor-stage').evaluate((node) => ({
    width: node.style.width,
    height: node.style.height,
    viewportWidth: node.dataset.sceneViewportWidth,
    viewportHeight: node.dataset.sceneViewportHeight,
    transform: node.style.transform
  }));
  expect(canonicalStage.width).toBe('1920px');
  expect(canonicalStage.height).toBe('1080px');
  expect(canonicalStage.viewportWidth).toBe('1920');
  expect(canonicalStage.viewportHeight).toBe('1080');
  expect(canonicalStage.transform).toContain('scale(');

  await modal.locator('.scene-table-editor-close').click();
  await expect(modal).toBeHidden();
  await expect(page.locator('body')).not.toHaveClass(/scene-table-editor-open/);

  const after = await sectionRect.evaluate((node) => ({
    x: Number(node.getAttribute('x')),
    width: Number(node.getAttribute('width'))
  }));
  expect(after.x).toBeCloseTo(before.x, 2);
  expect(after.width).toBeCloseTo(before.width, 2);
  expect(Number(await page.locator('#scene-editor-properties').getByLabel('Ширина таблицы').inputValue())).toBe(1374);

  const tableBox = page.locator('.scene-editor-table-selection-box');
  await expect(tableBox).toBeVisible();
  let dragBox = null;
  await expect.poll(async () => {
    dragBox = await tableBox.boundingBox();
    return dragBox !== null;
  }).toBe(true);
  expect(dragBox).not.toBeNull();
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + dragBox.width / 2 + 12, dragBox.y + dragBox.height / 2 + 8);
  await page.mouse.up();
  await expect(modal).toBeHidden();
});

test('readable mobile arrows move a new product between visible sections in one click each way', async({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const { screen, product } = await fixture(page);
  const editor = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const rows = [
    { id: 'upper', kind: 'section', name: 'ВЕРХНИЙ', column: 'right' },
    { id: 'upper-item', kind: 'item', product_id: product.id, column: 'right' },
    { id: 'lower', kind: 'section', name: 'НИЖНИЙ', column: 'right' },
    { id: 'left-header', kind: 'section', name: 'ЛЕВАЯ КОЛОНКА', column: 'left' },
    ...Array.from({ length: 12 }, (_, index) => ({
      id: 'left-item-' + index, kind: 'item', product_id: product.id, column: 'left'
    }))
  ];
  const saved = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision, rows, settings: { ...editor.draft.settings, table_style: 'readable' }, scene: editor.draft.scene
  } });
  expect(saved.ok()).toBeTruthy();
  await page.goto(`/scene?screen=${screen.id}`);
  await page.locator('[data-scene-mobile-table]').click();
  const dialog = page.locator('.scene-table-editor-dialog');
  await dialog.getByRole('button', { name: 'Правая колонка меню', exact: true }).click();
  await dialog.getByRole('button', { name: '+ Продукт', exact: true }).click();
  const newRow = dialog.locator('.scene-table-editor-row.is-selected');
  const id = await newRow.getAttribute('data-source-row-ids');
  expect(id).toBeTruthy();
  await newRow.getByRole('combobox', { name: 'Продукция из общей базы' }).click();
  await newRow.getByRole('option', { name: new RegExp(product.name) }).click();
  const order = () => dialog.locator('.scene-table-editor-row').evaluateAll(nodes => nodes.map(node => node.dataset.sourceRowIds));
  await dialog.getByRole('button', { name: 'Переместить выше', exact: true }).click();
  await expect.poll(order).toEqual(['upper', 'upper-item', id, ...rows.slice(2).map(row => row.id)]);
  await dialog.getByRole('button', { name: 'Переместить ниже', exact: true }).click();
  await expect.poll(order).toEqual(['upper', 'upper-item', 'lower', id, ...rows.slice(3).map(row => row.id)]);
  await dialog.getByRole('button', { name: 'Отменить изменение таблицы', exact: true }).click();
  await expect.poll(order).toEqual(['upper', 'upper-item', id, ...rows.slice(2).map(row => row.id)]);
  await dialog.locator('.scene-table-editor-close').click();
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith(`/api/screens/${screen.id}/draft`) && r.request().method() === 'PUT' && r.ok()),
    page.locator('#scene-editor-save').click()
  ]);
  const persisted = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  expect(persisted.draft.rows.map(row => row.id)).toEqual(['upper', 'upper-item', id, ...rows.slice(2).map(row => row.id)]);
  expect(persisted.draft.rows.find(row => row.id === id).column).toBe('right');
});

test('Scene editor stays a single-page touch workspace on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  const { screen, product } = await fixture(page);
  const editor = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const saved = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision,
    rows: [
      { id: 'mobile-full', kind: 'section', name: 'ОБЩИЙ РАЗДЕЛ', column: 'full', enabled: true },
      { id: 'mobile-left', kind: 'item', product_id: product.id, column: 'left', enabled: true },
      { id: 'mobile-right', kind: 'item', product_id: product.id, column: 'right', enabled: true },
      { id: 'mobile-left-section', kind: 'section', name: 'ЛЕВАЯ КОЛОНКА', column: 'left', enabled: true },
      { id: 'mobile-hidden', kind: 'item', product_id: product.id, column: 'right', enabled: false }
    ],
    settings: { ...editor.draft.settings, table_style: 'readable' },
    scene: editor.draft.scene
  } });
  expect(saved.ok()).toBeTruthy();
  await page.goto(`/scene?screen=${screen.id}`);

  await expect(page.locator('.scene-editor-mobile-toolbar')).toBeVisible();
  const size = await page.evaluate(() => ({
    clientHeight: document.documentElement.clientHeight,
    scrollHeight: document.documentElement.scrollHeight,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));
  expect(size.scrollHeight).toBeLessThanOrEqual(size.clientHeight + 2);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 2);

  await page.getByRole('button', { name: /Слои/ }).click();
  await expect(page.locator('.scene-editor-layers-panel')).toBeVisible();
  await page.locator('#scene-editor-table-layer').click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await page.getByRole('button', { name: 'Редактировать содержимое', exact: true }).click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeVisible();
  const dialog = page.locator('.scene-table-editor-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-mobile-mode', 'list');
  const row = id => dialog.locator(`[data-source-row-ids="${id}"]`);
  const left = dialog.getByRole('button', { name: 'Левая колонка меню', exact: true });
  const right = dialog.getByRole('button', { name: 'Правая колонка меню', exact: true });
  const search = dialog.getByRole('searchbox', { name: 'Поиск по меню', exact: true });
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await expect(row('mobile-full')).toBeVisible();
  await expect(row('mobile-left')).toBeVisible();
  await expect(row('mobile-right')).toBeHidden();
  await expect(dialog.locator('.scene-table-editor-side')).toBeHidden();
  for (const control of [left, row('mobile-left').locator('[data-preview-product-select]'), row('mobile-left').locator('.scene-table-mobile-drag')]) {
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await search.fill('левая колонка');
  await expect(row('mobile-left-section')).toBeVisible();
  await expect(row('mobile-left')).toBeHidden();
  await search.fill('');
  await right.click();
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await expect(row('mobile-full')).toBeVisible();
  await expect(row('mobile-left')).toBeHidden();
  await expect(row('mobile-right')).toBeVisible();

  await row('mobile-right').locator('[data-preview-product-select]').click();
  await expect(dialog).toHaveAttribute('data-mobile-mode', 'row');
  await expect(dialog.locator('.scene-table-editor-side')).toBeVisible();
  await expect(row('mobile-full')).toBeHidden();
  const catalogSearch = row('mobile-right').getByRole('searchbox', { name: 'Поиск: Продукция из общей базы' });
  await expect(catalogSearch).toBeFocused();
  await catalogSearch.fill(product.name);
  await expect(row('mobile-right').getByRole('option', { name: new RegExp(product.name) })).toBeVisible();
  await catalogSearch.press('Escape');
  await expect(row('mobile-right').locator('.editor-preview-choice-popup')).toBeHidden();
  await row('mobile-right').locator('.scene-table-editor-placement-button[data-column="left"]').click();
  await expect(row('mobile-right').locator('.scene-table-editor-placement-button[data-column="left"]')).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Отменить изменение таблицы', exact: true }).click();
  await expect(row('mobile-right').locator('.scene-table-editor-placement-button[data-column="right"]')).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Повторить изменение таблицы', exact: true }).click();
  await expect(row('mobile-right').locator('.scene-table-editor-placement-button[data-column="left"]')).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Вернуться к списку строк', exact: true }).click();
  await expect(left).toHaveAttribute('aria-pressed', 'true');
  await expect(row('mobile-left')).toBeVisible();
  await expect(row('mobile-right')).toBeVisible();
  const drag = row('mobile-right').locator('.scene-table-mobile-drag');
  const from = await drag.boundingBox();
  const to = await row('mobile-left').boundingBox();
  expect(from).not.toBeNull();
  expect(to).not.toBeNull();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => dialog.locator('.scene-table-editor-row:visible').evaluateAll(nodes =>
    nodes.map(node => node.dataset.sourceRowIds))).toEqual(['mobile-full', 'mobile-right', 'mobile-left', 'mobile-left-section']);

  await dialog.getByRole('button', { name: 'Открыть скрытые строки', exact: true }).click();
  await expect(dialog).toHaveAttribute('data-mobile-mode', 'hidden');
  await dialog.getByRole('button', { name: 'Показать строку ' + product.name, exact: true }).click();
  await expect(dialog).toHaveAttribute('data-mobile-mode', 'list');
  await expect(right).toHaveAttribute('aria-pressed', 'true');
  await expect(row('mobile-hidden')).toBeVisible();
  await dialog.getByRole('button', { name: '+ Раздел', exact: true }).click();
  const newSection = dialog.locator('.scene-table-editor-row.is-selected .editor-preview-section-input');
  await newSection.fill('МОБИЛЬНЫЙ РАЗДЕЛ');
  await expect(dialog).toHaveAttribute('data-mobile-mode', 'row');
  await expect(newSection).toHaveValue('МОБИЛЬНЫЙ РАЗДЕЛ');
  await page.setViewportSize({ width: 390, height: 480 });
  expect((await dialog.boundingBox())?.height).toBeLessThanOrEqual(480);
  await expect(newSection).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.locator('.scene-table-editor-close').click();
  await expect(page.locator('#scene-editor-table-edit-layer')).toBeHidden();
  await expect(page.locator('.scene-editor-properties-panel')).toBeVisible();
  await expect(page.locator('[data-scene-panel-backdrop]')).toBeVisible();
  await expect(page.getByRole('button', { name: /Свойства/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.scene-editor-layers-panel')).toHaveAttribute('inert', '');
  await page.setViewportSize({ width: 390, height: 650 }); // Simulates reduced visual height while typing.
  await expect(page.locator('.scene-editor-properties-panel')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const propertySheet = await page.locator('.scene-editor-properties-panel').boundingBox();
  expect(propertySheet.width).toBeGreaterThanOrEqual(370);
  const propertyLabels = await page.locator('.scene-editor-properties .field>span').all();
  expect(propertyLabels.length).toBeGreaterThan(0);
  expect(await propertyLabels[0].evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(14);
  const closeProperties = page.getByRole('button', { name: 'Закрыть свойства' });
  await closeProperties.click();
  await expect(page.locator('.scene-editor-properties-panel')).toBeHidden();
  await expect(page.locator('[data-scene-panel-backdrop]')).toBeHidden();
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith(`/api/screens/${screen.id}/draft`) && r.request().method() === 'PUT' && r.ok()),
    page.locator('#scene-editor-save').click()
  ]);
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Сохранено');
  const persisted = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  expect(persisted.draft.rows.slice(0, 3).map(item => item.id)).toEqual(['mobile-full', 'mobile-right', 'mobile-left']);
  expect(persisted.draft.rows.find(item => item.id === 'mobile-right').column).toBe('left');
  expect(persisted.draft.rows.find(item => item.id === 'mobile-hidden').enabled).toBe(true);
  expect(persisted.draft.rows.find(item => item.name === 'МОБИЛЬНЫЙ РАЗДЕЛ').column).toBe('right');
  for (const key of ['table_x', 'table_y', 'table_width_px', 'table_height_px']) {
    expect(persisted.draft.settings[key]).toBe(editor.draft.settings[key]);
  }

  await page.locator('[data-scene-mobile-table]').click();
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(row('mobile-left')).toBeVisible();
  await expect(row('mobile-hidden')).toBeVisible();
  await expect(dialog.locator('.scene-table-mobile-nav')).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.locator('.scene-table-editor-close').click();
  await expect(page.locator('.scene-editor-properties-panel')).toBeHidden();
  await page.getByRole('button', { name: /Свойства/ }).click();
  await expect(page.locator('.scene-editor-properties-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.scene-editor-properties-panel')).toBeHidden();
  await page.getByRole('button', { name: /Слои/ }).click();
  await expect(page.locator('.scene-editor-layers-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Закрыть слои' }).click();
  await expect(page.locator('.scene-editor-layers-panel')).toBeHidden();

  await addConstructorElement(page, 'Текстовое поле');
  await expect(page.locator('.scene-editor-selection-box')).toHaveCount(1);
  await expect(page.locator('.scene-editor-resize-handle')).toHaveCount(8);
});


test('Scene weather preview resolves selected city and intrinsic autoscale keeps content inside the element box', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen } = await fixture(page);
  const promotionBundle = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  const promotionSave = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: promotionBundle.draft.revision,
    rows: promotionBundle.draft.rows.map((row) => row.kind === 'item'
      ? { ...row, promotion: true, promotion_text: 'АКЦИЯ' }
      : row),
    settings: promotionBundle.draft.settings,
    scene: promotionBundle.draft.scene
  } });
  expect(promotionSave.ok()).toBeTruthy();

  await page.route('**/api/weather/locations**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ name: 'Комсомольск-на-Амуре', admin1: 'Хабаровский край', country: 'Россия', latitude: 50.5503, longitude: 137.0079, timezone: 'Asia/Vladivostok' }])
    });
  });
  const previewRequests = [];
  let previewAttempts = 0;
  await page.route('**/api/weather/preview**', async (route) => {
    const url = new URL(route.request().url());
    previewRequests.push(Object.fromEntries(url.searchParams));
    previewAttempts += 1;
    if (previewAttempts === 1) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporary weather provider failure' }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        location_name: url.searchParams.get('name'),
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude')),
        timezone: url.searchParams.get('timezone'),
        temperature: 7,
        apparent_temperature: 5,
        humidity: 71,
        wind_speed: 9,
        wind_direction: 225,
        weather_code: 3,
        is_day: true,
        condition: 'Облачно',
        icon: 'cloud',
        updated_at: new Date().toISOString(),
        forecast: [
          { time: new Date(Date.now() + 3600000).toISOString(), temperature: 8, icon: 'cloud' },
          { time: new Date(Date.now() + 7200000).toISOString(), temperature: 7, icon: 'cloud' },
          { time: new Date(Date.now() + 10800000).toISOString(), temperature: 6, icon: 'cloud' }
        ]
      })
    });
  });

  await page.goto(`/scene?screen=${screen.id}`);
  await addConstructorElement(page, 'Погода');

  const location = page.locator('#scene-editor-properties').getByLabel('Населённый пункт');
  await location.fill('Комсомольск-на-Амуре');
  const latitudeField = page.locator('#scene-editor-properties').getByLabel('Широта');
  const longitudeField = page.locator('#scene-editor-properties').getByLabel('Долгота');
  await expect(latitudeField).toHaveValue('50.5503');
  await expect(longitudeField).toHaveValue('137.0079');
  await expect(latitudeField).toHaveAttribute('step', 'any');
  await expect(longitudeField).toHaveAttribute('step', 'any');
  expect(await latitudeField.evaluate((field) => field.validity.valid)).toBe(true);
  expect(await longitudeField.evaluate((field) => field.validity.valid)).toBe(true);
  await expect(page.locator('#scene-editor-properties').getByLabel('Часовой пояс')).toHaveValue('Asia/Vladivostok');

  const weatherNode = page.locator('div[data-scene-element-type="weather"][data-scene-element-id]');
  await expect(page.locator('.scene-editor-layer-select strong')).toHaveText('Погода');
  await expect(page.locator('.scene-editor-selection-box.is-selected')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const weatherLocation = weatherNode.locator('.weather-widget-location');
  await expect(weatherLocation).toHaveText('Комсомольск-на-Амуре');
  const locationLayout = await weatherLocation.evaluate((node) => {
    const content = node.parentElement;
    const rect = node.getBoundingClientRect();
    const contentRect = content?.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      text: node.textContent,
      width: rect.width,
      contentWidth: contentRect?.width || 0,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflowX: style.overflowX,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth
    };
  });
  expect(locationLayout.text).toBe('Комсомольск-на-Амуре');
  expect(locationLayout.width).toBeGreaterThan(locationLayout.contentWidth * .95);
  expect(locationLayout.whiteSpace).toBe('normal');
  expect(locationLayout.textOverflow).toBe('clip');
  expect(locationLayout.scrollWidth).toBeLessThanOrEqual(locationLayout.clientWidth + 1);
  await expect(weatherNode.locator('.weather-widget-temperature')).toHaveText('7°');
  const weatherIcon = weatherNode.locator('.weather-widget-icon');
  const weatherTemperature = weatherNode.locator('.weather-widget-temperature');
  await expect(weatherIcon).toHaveCount(1);
  await expect(weatherIcon).toBeVisible();
  await expect(weatherNode.locator('.weather-widget-visual')).toHaveCount(0);
  await expect(weatherNode.locator('.weather-atmosphere')).toHaveCount(0);
  await expect(weatherNode.locator('.weather-widget-fact', { hasText: 'Ощущается' }).locator('.weather-widget-fact-value')).toHaveText('5°');
  await expect(weatherNode.locator('.weather-widget-fact', { hasText: 'Влажность' }).locator('.weather-widget-fact-value')).toHaveText('71%');
  await expect(weatherNode.locator('.weather-widget-fact', { hasText: 'Ветер' }).locator('.weather-widget-fact-value')).toHaveText('ЮЗ · 9 км/ч');
  const weatherColumns = await weatherNode.evaluate((node) => {
    const icon = node.querySelector('.weather-widget-icon')?.getBoundingClientRect();
    const temperature = node.querySelector('.weather-widget-temperature')?.getBoundingClientRect();
    if (!icon || !temperature) return null;
    return {
      iconCenter: icon.left + icon.width / 2,
      temperatureCenter: temperature.left + temperature.width / 2
    };
  });
  expect(weatherColumns).not.toBeNull();
  expect(weatherColumns.iconCenter).toBeLessThan(weatherColumns.temperatureCenter);
  const stableWeatherWidget = weatherNode.locator('.weather-widget');
  const stableWeatherContent = weatherNode.locator('[data-scene-weather-mount]');
  const weatherMetrics = () => weatherNode.evaluate((node) => {
    const logicalFromPercent = (value, total) => (Number.parseFloat(value) / 100) * total;
    const left = node.style.left;
    const top = node.style.top;
    const width = node.style.width;
    const height = node.style.height;
    if (![left, top, width, height].every((value) => value.endsWith('%'))) return null;
    return {
      x: logicalFromPercent(left, 1920),
      y: logicalFromPercent(top, 1080),
      width: logicalFromPercent(width, 1920),
      height: logicalFromPercent(height, 1080)
    };
  });
  const weatherBefore = await weatherMetrics();
  const weatherContentScaleBefore = Number(await stableWeatherContent.getAttribute('data-scene-content-scale'));
  const viewportScaleBefore = Number(await page.locator('#scene-editor-stage').getAttribute('data-scene-viewport-scale'));

  await page.locator('#scene-editor-promotion-layer').click();
  const promotionTypography = page.locator('#scene-editor-properties').getByLabel('Размер шрифта акции');
  await promotionTypography.fill('130');
  await promotionTypography.fill('110');

  const weatherAfter = await weatherMetrics();
  const weatherContentScaleAfter = Number(await stableWeatherContent.getAttribute('data-scene-content-scale'));
  const viewportScaleAfter = Number(await page.locator('#scene-editor-stage').getAttribute('data-scene-viewport-scale'));
  expect(weatherBefore).not.toBeNull();
  expect(weatherAfter).not.toBeNull();
  expect(Math.abs(viewportScaleBefore - viewportScaleAfter)).toBeLessThan(.000001);
  expect(Math.abs(weatherContentScaleBefore - weatherContentScaleAfter)).toBeLessThan(.0001);
  expect(weatherAfter).toEqual(weatherBefore);
  const weatherType = await weatherNode.evaluate((node) => {
    const facts = node.querySelector('.weather-widget-facts');
    const time = node.querySelector('.weather-widget-forecast-item > span');
    return {
      factsSize: facts ? parseFloat(getComputedStyle(facts).fontSize) : 0,
      timeSize: time ? parseFloat(getComputedStyle(time).fontSize) : 0
    };
  });
  expect(weatherType.factsSize).toBeGreaterThanOrEqual(12);
  expect(weatherType.timeSize).toBeGreaterThanOrEqual(11);
  const weatherEmphasis = await weatherNode.evaluate((node) => {
    const location = node.querySelector('.weather-widget-location');
    const temperature = node.querySelector('.weather-widget-temperature');
    const icon = node.querySelector('.weather-widget-icon');
    const locationStyle = location ? getComputedStyle(location) : null;
    const temperatureStyle = temperature ? getComputedStyle(temperature) : null;
    return {
      locationSize: locationStyle ? parseFloat(locationStyle.fontSize) : 0,
      temperatureSize: temperatureStyle ? parseFloat(temperatureStyle.fontSize) : 0,
      locationShadow: locationStyle?.textShadow || 'none',
      temperatureShadow: temperatureStyle?.textShadow || 'none',
      iconWidth: icon ? parseFloat(getComputedStyle(icon).width) : 0,
      iconFilter: icon ? getComputedStyle(icon).filter : 'none'
    };
  });
  expect(weatherEmphasis.locationSize).toBeGreaterThanOrEqual(12);
  expect(weatherEmphasis.temperatureSize).toBeGreaterThanOrEqual(40);
  expect(weatherEmphasis.locationShadow).not.toBe('none');
  expect(weatherEmphasis.temperatureShadow).not.toBe('none');
  expect(weatherEmphasis.iconWidth).toBeGreaterThanOrEqual(50);
  expect(weatherEmphasis.iconFilter).toBe('none');
  await expect.poll(() => previewRequests.length, { timeout: 7000 }).toBeGreaterThanOrEqual(2);
  expect(previewRequests.at(-1)).toMatchObject({
    name: 'Комсомольск-на-Амуре',
    latitude: '50.5503',
    longitude: '137.0079',
    timezone: 'Asia/Vladivostok'
  });

  await page.locator('.scene-editor-layer-select', { hasText: 'Погода' }).click();
  await expect(page.locator('#scene-editor-properties-title')).toContainText('Элемент');

  const width = page.locator('#scene-editor-properties').getByLabel('Ширина');
  const height = page.locator('#scene-editor-properties').getByLabel('Высота');
  await width.fill('250');
  await height.fill('150');

  await expect.poll(async () => weatherNode.evaluate((node) => {
    const outer = node.getBoundingClientRect();
    const widget = node.querySelector('.weather-widget');
    const content = node.querySelector('.weather-widget-content');
    if (!(widget instanceof HTMLElement) || !(content instanceof HTMLElement)) return false;
    const widgetRect = widget.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const widgetInside =
      widgetRect.left >= outer.left - 1 && widgetRect.top >= outer.top - 1
      && widgetRect.right <= outer.right + 1 && widgetRect.bottom <= outer.bottom + 1;
    const contentInsideWidget =
      contentRect.left >= widgetRect.left - 1 && contentRect.top >= widgetRect.top - 1
      && contentRect.right <= widgetRect.right + 1 && contentRect.bottom <= widgetRect.bottom + 1;
    return widgetInside && contentInsideWidget && getComputedStyle(widget).overflow === 'hidden';
  })).toBe(true);

  await expect(weatherNode).toHaveCSS('overflow', 'hidden');
  await expect(weatherNode.locator('.weather-widget-visual')).toHaveCount(0);
  await expect(weatherNode.locator('.weather-widget-facts')).not.toHaveCSS('display', 'none');
  const weatherMount = weatherNode.locator('[data-scene-weather-mount]');
  const effectiveScale = Number(await weatherMount.getAttribute('data-scene-content-scale'));
  expect(effectiveScale).toBe(1);
  const fillGeometry = await weatherNode.evaluate((node) => {
    const outer = node.getBoundingClientRect();
    const mount = node.querySelector('[data-scene-weather-mount]')?.getBoundingClientRect();
    if (!mount) return null;
    return {
      widthDelta: Math.abs(outer.width - mount.width),
      heightDelta: Math.abs(outer.height - mount.height),
      leftDelta: Math.abs(outer.left - mount.left),
      topDelta: Math.abs(outer.top - mount.top)
    };
  });
  expect(fillGeometry).not.toBeNull();
  for (const delta of Object.values(fillGeometry)) expect(delta).toBeLessThan(.1);
});


test('Scene weather uses same-origin preview even when navigator reports offline', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  });
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen } = await fixture(page);

  const editorResponse = await page.request.get(`/api/screens/${screen.id}/editor`);
  expect(editorResponse.ok()).toBeTruthy();
  const editor = await editorResponse.json();
  const weatherElement = {
    id: 'weather-offline-probe',
    type: 'weather',
    enabled: true,
    x: 1400,
    y: 0,
    width: 520,
    height: 360,
    z_index: 20,
    opacity: 1,
    rotation_deg: 0,
    content_auto_scale: true,
    content_scale_percent: 100,
    content_reference_width: 520,
    content_reference_height: 360,
    weather: {
      mode: 'current-and-forecast',
      location_name: 'Комсомольск-на-Амуре',
      latitude: 50.55034,
      longitude: 137.00995,
      timezone: 'Asia/Vladivostok',
      refresh_minutes: 15,
      show_location: true,
      show_condition: true,
      show_feels_like: true,
      show_humidity: true,
      show_wind: true,
      show_forecast: true,
      forecast_items: 3,
      temperature_font_family: 'arial',
      temperature_size_percent: 100,
      location_size_percent: 100
    }
  };
  const save = await page.request.put(`/api/screens/${screen.id}/draft`, { data: {
    revision: editor.draft.revision,
    rows: editor.draft.rows,
    settings: editor.draft.settings,
    scene: { version: 1, elements: [weatherElement] }
  } });
  expect(save.ok()).toBeTruthy();

  let previewRequests = 0;
  await page.route('**/api/weather/preview**', async (route) => {
    previewRequests += 1;
    const url = new URL(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        location_name: url.searchParams.get('name'),
        latitude: Number(url.searchParams.get('latitude')),
        longitude: Number(url.searchParams.get('longitude')),
        timezone: url.searchParams.get('timezone'),
        temperature: 9,
        apparent_temperature: 7,
        humidity: 68,
        wind_speed: 11,
        weather_code: 3,
        is_day: true,
        condition: 'Облачно',
        icon: 'cloud',
        updated_at: new Date().toISOString(),
        forecast: []
      })
    });
  });

  await page.goto(`/scene?screen=${screen.id}`);
  const weather = page.locator('[data-scene-element-id="weather-offline-probe"]');
  await expect(weather.locator('.weather-widget-location')).toHaveText('Комсомольск-на-Амуре', { timeout: 5000 });
  await expect(weather.locator('.weather-widget-temperature')).toHaveText('9°');
  expect(previewRequests).toBeGreaterThanOrEqual(1);
});

test('Scene editor stays readable at desktop and small phone widths without changing TV geometry', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await login(page);
  const { screen } = await fixture(page);
  await page.goto(`/scene?screen=${screen.id}`);
  await page.locator('#scene-editor-table-layer').click();

  for (const width of [1366, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const props = page.locator('.scene-editor-properties-panel');
    const bounds = await props.boundingBox();
    expect(bounds.width).toBeGreaterThanOrEqual(335);
    const input = page.locator('#scene-editor-properties input').first();
    if (await input.count()) {
      expect(await input.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(13);
      expect((await input.boundingBox()).height).toBeGreaterThanOrEqual(36);
    }
  }

  for (const width of [320, 360, 390, 430, 768]) {
    await page.setViewportSize({ width, height: 800 });
    const commandbar = await page.locator('.scene-editor-commandbar').boundingBox();
    expect(commandbar.x).toBeGreaterThanOrEqual(0);
    expect(commandbar.x + commandbar.width).toBeLessThanOrEqual(width + 1);
    await page.getByRole('button', { name: /Свойства/ }).click();
    const panel = page.locator('.scene-editor-properties-panel');
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    const input = page.locator('#scene-editor-properties input').first();
    if (await input.count()) {
      expect(await input.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
      expect((await input.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    const stageGeometry = await page.locator('#scene-editor-stage').evaluate((el) => ({
      width: el.dataset.sceneViewportWidth,
      height: el.dataset.sceneViewportHeight
    }));
    expect(stageGeometry).toEqual({ width: '1920', height: '1080' });
    await page.getByRole('button', { name: 'Закрыть свойства' }).click();
    await expect(panel).toBeHidden();
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  }
});

test('apply to monitors keeps readable independent rows and uses a single scroll area', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen, location } = await fixture(page);
  for (let i = 0; i < 6; i += 1) {
    const response = await page.request.post(`/api/locations/${location.id}/screens`, { data: {} });
    expect(response.status()).toBe(201);
  }
  await page.goto(`/scene?screen=${screen.id}`);
  await page.locator('#scene-editor-background-layer').click();
  const multiApply = page.locator('.scene-editor-multi-apply');
  await multiApply.locator('summary').click();
  const list = multiApply.locator('.scene-editor-multi-apply-list');
  const rows = list.locator('.scene-editor-multi-apply-target').filter({ hasText: location.name });
  await expect(rows).toHaveCount(6);
  for (const width of [1600, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    if (width <= 1100) {
      await page.getByRole('button', { name: /Свойства/ }).click();
      await expect(page.locator('.scene-editor-properties-panel')).toBeVisible();
    }
    const measurements = await rows.evaluateAll((targets) => targets.map((row) => {
      const check = row.querySelector('input[type="checkbox"]');
      const name = row.querySelector('span');
      const r = row.getBoundingClientRect(), c = check.getBoundingClientRect();
      return {
        rowHeight: r.height, checkboxHeight: c.height, checkboxWidth: c.width,
        font: parseFloat(getComputedStyle(name).fontSize),
        contained: c.top >= r.top - 1 && c.bottom <= r.bottom + 1,
        nameWrap: getComputedStyle(name).whiteSpace
      };
    }));
    for (const item of measurements) {
      expect(item.rowHeight).toBeGreaterThanOrEqual(width <= 1100 ? 48 : 44);
      expect(item.checkboxHeight).toBeGreaterThanOrEqual(19);
      expect(item.checkboxHeight).toBeLessThanOrEqual(22);
      expect(item.checkboxWidth).toBeGreaterThanOrEqual(19);
      expect(item.contained).toBe(true);
      expect(item.font).toBeGreaterThanOrEqual(width <= 1100 ? 15 : 13);
      expect(item.nameWrap).toBe('normal');
    }
    expect(await list.evaluate((node) => getComputedStyle(node).overflowY)).toBe('visible');
    const apply = multiApply.getByRole('button', { name: 'Применить к выбранным' });
    await expect(apply).toBeDisabled();
    expect((await apply.boundingBox()).height).toBeGreaterThanOrEqual(width <= 1100 ? 48 : 44);
    if (width <= 1100) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
      await page.getByRole('button', { name: 'Закрыть свойства' }).click();
    }
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await rows.first().getByRole('checkbox').check();
  await expect(multiApply.getByRole('button', { name: 'Применить к выбранным' })).toBeEnabled();
});

test('winter decoration is optional, previewed, saved and removed in the scene editor', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen } = await fixture(page);
  await page.goto(`/scene?screen=${screen.id}`);
  const layer = page.locator('#scene-editor-stage [data-winter-effect]');
  const select = page.getByLabel('Зимний декор');
  await page.locator('#scene-editor-background-layer').click();
  await expect(select).toHaveValue('off');
  await expect(layer).toHaveCount(0);
  await select.selectOption('snowbanks');
  await expect(layer).toHaveAttribute('data-winter-effect', 'snowbanks');
  await expect(layer.locator('.player-winter-flake')).toHaveCount(0);
  await select.selectOption('snowbanks-and-snow');
  await expect(layer.locator('.player-winter-flake')).toHaveCount(18);
  const snow = page.getByLabel('Высота снега');
  const frost = page.getByLabel('Морозный иней');
  const piles = page.getByLabel('Плотность снега');
  for (const control of [snow, frost]) await expect(control).toHaveValue('50');
  await expect(piles).toHaveValue('12.5');
  await piles.fill('0');
  await expect(layer.locator('[data-winter-kind="snow"]')).toHaveCount(0);
  await expect(layer.locator('.player-winter-flake')).toHaveCount(18);
  await expect(piles).toHaveAttribute('min', '0');
  await expect(piles).toHaveAttribute('max', '100');
  await piles.fill('50');
  await expect(layer.locator('[data-winter-kind="snow"]').first()).toBeVisible();
  await piles.fill('100');
  await expect(layer.locator('[data-winter-kind="snow"]').first()).toBeVisible();
  await snow.fill('0');
  await expect(layer.locator('[data-winter-kind="snow"]')).toHaveCount(0);
  await expect(layer.locator('[data-winter-kind="frost"]').first()).toBeVisible();
  await snow.fill('25');
  await expect(layer.locator('.player-winter-flake')).toHaveCount(9);
  await frost.fill('0');
  await expect(layer.locator('[data-winter-kind="frost"]')).toHaveCount(0);
  await expect(layer.locator('[data-winter-kind="snow"]').first()).toBeVisible();
  await Promise.all([
    page.waitForResponse(r => r.url().endsWith(`/api/screens/${screen.id}/draft`) && r.request().method() === 'PUT' && r.ok()),
    page.locator('#scene-editor-save').click()
  ]);
  const saved = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  expect(saved.draft.scene.winter_effect).toBe('snowbanks-and-snow');
  expect(saved.draft.scene.winter_snow_percent).toBe(25);
  expect(saved.draft.scene.winter_piles_percent).toBe(400);
  expect(saved.draft.scene.winter_frost_percent).toBe(0);
  await page.reload();
  await page.locator('#scene-editor-background-layer').click();
  await expect(select).toHaveValue('snowbanks-and-snow');
  await expect(snow).toHaveValue('25');
  await expect(piles).toHaveValue('100');
  await expect(frost).toHaveValue('0');
  await select.selectOption('off');
  await expect(layer).toHaveCount(0);
});

test('client-side navigation respects unsaved scene changes and disposes the editor', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen } = await fixture(page);
  await page.goto(`/scene?screen=${screen.id}`);
  await expect(page.locator('#scene-editor-save')).toBeEnabled();
  await page.locator('#scene-editor-background-layer').click();
  await page.getByLabel('Зимний декор').selectOption('snowbanks');
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Не сохранено');

  const refused = await page.evaluate(async () => {
    const { navigate } = await import('/js/core/router.js');
    const confirm = window.confirm;
    const prompts = [];
    window.confirm = message => {
      prompts.push(message);
      return false;
    };
    try {
      return { result: await navigate('/screens'), prompts, path: location.pathname };
    } finally {
      window.confirm = confirm;
    }
  });
  expect(refused.result).toBe(false);
  expect(refused.prompts).toHaveLength(1);
  expect(refused.prompts[0]).toContain('несохранённые изменения');
  expect(refused.path).toBe('/scene');
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Не сохранено');

  const accepted = await page.evaluate(async () => {
    const { navigate } = await import('/js/core/router.js');
    const confirm = window.confirm;
    window.confirm = () => true;
    try { return await navigate('/screens'); }
    finally { window.confirm = confirm; }
  });
  expect(accepted).toBe(true);
  await expect(page).toHaveURL(/\/screens$/);
  await expect(page.locator('#scene-editor-form')).toHaveCount(0);
});


test('a delayed save acknowledgement preserves edits made during the request', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await login(page);
  const { screen } = await fixture(page);
  await page.goto(`/scene?screen=${screen.id}`);
  await expect(page.locator('#scene-editor-save')).toBeEnabled();
  await page.locator('#scene-editor-background-layer').click();
  const winter = page.getByLabel('Зимний декор');
  await winter.selectOption('snowbanks');

  let acknowledge;
  let received;
  const gate = new Promise(resolve => { acknowledge = resolve; });
  const requestReceived = new Promise(resolve => { received = resolve; });
  const pattern = `**/api/screens/${screen.id}/draft`;
  await page.route(pattern, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    received(response.status());
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.locator('#scene-editor-save').click();
    expect(await requestReceived).toBe(200);
    await winter.selectOption('snowbanks-and-snow');
    acknowledge();
    await expect(page.locator('#scene-editor-message')).toContainText('новые несохранённые изменения');
    await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Не сохранено');
    await expect(winter).toHaveValue('snowbanks-and-snow');
    await expect(page.locator('#scene-editor-save')).toBeEnabled();
  } finally {
    acknowledge();
    await page.unroute(pattern);
  }
  await page.locator('#scene-editor-save').click();
  await expect(page.locator('#scene-editor-dirty-state')).toHaveText('Сохранено');
  const saved = await (await page.request.get(`/api/screens/${screen.id}/editor`)).json();
  expect(saved.draft.scene.winter_effect).toBe('snowbanks-and-snow');
});
