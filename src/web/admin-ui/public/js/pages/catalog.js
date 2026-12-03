import { API } from '../core/config.js';
import { api } from '../core/api.js';
import { state } from '../core/state.js';
import { element, setMessage, clearMessage, setPending, makeButton, recordRow, refreshList, price } from '../core/dom.js';
import { loadNotifications } from '../core/notifications.js';
import { initialiseProductImport } from '../catalog/import-preview.js';
import { initialiseProductDetails } from './catalog-product-details.js';
import { catalogValueLabel } from '../core/catalog-presentation.js';

let openProductDetails = () => {};

function normalizedQuery(id) {
  return String(element(id)?.value || '').trim().toLocaleLowerCase('ru-RU');
}

function matchesQuery(values, query) {
  if (!query) return true;
  return values.some((value) => String(value || '').toLocaleLowerCase('ru-RU').includes(query));
}

function catalogDialog(id) {
  const dialog = element(id);
  return dialog instanceof HTMLDialogElement ? dialog : null;
}

function openCatalogDialog(id) {
  const dialog = catalogDialog(id);
  if (dialog && !dialog.open) dialog.showModal();
}

function closeCatalogDialog(id) {
  catalogDialog(id)?.close();
}

async function loadCatalog() {
  const [products, packaging] = await Promise.all([api.get(API.products), api.get(API.packaging)]);
  state.products = products;
  state.packaging = packaging;
  renderCatalogProducts();
  renderCatalogPackaging();
}

function renderCatalogProducts() {
  const list = document.querySelector('[data-products-list]');
  const empty = document.querySelector('[data-products-empty]');
  if (!list || !empty) return;
  const query = normalizedQuery('product-filter');
  const products = state.products.filter((product) => matchesQuery([
    product.name, product.producer, product.address, product.characteristics, product.strength
  ], query));
  const rows = products.map((product) => {
    const row = recordRow(
      product.name,
      [product.producer || 'Производитель не указан', product.address || 'Адрес не указан', product.characteristics || product.strength || 'Без характеристик', product.archived_at ? 'в архиве' : product.active ? 'активна' : 'скрыта'].join(' · ')
    );
    const prices = row.querySelector('.record-actions');
    prices.className = 'catalog-product-prices';
    for (const [field, label] of [['price_primary','1 л'],['price_secondary','1,5 л (расчётная)']]) {
      const cell = document.createElement('span');
      const caption = document.createElement('small');
      caption.textContent = label;
      const amount = document.createElement('strong');
      amount.textContent = catalogValueLabel(field, product[field]);
      cell.append(caption, amount);
      prices.append(cell);
    }
    row.classList.add('catalog-product-row');
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', `Открыть карточку: ${product.name}`);
    row.addEventListener('click', () => openProductDetails(product));
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openProductDetails(product);
    });
    return row;
  });
  empty.textContent = query && state.products.length ? 'По запросу ничего не найдено.' : 'Продукции пока нет.';
  refreshList(list, empty, rows);
}

function renderCatalogPackaging() {
  const list = document.querySelector('[data-packaging-list]');
  const empty = document.querySelector('[data-packaging-empty]');
  if (!list || !empty) return;
  const query = normalizedQuery('packaging-filter');
  const packaging = state.packaging.filter((item) => matchesQuery([item.name], query));
  const rows = packaging.map((item) => recordRow(item.name, `${price(item.unit_price)} · ${item.active ? 'активна' : 'скрыта'}`, [makeButton('Изменить', '', () => editPackaging(item)), makeButton('Удалить', 'danger', () => void deletePackaging(item))]));
  empty.textContent = query && state.packaging.length ? 'По запросу ничего не найдено.' : 'Тара пока не добавлена.';
  refreshList(list, empty, rows);
}

function resetProductForm() {
  const form = element('product-form');
  if (!(form instanceof HTMLFormElement)) return;
  state.editingProductId = null;
  form.reset();
  element('product-active').checked = true;
  element('product-alcoholic').checked = false;
  element('product-beverage-color').value = 'none';
  element('product-filtration').value = 'none';
  element('product-form-title').textContent = 'Новая продукция';
  element('product-submit').textContent = 'Добавить продукцию';
  clearMessage('product-message');
}

function editProduct(product) {
  state.editingProductId = product.id;
  element('product-name').value = product.name;
  element('product-producer').value = product.producer || '';
  element('product-address').value = product.address || '';
  element('product-characteristics').value = product.characteristics || '';
  element('product-strength').value = product.strength || '';
  element('product-price-primary').value = product.price_primary || '';
  element('product-alcoholic').checked = product.alcoholic === true;
  element('product-beverage-color').value = product.beverage_color || 'none';
  element('product-filtration').value = product.filtration || 'none';
  element('product-active').checked = product.active !== false;
  element('product-form-title').textContent = 'Редактирование продукции';
  element('product-submit').textContent = 'Сохранить продукцию';
  openCatalogDialog('product-dialog');
}

async function deleteProduct(product) {
  if (!window.confirm(`Переместить продукцию «${product.name}» в корзину?`)) return false;
  try { await api.delete(`${API.products}/${product.id}`); await loadCatalog(); return true; }
  catch (error) { setMessage('product-message', error.message); return false; }
}

