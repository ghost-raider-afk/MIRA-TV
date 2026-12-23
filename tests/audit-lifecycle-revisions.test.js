import assert from 'node:assert/strict';
import test from 'node:test';
import { createScreenRenderJournalRepository } from '../src/db/screen-render-journal.js';
import { createDeviceSessionRotationRepository } from '../src/db/device-session-rotation.js';
import { createTrashRouter } from '../src/api/trash/routes.js';

function journalFixture() {
  const writes = [];
  const pool = {
    async query(sql, params) {
      writes.push({ sql, params });
      if (sql.includes('RETURNING revision')) return { rows: [{ revision: '2' }] };
      if (sql.includes('ORDER BY revision DESC')) return { rows: [{
        id: '1', screen_id: '1', revision: '2', components_json: '["animation","scene_playlist"]'
      }] };
      return { rows: [] };
    }
  };
  return { writes, journal: createScreenRenderJournalRepository(pool) };
}

test('all render journal batches acquire revision locks in ascending screen ID order', async () => {
  const { journal, writes } = journalFixture();
  const result = await journal.markScreenRenderChanged([9, '2', 4, 9, 0, -1, NaN], ['menu']);
  assert.deepEqual(result.map(item => item.screen_id), [2, 4, 9]);
  assert.deepEqual(writes.filter(item => item.sql.includes('RETURNING revision')).map(item => item.params[0]), [2, 4, 9]);
});

test('content manifest changes remain identified in the render journal', async () => {
  const { journal, writes } = journalFixture();
  const result = await journal.markScreenRenderChanged(1, ['content_manifest']);
  assert.deepEqual(result[0].components, ['content_manifest']);
  assert.equal(writes[1].params[2], '["content_manifest"]');
});

test('historical animation and scene playlist journal entries remain readable', async () => {
  const { journal } = journalFixture();
  const result = await journal.listScreenRenderEvents(1);
  assert.deepEqual(result[0].components, ['animation', 'scene_playlist']);
});

function restoreFixture({ missing = false, failRevision = false, screens = [{ id: 9 }, { id: 2 }] } = {}) {
  const calls = [];
  let committed = false;
  let restored = false;
  const tx = {
    async restoreTrash(type, id) {
      calls.push(['restore', type, id]);
      restored = !missing;
      return missing ? null : { id, name: 'Original' };
    },
    async listScreensByLocation(id) {
      assert.equal(restored, true);
      calls.push(['screens', id]);
      return screens;
    },
    async setProductHistoryActor(actor) { calls.push(['actor', actor]); },
    async screensUsingCatalog() { return [{ screen_id: 12 }]; },
    async markScreenRenderChanged(ids, components, reason, actor) {
      assert.equal(committed, false);
      calls.push(['revision', ids, components, reason, actor]);
      if (failRevision) throw new Error('revision write failed');
      return ids.map(screen_id => ({ screen_id, revision: 8 }));
    }
  };
  const store = {
    async transaction(run) {
      calls.push(['begin']);
      try {
        const result = await run(tx);
        committed = true;
        calls.push(['commit']);
        return result;
      }
      catch (error) {
        restored = false;
        calls.push(['rollback']);
        throw error;
      }
    },
    async recordActivity() {
      assert.equal(committed, true);
      calls.push(['audit']);
    }
  };
  const realtime = { notifyScreen(id, revision) {
    assert.equal(committed, true);
    calls.push(['notify', id, revision]);
  } };
  const router = createTrashRouter({ store, realtime });
  const handler = router.stack.find(layer => layer.route?.path === '/:type/:id/restore').route.stack[0].handle;
  return {
    calls, isRestored: () => restored,
    async restore(type, id) {
      let output;
      await handler({ params: { type, id }, session: { sub: 'admin' } }, { json(value) { output = value; } });
      return output;
    }
  };
}
const ALL_RENDER_DATA = ['screen', 'menu', 'scene', 'content_manifest'];

test('TV restore increments its render revision before committing and notifies afterwards', async () => {
  const fixture = restoreFixture();
  assert.deepEqual(await fixture.restore('screen', 7), { type: 'screen', id: 7, name: 'Original' });
  assert.deepEqual(fixture.calls, [['begin'], ['restore', 'screen', 7], ['revision', [7], ALL_RENDER_DATA, 'trash.screen.restored', 'admin'], ['commit'], ['notify', 7, 8], ['audit']]);
});

test('location restore invalidates retained TVs without replacing their identity', async () => {
  const fixture = restoreFixture();
  assert.deepEqual(await fixture.restore('location', 3), { type: 'location', id: 3, name: 'Original' });
  assert.deepEqual(fixture.calls, [['begin'], ['restore', 'location', 3], ['screens', 3], ['revision', [9, 2], ALL_RENDER_DATA, 'trash.location.restored', 'admin'], ['commit'], ['notify', 9, 8], ['notify', 2, 8], ['audit']]);
});

test('revision failure rolls back restoration and emits no WebSocket notification', async () => {
  for (const type of ['screen', 'location']) {
    const fixture = restoreFixture({ failRevision: true });
    await assert.rejects(fixture.restore(type, 7), /revision write failed/);
    assert.equal(fixture.isRestored(), false);
    assert.ok(fixture.calls.some(call => call[0] === 'rollback'));
    assert.ok(!fixture.calls.some(call => ['notify', 'audit', 'commit'].includes(call[0])));
  }
});

test('an empty restored location does not write revision events', async () => {
  const fixture = restoreFixture({ screens: [] });
  await fixture.restore('location', 3);
  assert.ok(fixture.calls.some(call => call[0] === 'screens'));
  assert.ok(!fixture.calls.some(call => ['revision', 'notify'].includes(call[0])));
});

test('missing TV remains a conflict without notification', async () => {
  const fixture = restoreFixture({ missing: true });
  await assert.rejects(fixture.restore('screen', 7), { status: 409 });
  assert.ok(!fixture.calls.some(call => ['revision', 'notify', 'audit'].includes(call[0])));
});

test('product restore keeps catalog-specific revision handling', async () => {
  const fixture = restoreFixture();
  await fixture.restore('product', 5);
  assert.ok(fixture.calls.some(call => call[0] === 'actor'));
  assert.deepEqual(fixture.calls.find(call => call[0] === 'revision'), ['revision', [12], ['menu'], 'trash.product.restored', 'admin']);
  assert.ok(fixture.calls.some(call => call[0] === 'notify' && call[1] === 12));
});

test('session rotation excludes recycled TVs and locations using the active-session eligibility contract', async () => {
  let query;
  const repo = createDeviceSessionRotationRepository({ async query(sql, params) {
    query = { sql, params };
    return { rows: [] };
  } });
  assert.equal(await repo.getRotatableDeviceSessionByHash('synthetic-hash'), null);
  assert.match(query.sql, /JOIN locations l ON l\.id = s\.location_id/);
  assert.match(query.sql, /s\.deleted_at IS NULL/);
  assert.match(query.sql, /l\.deleted_at IS NULL/);
  assert.match(query.sql, /ds\.revoked_at IS NULL/);
  assert.deepEqual(query.params, ['synthetic-hash']);
});
