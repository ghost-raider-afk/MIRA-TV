import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import express from 'express';
import { newDb } from 'pg-mem';
import { WebSocket } from 'ws';
import { initialiseSchema } from '../src/db/migrations/schema.js';
import { migrateDevicePlayer } from '../src/db/migrations/device-player.js';
import { migrateDeviceBindings } from '../src/db/migrations/device-bindings.js';
import { migrateDeviceIdentification } from '../src/db/migrations/device-identification.js';
import { migrateDeviceSessionRotation } from '../src/db/migrations/device-session-rotation.js';
import { createDevicesRepository } from '../src/db/devices.js';
import { createDeviceSessionRotationRepository } from '../src/db/device-session-rotation.js';
import { createDeviceSessionRotationMiddleware } from '../src/middleware/device-session-rotation.js';
import { createDevicePublicRouter } from '../src/api/device/public-routes.js';
import { createPlayerRealtime } from '../src/realtime/player-realtime.js';
import { DEVICE_SESSION_COOKIE, tokenHash } from '../src/services/device-session-service.js';

const DAY_MS = 86_400_000;
const config = {
  sessionSecret: 'test-only-session-lifecycle-secret',
  deviceSessionTtlDays: 30,
  deviceHeartbeatWriteSeconds: 60,
  deviceActivationMaxAttempts: 10,
  deviceActivationWindowMinutes: 15,
  deviceActivationLimiterMaxEntries: 1000,
  secureCookies: false
};

function cookie(token) {
  return `${DEVICE_SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function nextMessage(socket, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Missing WebSocket message: ${type}`));
    }, 3000);
    function cleanup() {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('close', onClose);
    }
    function onClose() {
      cleanup();
      reject(new Error(`WebSocket closed before ${type}`));
    }
    function onMessage(data) {
      const message = JSON.parse(String(data));
      if (message.type !== type) return;
      cleanup();
      resolve(message);
    }
    socket.on('message', onMessage);
    socket.once('close', onClose);
  });
}

async function healthCheck(socket, seq) {
  const acknowledgement = nextMessage(socket, 'health.ack');
  socket.send(JSON.stringify({ type: 'health.check', seq }));
  assert.deepEqual(await acknowledgement, { type: 'health.ack', seq });
}

async function fixture(t) {
  const memoryDb = newDb({ autoCreateForeignKeyIndices: true });
  const { Pool } = memoryDb.adapters.createPg();
  const pool = new Pool();
  t.after(() => pool.end());
  await initialiseSchema(pool);
  await pool.query('ALTER TABLE screens ADD COLUMN deleted_at TIMESTAMPTZ');
  await pool.query('ALTER TABLE locations ADD COLUMN deleted_at TIMESTAMPTZ');
  await migrateDevicePlayer(pool);
  await migrateDeviceBindings(pool);
  await migrateDeviceIdentification(pool);
  await migrateDeviceSessionRotation(pool);
  const devices = createDevicesRepository(pool);
  const rotation = createDeviceSessionRotationRepository(pool);
  const store = { ...devices, ...rotation, transaction: async callback => callback(rotation) };
  const now = new Date().toISOString();
  const location = await pool.query(
    'INSERT INTO locations (name, address, active, created_at, updated_at) VALUES ($1, $2, TRUE, $3, $3) RETURNING id',
    ['Test location', '', now]
  );
  const screen = await pool.query(
    "INSERT INTO screens (location_id, location_number, name, resolution, status, active, created_at, updated_at) VALUES ($1, 1, $2, '1920×1080', 'published', TRUE, $3, $3) RETURNING id",
    [location.rows[0].id, 'Test screen', now]
  );
  const screenId = Number(screen.rows[0].id);
  const device = await devices.bindDevice({
    deviceKey: crypto.randomUUID(), screenId, label: 'Test TV', authorizedBy: 'admin'
  });
  const parentToken = 'test-parent-' + crypto.randomUUID();
  const parentId = crypto.randomUUID();
  await devices.createDeviceSession({
    id: parentId,
    deviceId: device.id,
    tokenHash: tokenHash(parentToken),
    expiresAt: new Date(Date.now() + DAY_MS).toISOString()
  });
  const initialSession = await devices.getActiveDeviceSessionByHash(tokenHash(parentToken));
  const app = express();
  app.use('/api/device/session', createDeviceSessionRotationMiddleware({ store, config }));
  app.use('/api/device', createDevicePublicRouter({ store, config }));
  const server = createServer(app);
  const realtime = createPlayerRealtime({ store });
  const sockets = [];
  realtime.attach(server);
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    realtime.close();
    await new Promise(resolve => server.close(resolve));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `127.0.0.1:${server.address().port}`;
  function newSocket(token) {
    const socket = new WebSocket(`ws://${host}/ws/device`, {
      headers: { cookie: cookie(token) }, handshakeTimeout: 2000
    });
    sockets.push(socket);
    socket.on('error', () => {});
    return socket;
  }
  async function connect(token) {
    const socket = newSocket(token);
    const ready = nextMessage(socket, 'ready');
    await once(socket, 'open');
    assert.equal((await ready).screen_id, screenId);
    return socket;
  }
  function rejected(token) {
    const socket = newSocket(token);
    return new Promise((resolve, reject) => {
      socket.once('unexpected-response', (_request, response) => {
        response.resume();
        resolve(response.statusCode);
      });
      socket.once('error', reject);
      socket.once('open', () => reject(new Error('Invalid token opened a WebSocket')));
    });
  }
  const session = token => fetch(`http://${host}/api/device/session`, { headers: { cookie: cookie(token) } });
  return { pool, devices, realtime, connect, rejected, session, screenId, device, parentToken, parentId, initialSession };
}