function downloadCsv(csv) {
  const content = csv.startsWith('\uFEFF') ? csv : `\uFEFF${csv}`;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'products.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function exportProducts() {
  const button = element('product-export');
  setPending(button, true, 'Выгружаем…');
  clearMessage('product-message');
  try {
    const csv = await api.get(API.productsExport);
    downloadCsv(csv);
    setMessage('product-message', `CSV выгружен. Записей: ${state.products.length}.`, 'success');
  } catch (error) {
    setMessage('product-message', error.message);
  } finally {
    setPending(button, false, 'Выгружаем…');
  }
}

function resetPackagingForm() {
  const form = element('packaging-form');
  if (!(form instanceof HTMLFormElement)) return;
  state.editingPackagingId = null;
  form.reset();
  element('packaging-active').checked = true;
  element('packaging-form-title').textContent = 'Новая тара';
  element('packaging-submit').textContent = 'Добавить тару';
  clearMessage('packaging-message');
}

function editPackaging(item) {
  state.editingPackagingId = item.id;
  element('packaging-name').value = item.name;
  element('packaging-price').value = item.unit_price || '';
  element('packaging-active').checked = item.active !== false;
  element('packaging-form-title').textContent = 'Редактирование тары';
  element('packaging-submit').textContent = 'Сохранить тару';
  openCatalogDialog('packaging-dialog');
}

async function deletePackaging(item) {
  if (!window.confirm(`Удалить тару «${item.name}»?`)) return;
  try { await api.delete(`${API.packaging}/${item.id}`); await loadCatalog(); }
  catch (error) { setMessage('packaging-message', error.message); }
}

export function initialiseCatalog() {
  const productForm = element('product-form');
  const packagingForm = element('packaging-form');
  if (!(productForm instanceof HTMLFormElement) || !(packagingForm instanceof HTMLFormElement)) return;

  openProductDetails = initialiseProductDetails({ onEdit: editProduct, onDelete: deleteProduct, onChange: loadCatalog });
  void loadCatalog().catch((error) => setMessage('product-message', error.message));
  initialiseProductImport({
    onApplied: async () => {
      resetProductForm();
      closeCatalogDialog('product-dialog');
      await Promise.all([loadCatalog(), loadNotifications()]);
    }
  });

  element('refresh-catalog')?.addEventListener('click', () => { void loadCatalog(); });
  element('product-filter')?.addEventListener('input', renderCatalogProducts);
  element('packaging-filter')?.addEventListener('input', renderCatalogPackaging);
  element('new-product')?.addEventListener('click', () => {
    resetProductForm();
    openCatalogDialog('product-dialog');
    requestAnimationFrame(() => element('product-name')?.focus());
  });
  element('new-packaging')?.addEventListener('click', () => {
    resetPackagingForm();
    openCatalogDialog('packaging-dialog');
    requestAnimationFrame(() => element('packaging-name')?.focus());
  });
  element('cancel-product-edit')?.addEventListener('click', () => { resetProductForm(); closeCatalogDialog('product-dialog'); });
  element('cancel-packaging-edit')?.addEventListener('click', () => { resetPackagingForm(); closeCatalogDialog('packaging-dialog'); });
  for (const id of ['product-dialog','packaging-dialog']) {
    catalogDialog(id)?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget) {
        if (id === 'product-dialog') resetProductForm(); else resetPackagingForm();
        closeCatalogDialog(id);
      }
    });
  }
  element('product-export')?.addEventListener('click', () => { void exportProducts(); });

  productForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = element('product-submit');
    setPending(submit, true, 'Сохраняем…');
    try {
      const payload = {
        name: element('product-name').value,
        producer: element('product-producer').value,
        address: element('product-address').value,
        characteristics: element('product-characteristics').value,
        strength: element('product-strength').value,
        price_primary: element('product-price-primary').value,
        alcoholic: element('product-alcoholic').checked,
        beverage_color: element('product-beverage-color').value,
        filtration: element('product-filtration').value,
        active: element('product-active').checked
      };
      if (state.editingProductId) await api.put(`${API.products}/${state.editingProductId}`, payload);
      else await api.post(API.products, payload);
      resetProductForm();
      closeCatalogDialog('product-dialog');
      await Promise.all([loadCatalog(), loadNotifications()]);
    } catch (error) {
      setMessage('product-message', error.message);
    } finally {
      setPending(submit, false, 'Сохраняем…');
    }
  });

  packagingForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = element('packaging-submit');
    setPending(submit, true, 'Сохраняем…');
    try {
      const payload = { name: element('packaging-name').value, unit_price: element('packaging-price').value, active: element('packaging-active').checked };
      if (state.editingPackagingId) await api.put(`${API.packaging}/${state.editingPackagingId}`, payload);
      else await api.post(API.packaging, payload);
      resetPackagingForm();
      closeCatalogDialog('packaging-dialog');
      await Promise.all([loadCatalog(), loadNotifications()]);
    } catch (error) {
      setMessage('packaging-message', error.message);
    } finally {
      setPending(submit, false, 'Сохраняем…');
    }
  });
}
