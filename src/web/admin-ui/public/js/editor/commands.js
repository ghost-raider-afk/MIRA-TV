import { markEditorChanged } from './state.js';
import { menuSectionBounds, sortMenuSectionItems } from './menu-sections.js';

function rowIndex(state, rowId) {
  return state.rows.findIndex((row) => row.id === rowId);
}

function hasPinnedFirstSection(state) {
  return state.rows[0]?.kind === 'section';
}

export function addRow(state, row, { index = state.rows.length } = {}) {
  if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) throw new TypeError('Строка редактора должна иметь непустой id.');
  if (state.rows.some((item) => item.id === row.id)) throw new Error(`Строка с id ${row.id} уже существует.`);
  const minimum = hasPinnedFirstSection(state) ? 1 : 0;
  const target = Math.max(minimum, Math.min(Number.isInteger(index) ? index : state.rows.length, state.rows.length));
  state.rows.splice(target, 0, structuredClone(row));
  state.selectedRowId = row.id;
  return markEditorChanged(state);
}

export function removeRow(state, rowId) {
  const index = rowIndex(state, rowId);
  if (index === -1) return false;
  if (index === 0 && hasPinnedFirstSection(state)) return false;
  state.rows.splice(index, 1);
  if (state.selectedRowId === rowId) state.selectedRowId = null;
  markEditorChanged(state);
  return true;
}

export function moveRow(state, rowId, toIndex) {
  const fromIndex = rowIndex(state, rowId);
  if (fromIndex === -1) return false;
  const pinned = hasPinnedFirstSection(state);
  if (pinned && fromIndex === 0) return false;
  const minimum = pinned ? 1 : 0;
  const target = Math.max(minimum, Math.min(Number.isInteger(toIndex) ? toIndex : fromIndex, state.rows.length - 1));
  if (fromIndex === target) return true;
  const [row] = state.rows.splice(fromIndex, 1);
  state.rows.splice(target, 0, row);
  markEditorChanged(state);
  return true;
}

// A product in the readable layout moves by one visible position in its
// own column, not by one entry in the interleaved storage array.
export function rowStepIndex(state, rowId, direction) {
  const index = rowIndex(state, rowId);
  if (index < 0 || ![-1, 1].includes(direction)) return -1;
  const minimum = hasPinnedFirstSection(state) ? 1 : 0;
  if (index < minimum) return -1;
  const row = state.rows[index];
  const within = (position) => position >= minimum && position < state.rows.length;
  if (state.settings?.table_style !== 'readable' || row.kind === 'section' || row.enabled === false) {
    return within(index + direction) ? index + direction : -1;
  }
  const column = row.column === 'right' ? 'right' : 'left';
  const visibleInColumn = (entry) => entry.enabled !== false &&
    (entry.kind === 'section' && entry.column === 'full' ||
      (entry.column === 'right' ? 'right' : 'left') === column);
  function visibleIndex(from, step) {
    for (let position = from + step; position >= 0 && position < state.rows.length; position += step) {
      if (visibleInColumn(state.rows[position])) return position;
    }
    return -1;
  }
  const target = visibleIndex(index, direction);
  if (!within(target)) return -1;
  if (direction === -1 && state.rows[target].kind === 'section') {
    // When crossing a header upwards, go to the last position in the
    // preceding visible section, not into a hidden opposite-column section.
    const previous = visibleIndex(target, -1);
    if (previous < 0) return -1;
    let sectionIndex = previous;
    while (sectionIndex >= 0 && state.rows[sectionIndex].kind !== 'section') sectionIndex -= 1;
    if (sectionIndex >= 0) {
      const { end } = menuSectionBounds(state.rows, state.rows[sectionIndex].id);
      return within(end) ? end : -1;
    }
  }
  return target;
}

export function moveRowByStep(state, rowId, direction) {
  const target = rowStepIndex(state, rowId, direction);
  return target < 0 ? false : moveRow(state, rowId, target);
}

export function changeRowColumn(state, rowId, column) {
  const index = rowIndex(state, rowId);
  if (index === -1 || !['left', 'right', 'full'].includes(column)) return false;
  const row = state.rows[index];
  if (row.kind !== 'section' && column === 'full') return false;
  const current = row.column === 'full' && row.kind === 'section' ? 'full'
    : row.column === 'right' ? 'right' : 'left';
  if (current === column) return true;
  // Column is a presentation property: changing it never reparents the row.
  return updateRow(state, rowId, { column });
}

export function sortSectionItems(state, sectionId, productNameById) {
  const changed = sortMenuSectionItems(state.rows, sectionId, productNameById, {
    readable: state.settings?.table_style === 'readable'
  });
  if (changed === null) return false;
  if (changed) markEditorChanged(state);
  return true;
}

export function updateRow(state, rowId, patch) {
  const index = rowIndex(state, rowId);
  if (index === -1) return false;
  const pinned = index === 0 && hasPinnedFirstSection(state);
  state.rows[index] = {
    ...state.rows[index],
    ...structuredClone(patch),
    id: state.rows[index].id,
    ...(pinned ? { kind: 'section', enabled: true } : {})
  };
  markEditorChanged(state);
  return true;
}

export function selectRow(state, rowId) {
  state.selectedRowId = rowId === null || state.rows.some((row) => row.id === rowId) ? rowId : null;
  return state;
}

export function updateSettings(state, patch) {
  state.settings = { ...state.settings, ...structuredClone(patch || {}) };
  return markEditorChanged(state);
}

export function updateScreen(state, patch) {
  state.screen = { ...(state.screen || {}), ...structuredClone(patch || {}) };
  return markEditorChanged(state);
}


function sceneElementIndex(state, elementId) {
  return Array.isArray(state.scene?.elements) ? state.scene.elements.findIndex((element) => element.id === elementId) : -1;
}

export function addSceneElement(state, element) {
  if (!element || typeof element !== 'object' || typeof element.id !== 'string' || !element.id) throw new TypeError('Элемент сцены должен иметь непустой id.');
  if (!state.scene || typeof state.scene !== 'object') state.scene = { version: 1, elements: [] };
  if (!Array.isArray(state.scene.elements)) state.scene.elements = [];
  if (state.scene.elements.some((item) => item.id === element.id)) throw new Error(`Элемент с id ${element.id} уже существует.`);
  state.scene.elements.push(structuredClone(element));
  state.selectedElementId = element.id;
  return markEditorChanged(state);
}

export function updateSceneElement(state, elementId, patch) {
  const index = sceneElementIndex(state, elementId);
  if (index === -1) return false;
  state.scene.elements[index] = { ...state.scene.elements[index], ...structuredClone(patch || {}), id: state.scene.elements[index].id };
  markEditorChanged(state);
  return true;
}

export function replaceSceneElement(state, elementId, nextElement) {
  const index = sceneElementIndex(state, elementId);
  if (index === -1) return false;
  state.scene.elements[index] = { ...structuredClone(nextElement), id: state.scene.elements[index].id };
  markEditorChanged(state);
  return true;
}

export function removeSceneElement(state, elementId) {
  const index = sceneElementIndex(state, elementId);
  if (index === -1) return false;
  state.scene.elements.splice(index, 1);
  if (state.selectedElementId === elementId) state.selectedElementId = state.scene.elements[index]?.id || state.scene.elements[index - 1]?.id || null;
  markEditorChanged(state);
  return true;
}

export function selectSceneElement(state, elementId) {
  state.selectedElementId = elementId === null || sceneElementIndex(state, elementId) !== -1 ? elementId : null;
  return state;
}
