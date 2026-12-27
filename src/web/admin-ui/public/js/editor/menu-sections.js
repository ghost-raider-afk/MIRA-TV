// Logical menu sections are contiguous in storage, regardless of visual column.
export function menuSectionBounds(rows, sectionId) {
  const index = rows.findIndex((row) => row.id === sectionId && row.kind === 'section');
  if (index === -1) return null;
  let end = index + 1;
  while (end < rows.length && rows[end]?.kind !== 'section') end += 1;
  return { section: rows[index], index, end };
}

export function isSelectableProductSection(row) {
  return row?.kind === 'section' && row.enabled !== false &&
    (row.section_type ?? row.sectionType ?? 'products') === 'products';
}

// null = invalid section, false = unchanged, true = sorted in place.
export function sortMenuSectionItems(rows, sectionId, productNameById, { readable = false } = {}) {
  const bounds = menuSectionBounds(rows, sectionId);
  if (!bounds) return null;
  const { index: sectionIndex, end } = bounds;
  if (typeof productNameById !== 'function') throw new TypeError('Для сортировки раздела требуется функция получения названия продукции.');

  const items = [];
  for (let index = sectionIndex + 1; index < end; index += 1) {
    const row = rows[index];
    if (row?.kind !== 'item') continue;
    items.push({ index, row, name: String(productNameById(row.product_id) || '') });
  }
  if (items.length < 2) return false;

  // In two-column display the reading order is left top-to-bottom, then right.
  // Keep the number of positions in each column while also sorting the linear
  // stored list. Products may change columns within the same logical section.
  const slots = readable
    ? [...items].sort((a, b) => Number(a.row.column === 'right') - Number(b.row.column === 'right') || a.index - b.index)
    : items;
  const collator = new Intl.Collator('ru', { usage: 'sort', sensitivity: 'base' });
  const sorted = slots.map((entry, order) => ({ ...entry, order }))
    .sort((a, b) => collator.compare(a.name, b.name) || a.order - b.order);
  const leftCount = readable ? items.filter((entry) => entry.row.column !== 'right').length : items.length;
  // The stored order must also be alphabetical: switching to the classic layout
  // cannot reveal an unsorted logical list hidden by the two-column projection.
  const nextItems = sorted.map(({ row }, index) => readable
    ? { ...row, column: index < leftCount ? 'left' : 'right' }
    : row);
  const changed = items.some(({ row }, index) =>
    row.id !== nextItems[index].id ||
    (readable && (row.column === 'right' ? 'right' : 'left') !== nextItems[index].column));
  if (!changed) return false;

  items.forEach(({ index }, position) => {
    rows[index] = nextItems[position];
  });
  return true;
}
