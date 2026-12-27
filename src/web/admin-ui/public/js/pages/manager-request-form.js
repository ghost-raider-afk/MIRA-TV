import { API } from '../core/config.js';
import { api } from '../core/api.js';
import { showManagerInlineError } from '../core/manager-error-report.js';
import { REQUEST_TOPICS, requestHistoryEvent, requestStatusBadge, requestLocationLabel, requestLocationList } from '../core/requests.js';
import { CATALOG_FIELD_LABELS, CATALOG_OPTIONS, catalogValueLabel, catalogProductTitle, catalogChangeParts } from '../core/catalog-presentation.js';

const FIELDS = Object.freeze(Object.fromEntries(
  ['name', 'producer', 'address', 'characteristics', 'strength', 'beverage_color', 'filtration', 'alcoholic', 'active']
    .map((key) => [key, CATALOG_FIELD_LABELS[key]])
));
const COLORS = CATALOG_OPTIONS.beverage_color;
const FILTERS = CATALOG_OPTIONS.filtration;
const BOOLEAN = CATALOG_OPTIONS.alcoholic;

let managerDialog = null;
let managerCatalog = [];
let managerLocations = [];
let rows = [];
let requestType = 'price_change';
let nextKey = 0;

function node(tag, className = '', content = '') {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (content) value.textContent = content;
  return value;
}
function select(name, choices, value) {
  const input = node('select');
  input.name = name;
  for (const [id, label] of choices) input.add(new Option(label, String(id)));
  if (value !== undefined) input.value = String(value);
  return input;
}
function input(name, value = '', type = 'text') {
  const field = node('input');
  field.name = name;
  field.type = type;
  field.value = value ?? '';
  return field;
}
function field(label, child) {
  const wrapper = node('label', 'manager-proposal-field');
  wrapper.append(node('span', '', label), child);
  return wrapper;
}
function productChoice(id, catalog = managerCatalog) {
  return select('product_id', [
    ['', 'Выберите товар'],
    ...catalog.map((p) => [p.id, catalogProductTitle(p)])
  ], id ?? '');
}
function locationChoice(id, locations = managerLocations) {
  return select('location_id', [
    ['', 'Выберите торговую точку'],
    ...locations.map((p) => [p.id, p.name])
  ], id ?? '');
}
function propertyChoice(value) {
  return select('property', Object.entries(FIELDS).map(([key, name]) => [key, name]), value);
}
function valueInput(property, value = '') {
  if (property === 'beverage_color') return select('value', COLORS, value || 'none');
  if (property === 'filtration') return select('value', FILTERS, value || 'none');
  if (property === 'active' || property === 'alcoholic') return select('value', BOOLEAN, String(value));
  return input('value', value);
}
function productById(id) { return managerCatalog.find((p) => Number(p.id) === Number(id)); }
function rowValue(item, name) {
  const root = document.getElementById('crm-form-items')?.querySelector('[data-crm-key="' + item.key + '"]');
  return root?.querySelector('[name="' + name + '"]')?.value ?? '';
}
function collectRows() {
  return rows.map((item) => {
    if (['price_change', 'property_change', 'menu_add'].includes(requestType)) {
      const productId = Number(rowValue(item, 'product_id'));
      if (!Number.isSafeInteger(productId) || productId <= 0 || !productById(productId)) {
        throw new Error('Выберите товар в каждой позиции заявки.');
      }
    }
    if (requestType === 'price_change') {
      const root = document.getElementById('crm-form-items').querySelector('[data-crm-key="' + item.key + '"]');
      const points = [...root.querySelectorAll('[name="price_location"]:checked')];
      if (!points.length) throw new Error('Выберите торговую точку.');
      return points.map((point) => ({
        product_id: Number(rowValue(item, 'product_id')), location_id: Number(point.value),
        price_mode: rowValue(item, 'price_mode'), value: rowValue(item, 'value')
      }));
    }
    if (requestType === 'property_change') {
      const property = rowValue(item, 'property');
      let value = rowValue(item, 'value');
      if (property === 'active' || property === 'alcoholic') value = value === 'true';
      return { product_id: Number(rowValue(item, 'product_id')), property, value };
    }
    if (requestType === 'menu_add') {
      const locationId = Number(rowValue(item, 'location_id'));
      if (!Number.isSafeInteger(locationId) || locationId <= 0) {
        throw new Error('Выберите торговую точку в каждой позиции заявки.');
      }
      const root = document.getElementById('crm-form-items').querySelector('[data-crm-key="' + item.key + '"]');
      return { product_id: Number(rowValue(item, 'product_id')), ...readPlacement(root) };
    }
    if (requestType === 'menu_remove') {
      const screenId = Number(rowValue(item, 'screen_id'));
      const rowId = rowValue(item, 'row_id');
      if (!Number.isSafeInteger(screenId) || screenId <= 0 || !rowId) {
        throw new Error('Выберите телевизор и позицию для удаления.');
      }
      return { screen_id: screenId, row_id: rowId };
    }
    return null;
  }).flat();
}
function readPlacement(container) {
  const value = (name) => container.querySelector('[name="' + name + '"]')?.value;
  const screenId = Number(value('screen_id'));
  const revision = Number(value('menu_revision'));
  const anchor = value('after_row_id');
  if (!screenId || !revision || !anchor) throw new Error('Выберите ТВ, колонку и место в меню.');
  return { location_id: Number(value('location_id')), screen_id: screenId, column: value('column'),
    revision, after_row_id: anchor === '__start__' ? null : anchor };
}

