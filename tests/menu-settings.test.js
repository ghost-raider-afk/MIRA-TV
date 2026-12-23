import assert from 'node:assert/strict';
import test from 'node:test';
import { menuSettingsInput } from '../src/contracts/menu-settings.js';

test('monitor settings contract stores only canonical renderer and theme fields', () => {
  const settings = menuSettingsInput({
    background_color: '#101828',
    background_image_url: '/site-assets/screens/background-123e4567-e89b-12d3-a456-426614174000.png',
    accent_color: '#f4c915', text_color: '#f8fafc', font_scale_percent: 92, font_family: 'tahoma-bold',
    table_x: 40, table_y: 20, table_width_px: 1200, table_height_px: 700,
    font_scale: 'large', table_width: 'wide', title: 'legacy'
  });
  assert.deepEqual(settings, {
    theme: {
      schema_version: 1,
      preset_id: 'legacy',
      preset_version: 1,
      brand: {
        name: '', caption: '', logo_element_id: '', logo_url: '',
        name_font_family: '', name_font_size_px: 64, name_font_weight: 900,
        caption_font_family: '', caption_font_size_px: 20, caption_font_weight: 700
      },
      utility_slot: {
        mode: 'none', text: '', weather_element_id: '',
        font_family: '', font_size_px: 28, font_weight: 800,
        temperature_font_family: '', temperature_font_size_pt: 48,
        location_font_size_pt: 14, icon_scale_percent: 100,
        weather: {
          location_name: '', latitude: null, longitude: null, timezone: 'auto',
          refresh_minutes: 15, show_condition: true, show_forecast: true, forecast_items: 3
        }
      },
      decor: { source_url: '' },
      legal: {
        text: '', age_text: '18+', font_family: 'mira-condensed',
        font_size_px: 30, font_weight: 600, letter_spacing_px: 0
      },
      overrides: []
    },
    table_style: 'legacy',
    background_color: '#101828',
    background_image_url: '/site-assets/screens/background-123e4567-e89b-12d3-a456-426614174000.png',
    accent_color: '#F4C915', text_color: '#F8FAFC', font_scale_percent: 92, font_family: 'tahoma-bold',
    price_font_size_pt: 27,
    show_secondary_price: false,
    promotion_badge_shape: 'base', promotion_font_family: 'arial-narrow', promotion_font_size_percent: 100,
    promotion_font_weight: 900, promotion_font_height_percent: 112, promotion_letter_spacing_px: 0,
    table_x: 40, table_y: 20, table_width_px: 1200, table_height_px: 700
  });
  assert.equal(Object.hasOwn(settings, 'font_scale'), false);
  assert.equal(Object.hasOwn(settings, 'table_width'), false);
  assert.equal(Object.hasOwn(settings, 'title'), false);
});

test('menu font scale has one validated range', () => {
  assert.equal(menuSettingsInput({ font_scale_percent: '55' }).font_scale_percent, 55);
  assert.equal(menuSettingsInput({ font_scale_percent: 130 }).font_scale_percent, 130);
  assert.throws(() => menuSettingsInput({ font_scale_percent: 54 }), /55 до 130/);
  assert.throws(() => menuSettingsInput({ font_scale_percent: 131 }), /55 до 130/);
  assert.throws(() => menuSettingsInput({ font_scale_percent: '90.5' }), /55 до 130/);
});

test('price font size uses independent point-size limits and keeps the legacy default', () => {
  assert.equal(menuSettingsInput({}).price_font_size_pt, 27);
  assert.equal(menuSettingsInput({ price_font_size_pt: 18 }).price_font_size_pt, 18);
  assert.equal(menuSettingsInput({ price_font_size_pt: 40 }).price_font_size_pt, 40);
  assert.throws(() => menuSettingsInput({ price_font_size_pt: 17 }), /price_font_size_pt/);
  assert.throws(() => menuSettingsInput({ price_font_size_pt: 41 }), /price_font_size_pt/);
});

test('table font is allowlisted and defaults to Arial Narrow', () => {
  assert.equal(menuSettingsInput({}).font_family, 'arial-narrow');
  assert.equal(menuSettingsInput({ font_family: 'tahoma-bold' }).font_family, 'tahoma-bold');
  assert.throws(() => menuSettingsInput({ font_family: 'external-font' }), /Шрифт таблицы/);
});

test('promotion badge shape and typography are allowlisted', () => {
  const settings = menuSettingsInput({
    promotion_badge_shape: 'chevron',
    promotion_font_family: 'tahoma-bold',
    promotion_font_size_percent: 128,
    promotion_font_weight: 800,
    promotion_font_height_percent: 124,
    promotion_letter_spacing_px: 2
  });
  assert.equal(settings.promotion_badge_shape, 'chevron');
  assert.equal(settings.promotion_font_family, 'tahoma-bold');
  assert.equal(settings.promotion_font_size_percent, 128);
  assert.equal(settings.promotion_font_weight, 800);
  assert.equal(settings.promotion_font_height_percent, 124);
  assert.equal(settings.promotion_letter_spacing_px, 2);
  assert.throws(() => menuSettingsInput({ promotion_badge_shape: 'starburst' }), /Форма плашки/);
  assert.throws(() => menuSettingsInput({ promotion_font_family: 'remote-font' }), /Шрифт акции/);
});

test('table geometry is bounded by monitor dimensions', () => {
  const settings = menuSettingsInput({ table_x: 100, table_y: 50, table_width_px: 1400, table_height_px: 800 }, { maxWidth: 1600, maxHeight: 900 });
  assert.equal(settings.table_x, 100);
  assert.equal(settings.table_width_px, 1400);
  assert.throws(() => menuSettingsInput({ table_x: 500, table_width_px: 1200 }, { maxWidth: 1600, maxHeight: 900 }), /правую границу/);
  assert.throws(() => menuSettingsInput({ table_y: 200, table_height_px: 800 }, { maxWidth: 1600, maxHeight: 900 }), /нижнюю границу/);
});

test('client cannot inject arbitrary or legacy background asset URL', () => {
  assert.throws(() => menuSettingsInput({ background_image_url: 'https://example.test/background.png' }), /недопустимый адрес/);
  assert.throws(() => menuSettingsInput({ background_image_url: '/site-assets/templates/background-123e4567-e89b-12d3-a456-426614174000.webp' }), /недопустимый адрес/);
  assert.equal(menuSettingsInput({ background_image_url: '/site-assets/screens/background-123e4567-e89b-12d3-a456-426614174000.webp' }).background_image_url.endsWith('.webp'), true);
});

test('one-and-a-half-litre price visibility is optional and strictly boolean', () => {
  assert.equal(menuSettingsInput({}).show_secondary_price, false);
  assert.equal(menuSettingsInput({ show_secondary_price: true }).show_secondary_price, true);
  assert.equal(menuSettingsInput({ show_secondary_price: false }).show_secondary_price, false);
  assert.throws(() => menuSettingsInput({ show_secondary_price: 'true' }), /Показ цены/);
});
