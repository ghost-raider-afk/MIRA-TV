import { randomUUID } from 'node:crypto';
import { changeLocationPrices, getLocationPrice, locationPrice } from './location-price-service.js';
import { withRenderReferenceTransaction } from './render-reference-write.js';
import { productInput, normalisePrice } from '../contracts/input.js';
import { isSelectableProductSection, menuSectionBounds, sortMenuSectionItems } from '../web/admin-ui/public/js/editor/menu-sections.js';

const TYPES = new Set(['price_change', 'property_change', 'menu_add', 'product_create', 'menu_remove']);
const EDITABLE = new Set(['name', 'producer', 'address', 'characteristics', 'strength', 'alcoholic', 'beverage_color', 'filtration', 'active']);
const DECISIONS = new Set(['approved', 'rework', 'rejected']);

function invalid(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function positive(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw invalid('Некорректное значение: ' + label);
  return id;
}
function authorised(access, locationId) {
  if (access.all_locations || access.location_ids.includes(locationId)) return;
  throw invalid('Торговая точка не назначена менеджеру.', 403);
}
async function priceLine(store, access, product, input) {
  const locationId = positive(input?.location_id, 'Торговая точка');
  if (!access?.catalog_enabled) throw invalid('Нет доступа к каталогу.', 403);
  authorised(access, locationId);
  const point = await store.getLocation(locationId);
  if (!point || point.active === false) throw invalid('Торговая точка недоступна.');
  const override = await getLocationPrice(store, product.id, locationId);
  const inherit = input?.price_mode === 'inherit';
  return {
    property: 'price_primary', location_id: locationId, location_name: point.name,
    before: override ?? product.price_primary, before_override: override,
    price_mode: inherit ? 'inherit' : 'custom',
    value: inherit ? product.price_primary : normalisePrice(input?.value, 'Цена за 1 л')
  };
}
async function menuPlacement(store, access, input, productId, screens) {
  const locationId = positive(input?.location_id, 'Торговая точка');
  if (!access?.catalog_enabled) throw invalid('Нет доступа к каталогу.', 403);
  authorised(access, locationId);
  const point = await store.getLocation(locationId);
  if (!point || point.active === false) throw invalid('Торговая точка недоступна.');
  const screenId = positive(input?.screen_id, 'ТВ');
  const screen = screens.find((entry) => Number(entry.id) === screenId);
  if (!screen || Number(screen.location_id) !== locationId || screen.active === false || screen.status !== 'published') {
    throw invalid('Выберите опубликованный ТВ выбранной точки.');
  }
  const sectionId = input?.section_id;
  if (typeof sectionId !== 'string' || !sectionId) throw invalid('Выберите раздел меню.');
  const revision = positive(input?.revision, 'Версия меню');
  const draft = await store.getScreenDraft(screenId);
  if (Number(draft.revision) !== revision) throw invalid('Меню изменилось. Выберите раздел заново.', 409);
  const section = menuSectionBounds(draft.rows, sectionId)?.section;
  if (!isSelectableProductSection(section)) throw invalid('Выбранный раздел продукции больше не доступен.', 409);
  for (const entry of screens.filter((screen) => Number(screen.location_id) === locationId)) {
    const current = Number(entry.id) === screenId ? draft : await store.getScreenDraft(entry.id);
    if ((current.rows || []).some((row) => row.kind === 'item' && Number(row.product_id) === productId)) {
      throw invalid('Товар уже размещён на одном из ТВ выбранной точки.', 409);
    }
  }
  return {
    location_id: locationId, location_name: point.name, screen_id: screenId, screen_name: screen.name,
    revision, section_id: sectionId, section_name: section.name
  };
}

function validateNewProductCard(input) {
  const payload = productInput(input || {});
  if (!payload.producer?.trim() || !payload.address?.trim()) {
    throw invalid('Укажите производителя и адрес нового товара.');
  }
  return payload;
}
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function uniqueKeys(items, valueFor) {
  const keys = items.map(valueFor);
  if (new Set(keys).size !== keys.length) throw invalid('Одинаковые позиции нельзя добавлять в заявку дважды.');
}

export async function prepareWorkflowRequest(store, { managerUsername, requestType, rawItems, access, description = '' }) {
  if (!TYPES.has(requestType)) throw invalid('Неизвестный пресет заявки.');
  if (!access?.catalog_enabled) throw invalid('Нет доступа к каталогу.', 403);
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 100) {
    throw invalid('Укажите от 1 до 100 позиций.');
  }
  if (requestType === 'product_create' && rawItems.length !== 1) {
    throw invalid('Один новый товар — одна заявка.');
  }
  const screens = requestType === 'menu_add' || requestType === 'menu_remove' ? await store.listScreens() : [];
  const prepared = [];
  for (const [index, input] of rawItems.entries()) {
    const item = { key: index + 1, decision: 'pending', comment: '' };
    if (requestType === 'price_change' || requestType === 'property_change' || requestType === 'menu_add') {
      const productId = positive(input?.product_id, 'Товар');
      const product = await store.getProduct(productId);
      if (!product || product.active === false) throw invalid('Товар не найден или неактивен.');
      item.product_id = productId;
      item.name = product.name;
      item.producer = product.producer;
      if (requestType === 'price_change') {
        Object.assign(item, await priceLine(store, access, product, input));
      } else if (requestType === 'property_change') {
        const property = String(input?.property || '');
        if (!EDITABLE.has(property)) throw invalid('Характеристика для изменения выбрана неверно.');
        item.property = property;
        item.before = product[property];
        item.value = productInput({ ...product, [property]: input?.value })[property];
      } else {
        Object.assign(item, await menuPlacement(store, access, input, productId, screens));
      }
    } else if (requestType === 'product_create') {
      const locations = input?.location_ids;
      if (!Array.isArray(locations) || !locations.length) throw invalid('Выберите хотя бы одну торговую точку.');
      item.location_ids = [...new Set(locations.map((v) => positive(v, 'Торговая точка')))];
      item.location_names = [];
      for (const id of item.location_ids) {
        authorised(access, id);
        const point = await store.getLocation(id);
        if (!point || point.active === false) throw invalid('Торговая точка не найдена или неактивна.');
        item.location_names.push(point.name);
      }
      item.payload = validateNewProductCard(input?.payload);
      const products = await store.listProducts();
      if (products.some((product) => product.name.trim().toLocaleLowerCase('ru') === item.payload.name.trim().toLocaleLowerCase('ru'))) {
        throw invalid('Такой товар уже есть в общей базе.', 409);
      }
    } else if (requestType === 'menu_remove') {
      const screenId = positive(input?.screen_id, 'ТВ');
      const screen = screens.find((v) => Number(v.id) === screenId);
      if (!screen || screen.active === false || screen.status !== 'published') throw invalid('Удалять можно только позиции опубликованного ТВ.');
      authorised(access, Number(screen.location_id));
      const draft = await store.getScreenDraft(screenId);
      const rowId = String(input?.row_id || '');
      const row = (draft.rows || []).find((value) => value.id === rowId && value.kind === 'item' && value.enabled !== false);
      if (!row) throw invalid('Этой позиции нет в действующем меню указанного ТВ.', 409);
      item.screen_id = screenId;
      item.location_id = Number(screen.location_id);
      const point = await store.getLocation(item.location_id);
      item.location_name = point?.name || '';
      item.row_id = rowId;
      item.product_id = Number(row.product_id);
      item.revision = Number(draft.revision);
      const product = await store.getProduct(item.product_id);
      item.name = row.name || product?.name || '';
      item.producer = product?.producer || '';
    }
    prepared.push(item);
  }
  uniqueKeys(prepared, (item) => requestType === 'price_change'
    ? item.product_id + ':' + item.location_id
    : requestType === 'property_change' ? item.product_id + ':' + item.property
    : requestType === 'menu_add'
      ? item.product_id + ':' + item.location_id
      : requestType === 'menu_remove'
        ? item.screen_id + ':' + item.row_id : item.key);
  return store.transaction(async (tx) => {
    const proposal = await tx.createWorkflowRequest({
      managerUsername, requestType, items: prepared, description
    });
    await tx.recordProposalEvent(proposal.id, managerUsername, 'created', { requestType, items: prepared });
    return proposal;
  });
}