function renderPlacementSelector(container, item, locations = managerLocations) {
  const location = locationChoice(item.location_id, locations);
  const screen = select('screen_id', []);
  const column = select('column', [['left', 'Левая'], ['right', 'Правая']], item.column || 'left');
  const anchor = select('after_row_id', []);
  const revision = input('menu_revision', '', 'hidden');
  let generation = 0;
  let draft = null;
  let initialAnchor = item.after_row_id === null ? '__start__' : item.after_row_id;
  function showAnchors() {
    anchor.replaceChildren(new Option('Выберите место', ''));
    if (!draft) return;
    anchor.add(new Option('В начале колонки', '__start__'));
    for (const row of draft.rows || []) {
      if (row.enabled === false || ((row.column || 'left') !== column.value && row.column !== 'full')) continue;
      anchor.add(new Option('После: ' + (row.name || row.id), row.id));
    }
    if (initialAnchor && [...anchor.options].some((option) => option.value === initialAnchor)) anchor.value = initialAnchor;
    initialAnchor = undefined;
  }
  async function loadDraft() {
    const token = ++generation;
    draft = null;
    revision.value = '';
    showAnchors();
    if (!screen.value) return;
    const screenId = screen.value;
    try {
      const context = await api.get(API.managerBase + '/screens/' + screenId + '/context');
      if (token !== generation) return;
      draft = context.draft;
      column.options[1].disabled = draft.settings?.table_style !== 'readable';
      if (column.options[1].disabled) column.value = 'left';
      revision.value = String(draft.revision || '');
      showAnchors();
    } catch {
      if (token === generation) anchor.replaceChildren(new Option('Не удалось получить меню', ''));
    }
  }
  function loadScreens(initial = false) {
    screen.replaceChildren(new Option('Выберите телевизор', ''));
    const point = locations.find((point) => Number(point.id) === Number(location.value));
    const available = (point?.screens || []).filter((entry) => entry.status === 'published');
    for (const entry of available) screen.add(new Option(entry.name, entry.id));
    if (initial && available.some((entry) => Number(entry.id) === Number(item.screen_id))) screen.value = String(item.screen_id);
    else if (available.length === 1) screen.value = String(available[0].id);
    void loadDraft();
  }
  location.addEventListener('change', () => {
    initialAnchor = undefined;
    loadScreens();
  });
  screen.addEventListener('change', () => {
    initialAnchor = undefined;
    void loadDraft();
  });
  column.addEventListener('change', showAnchors);
  container.append(field('Торговая точка', location), field('Телевизор', screen),
    field('Колонка', column), field('Место позиции', anchor), revision);
  loadScreens(true);
}