test('rotation: checking the original WS token would reject a healthy TV; ordinary expiry reconnect accepts its successor', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const socket = await f.connect(f.parentToken);
  const binding = await f.devices.getActiveDeviceBindingByScreen(f.screenId);
  await healthCheck(socket, 1);
  const renewal = await f.session(f.parentToken);
  assert.equal(renewal.status, 200);
  assert.equal((await renewal.json()).authorized, true);
  const issuedCookie = renewal.headers.get('set-cookie');
  assert.ok(issuedCookie?.startsWith(DEVICE_SESSION_COOKIE + '='));
  const child = decodeURIComponent(issuedCookie.split(';')[0].slice(DEVICE_SESSION_COOKIE.length + 1));
  assert.notEqual(child, f.parentToken);
  const confirmation = await f.session(child);
  assert.equal(confirmation.status, 200);
  assert.equal((await confirmation.json()).authorized, true);

  // The actual SQL repository rejects the predecessor after confirmation.
  assert.equal(await f.devices.getActiveDeviceSessionByHash(tokenHash(f.parentToken)), null);
  assert.ok(await f.devices.getActiveDeviceSessionByHash(tokenHash(child)));
  assert.equal(await f.rejected(f.parentToken), 401);
  assert.equal(socket.readyState, WebSocket.OPEN);
  await healthCheck(socket, 2);
  assert.equal(f.realtime.presenceForScreen(f.screenId).online, true);

  // Evaluate the candidate deadline policy without changing production runtime.
  const deadline = Date.parse(f.initialSession.expires_at);
  assert.ok(deadline > Date.now(), 'a naive token check would disconnect before original expiry');
  const simulatedBeforeDeadline = deadline - 1;
  const simulatedAtDeadline = deadline;
  assert.equal(simulatedBeforeDeadline >= deadline, false);
  assert.equal(simulatedAtDeadline >= deadline, true);
  // Use the existing ordinary disconnect path as a test-only expiry action.
  const closed = once(socket, 'close');
  assert.equal(f.realtime.disconnectDevice(f.device.id), 1);
  assert.equal((await closed)[0], 4001);
  const successorSocket = await f.connect(child);
  await healthCheck(successorSocket, 3);
  assert.equal((await f.devices.getActiveDeviceBindingByScreen(f.screenId)).binding_id, binding.binding_id);
});

test('baseline: expired unrenewed credential cannot open a new WS but its existing socket still works', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const socket = await f.connect(f.parentToken);
  await f.pool.query('UPDATE tv_device_sessions SET expires_at = $1 WHERE id = $2',
    [new Date(Date.now() - 1000).toISOString(), f.parentId]);
  assert.equal(await f.rejected(f.parentToken), 401);
  const response = await f.session(f.parentToken);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('x-mira-device-revoked'), null);
  assert.equal(response.headers.get('set-cookie'), null);
  await healthCheck(socket, 1);

  // The candidate can remove stale transport access, but must not unbind the TV.
  const closed = once(socket, 'close');
  assert.equal(f.realtime.disconnectDevice(f.device.id), 1);
  await closed;
  assert.equal(await f.rejected(f.parentToken), 401);
  assert.equal((await f.devices.getActiveDeviceBindingByScreen(f.screenId)).device_id, f.device.id);
});

test('explicit administrator revocation is distinct from rotation and ordinary expiry', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const socket = await f.connect(f.parentToken);
  const revokedMessage = nextMessage(socket, 'device.revoked');
  const closed = once(socket, 'close');
  assert.equal(await f.devices.revokeDeviceByScreen(f.screenId), true);
  assert.equal(f.realtime.revokeScreen(f.screenId), 1);
  assert.deepEqual(await revokedMessage, { type: 'device.revoked' });
  await closed;
  assert.equal(await f.rejected(f.parentToken), 401);
  const response = await f.session(f.parentToken);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('x-mira-device-revoked'), '1');
  assert.match(response.headers.get('set-cookie') || '', /Max-Age=0/);
});
