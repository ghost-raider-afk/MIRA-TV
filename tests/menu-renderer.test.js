import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMenuThemeSettings } from '../src/web/admin-ui/public/js/themes/menu-theme-registry.js';
import {
  buildDisplayLines,
  buildRenderLayout,
  buildRenderModel,
  buildTableSvg,
  formatProductMetadata,
  formatStrength,
  MENU_REFERENCE
} from '../src/web/admin-ui/public/js/editor/renderer.js';

const product = Object.freeze({
  id: 1,
  name: 'БАВАРИЯ ПШЕНИЧНОЕ',
  producer: 'ООО «Портал», п. Солнечный',
  strength: '4,6°',
  beverage_color: 'light',
  filtration: 'unfiltered',
  price_primary: '179',
  price_secondary: '268.50',
  active: true
});

function state(count = 4, scale = 100, fontFamily = 'arial-narrow', priceFontSizePt = 27) {
  return {
    settings: {
      background_color: '#101828',
      accent_color: '#F6C90E',
      text_color: '#F8FAFC',
      font_scale_percent: scale,
      font_family: fontFamily,
      price_font_size_pt: priceFontSizePt
    },
    rows: [
      { id: 'section', kind: 'section', name: 'ПИВО СВЕТЛОЕ НЕФИЛЬТРОВАННОЕ', enabled: true },
      ...Array.from({ length: count }, (_, index) => ({ id: `item-${index}`, kind: 'item', product_id: 1, enabled: true }))
    ]
  };
}

function rendered(count = 4, scale = 100, fontFamily = 'arial-narrow', priceFontSizePt = 27) {
  const model = buildRenderModel(state(count, scale, fontFamily, priceFontSizePt), { width: 1920, height: 1080 });
  const lines = buildDisplayLines(model, { products: [product] });
  const layout = buildRenderLayout(model, lines);
  return { model, lines, layout, svg: buildTableSvg(model, lines, layout) };
}

test('canonical coordinates are the supplied MIRA-TV 1 1920x1080 reference', () => {
  assert.deepEqual({
    width: MENU_REFERENCE.width,
    height: MENU_REFERENCE.height,
    left: MENU_REFERENCE.tableX,
    right: MENU_REFERENCE.tableRight,
    widthTable: MENU_REFERENCE.tableWidth,
    top: MENU_REFERENCE.tableTop,
    bottom: MENU_REFERENCE.tableBottom,
    row: MENU_REFERENCE.rowHeight,
    secondaryPriceX: MENU_REFERENCE.secondaryPriceX
  }, {
    width: 1920,
    height: 1080,
    left: 56,
    right: 1430,
    widthTable: 1374,
    top: 15,
    bottom: 940,
    row: 53.5,
    secondaryPriceX: 1405
  });
});

test('second line is built from catalog producer, strength, color and filtration', () => {
  assert.equal(formatStrength('4,6°'), '4,6%');
  assert.equal(formatStrength('5.0'), '5.0%');
  assert.equal(formatStrength('4,2%'), '4,2%');
  assert.equal(formatProductMetadata(product), 'ООО «Портал», п. Солнечный · 4,6% · светлое · нефильтрованное');

  const { lines } = rendered();
  assert.equal(lines[1].metadata, 'ООО «Портал», п. Солнечный · 4,6% · светлое · нефильтрованное');
});

test('classic SVG shows one litre price in the rightmost column without changing table geometry', () => {
  const { svg, layout } = rendered();
  assert.match(svg, /viewBox="0 0 1920 1080"/);
  assert.equal(layout.horizontal.primaryPriceX, 1258);
  assert.equal(layout.horizontal.secondaryPriceX, 1405);
  assert.match(svg, /x1="65"[^>]*x2="1430"[^>]*class="separator"/);
  assert.equal((svg.match(/class="section-price-divider"/g) || []).length, 1);
  assert.doesNotMatch(svg, /<line[^>]*x1="1405"[^>]*y2=/);
  assert.match(svg, /<text x="1331.5"[^>]*class="price-label"[^>]*text-anchor="middle"[^>]*>1 Л<\/text>/);
  assert.doesNotMatch(svg, /1,5 Л|<text x="1184.5"[^>]*class="price-label"/);
  assert.match(svg, /class="table-section">\s*<rect[^>]*x="56"[^>]*width="1374"[^>]*rx="5"/);
  assert.match(svg, /class="item-name"[^>]*>БАВАРИЯ ПШЕНИЧНОЕ<\/text>/);
  assert.doesNotMatch(svg, /class="item-name"[^>]*4,6%/);
  assert.doesNotMatch(svg, /4,6°/);
  assert.match(svg, /class="item-meta"[^>]*>ООО «Портал», п\. Солнечный · 4,6% · светлое · нефильтрованное<\/text>/);
  assert.match(svg, /class="price"[^>]*text-anchor="end"/);
  assert.match(svg, />179<tspan/);
  assert.doesNotMatch(svg, />268<tspan/);
  assert.equal((svg.match(/class="price" /g) || []).length, 4);
  assert.match(svg, /<text x="1405"[^>]*class="price"/);
});