async function renderRemovalSelector(container, item, locations = managerLocations) {
  const location = locationChoice(item.location_id, locations);
  item.location_id = Number(location.value);
  container.append(field('Торговая точка', location));
  const tvField = field('Телевизор', select('screen_id', [], item.screen_id));
  const productField = field('Позиция из меню ТВ', select('row_id', [], item.row_id));
  container.append(tvField, productField);
  async function fillItems() {
    const screen = tvField.querySelector('select');
    const target = productField.querySelector('select');
    target.replaceChildren();
    if (!screen.value) return;
    const requestedScreenId = String(screen.value);
    target.add(new Option('Загружаем меню…', ''));
    try {
      const context = await api.get(API.managerBase + '/screens/' + requestedScreenId + '/context');
      if (screen.value !== requestedScreenId || String(item.screen_id) !== requestedScreenId) return;
      target.replaceChildren(new Option('Выберите позицию из меню', ''));
      for (const row of (context?.draft?.rows || [])) {
        if (row.kind !== 'item' || row.enabled === false) continue;
        target.add(new Option(row.name || 'Позиция ' + row.id, row.id));
      }
      if (target.options.length === 1) target.add(new Option('На этом ТВ нет позиций', ''));
      if (item.row_id && [...target.options].some((v) => v.value === String(item.row_id))) {
        target.value = String(item.row_id);
      }
      item.row_id = target.value;
    } catch {
      if (screen.value === requestedScreenId) {
        target.replaceChildren(new Option('Не удалось получить меню', ''));
      }
    }
  }
  async function fillScreens() {
    const screen = tvField.querySelector('select');
    const target = Number(location.value);
    const point = locations.find((p) => Number(p.id) === target);
    screen.replaceChildren(new Option('Выберите телевизор', ''));
    for (const v of point?.screens || []) {
      if (v.status === 'published') screen.add(new Option(v.name, v.id));
    }
    if (item.screen_id && [...screen.options].some((v) => v.value === String(item.screen_id))) screen.value = String(item.screen_id);
    item.screen_id = Number(screen.value);
    await fillItems();
  }
  location.addEventListener('change', () => {
    item.location_id = Number(location.value);
    item.screen_id = null;
    item.row_id = null;
    void fillScreens();
  });
  tvField.querySelector('select').addEventListener('change', () => {
    item.screen_id = Number(tvField.querySelector('select').value);
    item.row_id = null;
    void fillItems();
  });
  productField.querySelector('select').addEventListener('change', () => { item.row_id = productField.querySelector('select').value; });
  await fillScreens();
}
function renderRow(item) {
  const container = node('div', 'crm-form-row');
  container.dataset.crmKey = String(item.key);
  if (requestType === 'menu_remove') {
    void renderRemovalSelector(container, item);
  } else {
    const product = productChoice(item.product_id);
    container.append(field('Товар', product));
    if (requestType === 'menu_add') {
      renderPlacementSelector(container, item);
    } else if (requestType === 'price_change') {
      const points = node('div', 'crm-form-before');
      const previous = node('small', 'crm-form-before');
      const mode = select('price_mode', [['custom', 'Индивидуальная цена'], ['inherit', 'Вернуть общую цену']], 'custom');
      const value = input('value', item.value);
      function refresh() {
        const record = productById(product.value);
        previous.textContent = 'Общая цена: ' + (record?.price_primary || '—') + ' ₽';
        const selected = new Set([...points.querySelectorAll('input:checked')].map((check) => check.value));
        points.replaceChildren();
        for (const point of managerLocations) {
          const check = input('price_location', point.id, 'checkbox');
          check.checked = selected.has(String(point.id)) || managerLocations.length === 1;
          const amount = record?.location_prices?.find((row) => Number(row.location_id) === Number(point.id))?.price_primary;
          const label = node('label', 'crm-workflow-check');
          label.append(check, node('span', '', point.name + ' · ' + (amount ?? record?.price_primary ?? '—') + ' ₽'));
          points.append(label);
        }
      }
      product.addEventListener('change', refresh);
      const valueField = field('Новая цена за 1 л', value);
      mode.addEventListener('change', () => { valueField.hidden = mode.value === 'inherit'; });
      refresh();
      container.append(previous, points, field('Действие', mode), valueField);
    } else {
      const property = propertyChoice(item.property || 'name');
      let valueWrapper = field('Новое значение', valueInput(property.value, item.value));
      const current = node('small', 'crm-form-before');
      function update() {
        const productData = productById(product.value);
        const key = property.value;
        const currentValue = productData?.[key];
        current.textContent = 'Сейчас: ' + catalogValueLabel(key, currentValue);
      }
      property.addEventListener('change', () => {
        const updated = field('Новое значение', valueInput(property.value, productById(product.value)?.[property.value]));
        valueWrapper.replaceWith(updated);
        valueWrapper = updated; update();
      });
      product.addEventListener('change', update);
      update();
      container.append(field('Характеристика', property), current, valueWrapper);
    }
  }
  const remove = node('button', 'button button-secondary', 'Убрать строку');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (rows.length <= 1) return;
    rows = rows.filter((row) => row.key !== item.key);
    container.remove();
  });
  container.append(remove);
  return container;
}
function renderProductCreation(host) {
  const entry = rows[0] || { key: 1 };
  const values = entry.payload || {};
  const fields = [
    ['name', 'Наименование'], ['producer', 'Производитель'], ['address', 'Адрес'],
    ['characteristics', 'Характеристики'], ['strength', 'Крепость'], ['price_primary', 'Цена за 1 л']
  ];
  for (const [key, label] of fields) {
    const control = input(key, values[key]);
    if (['name', 'producer', 'address', 'price_primary'].includes(key)) control.required = true;
    host.append(field(label, control));
  }
  host.append(field('Цвет', select('beverage_color', COLORS, values.beverage_color || 'none')));
  host.append(field('Фильтрация', select('filtration', FILTERS, values.filtration || 'none')));
  host.append(field('Алкогольная продукция', select('alcoholic', BOOLEAN, String(values.alcoholic ?? true))));
  const pointBox = node('div', 'crm-form-points');
  pointBox.append(node('strong', '', 'В каких точках разместить товар'));
  for (const point of managerLocations) {
    const wrapper = node('label');
    const checked = input('location_ids', point.id, 'checkbox');
    checked.value = String(point.id);
    checked.checked = (entry.location_ids || []).includes(point.id);
    wrapper.append(checked, node('span', '', point.name));
    pointBox.append(wrapper);
  }
  host.append(pointBox);
}
function ensureDialog() {
  if (managerDialog) return managerDialog;
  managerDialog = node('dialog', 'manager-proposal-dialog crm-create-dialog');
  managerDialog.id = 'manager-crm-dialog';
  const form = node('form', 'manager-proposal-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  const title = node('h2', 'crm-request-title', 'НОВАЯ ЗАЯВКА');
  const preset = select('preset', Object.entries(REQUEST_TOPICS).map(([v, t]) => [v, t]));
  preset.id = 'crm-preset';
  preset.addEventListener('change', () => {
    if (preset.value === 'message') {
      managerDialog.close();
      document.getElementById('manager-new-message')?.click();
      return;
    }
    requestType = preset.value; rows = [{ key: ++nextKey }]; render();
  });
  const content = node('div', 'crm-form-items'); content.id = 'crm-form-items';
  const add = node('button', 'button button-secondary', '+ Добавить позицию');
  add.id = 'crm-add-row'; add.type = 'button';
  add.addEventListener('click', () => {
    rows.push({ key: ++nextKey });
    content.append(renderRow(rows[rows.length - 1]));
  });
  const note = node('textarea');
  note.id = 'crm-description'; note.rows = 2; note.maxLength = 2000;
  const error = node('p', 'form-message is-hidden'); error.id = 'crm-create-error'; error.setAttribute('role', 'status');
  const cancel = node('button', 'button button-secondary', 'Отмена'); cancel.type = 'button'; cancel.addEventListener('click', () => managerDialog.close());
  const submitButton = node('button', 'button button-primary', 'Отправить заявку'); submitButton.type = 'submit'; submitButton.id = 'crm-submit';
  const footer = node('footer'); footer.append(cancel, submitButton);
  form.append(title, field('Тема заявки', preset), content, add, field('Комментарий (необязательно)', note), error, footer);
  managerDialog.append(form); document.body.append(managerDialog);
  return managerDialog;
}
function render() {
  const host = document.getElementById('crm-form-items');
  if (!host) return;
  host.replaceChildren();
  const add = document.getElementById('crm-add-row');
  add.hidden = requestType === 'product_create';
  if (requestType === 'product_create') renderProductCreation(host);
  else for (const item of rows) host.append(renderRow(item));
}
async function submit() {
  const submitButton = document.getElementById('crm-submit');
  const error = document.getElementById('crm-create-error');
  submitButton.disabled = true;
  error.classList.add('is-hidden');
  try {
    let items;
    if (requestType === 'product_create') {
      const root = document.getElementById('crm-form-items');
      const value = (name) => root.querySelector('[name="' + name + '"]')?.value || '';
      items = [{
        payload: {
          name: value('name'), producer: value('producer'), address: value('address'),
          characteristics: value('characteristics'), strength: value('strength'),
          price_primary: value('price_primary'), beverage_color: value('beverage_color'),
          filtration: value('filtration'), alcoholic: value('alcoholic') === 'true', active: true
        },
        location_ids: [...root.querySelectorAll('[name="location_ids"]:checked')].map((x) => Number(x.value))
      }];
    } else items = collectRows();
    await api.post(API.managerProposals + '/request', {
      request_type: requestType, items,
      description: document.getElementById('crm-description').value
    });
    managerDialog.close();
    document.dispatchEvent(new CustomEvent('crm-request-created'));
  } catch (e) {
    showManagerInlineError(error, e, 'crm-request-submit');
  } finally { submitButton.disabled = false; }
}
export async function openManagerRequestForm({ type = 'price_change', productId = null } = {}) {
  if (type === 'message') {
    document.getElementById('manager-new-message')?.click();
    return;
  }
  const [catalog, locations] = await Promise.all([
    api.get(API.managerCatalog), api.get(API.managerOverview)
  ]);
  managerCatalog = Array.isArray(catalog?.products) ? catalog.products : [];
  managerLocations = Array.isArray(locations) ? locations : [];
  requestType = type;
  rows = [{ key: ++nextKey, product_id: productId }];
  ensureDialog();
  document.getElementById('crm-preset').value = type;
  document.getElementById('crm-description').value = '';
  render();
  managerDialog.showModal();
}

export async function renderManagerWorkflow(proposal, host, onRefresh) {
  host.dataset.requestId = String(proposal.id);
  host.replaceChildren();
  const title = node('p', 'crm-workflow-note', proposal.description || '');
  if (proposal.description) host.append(title);
  const [catalogResult, locationsResult] = await Promise.allSettled([
    api.get(API.managerCatalog), api.get(API.managerOverview)
  ]);
  const catalog = catalogResult.status === 'fulfilled' ? catalogResult.value : {};
  const locations = locationsResult.status === 'fulfilled' ? locationsResult.value : [];
  if (host.dataset.requestId !== String(proposal.id)) return;
  const workflowCatalog = Array.isArray(catalog?.products) ? catalog.products : [];
  const workflowLocations = Array.isArray(locations) ? locations : [];
  const edits = [];
  const type = proposal.request_type;
  for (const item of proposal.items || []) {
    const wrapper = node('div', 'crm-workflow-item');
    wrapper.dataset.crmKey = String(item.key);
    const heading = node('strong', '', catalogProductTitle(item));
    wrapper.append(heading);
    if (type === 'price_change') wrapper.append(node('p', '', requestLocationLabel(item) + (item.price_mode === 'inherit' ? ' · Возврат общей цены' : '')));
    if (item.property) {
      const parts = catalogChangeParts(item.property, item.before, item.final_value ?? item.value);
      const change = node('div', 'crm-change');
      change.append(node('span', 'crm-change-field', parts.field));
      const values = node('div', 'crm-change-values');
      values.append(node('span', 'crm-change-before', parts.before),
        node('span', 'crm-change-arrow', '→'), node('span', 'crm-change-after', parts.after));
      change.append(values);
      wrapper.append(change);
    } else if (type === 'menu_add') wrapper.append(node('p', '', requestLocationLabel(item) +
      (item.screen_id ? ' · ' + (item.screen_name || 'ТВ №' + item.screen_id) + ' · ' +
        (item.column === 'right' ? 'Правая' : 'Левая') + ' · ' +
        (item.after_row_name ? 'После: ' + item.after_row_name : 'В начале колонки') : ' · Место не указано')));
    else if (type === 'menu_remove') wrapper.append(node('p', '', requestLocationLabel(item) + ' · ТВ №' + item.screen_id));
    else if (type === 'product_create') {
      for (const [key, value] of Object.entries(item.payload || {}).filter(([key]) => key !== 'price_secondary')) wrapper.append(node('p', '', (CATALOG_FIELD_LABELS[key] || 'Характеристика товара') + ': ' + catalogValueLabel(key, value)));
      wrapper.append(node('p', '', 'Торговые точки: ' + requestLocationList(item)));
    }
    const status = item.decision === 'rework' ? 'На доработку'
      : item.decision === 'approved' ? 'Согласовано'
      : item.decision === 'rejected' ? 'Отклонено' : 'На рассмотрении';
    const statusKey = item.decision === 'approved' ? 'approved'
      : item.decision === 'rework' ? 'rework' : item.decision === 'rejected' ? 'rejected' : 'pending';
    wrapper.append(requestStatusBadge({ status: statusKey }, status));
    if (item.comment) wrapper.append(node('p', 'crm-workflow-note', 'Замечание администратора: ' + item.comment));
    if (proposal.status === 'rework' && item.decision === 'rework') {
      if (type === 'price_change') {
        const location = locationChoice(item.location_id, workflowLocations);
        const mode = select('price_mode', [['custom', 'Индивидуальная цена'], ['inherit', 'Вернуть общую цену']], item.price_mode || 'custom');
        const editor = valueInput(item.property, item.value);
        const valueField = field('Исправленная цена', editor);
        valueField.hidden = mode.value === 'inherit';
        mode.addEventListener('change', () => { valueField.hidden = mode.value === 'inherit'; });
        wrapper.append(field('Точка', location), field('Действие', mode), valueField);
        edits.push(() => ({ key: item.key, location_id: Number(location.value), price_mode: mode.value, value: editor.value }));
      } else if (type === 'property_change') {
        const editor = valueInput(item.property, item.value);
        wrapper.append(field('Исправленное значение', editor));
        edits.push(() => ({
          key: item.key, value: ['alcoholic', 'active'].includes(item.property) ? editor.value === 'true' : editor.value
        }));
      } else if (type === 'menu_add') {
        const product = productChoice(item.product_id, workflowCatalog);
        wrapper.append(field('Товар', product));
        renderPlacementSelector(wrapper, item, workflowLocations);
        edits.push(() => ({ key: item.key, product_id: Number(product.value), ...readPlacement(wrapper) }));
      } else if (type === 'menu_remove') {
        const correction = { ...item };
        await renderRemovalSelector(wrapper, correction, workflowLocations);
        edits.push(() => ({
          key: item.key, screen_id: Number(wrapper.querySelector('[name="screen_id"]').value),
          row_id: wrapper.querySelector('[name="row_id"]').value
        }));
      } else if (type === 'product_create') {
        const part = node('div', 'crm-workflow-product');
        for (const [key, value] of Object.entries(item.payload || {}).filter(([key]) => key !== 'price_secondary')) {
          part.append(field(FIELDS[key] || key, valueInput(key, value)));
          part.lastElementChild.querySelector('input,select').name = key;
        }
        const points = node('div', 'crm-form-points');
        points.append(node('strong', '', 'Торговые точки'));
        for (const point of workflowLocations) {
          const label = node('label');
          const check = input('location_ids', point.id, 'checkbox');
          check.checked = item.location_ids?.includes(point.id);
          label.append(check, node('span', '', point.name));
          points.append(label);
        }
        wrapper.append(part, points);
        edits.push(() => {
          const payload = {};
          part.querySelectorAll('[name]').forEach((element) => {
            payload[element.name] = ['alcoholic', 'active'].includes(element.name)
              ? element.value === 'true' : element.value;
          });
          const location_ids = [...points.querySelectorAll('[name="location_ids"]:checked')].map((x) => Number(x.value));
          return { key: item.key, payload, location_ids };
        });
      }
    }
    host.append(wrapper);
  }
  if (proposal.catalog_product_id) {
    host.append(node('p', 'crm-workflow-note', 'Товар сохранён в общую базу, ID ' + proposal.catalog_product_id + '. Ожидает ручного размещения на ТВ.'));
  }
  if (edits.length) {
    const save = node('button', 'button button-primary', 'Отправить исправления');
    save.type = 'button';
    save.addEventListener('click', async() => {
      save.disabled = true;
      try {
        await api.put(API.managerProposals + '/' + proposal.id + '/rework', { edits: edits.map((read) => read()) });
        await onRefresh();
      } catch (error) {
        const note = node('p', 'form-message');
        host.append(note);
        showManagerInlineError(note, error, 'crm-request-rework');
      } finally { save.disabled = false; }
    });
    host.append(save);
  }
  if (proposal.status === 'pending' && !proposal.catalog_product_id) {
    const remove = node('button', 'button button-secondary', 'Удалить заявку');
    remove.type = 'button';
    remove.addEventListener('click', async() => {
      if (!window.confirm('Удалить заявку №' + proposal.id + '?')) return;
      try {
        await api.delete(API.managerProposals + '/' + proposal.id);
        await onRefresh();
      } catch (error) {
        const note = node('p', 'form-message');
        host.append(note);
        showManagerInlineError(note, error, 'crm-request-delete');
      }
    });
    host.append(remove);
  }
  try {
    const history = await api.get(API.managerProposals + '/' + proposal.id + '/history');
    if (host.dataset.requestId !== String(proposal.id)) return;
    if (Array.isArray(history) && history.length) {
      const details = node('details', 'crm-workflow-history');
      details.append(node('summary', '', 'История изменений'));
      for (const event of history) {
        details.append(node('p', '', requestHistoryEvent(event)));
      }
      host.append(details);
    }
  } catch { /* Historical records may not have line history. */ }
}
