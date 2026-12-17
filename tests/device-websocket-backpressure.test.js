import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createPlayerRealtime } from '../src/realtime/player-realtime.js';
import { DEVICE_SESSION_COOKIE, tokenHash } from '../src/services/device-session-service.js';

test('a stalled TV transport reconnects without revocation and preserves a forced update', { timeout: 10000 }, async (t) => {
  const token = 'dvs_backpressure-test-token';
  const screenId = 17;
  const deviceId = 23;
  const store = {
    async getActiveDeviceSessionByHash(hash) {
      return hash === tokenHash(token) ? { device_id: deviceId, screen_id: screenId } : null;
    }
  };
  const realtime = createPlayerRealtime({ store });
  const server = createServer((_request, response) => response.end('ok'));
  const serverSockets = [];
  const originalSend = WebSocket.prototype.send;
  t.mock.method(WebSocket.prototype, 'send', function (data, ...args) {
    if (typeof data === 'string' && JSON.parse(data).type === 'ready') serverSockets.push(this);
    return originalSend.call(this, data, ...args);
  });
  realtime.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}/ws/device`;
  const clients = [];
  async function connect() {
    const socket = new WebSocket(url, { headers: { cookie: `${DEVICE_SESSION_COOKIE}=${token}` } });
    clients.push(socket);
    const messages = [];
    socket.on('message', data => messages.push(JSON.parse(String(data))));
    const ready = once(socket, 'message');
    await once(socket, 'open');
    await ready;
    return { socket, messages };
  }
  try {
    const first = await connect();
    assert.equal(serverSockets.length, 1);
    const normal = once(first.socket, 'message');
    assert.equal(realtime.notifyScreen(screenId, 'normal'), 1);
    // Initial preview.request can already be in flight, so inspect the collected messages.
    await normal;
    if (!first.messages.some(message => message.revision === 'normal')) await once(first.socket, 'message');
    assert.ok(first.messages.some(message => message.revision === 'normal'));
    Object.defineProperty(serverSockets[0], 'bufferedAmount', { value: 256 * 1024, configurable: true });
    const closed = once(first.socket, 'close');
    assert.equal(realtime.notifyScreen(screenId, 'forced', { forceRender: true }), 0);
    await closed;
    assert.equal(first.messages.some(message => message.type === 'device.revoked'), false);

    const next = await connect();
    if (!next.messages.some(message => message.revision === 'forced')) await once(next.socket, 'message');
    assert.ok(next.messages.some(message => message.revision === 'forced' && message.force_render === true));
    assert.equal(next.messages.some(message => message.type === 'device.revoked'), false);
  } finally {
    for (const socket of clients) socket.terminate();
    realtime.close();
    await new Promise(resolve => server.close(resolve));
  }
});
