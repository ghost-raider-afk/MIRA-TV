import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import express from 'express';
import { createDeviceAdminRouter } from '../src/api/device/admin-routes.js';

async function withRouter(store, action) {
  const app = express();
  app.use('/api/device-admin', createDeviceAdminRouter({
    store, config: { appVersion: '1.18.28' },
    realtime: { presenceForScreen: () => ({ online: false }) }
  }));
  // Express 5 default error response is sufficient to check invalid IDs.
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await action('http://127.0.0.1:' + server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function fakeStore() {
  const seen = [];
  return {
    seen,
    async listDeviceBindings() {
      return [
        { screen_id: 4, device_id: 12, location_id: 5, location_name: 'Торговая точка', screen_name: 'ТВ 1', location_number: 1 },
        { screen_id: 6, device_id: 13, location_id: 5, location_name: 'Торговая точка', screen_name: 'ТВ 2', location_number: 2 }
      ];
    },
    async getSiteSettings() { return { timezone: 'Asia/Vladivostok' }; },
    async getDeviceSelfTestEvents(deviceId, opts) {
      seen.push({ deviceId, opts });
      return { events: [], truncated: false };
    }
  };
}

test('self-test responds as one downloadable UTF-8 report for all TVs without active ping', async () => {
  const store = fakeStore();
  await withRouter(store, async (url) => {
    const response = await fetch(url + '/api/device-admin/self-test?hours=168');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/plain/i);
    assert.match(response.headers.get('content-disposition'), /attachment; filename="mira-tv-self-test-all-tv-/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const body = await response.text();
    assert.match(body, /MIRA-TV SELF-TEST — ОБЩИЙ ОТЧЁТ/);
    assert.match(body, /Asia\/Vladivostok/);
    assert.match(body, /ТВ 1/);
    assert.match(body, /ТВ 2/);
    assert.match(body, /10:00–22:00/);
    assert.deepEqual(store.seen.map(x => x.deviceId).sort((a, b) => a - b), [12, 13]);
    for (const entry of store.seen) {
      assert.equal(Date.parse(entry.opts.until) - Date.parse(entry.opts.since), 168 * 3600000);
      assert.equal(entry.opts.limit, 2000);
    }
  });
});

test('unsupported period is rejected before fleet SQL is queried', async () => {
  const store = fakeStore();
  await withRouter(store, async (url) => {
    const response = await fetch(url + '/api/device-admin/self-test?hours=1000000');
    assert.equal(response.status, 400);
    assert.equal(store.seen.length, 0);
  });
});

test('partial device log failure is disclosed instead of losing the entire report', async () => {
  const store = fakeStore();
  const original = store.getDeviceSelfTestEvents;
  store.getDeviceSelfTestEvents = async (id, params) => {
    if (id === 13) throw new Error('test DB failure');
    return original(id, params);
  };
  await withRouter(store, async (url) => {
    const response = await fetch(url + '/api/device-admin/self-test?hours=24');
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.match(body, /ТВ с неполным журналом\/ошибкой чтения: 1/);
    assert.match(body, /ТВ 2/);
    assert.match(body, /ОШИБКА ЧТЕНИЯ ЛОГОВ/);
  });
});