async function applyCatalogLines(tx, items) {
  const groups = new Map();
  for (const item of items) {
    if (item.decision !== 'approved') continue;
    const id = Number(item.product_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  for (const [productId, lines] of [...groups].sort((a, b) => a[0] - b[0])) {
    const current = await tx.getProductForUpdate(productId);
    if (!current) throw invalid('Товар больше не существует.', 409);
    const patch = {};
    for (const line of lines) {
      if (!same(current[line.property], line.before)) {
        throw invalid('Данные товара изменились после создания заявки.', 409);
      }
      patch[line.property] = line.final_value ?? line.value;
    }
    await tx.updateProduct(productId, productInput({ ...current, ...patch }));
  }
  if (!groups.size) return [];
  const affected = await tx.screensUsingCatalogIds('product', [...groups.keys()]);
  return tx.markScreenRenderChanged(affected.map((v) => v.screen_id), ['menu'], 'crm.catalog.applied', 'administrator');
}

async function applyPriceLines(tx, proposal, items, reviewerUsername) {
  const groups = new Map();
  const access = await tx.getManagerAccess(proposal.manager_username);
  for (const item of items) {
    if (item.decision !== 'approved') continue;
    if (!item.location_id || !Object.hasOwn(item, 'before_override')) {
      throw invalid('Укажите торговую точку: верните старую заявку на доработку.');
    }
    if (!access?.catalog_enabled) throw invalid('Нет доступа к каталогу.', 403);
    authorised(access, Number(item.location_id));
    const id = Number(item.product_id);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  const revisions = [];
  for (const [productId, lines] of [...groups].sort((a, b) => a[0] - b[0])) {
    const product = await tx.getProductForUpdate(productId);
    if (!product || !product.active) throw invalid('Товар недоступен.', 409);
    const changes = [];
    for (const item of lines) {
      const current = await getLocationPrice(tx, productId, item.location_id);
      if (current !== item.before_override || (current ?? product.price_primary) !== item.before ||
        (item.price_mode === 'inherit' && product.price_primary !== item.value)) {
        throw invalid('Цена изменилась после создания заявки. Создайте новую заявку.', 409);
      }
      changes.push({ location_id: Number(item.location_id), price_primary: item.price_mode === 'inherit'
        ? null : normalisePrice(item.final_value ?? item.value, 'Цена за 1 л') });
    }
    revisions.push(...await changeLocationPrices(tx, product, changes, reviewerUsername));
  }
  return revisions;
}

async function applyMenuAdditions(tx, proposal, items, actor) {
  const approved = items.filter((item) => item.decision === 'approved');
  if (!approved.length) return [];
  const access = await tx.getManagerAccess(proposal.manager_username);
  uniqueKeys(approved, (item) => item.product_id + ':' + item.location_id);
  const screens = await tx.listScreens();
  const groups = new Map();
  // Validate every placement against the unchanged drafts before writing any rows.
  for (const item of approved) {
    if (!item.screen_id || !item.revision || typeof item.section_id !== 'string' || !item.section_id) {
      throw invalid('Верните заявку на доработку: необходимо указать раздел меню.');
    }
    await menuPlacement(tx, access, item, Number(item.product_id), screens);
    const product = await tx.getProduct(item.product_id);
    if (!product || !product.active) throw invalid('Товар недоступен.', 409);
    const resolved = locationPrice(product, await getLocationPrice(tx, item.product_id, item.location_id));
    if (!groups.has(item.screen_id)) groups.set(item.screen_id, []);
    groups.get(item.screen_id).push({ item, product: resolved });
  }
  const updated = [];
  for (const [screenId, entries] of [...groups].sort((a, b) => a[0] - b[0])) {
    if (!await tx.lockScreen(screenId)) throw invalid('ТВ недоступен.', 409);
    const currentScreen = await tx.getScreen(screenId);
    if (!currentScreen || currentScreen.active === false || currentScreen.status !== 'published' ||
      entries.some(({ item }) => Number(currentScreen.location_id) !== Number(item.location_id))) {
      throw invalid('ТВ больше не доступен в выбранной точке.', 409);
    }
    const draft = await tx.getScreenDraft(screenId);
    if (entries.some(({ item }) => Number(draft.revision) !== Number(item.revision))) {
      throw invalid('Меню изменилось после создания заявки.', 409);
    }
    const rows = [...draft.rows];
    const readable = draft.settings?.table_style === 'readable';
    const sections = new Set();
    for (const { item, product } of entries) {
      const bounds = menuSectionBounds(rows, item.section_id);
      if (!isSelectableProductSection(bounds?.section)) throw invalid('Выбранный раздел продукции больше не доступен.', 409);
      const { section, index, end } = bounds;
      const products = rows.slice(index + 1, end).filter((entry) => entry.kind === 'item');
      // Keep trailing non-product rows in place and use the section's layout.
      const last = products.at(-1);
      const column = readable && (section.column === 'right' ||
        (section.column === 'full' && products.some((entry) => entry.column === 'right'))) ? 'right' : 'left';
      const row = {
        id: randomUUID(), kind: 'item', product_id: Number(product.id), name: product.name,
        characteristics: '', price_primary: product.price_primary, price_secondary: product.price_secondary,
        promotion: false, promotion_text: '', column, enabled: true
      };
      rows.splice(last ? rows.indexOf(last) + 1 : index + 1, 0, row);
      sections.add(item.section_id);
      item.row_id = row.id;
    }
    const names = new Map();
    for (const sectionId of sections) {
      const { index, end } = menuSectionBounds(rows, sectionId);
      for (const row of rows.slice(index + 1, end)) {
        if (row.kind === 'item') names.set(Number(row.product_id), row.name);
      }
    }
    for (const product of await tx.listProductsByIds([...names.keys()])) {
      names.set(Number(product.id), product.name);
    }
    for (const sectionId of sections) {
      sortMenuSectionItems(rows, sectionId, (id) => names.get(Number(id)), { readable });
    }
    const saved = await tx.saveScreenDraft(screenId, { rows, settings: draft.settings, scene: draft.scene }, Number(draft.revision));
    if (!saved) throw invalid('Меню изменилось после создания заявки.', 409);
    updated.push(screenId);
  }
  return tx.markScreenRenderChanged(updated, ['menu'], 'crm.menu.added', actor);
}

async function applyMenuRemovals(tx, items) {
  const screens = new Map();
  for (const item of items) {
    if (item.decision !== 'approved') continue;
    if (!screens.has(item.screen_id)) screens.set(item.screen_id, []);
    screens.get(item.screen_id).push(item);
  }
  const updated = [];
  for (const [screenId, lines] of [...screens].sort((a, b) => a[0] - b[0])) {
    if (!await tx.lockScreen(screenId)) throw invalid('ТВ больше не существует.', 409);
    const screen = await tx.getScreen(screenId);
    if (!screen || screen.active === false || screen.status !== 'published') {
      throw invalid('ТВ больше не опубликован или недоступен.', 409);
    }
    const draft = await tx.getScreenDraft(screenId);
    if (lines.some((line) => Number(draft.revision) !== Number(line.revision))) {
      throw invalid('Меню ТВ изменилось после создания заявки.', 409);
    }
    const toDelete = new Set(lines.map((line) => line.row_id));
    for (const line of lines) {
      if (!(draft.rows || []).some((row) => row.id === line.row_id && row.kind === 'item'
        && row.enabled !== false && Number(row.product_id) === Number(line.product_id))) {
        throw invalid('Указанная строка меню уже изменилась.', 409);
      }
    }
    const saved = await tx.saveScreenDraft(screenId, {
      rows: draft.rows.filter((row) => !toDelete.has(row.id)),
      settings: draft.settings, scene: draft.scene
    }, Number(draft.revision));
    if (!saved) throw invalid('Меню изменилось параллельно с обработкой заявки.', 409);
    updated.push(screenId);
  }
  return updated.length
    ? tx.markScreenRenderChanged(updated, ['menu'], 'crm.menu.removed', 'administrator')
    : [];
}

export async function reviewWorkflowRequest(store, { proposalId, reviewerUsername, decisions }) {
  return withRenderReferenceTransaction(store, async (tx) => {
    if (typeof tx.setProductHistoryActor === 'function') await tx.setProductHistoryActor(reviewerUsername);
    const proposal = await tx.getCatalogProposalForUpdate(proposalId);
    if (!proposal || proposal.entity_type !== 'request') throw invalid('Заявка не найдена.', 404);
    if (proposal.status !== 'pending') throw invalid('Заявка уже рассмотрена или находится на доработке.', 409);
    if (!['price_change', 'property_change', 'menu_remove', 'menu_add'].includes(proposal.request_type)) {
      throw invalid('Эта заявка выполняется вручную.');
    }
    if (!Array.isArray(decisions) || decisions.length !== proposal.items.length) {
      throw invalid('Рассмотрите каждую позицию заявки.');
    }
    const items = proposal.items.map((item, index) => {
      const input = decisions[index];
      if (Number(input?.key) !== Number(item.key) || !DECISIONS.has(input?.decision)) {
        throw invalid('Для каждой позиции требуется корректное решение.');
      }
      const decision = input.decision;
      if (item.decision === 'approved' || item.decision === 'rejected') {
        if (decision !== item.decision || input.final_value !== undefined) {
          throw invalid('Ранее рассмотренные позиции менять нельзя.', 403);
        }
        return item;
      }
      const comment = String(input.comment || '').trim();
      if (decision === 'rework' && comment.length < 10) throw invalid('Комментарий по доработке должен содержать минимум 10 символов.');
      const next = { ...item, decision, comment };
      if (decision === 'approved' && input.final_value !== undefined) {
        if (['menu_remove', 'menu_add'].includes(proposal.request_type) || item.price_mode === 'inherit') throw invalid('В этой строке нельзя менять значения.');
        const product = { name: item.name, price_primary: item.property === 'price_primary' ? item.value : '1', active: true };
        if (item.property === 'price_primary') {
          next.final_value = productInput({ ...product, price_primary: input.final_value }).price_primary;
        } else {
          // The original property is the only correctable field.
          next.final_value = input.final_value;
        }
      }
      return next;
    });
    const requiresWork = items.some((item) => item.decision === 'rework');
    let revisions = [];
    let status;
    if (requiresWork) status = 'rework';
    else if (!items.some((item) => item.decision === 'approved')) status = 'rejected';
    else {
      revisions = proposal.request_type === 'menu_remove'
        ? await applyMenuRemovals(tx, items)
        : proposal.request_type === 'menu_add'
          ? await applyMenuAdditions(tx, proposal, items, reviewerUsername)
          : proposal.request_type === 'price_change'
          ? await applyPriceLines(tx, proposal, items, reviewerUsername)
          : await applyCatalogLines(tx, items);
      status = 'approved';
    }
    const result = await tx.updateWorkflowRequest(proposalId, { items, status, reviewerUsername });
    await tx.recordProposalEvent(proposalId, reviewerUsername, status === 'rework' ? 'returned' : 'reviewed',
      { decisions: items.map((item) => ({ key: item.key, decision: item.decision, comment: item.comment, final_value: item.final_value })) });
    return { proposal: result, revisions };
  });
}

export async function completeManualRequest(store, { proposalId, reviewerUsername }) {
  return store.transaction(async (tx) => {
    const proposal = await tx.getCatalogProposalForUpdate(proposalId);
    if (!proposal || proposal.entity_type !== 'request') throw invalid('Заявка не найдена.', 404);
    if (proposal.status !== 'pending') throw invalid('Заявка уже обработана.', 409);
    if (proposal.request_type !== 'product_create') throw invalid('Тип заявки не поддерживает ручное завершение.');
    if (proposal.request_type === 'product_create' && !proposal.catalog_product_id) {
      throw invalid('Сначала сохраните товар в общую базу.');
    }
    const updated = await tx.updateWorkflowRequest(proposalId, { items: proposal.items, status: 'approved', reviewerUsername });
    await tx.recordProposalEvent(proposalId, reviewerUsername, 'completed_manually', {});
    return updated;
  });
}

export async function saveNewProductFromRequest(store, { proposalId, reviewerUsername, correctedPayload }) {
  return store.transaction(async (tx) => {
    if (typeof tx.setProductHistoryActor === 'function') await tx.setProductHistoryActor(reviewerUsername);
    const proposal = await tx.getCatalogProposalForUpdate(proposalId);
    if (!proposal || proposal.entity_type !== 'request' || proposal.request_type !== 'product_create') {
      throw invalid('Заявка на создание товара не найдена.', 404);
    }
    if (proposal.catalog_product_id) return { proposal, product: await tx.getProduct(proposal.catalog_product_id) };
    if (proposal.status !== 'pending') throw invalid('Заявка не находится на рассмотрении.', 409);
    const item = proposal.items[0];
    const payload = validateNewProductCard(correctedPayload || item.payload);
    const products = await tx.listProducts();
    if (products.some((x) => x.name.trim().toLocaleLowerCase('ru') === payload.name.trim().toLocaleLowerCase('ru'))) {
      throw invalid('Товар с таким названием уже существует.', 409);
    }
    const product = await tx.createProduct(payload);
    const items = [{ ...item, payload }];
    const updated = await tx.updateWorkflowRequest(proposalId, {
      items, status: 'pending', reviewerUsername, productId: product.id
    });
    await tx.recordProposalEvent(proposalId, reviewerUsername, 'product_saved', { product_id: product.id, payload });
    return { proposal: updated, product };
  });
}

export async function returnOrRejectWorkflowRequest(store, { proposalId, reviewerUsername, action, comment }) {
  return store.transaction(async (tx) => {
    const proposal = await tx.getCatalogProposalForUpdate(proposalId);
    if (!proposal || proposal.entity_type !== 'request') throw invalid('Заявка не найдена.', 404);
    if (proposal.status !== 'pending') throw invalid('Заявка уже рассмотрена.', 409);
    if (proposal.catalog_product_id) throw invalid('Товар уже сохранён. Завершите ручное размещение.');
    if (proposal.items.some((item) => item.decision === 'approved' || item.decision === 'rejected')) {
      throw invalid('Ранее согласованные решения нельзя изменять.', 403);
    }
    if (!['rework', 'rejected'].includes(action)) throw invalid('Решение не поддерживается.');
    const note = String(comment || '').trim();
    if (action === 'rework' && note.length < 10) throw invalid('Укажите причину доработки не короче 10 символов.');
    const items = proposal.items.map((item) => ({ ...item, decision: action, comment: note }));
    const updated = await tx.updateWorkflowRequest(proposalId, {
      items, status: action, reviewerUsername, reviewComment: note
    });
    await tx.recordProposalEvent(proposalId, reviewerUsername, action, { comment: note });
    return updated;
  });
}

export async function reviseWorkflowRequest(store, { proposalId, managerUsername, edits }) {
  return store.transaction(async (tx) => {
    const proposal = await tx.getCatalogProposalForUpdate(proposalId);
    if (!proposal || proposal.entity_type !== 'request' || proposal.manager_username !== managerUsername) {
      throw invalid('Заявка недоступна.', 404);
    }
    if (proposal.status !== 'rework' || !Array.isArray(edits)) {
      throw invalid('Заявка недоступна для исправления.', 409);
    }
    const changeMap = new Map(edits.map((v) => [Number(v.key), v]));
    if (changeMap.size !== edits.length) throw invalid('Одна позиция указана несколько раз.');
    const access = await tx.getManagerAccess(managerUsername);
    if (!access?.catalog_enabled) {
      throw invalid('Доступ к изменению каталога отключён. История заявки остаётся доступной.', 403);
    }
    const items = [];
    const screens = ['menu_add', 'menu_remove'].includes(proposal.request_type)
      ? await tx.listScreens() : [];
    for (const item of proposal.items) {
      const edit = changeMap.get(Number(item.key));
      if (!edit) {
        if (item.decision === 'rework') throw invalid('Исправьте все возвращённые позиции.');
        items.push(item);
        continue;
      }
      if (item.decision !== 'rework') {
        throw invalid('Изменять согласованные и отклонённые позиции запрещено.', 403);
      }
      const next = { ...item, decision: 'pending', comment: '' };
      if (proposal.request_type === 'price_change' || proposal.request_type === 'property_change') {
        const current = await tx.getProduct(item.product_id);
        if (!current) throw invalid('Товар больше не существует.', 409);
        if (proposal.request_type === 'price_change') {
          Object.assign(next, await priceLine(tx, access, current, {
            location_id: edit.location_id ?? item.location_id, value: edit.value,
            price_mode: edit.price_mode ?? item.price_mode
          }));
        } else {
          next.value = productInput({ ...current, [item.property]: edit.value })[item.property];
        }
      } else if (proposal.request_type === 'menu_add') {
        const productId = positive(edit.product_id, 'Товар');
        const product = await tx.getProduct(productId);
        if (!product || product.active === false) throw invalid('Товар недоступен.');
        Object.assign(next, await menuPlacement(tx, access, edit, productId, screens), {
          product_id: productId, name: product.name, producer: product.producer
        });
        delete next.column;
        delete next.after_row_id;
        delete next.after_row_name;
      } else if (proposal.request_type === 'menu_remove') {
        const screenId = positive(edit.screen_id, 'ТВ');
        const screen = screens.find((v) => Number(v.id) === screenId);
        if (!screen || screen.active === false || screen.status !== 'published') throw invalid('Удалять можно только позиции опубликованного ТВ.');
        authorised(access, Number(screen.location_id));
        const draft = await tx.getScreenDraft(screenId);
        const rowId = String(edit.row_id || '');
        const row = draft.rows.find((v) => v.id === rowId && v.kind === 'item' && v.enabled !== false);
        if (!row) throw invalid('Позиция отсутствует на выбранном ТВ.', 409);
        const removalProduct = await tx.getProduct(Number(row.product_id));
        next.producer = removalProduct?.producer || '';
        Object.assign(next, {
          screen_id: screenId, location_id: Number(screen.location_id), location_name: (await tx.getLocation(Number(screen.location_id)))?.name || '', row_id: rowId,
          product_id: Number(row.product_id), revision: Number(draft.revision), name: row.name
        });
      } else if (proposal.request_type === 'product_create') {
        if (proposal.catalog_product_id) throw invalid('Товар уже сохранён.', 409);
        const locationIds = edit.location_ids;
        if (!Array.isArray(locationIds) || !locationIds.length) throw invalid('Выберите торговую точку.');
        const ids = [...new Set(locationIds.map((value) => positive(value, 'Торговая точка')))];
        const names = [];
        for (const id of ids) {
          authorised(access, id);
          const point = await tx.getLocation(id);
          if (!point || point.active === false) throw invalid('Торговая точка недоступна.');
          names.push(point.name);
        }
        const payload = validateNewProductCard(edit.payload);
        const all = await tx.listProducts();
        if (all.some((v) => v.name.toLocaleLowerCase('ru') === payload.name.toLocaleLowerCase('ru'))) {
          throw invalid('Такой товар уже есть в общей базе.', 409);
        }
        next.payload = payload; next.location_ids = ids; next.location_names = names;
      } else throw invalid('Пресет заявки не поддерживается.');
      delete next.final_value;
      items.push(next);
    }
    for (const key of changeMap.keys()) {
      if (!items.some((item) => item.key === key)) throw invalid('Неизвестная позиция для исправления.');
    }
    uniqueKeys(items, (item) => {
      if (proposal.request_type === 'price_change') return item.product_id + ':' + item.location_id;
      if (proposal.request_type === 'property_change') return item.product_id + ':' + item.property;
      if (proposal.request_type === 'menu_add') return item.product_id + ':' + item.location_id;
      if (proposal.request_type === 'menu_remove') return item.screen_id + ':' + item.row_id;
      return item.key;
    });
    const updated = await tx.updateWorkflowRequest(proposalId, {
      items, status: 'pending', reviewerUsername: null, reviewComment: ''
    });
    await tx.recordProposalEvent(proposalId, managerUsername, 'resubmitted', { before: proposal.items, after: items });
    return updated;
  });
}
