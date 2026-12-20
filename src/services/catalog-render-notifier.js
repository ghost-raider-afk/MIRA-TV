function screenIds(rows) {
  return [...new Set((rows || []).map((row) => Number(row.screen_id)).filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
}

// Persist revisions with the catalog mutation in the same transaction.
export async function markCatalogScreensChanged(store, affected, reason, actor) {
  const ids = screenIds(affected);
  if (!ids.length) return [];
  return store.markScreenRenderChanged(ids, ['menu'], reason, actor);
}

export async function markCatalogEntityChanged(store, entityType, entityId, reason, actor) {
  const affected = await store.screensUsingCatalog(entityType, entityId);
  return markCatalogScreensChanged(store, affected, reason, actor);
}

// Call only after the transaction commits.
export function notifyCatalogRevisions(realtime, revisions) {
  for (const item of revisions || []) realtime?.notifyScreen(item.screen_id, item.revision);
}