test('canonical SVG uses MIRA-TV 1 typography ratios and remains CSP-safe', () => {
  const { svg } = rendered();
  assert.doesNotMatch(svg, /<style[\s>]/i);
  assert.match(svg, /class="item-name"[^>]*font-size="25\.2[0-9]*"[^>]*fill="#F8FAFC"/);
  assert.match(svg, /class="item-meta"[^>]*font-size="14\.175"/);
  assert.match(svg, /class="section-title"[^>]*font-size="29\.400000000000002"|class="section-title"[^>]*font-size="29\.4"/);
  assert.match(svg, /class="separator"[^>]*stroke="#8B929A"[^>]*stroke-dasharray=/);
  assert.match(svg, /font-family="Arial Narrow, Liberation Sans Narrow, DejaVu Sans Condensed, Arial, sans-serif"/);
});

test('item metadata sits slightly closer to the primary name without changing font sizes', () => {
  const { svg } = rendered();
  const nameY = Number(svg.match(/<text x="[^"]+" y="([^"]+)" class="item-name"/)?.[1]);
  const metaY = Number(svg.match(/<text x="[^"]+" y="([^"]+)" class="item-meta"/)?.[1]);
  assert.ok(Number.isFinite(nameY) && Number.isFinite(metaY));
  assert.ok(metaY - nameY > 23);
  assert.ok(metaY - nameY < 25);
  assert.match(svg, /class="item-name"[^>]*font-size="25\.2[0-9]*"/);
  assert.match(svg, /class="item-meta"[^>]*font-size="14\.175"/);
});

test('price point size changes only the shared canonical price typography', () => {
  const small = rendered(4, 100, 'arial-narrow', 18).svg;
  const large = rendered(4, 100, 'arial-narrow', 40).svg;
  assert.match(small, /class="price"[^>]*font-size="18\.9[0-9]*"/);
  assert.match(large, /class="price"[^>]*font-size="42"/);
  assert.match(small, /class="cents"[^>]*font-size="9\.8/);
  assert.match(large, /class="cents"[^>]*font-size="21\.7/);
  assert.match(small, /class="item-name"[^>]*font-size="25\.2[0-9]*"/);
  assert.match(large, /class="item-name"[^>]*font-size="25\.2[0-9]*"/);
});

test('Tahoma Bold is a real renderer option and enforces bold text floor', () => {
  const { svg } = rendered(4, 100, 'tahoma-bold');
  assert.match(svg, /font-family="Tahoma, Arial, sans-serif"/);
  assert.match(svg, /class="item-meta"[^>]*font-weight="700"/);
});

test('font scale automatically reduces to fit but respects manual maximum', () => {
  const { layout } = rendered(20, 100);
  assert.equal(layout.vertical.fits, true);
  assert.equal(layout.vertical.autoReduced, true);
  assert.ok(layout.vertical.effectivePercent < 100);
  assert.ok(layout.vertical.effectivePercent >= MENU_REFERENCE.fontScaleMinPercent);

  const manual = rendered(4, 82).layout;
  assert.equal(manual.vertical.effectivePercent, 82);
  assert.equal(manual.vertical.autoReduced, false);
});

test('menu that cannot fit even at minimum scale is explicitly rejected by layout', () => {
  const { layout } = rendered(50, 130);
  assert.equal(layout.vertical.effectivePercent, MENU_REFERENCE.fontScaleMinPercent);
  assert.equal(layout.vertical.fits, false);
});


test('approved branded theme uses its own table chrome without changing legacy SVG', () => {
  const legacy = rendered(4).svg;
  assert.doesNotMatch(legacy, /item-sequence|theme-price-columns/);
  assert.doesNotMatch(legacy, /fill="url\(#mira-theme-(?:premium|chalk|brand)-gold\)"/);

  const themedState = state(4);
  themedState.settings.theme = {
    schema_version: 1,
    preset_id: 'brand-premium',
    preset_version: 1,
    brand: { name: 'БИР ФИШ', caption: '', logo_element_id: '', name_font_family: 'arial', caption_font_family: 'arial-narrow' },
    utility_slot: { mode: 'none', text: '', weather_element_id: '', font_family: 'arial' },
    overrides: []
  };
  themedState.settings = { ...resolveMenuThemeSettings(themedState.settings), show_secondary_price: true };
  const model = buildRenderModel(themedState, { width: 1920, height: 1080 });
  const lines = buildDisplayLines(model, { products: [product] });
  const layout = buildRenderLayout(model, lines);
  const svg = buildTableSvg(model, lines, layout);
  assert.doesNotMatch(svg, /class="item-sequence"/);
  assert.match(svg, /class="theme-price-columns"/);
  assert.match(svg, />1,5 Л<\/text>/, 'approved themed classic layout retains its own price columns');
  assert.match(svg, />268<tspan/, 'preset theme prices must stay unchanged');
  assert.match(svg, /fill="url\(#mira-theme-brand-gold\)"/);
  assert.match(svg, /MIRA Russo One/);
  assert.match(svg, /MIRA PT Sans Narrow/);
  assert.match(svg, /MIRA Montserrat/);
});

test('classic second-price editor setting changes both section labels and rendered item prices', () => {
  const editorState = state(3);
  editorState.settings.show_secondary_price = true;
  const model = buildRenderModel(editorState, { width: 1920, height: 1080 });
  const lines = buildDisplayLines(model, { products: [product] });
  const layout = buildRenderLayout(model, lines);
  const svg = buildTableSvg(model, lines, layout);
  assert.match(svg, />1,5 Л<\/text>/);
  assert.match(svg, />268<tspan/);
  assert.equal((svg.match(/class="section-price-divider"/g) || []).length, 2);
  assert.equal((svg.match(/class="price" /g) || []).length, 6);
  editorState.settings.show_secondary_price = false;
  const oneModel = buildRenderModel(editorState, { width: 1920, height: 1080 });
  const oneLines = buildDisplayLines(oneModel, { products: [product] });
  const oneSvg = buildTableSvg(oneModel, oneLines, buildRenderLayout(oneModel, oneLines));
  assert.doesNotMatch(oneSvg, />1,5 Л<\/text>|>268<tspan/);
  assert.equal((oneSvg.match(/class="price" /g) || []).length, 3);
});

test('branded theme uses the explicit second-price visibility toggle', () => {
  const editorState = state(1);
  editorState.settings.theme = resolveMenuThemeSettings({ theme: { preset_id: 'brand-premium' } }).theme;
  editorState.settings.show_secondary_price = false;
  const render = () => {
    const model = buildRenderModel(editorState, { width: 1920, height: 1080 });
    const lines = buildDisplayLines(model, { products: [product] });
    return buildTableSvg(model, lines, buildRenderLayout(model, lines));
  };
  const off = render();
  editorState.settings.show_secondary_price = true;
  const on = render();
  assert.doesNotMatch(off, />1,5 Л<\/text>|>268<tspan/);
  assert.match(on, />1,5 Л<\/text>/);
  assert.match(on, />268<tspan/);
});

test('canonical SVG escapes user-supplied catalog and section text rather than creating markup', () => {
  const input = state(1);
  input.rows[0].name = '<g onload="x">A&B</g>';
  const model = buildRenderModel(input, { width: 1920, height: 1080 });
  const lines = buildDisplayLines(model, {
    products: [{ ...product, name: '<script>x</script>', producer: '<img onerror="x">' }]
  });
  const layout = buildRenderLayout(model, lines);
  const svg = buildTableSvg(model, lines, layout);
  assert.doesNotMatch(svg, /<script\b|<img\b|<g onload=|<\/script>/i);
  assert.match(svg, /&lt;g onload=&quot;x&quot;&gt;A&amp;B&lt;\/g&gt;/);
  assert.match(svg, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(svg, /&lt;img onerror=&quot;x&quot;&gt;/);
});
