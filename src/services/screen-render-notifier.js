// A screen's Player state includes the number of registered screens in its
// location (including retained trash records). Creation and relocation change
// that value for other screens even when their own drafts remain untouched.
// Call inside the same transaction as the screen mutation.
export async function markScreenAndLocationRenderChanged(store, previous, current, components, reason, actor) {
  const id = Number(current.id);
  const before = previous ? Number(previous.location_id) : null;
  const after = Number(current.location_id);
  if (before === after) {
    return components.length ? store.markScreenRenderChanged([id], components, reason, actor) : [];
  }

  const ids = new Set([id]);
  for (const locationId of new Set([before, after])) {
    if (!Number.isSafeInteger(locationId) || locationId < 1) continue;
    for (const screen of await store.listScreensByLocation(locationId)) {
      const peerId = Number(screen.id);
      if (Number.isSafeInteger(peerId) && peerId > 0) ids.add(peerId);
    }
  }
  const revisions = [];
  // Match the journal's lock order across overlapping batches. Each screen
  // receives one revision; peers only changed their screen component.
  for (const screenId of [...ids].sort((a, b) => a - b)) {
    const changed = screenId === id ? [...new Set(['screen', ...components])] : ['screen'];
    revisions.push(...await store.markScreenRenderChanged([screenId], changed, reason, actor));
  }
  return revisions;
}
