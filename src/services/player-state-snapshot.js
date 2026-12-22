import { AppError } from '../shared/errors.js';

const MAX_SNAPSHOT_ATTEMPTS = 3;

function positiveRevision(value) {
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision > 0 ? revision : null;
}

// Render-affecting database writes publish their revisions in the same commit.
// A revision fence rejects mixed reads without holding a connection or blocking
// writers while building the manifest. The unchanged fast path never calls it.
export async function readStablePlayerSnapshot(store, screenId, readState, revisionHint = null) {
  const readRevision = async () => positiveRevision(await store.getScreenRenderRevision(screenId));
  let revision = positiveRevision(revisionHint) ?? await readRevision();
  for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt++) {
    if (revision === null) return null;
    const state = await readState(revision);
    if (!state) return null;
    const confirmed = await readRevision();
    if (confirmed === revision) return state;
    if (confirmed === null) return null;
    revision = confirmed;
  }
  throw new AppError('Состояние монитора изменяется. Повторите синхронизацию.', {
    status: 503, code: 'player_state_busy'
  });
}
