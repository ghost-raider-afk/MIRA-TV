import { addRow, changeRowColumn, moveRow, removeRow, selectRow, sortSectionItems, updateRow } from './commands.js';
import { MENU_REFERENCE } from './renderer-model.js';

let openChoice = null;

const isMobileTable = () => window.matchMedia('(max-width: 760px)').matches;

function rowColumn(row) {
  return row.kind === 'section' && row.column === 'full' ? 'full' : row.column === 'right' ? 'right' : 'left';
}

function followMobileRow(options, row, column = rowColumn(row)) {
  if (!options.mobileView || !isMobileTable()) return;
  if (column !== 'full') options.mobileView.column = column;
}

// Snapshot once per text editing session, before the first actual mutation.
function checkpointTextEdit(input, options) {
  let captured = false;
  input.addEventListener('blur', () => { captured = false; });
  input.addEventListener('input', () => {
    if (captured) return;
    captured = true;
    options.onBeforeMutate?.();
  });
}

export function createEditorRow(kind) {
  return {
    id: `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    column: 'left',
    enabled: true,
    ...(kind === 'section'
      ? { name: 'Новый раздел', section_type: 'products' }
      : kind === 'item'
        ? { product_id: '', promotion: false, promotion_text: '' }
        : { packaging_id: '' })
  };
}

function percent(value, total) {
  return `${(Number(value || 0) / Math.max(1, Number(total || 1))) * 100}%`;
}

function button(label, title, action, tone = 'secondary') {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = `button button-${tone} editor-preview-row-action`;
  node.textContent = label;
  node.title = title;
  node.setAttribute('aria-label', title);
  node.addEventListener('click', action);
  return node;
}

function productById(products, id) {
  return products.find((item) => Number(item.id) === Number(id));
}

function packagingById(packaging, id) {
  return packaging.find((item) => Number(item.id) === Number(id));
}

function activeRecords(records, selectedId) {
  return records
    .filter((item) => item.active || Number(item.id) === Number(selectedId))
    .slice()
    .sort((left, right) => String(left.name || '').localeCompare(String(right.name || ''), 'ru', { sensitivity: 'base' }));
}

function choiceControl({
  records,
  selectedId,
  placeholder,
  ariaLabel,
  datasetName,
  className,
  optionMeta,
  onOpen,
  onChange
}) {
  const shell = document.createElement('div');
  shell.className = `editor-preview-choice ${className}`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'editor-preview-inline-control editor-preview-choice-trigger';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', ariaLabel);
  trigger.dataset[datasetName] = String(selectedId || '');

  const selected = records.find((item) => Number(item.id) === Number(selectedId));
  const triggerText = document.createElement('span');
  triggerText.className = 'editor-preview-choice-trigger-text';
  triggerText.textContent = selected?.name || placeholder;
  trigger.append(triggerText);

  const popup = document.createElement('div');
  popup.className = 'editor-preview-choice-popup';
  popup.hidden = true;

  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'editor-preview-choice-search';
  search.placeholder = 'Поиск…';
  search.autocomplete = 'off';
  search.setAttribute('aria-label', `Поиск: ${ariaLabel}`);

  const list = document.createElement('div');
  list.className = 'editor-preview-choice-list';
  list.setAttribute('role', 'listbox');
  const listId = `choice-${Math.random().toString(36).slice(2, 10)}`;
  list.id = listId;
  trigger.setAttribute('aria-controls', listId);

  const empty = document.createElement('div');
  empty.className = 'editor-preview-choice-empty';
  empty.textContent = 'Ничего не найдено';
  empty.hidden = true;

  const source = activeRecords(records, selectedId);
  const render = (query = '') => {
    const needle = query.trim().toLocaleLowerCase('ru');
    list.replaceChildren();
    const matches = source.filter((item) => {
      if (!needle) return true;
      const haystack = [item.name, item.producer, item.strength, item.characteristics]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase('ru');
      return haystack.includes(needle);
    });
    empty.hidden = matches.length > 0;
    for (const item of matches) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'editor-preview-choice-option';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', Number(item.id) === Number(selectedId) ? 'true' : 'false');
      option.dataset.value = String(item.id);

      const title = document.createElement('strong');
      title.textContent = item.name || 'Без названия';
      option.append(title);

      const metaText = optionMeta?.(item) || '';
      if (metaText) {
        const meta = document.createElement('small');
        meta.textContent = metaText;
        option.append(meta);
      }

      option.addEventListener('click', () => {
        selectedId = String(item.id);
        trigger.dataset[datasetName] = selectedId;
        triggerText.textContent = item.name || placeholder;
        close();
        onChange?.(selectedId);
      });
      list.append(option);
    }
  };

  const onDocumentPointerDown = (event) => {
    if (!shell.contains(event.target)) close();
  };

  const close = () => {
    if (popup.hidden) return;
    popup.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    if (openChoice?.close === close) openChoice = null;
  };

  const open = () => {
    if (!popup.hidden) return;
    openChoice?.close?.();
    openChoice = { close };
    onOpen?.();
    const editorScroll = shell.closest('.scene-table-editor-scroll');
    if (editorScroll instanceof HTMLElement) {
      const shellRect = shell.getBoundingClientRect();
      const scrollRect = editorScroll.getBoundingClientRect();
      const offset = (shellRect.top + shellRect.height / 2) - (scrollRect.top + scrollRect.height / 2);
      editorScroll.scrollTop += offset;
    }
    search.value = '';
    render();
    popup.hidden = false;
    popup.classList.remove('is-above');
    trigger.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    requestAnimationFrame(() => {
      const boundary = shell.closest('.scene-editor-stage-shell, .editor-menu-preview')?.getBoundingClientRect();
      const popupRect = popup.getBoundingClientRect();
      if (boundary && popupRect.bottom > boundary.bottom - 4 && popupRect.top - boundary.top > popupRect.height + 4) {
        popup.classList.add('is-above');
      }
      search.focus();
    });
  };

  trigger.addEventListener('click', () => popup.hidden ? open() : close());
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  search.addEventListener('input', () => render(search.value));
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      trigger.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.querySelector('[role="option"]')?.focus();
    }
  });

  popup.append(search, list, empty);
  shell.append(trigger, popup);
  render();
  return shell;
}

function rowLabel(row, products, packaging) {
  if (!row) return '';
  if (row.kind === 'section') return row.name || 'Раздел без названия';
  if (row.kind === 'item') return productById(products, row.product_id)?.name || 'Продукция не выбрана';
  return packagingById(packaging, row.packaging_id)?.name || 'Тара не выбрана';
}

function activateRow(editorState, rowId, options) {
  selectRow(editorState, rowId);
  options.editorTarget?.querySelectorAll('.scene-table-editor-row').forEach((node) => {
    const ids = String(node.dataset.sourceRowIds || '').split(',').filter(Boolean);
    node.classList.toggle('is-selected', ids.includes(String(rowId)));
  });
  renderInspector(editorState, options);
}

function structuralChange(options, action) {
  options.onBeforeMutate?.();
  const result = action();
  if (result !== false) options.onStructureChange?.();
  return result;
}

function rowColumnControl(editorState, row, options) {
  const shell = document.createElement('div');
  shell.className = 'scene-table-editor-placement';
  shell.setAttribute('role', 'group');
  shell.setAttribute('aria-label', 'Расположение строки');
  const choices = row.kind === 'section'
    ? [['left', '←', 'Левая колонка'], ['full', '↔', 'На всю ширину'], ['right', '→', 'Правая колонка']]
    : [['left', '←', 'Левая колонка'], ['right', '→', 'Правая колонка']];
  const current = rowColumn(row);

  for (const [value, label, title] of choices) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'scene-table-editor-placement-button';
    control.dataset.column = value;
    control.textContent = label;
    control.title = title;
    control.setAttribute('aria-label', title);
    control.setAttribute('aria-pressed', String(current === value));
    control.classList.toggle('is-selected', current === value);
    control.addEventListener('click', () => {
      if (current === value) return;
      activateRow(editorState, row.id, options);
      followMobileRow(options, row, value);
      structuralChange(options, () => changeRowColumn(editorState, row.id, value));
    });
    shell.append(control);
  }
  return shell;
}

function positionRowControl(node, box, model, layout, index) {
  const horizontal = layout.horizontals?.[index] || layout.horizontal;
  node.style.left = percent(horizontal.left, model.viewport.width);
  node.style.top = percent(box.top, model.viewport.height);
  node.style.width = percent(horizontal.tableWidth, model.viewport.width);
  node.style.height = percent(box.height, model.viewport.height);
  node.style.setProperty('--preview-name-width', `${Math.max(42, ((horizontal.primaryPriceX - horizontal.left) / horizontal.tableWidth) * 100 - 3)}%`);
}

function sectionInlineControl(editorState, row, options) {
  const shell = document.createElement('div');
  shell.className = 'editor-preview-inline-shell editor-preview-inline-section';

  const input = document.createElement('input');
  input.className = 'editor-preview-inline-control editor-preview-section-input';
  input.dataset.previewSectionInput = row.id;
  input.maxLength = 100;
  input.value = row.name || '';
  input.placeholder = 'Название раздела';
  input.setAttribute('aria-label', `Название раздела ${row.name || ''}`);
  input.addEventListener('focus', () => {
    activateRow(editorState, row.id, options);
    options.openMobileRow?.(row);
  });
  checkpointTextEdit(input, options);
  input.addEventListener('input', () => {
    updateRow(editorState, row.id, { name: input.value });
    options.onVisualChange?.();
  });

  const type = document.createElement('select');
  type.className = 'editor-preview-section-type';
  type.setAttribute('aria-label', `Тип раздела ${row.name || ''}`);
  type.add(new Option('Продукция', 'products'));
  type.add(new Option('Тара', 'packaging'));
  type.value = row.section_type === 'packaging' ? 'packaging' : 'products';
  type.addEventListener('focus', () => {
    activateRow(editorState, row.id, options);
    options.openMobileRow?.(row);
  });
  type.addEventListener('change', () => {
    options.onBeforeMutate?.();
    updateRow(editorState, row.id, { section_type: type.value });
    options.onVisualChange?.();
  });

  const sort = button('А→Я', 'Сортировать раздел по алфавиту', () => {
    activateRow(editorState, row.id, options);
    structuralChange(options, () => sortSectionItems(
      editorState,
      row.id,
      (productId) => productById(options.products, productId)?.name || ''
    ));
  });
  sort.classList.add('editor-preview-sort');
  shell.append(input, type, sort);
  return shell;
}

function itemInlineControl(editorState, row, options) {
  return choiceControl({
    records: options.products,
    selectedId: row.product_id,
    placeholder: 'Выберите продукцию',
    ariaLabel: 'Продукция из общей базы',
    datasetName: 'previewProductSelect',
    className: 'editor-preview-product-choice',
    optionMeta: (item) => [item.producer, item.strength].filter(Boolean).join(' · '),
    onOpen: () => {
      activateRow(editorState, row.id, options);
      options.openMobileRow?.(row);
    },
    onChange: (value) => {
      const current = editorState.rows.find((item) => item.id === row.id);
      if (!current || String(current.product_id || '') === value) return;
      options.onBeforeMutate?.();
      updateRow(editorState, row.id, { product_id: value });
      options.onVisualChange?.();
    }
  });
}

function packagingInlineControls(editorState, rowIds, options) {
  const shell = document.createElement('div');
  shell.className = 'editor-preview-packaging-controls';
  rowIds.forEach((rowId, index) => {
    const row = editorState.rows.find((item) => item.id === rowId);
    if (!row) return;
    const choice = choiceControl({
      records: options.packaging,
      selectedId: row.packaging_id,
      placeholder: 'Выберите тару',
      ariaLabel: `Тара из общей базы, позиция ${index + 1}`,
      datasetName: 'previewPackagingSelect',
      className: 'editor-preview-packaging-choice',
      onOpen: () => {
      activateRow(editorState, row.id, options);
      options.openMobileRow?.(row);
    },
      onChange: (value) => {
        const current = editorState.rows.find((item) => item.id === row.id);
        if (!current || String(current.packaging_id || '') === value) return;
        options.onBeforeMutate?.();
        updateRow(editorState, row.id, { packaging_id: value });
        options.onVisualChange?.();
      }
    });
    choice.dataset.previewPackagingSlot = String(index + 1);
    shell.append(choice);
  });
  return shell;
}

function selectedRowActions(editorState, row, options) {
  const actions = document.createElement('div');
  actions.className = 'editor-preview-inspector-actions';
  const index = editorState.rows.findIndex((item) => item.id === row.id);
  const pinned = index === 0 && editorState.rows[0]?.kind === 'section';
  const minimum = editorState.rows[0]?.kind === 'section' ? 1 : 0;

  const up = button('↑', 'Переместить выше', () => structuralChange(options, () => moveRow(editorState, row.id, index - 1)));
  const down = button('↓', 'Переместить ниже', () => structuralChange(options, () => moveRow(editorState, row.id, index + 1)));
  const visibility = button(row.enabled === false ? 'Показать' : 'Скрыть', row.enabled === false ? 'Показать строку' : 'Скрыть строку', () => {
    structuralChange(options, () => updateRow(editorState, row.id, { enabled: row.enabled === false }));
  });
  const remove = button('Удалить', 'Удалить строку', () => structuralChange(options, () => removeRow(editorState, row.id)), 'danger');

  up.disabled = pinned || index <= minimum;
  down.disabled = pinned || index >= editorState.rows.length - 1;
  visibility.disabled = pinned;
  remove.disabled = pinned;
  actions.append(up, down, visibility, remove);

  if (row.kind === 'section') {
    const sort = button('А→Я', 'Сортировать раздел по алфавиту', () => structuralChange(options, () => sortSectionItems(
      editorState,
      row.id,
      (productId) => productById(options.products, productId)?.name || ''
    )));
    sort.classList.add('editor-preview-sort');
    actions.prepend(sort);
  }
  return actions;
}

function promotionPresetControl({ labelText, ariaLabel, value, choices, disabled = false, onChange }) {
  const field = document.createElement('div');
  field.className = 'editor-preview-promotion-preset-field';

  const caption = document.createElement('span');
  caption.textContent = labelText;

  const group = document.createElement('div');
  group.className = 'editor-preview-promotion-preset-group';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', ariaLabel);

  let current = value;
  const buttons = choices.map(([nextValue, text]) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'editor-preview-promotion-preset';
    option.textContent = text;
    option.dataset.value = nextValue;
    option.setAttribute('role', 'radio');
    option.addEventListener('click', () => {
      if (option.disabled || current === nextValue) return;
      current = nextValue;
      sync();
      onChange?.(nextValue);
    });
    group.append(option);
    return option;
  });

  const sync = () => {
    buttons.forEach((option) => {
      const checked = option.dataset.value === current;
      option.classList.toggle('is-selected', checked);
      option.setAttribute('aria-checked', String(checked));
    });
  };
  const setDisabled = (nextDisabled) => {
    buttons.forEach((option) => { option.disabled = nextDisabled === true; });
  };
  sync();
  setDisabled(disabled);
  field.append(caption, group);
  return { field, setDisabled };
}

function promotionControls(editorState, row, options) {
  if (row.kind !== 'item') return null;
  const shell = document.createElement('div');
  shell.className = 'editor-preview-promotion-editor';

  const toggle = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = row.promotion === true;
  const caption = document.createElement('span');
  caption.textContent = 'Акция';
  toggle.append(checkbox, caption);

  const text = document.createElement('input');
  text.type = 'text';
  text.maxLength = 80;
  text.value = row.promotion_text || '';
  text.placeholder = 'Текст акции';
  text.disabled = !checkbox.checked;
  text.setAttribute('aria-label', 'Текст акции');

  checkbox.addEventListener('change', () => {
    options.onBeforeMutate?.();
    const promotionText = checkbox.checked && !text.value.trim() ? 'АКЦИЯ' : text.value;
    if (promotionText !== text.value) text.value = promotionText;
    updateRow(editorState, row.id, {
      promotion: checkbox.checked,
      promotion_text: promotionText
    });
    text.disabled = !checkbox.checked;
    options.onVisualChange?.();
  });
  checkpointTextEdit(text, options);
  text.addEventListener('input', () => {
    updateRow(editorState, row.id, { promotion_text: text.value });
    options.onVisualChange?.();
  });

  shell.append(toggle, text);
  return shell;
}

function hiddenRowsBlock(editorState, options) {
  const hidden = editorState.rows.filter((row) => row.enabled === false);
  if (!hidden.length) return null;
  const details = document.createElement('details');
  details.className = 'editor-preview-hidden-rows';
  details.open = options.mobileView?.mode === 'hidden';
  const summary = document.createElement('summary');
  summary.textContent = `Скрытые строки · ${hidden.length}`;
  const list = document.createElement('div');
  list.className = 'editor-preview-hidden-list';

  hidden.forEach((row) => {
    const item = document.createElement('div');
    const label = document.createElement('span');
    label.textContent = rowLabel(row, options.products, options.packaging);
    const show = button('Показать', `Показать строку ${label.textContent}`, () => {
      selectRow(editorState, row.id);
      if (options.mobileView && isMobileTable()) {
        options.mobileView.mode = 'list';
        options.mobileView.query = '';
        followMobileRow(options, row);
      }
      structuralChange(options, () => updateRow(editorState, row.id, { enabled: true }));
    });
    show.classList.add('editor-preview-hidden-show');
    item.append(label, show);
    list.append(item);
  });
  details.append(summary, list);
  return details;
}

function renderInspector(editorState, options) {
  const target = options.inspector;
  if (!(target instanceof HTMLElement)) return;
  target.replaceChildren();

  const row = editorState.rows.find((item) => item.id === editorState.selectedRowId) || null;
  if (row) {
    const selected = document.createElement('div');
    selected.className = 'editor-preview-selected-row';
    const head = document.createElement('div');
    head.className = 'editor-preview-inspector-head';
    const copy = document.createElement('div');
    const eyebrow = document.createElement('span');
    eyebrow.textContent = row.kind === 'section' ? 'РАЗДЕЛ' : row.kind === 'item' ? 'ПРОДУКЦИЯ' : 'ТАРА';
    const title = document.createElement('strong');
    title.textContent = rowLabel(row, options.products, options.packaging);
    copy.append(eyebrow, title);
    head.append(copy, selectedRowActions(editorState, row, options));
    selected.append(head);
    const promotion = promotionControls(editorState, row, options);
    if (promotion) selected.append(promotion);
    target.append(selected);
  } else {
    const help = document.createElement('p');
    help.className = 'editor-preview-inspector-help';
    help.textContent = 'Выберите поле прямо в Preview. Названия разделов и позиции редактируются на месте.';
    target.append(help);
  }

  const hidden = hiddenRowsBlock(editorState, options);
  if (hidden) target.append(hidden);
}

function tableEditorFrame(model) {
  const viewportWidth = Math.max(1, Number(model?.viewport?.width) || MENU_REFERENCE.width);
  const viewportHeight = Math.max(1, Number(model?.viewport?.height) || MENU_REFERENCE.height);
  const numeric = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const x = Math.max(0, Math.min(viewportWidth - 1, numeric(model?.settings?.table_x, MENU_REFERENCE.tableX)));
  const y = Math.max(0, Math.min(viewportHeight - 1, numeric(model?.settings?.table_y, MENU_REFERENCE.tableTop)));
  const width = Math.max(1, Math.min(viewportWidth - x, numeric(model?.settings?.table_width_px, MENU_REFERENCE.tableWidth)));
  const height = Math.max(1, Math.min(viewportHeight - y, numeric(model?.settings?.table_height_px, MENU_REFERENCE.tableHeight)));
  return { x, y, width, height };
}

function tableEditorGroups(editorState, readable = false) {
  const visible = editorState.rows.filter((row) => row?.enabled !== false);
  const groups = [];
  for (let index = 0; index < visible.length; index += 1) {
    const row = visible[index];
    if (readable || row.kind !== 'packaging') {
      groups.push({ kind: row.kind, rows: [row] });
      continue;
    }
    const next = visible[index + 1];
    if (next?.kind === 'packaging') {
      groups.push({ kind: 'packaging', rows: [row, next] });
      index += 1;
    } else {
      groups.push({ kind: 'packaging', rows: [row] });
    }
  }
  return groups;
}

function tableEditorPositions(groups) {
  const cursors = [0, 0];
  return groups.map((group) => {
    const row = group.rows[0];
    const full = group.kind === 'section' && row?.column === 'full';
    if (full) {
      const position = Math.max(...cursors);
      cursors[0] = position + 1;
      cursors[1] = position + 1;
      return { row: position, column: 'full' };
    }
    const column = row?.column === 'right' ? 1 : 0;
    const position = cursors[column];
    cursors[column] += 1;
    return { row: position, column };
  });
}

function tableEditorKindLabel(kind, count = 1) {
  if (kind === 'section') return 'РАЗДЕЛ';
  if (kind === 'item') return 'ПРОДУКЦИЯ';
  return count > 1 ? 'ТАРА · 2 ПОЗИЦИИ' : 'ТАРА';
}

function tableEditorControl(editorState, group, options) {
  if (group.kind === 'section') return sectionInlineControl(editorState, group.rows[0], options);
  if (group.kind === 'item') return itemInlineControl(editorState, group.rows[0], options);
  return packagingInlineControls(editorState, group.rows.map((row) => row.id), options);
}

// A drag handle changes the same canonical row order as the existing up/down
// commands. The list itself remains scrollable by touch; no global drag loop.
function mobileRowDrag(editorState, row, rowNode, options) {
  const handle = button('⠿', 'Перетащить строку', () => {}, 'secondary');
  handle.classList.add('scene-table-mobile-drag');
  handle.tabIndex = -1;
  handle.disabled = editorState.rows[0]?.id === row.id && row.kind === 'section';
  let drag = null;
  const clear = () => {
    drag?.target?.classList.remove('is-drop-target');
    rowNode.classList.remove('is-dragging');
    drag = null;
  };
  handle.addEventListener('pointerdown', (event) => {
    if (handle.disabled || options.mobileView.mode !== 'list' || options.mobileView.query.trim() || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, target: null };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 8 && !drag.target) return;
    rowNode.classList.add('is-dragging');
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.scene-table-editor-row');
    const next = target && target !== rowNode && target.parentElement === rowNode.parentElement ? target : null;
    drag.target?.classList.remove('is-drop-target');
    drag.target = next;
    next?.classList.add('is-drop-target');
  });
  handle.addEventListener('pointerup', (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const targetId = drag.target?.dataset.sourceRowIds?.split(',')[0];
    const index = editorState.rows.findIndex((item) => item.id === targetId);
    clear();
    if (index < 0) return;
    activateRow(editorState, row.id, options);
    structuralChange(options, () => moveRow(editorState, row.id, index));
  });
  handle.addEventListener('pointercancel', clear);
  handle.addEventListener('lostpointercapture', clear);
  return handle;
}

export function renderTableEditorRows(editorState, {
  target,
  products = [],
  packaging = [],
  onBeforeMutate,
  onVisualChange,
  onStructureChange,
  onClose,
  mobileView = { column: 'left', mode: 'list', query: '' },
  history,
  onHistoryChange
}) {
  if (!(target instanceof HTMLElement)) return;
  openChoice?.close?.();
  target.replaceChildren();
  const readable = String(editorState.settings?.table_style || 'legacy') === 'readable';
  const selectedRow = editorState.rows.find((row) => row.id === editorState.selectedRowId);
  if (mobileView.mode === 'row' && (!selectedRow || selectedRow.enabled === false)) mobileView.mode = 'list';
  if (mobileView.mode === 'hidden' && !editorState.rows.some((row) => row.enabled === false)) mobileView.mode = 'list';
  if (mobileView.mode === 'row' && rowColumn(selectedRow) !== 'full') mobileView.column = rowColumn(selectedRow);

  const dialog = document.createElement('section');
  dialog.className = 'scene-table-editor-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Редактор таблицы меню');

  const head = document.createElement('header');
  head.className = 'scene-table-editor-head';

  const headCopy = document.createElement('div');
  const eyebrow = document.createElement('span');
  eyebrow.textContent = 'РЕДАКТИРОВАНИЕ ТАБЛИЦЫ';
  const title = document.createElement('strong');
  title.textContent = 'Содержимое меню';
  headCopy.append(eyebrow, title);

  const headActions = document.createElement('div');
  headActions.className = 'scene-table-editor-head-actions';

  const counter = document.createElement('span');
  counter.className = 'scene-table-editor-count';
  counter.textContent = `${editorState.rows.filter((row) => row?.enabled !== false).length} строк`;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'scene-table-editor-close';
  close.setAttribute('aria-label', 'Применить изменения и закрыть редактор таблицы');
  close.title = 'Применить и закрыть';
  close.textContent = '×';
  close.addEventListener('click', () => {
    openChoice?.close?.();
    onClose?.();
  });

  const back = button('‹ Список', 'Вернуться к списку строк', () => {
    openChoice?.close?.();
    mobileView.mode = 'list';
    updateMobileView();
    const selected = scroll.querySelector('.scene-table-editor-row.is-selected[data-mobile-filtered="false"]');
    selected?.scrollIntoView?.({ block: 'nearest' });
    (selected?.querySelector('.scene-table-mobile-row-actions .button') || search).focus({ preventScroll: true });
  });
  back.classList.add('scene-table-mobile-back');

  const undo = button('↶', 'Отменить изменение таблицы', () => {
    if (history?.undo()) onHistoryChange?.();
  });
  const redo = button('↷', 'Повторить изменение таблицы', () => {
    if (history?.redo()) onHistoryChange?.();
  });
  undo.classList.add('scene-table-mobile-history');
  redo.classList.add('scene-table-mobile-history');
  const syncHistory = () => {
    undo.disabled = !history?.canUndo();
    redo.disabled = !history?.canRedo();
  };
  syncHistory();

  headActions.append(counter, undo, redo, close);
  head.append(headCopy, back, headActions);

  const toolbar = document.createElement('div');
  toolbar.className = 'scene-table-editor-toolbar';

  const styleLabel = document.createElement('label');
  styleLabel.className = 'scene-table-editor-style';
  const styleCaption = document.createElement('span');
  styleCaption.textContent = 'Стиль';
  const styleSelect = document.createElement('select');
  styleSelect.setAttribute('aria-label', 'Стиль таблицы');
  styleSelect.add(new Option('Читаемый · 2 колонки', 'readable'));
  styleSelect.add(new Option('Классический', 'legacy'));
  styleSelect.value = editorState.settings?.table_style || 'legacy';
  styleSelect.addEventListener('change', () => {
    onBeforeMutate?.();
    editorState.settings = { ...(editorState.settings || {}), table_style: styleSelect.value };
    onStructureChange?.();
  });
  styleLabel.append(styleCaption, styleSelect);
  toolbar.append(styleLabel);

  const toolbarLabel = document.createElement('span');
  toolbarLabel.textContent = 'Добавить';
  toolbar.append(toolbarLabel);
  for (const [label, kind] of [['Раздел', 'section'], ['Продукт', 'item'], ['Тара', 'packaging']]) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'scene-table-editor-add';
    add.textContent = `+ ${label}`;
    add.addEventListener('click', () => {
      onBeforeMutate?.();
      if (isMobileTable()) {
        mobileView.mode = 'list';
        mobileView.query = '';
      }
      if (isMobileTable() && readable) appendRow(editorState, kind, mobileView.column);
      else appendRow(editorState, kind);
      onStructureChange?.();
    });
    toolbar.append(add);
  }

  const body = document.createElement('div');
  body.className = 'scene-table-editor-body';

  const scroll = document.createElement('div');
  scroll.className = 'scene-table-editor-scroll';

  const inspector = document.createElement('aside');
  inspector.className = 'scene-table-editor-side';
  inspector.dataset.sceneTableModalInspector = '';
  inspector.setAttribute('aria-label', 'Настройки выбранной строки');

  const options = {
    inspector,
    products,
    packaging,
    onBeforeMutate,
    onVisualChange: () => {
      onVisualChange?.();
      syncHistory();
      updateMobileView();
    },
    onStructureChange,
    editorTarget: target,
    mobileView,
    openMobileRow: (row) => {
      if (!isMobileTable()) return;
      followMobileRow(options, row);
      mobileView.mode = 'row';
      updateMobileView();
      body.scrollTop = 0;
    }
  };

  const mobileNav = document.createElement('div');
  mobileNav.className = 'scene-table-mobile-nav';
  const tabs = document.createElement('div');
  tabs.className = 'scene-table-mobile-columns';
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'Колонка меню');
  const columnButtons = [];
  if (readable) {
    for (const [column, label] of [['left', 'Левая'], ['right', 'Правая']]) {
      const control = button(label, label + ' колонка меню', () => {
        openChoice?.close?.();
        mobileView.column = column;
        updateMobileView();
        scroll.scrollTop = 0;
      });
      control.dataset.mobileColumn = column;
      columnButtons.push(control);
      tabs.append(control);
    }
    mobileNav.append(tabs);
  }
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'scene-table-mobile-search';
  search.placeholder = 'Поиск по меню';
  search.setAttribute('aria-label', 'Поиск по меню');
  search.value = mobileView.query;
  search.addEventListener('input', () => {
    openChoice?.close?.();
    mobileView.query = search.value;
    updateMobileView();
    scroll.scrollTop = 0;
  });
  mobileNav.append(search);
  const hiddenCount = editorState.rows.filter((row) => row.enabled === false).length;
  if (hiddenCount) {
    const hidden = button('Скрытые строки · ' + hiddenCount, 'Открыть скрытые строки', () => {
      openChoice?.close?.();
      mobileView.mode = 'hidden';
      updateMobileView();
      inspector.querySelector('.editor-preview-hidden-rows').open = true;
    });
    mobileNav.append(hidden);
  }
  const mobileEmpty = document.createElement('p');
  mobileEmpty.className = 'scene-table-mobile-empty';
  mobileEmpty.textContent = 'Нет строк в выбранном списке.';

  function updateMobileView() {
    dialog.dataset.mobileMode = mobileView.mode;
    dialog.dataset.mobileColumn = mobileView.column;
    columnButtons.forEach((control) => {
      control.setAttribute('aria-pressed', String(control.dataset.mobileColumn === mobileView.column));
    });
    const query = mobileView.query.trim().toLocaleLowerCase('ru');
    const rowById = new Map(editorState.rows.map((row) => [row.id, row]));
    let shown = 0;
    for (const node of scroll.querySelectorAll('.scene-table-editor-row')) {
      const ids = node.dataset.sourceRowIds.split(',');
      const matches = !query || ids.some((id) => rowLabel(rowById.get(id), products, packaging).toLocaleLowerCase('ru').includes(query));
      const inColumn = !readable || node.dataset.column === 'full' ||
        node.dataset.column === (mobileView.column === 'right' ? '1' : '0');
      node.dataset.mobileFiltered = String(!matches || !inColumn);
      if (matches && inColumn) shown += 1;
    }
    mobileEmpty.dataset.empty = String(shown === 0);
    for (const control of scroll.querySelectorAll('[data-mobile-row-id]')) {
      const label = 'Настройки строки ' + rowLabel(rowById.get(control.dataset.mobileRowId), products, packaging);
      control.setAttribute('aria-label', label);
      control.title = label;
    }
    const selected = rowById.get(editorState.selectedRowId);
    const title = inspector.querySelector('.editor-preview-inspector-head strong');
    if (selected && title) title.textContent = rowLabel(selected, products, packaging);
  }
  const groups = tableEditorGroups(editorState, readable);
  const positions = readable ? tableEditorPositions(groups) : [];
  if (readable) {
    scroll.classList.add('is-two-columns');
    for (const [column, label] of [[1, 'Левая колонка'], [2, 'Правая колонка']]) {
      const columnTitle = document.createElement('strong');
      columnTitle.className = 'scene-table-editor-column-title';
      columnTitle.textContent = label;
      columnTitle.style.gridColumn = String(column);
      columnTitle.style.gridRow = '1';
      scroll.append(columnTitle);
    }
  }

  if (!groups.length) {
    const empty = document.createElement('p');
    empty.className = 'scene-table-editor-empty';
    empty.textContent = 'Таблица пуста. Добавьте раздел, продукцию или тару.';
    if (readable) empty.style.gridColumn = '1 / -1';
    scroll.append(empty);
  }

  groups.forEach((group, groupIndex) => {
    const rowNode = document.createElement('div');
    rowNode.className = `scene-table-editor-row is-${group.kind}`;
    rowNode.dataset.sourceRowIds = group.rows.map((row) => row.id).join(',');
    rowNode.classList.toggle('is-selected', group.rows.some((row) => row.id === editorState.selectedRowId));

    if (readable) {
      const position = positions[groupIndex];
      rowNode.dataset.column = String(position.column);
      rowNode.style.gridColumn = position.column === 'full' ? '1 / -1' : String(position.column + 1);
      rowNode.style.gridRow = String(position.row + 2);
    }

    const type = document.createElement('span');
    type.className = 'scene-table-editor-kind';
    type.textContent = tableEditorKindLabel(group.kind, group.rows.length);

    const control = document.createElement('div');
    control.className = 'scene-table-editor-control';
    control.append(tableEditorControl(editorState, group, options));

    rowNode.addEventListener('pointerdown', (event) => {
      if (event.target instanceof Element && event.target.closest('button,input,select,textarea')) return;
      activateRow(editorState, group.rows[0].id, options);
    });
    rowNode.append(type, control);
    if (readable) rowNode.append(rowColumnControl(editorState, group.rows[0], options));

    if (group.rows.length === 1) rowNode.append(mobileRowDrag(editorState, group.rows[0], rowNode, options));
    const actions = document.createElement('div');
    actions.className = 'scene-table-mobile-row-actions';
    group.rows.forEach((row, index) => {
      const settings = button(group.rows.length > 1 ? String(index + 1) : '⋯', 'Настройки строки ' + rowLabel(row, products, packaging), () => {
        openChoice?.close?.();
        activateRow(editorState, row.id, options);
        options.openMobileRow(row);
        back.focus({ preventScroll: true });
      });
      settings.dataset.mobileRowId = row.id;
      actions.append(settings);
    });
    rowNode.append(actions);
    scroll.append(rowNode);
  });

  if (groups.length) scroll.append(mobileEmpty);
  body.append(scroll, inspector);
  dialog.append(head, toolbar, mobileNav, body);
  target.append(dialog);
  renderInspector(editorState, options);
  updateMobileView();

  requestAnimationFrame(() => {
    const selected = dialog.querySelector('.scene-table-editor-row.is-selected');
    selected?.scrollIntoView?.({ block: 'nearest' });
    close.focus({ preventScroll: true });
  });
}

export function renderPreviewRows(editorState, {
  target,
  inspector,
  model,
  lines,
  layout,
  products = [],
  packaging = [],
  onBeforeMutate,
  onVisualChange,
  onStructureChange
}) {
  if (!(target instanceof HTMLElement) || !model || !layout || !Array.isArray(lines)) return;
  const options = { inspector, products, packaging, onBeforeMutate, onVisualChange, onStructureChange };
  target.replaceChildren();

  lines.forEach((line, index) => {
    const box = layout.vertical.boxes[index];
    if (!box) return;
    const sourceIds = line.kind === 'packaging'
      ? (Array.isArray(line.sourceRowIds) ? line.sourceRowIds.filter(Boolean) : [])
      : (line.sourceRowId ? [line.sourceRowId] : []);
    if (!sourceIds.length) return;

    const control = document.createElement('div');
    control.className = `editor-preview-row-control editor-preview-row-${line.kind}`;
    control.dataset.editorPreviewRowControl = line.kind;
    control.dataset.sourceRowIds = sourceIds.join(',');
    positionRowControl(control, box, model, layout, index);

    if (line.kind === 'section') {
      const row = editorState.rows.find((item) => item.id === line.sourceRowId);
      if (row) control.append(sectionInlineControl(editorState, row, options));
    } else if (line.kind === 'item') {
      const row = editorState.rows.find((item) => item.id === line.sourceRowId);
      if (row) control.append(itemInlineControl(editorState, row, options));
    } else {
      control.append(packagingInlineControls(editorState, sourceIds, options));
    }
    target.append(control);
  });

  renderInspector(editorState, options);
}

export function appendRow(editorState, kind, column = 'left') {
  addRow(editorState, { ...createEditorRow(kind), column });
}
