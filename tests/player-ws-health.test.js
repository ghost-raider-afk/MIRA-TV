import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { createPlayerRealtime } from '../src/realtime/player-realtime.js';
import { DEVICE_SESSION_COOKIE, tokenHash } from '../src/services/device-session-service.js';

test('authenticated TV WebSocket negotiates application health check and acknowledges it', async () => {
  const token = 'player-app-health-token';
  const session = { device_id: 3, screen_id: 7 };
  const store = {
    async getActiveDeviceSessionByHash(value) { return value === tokenHash(token) ? session : null; },
    async insertPlayerLogBatch() { return 1; }
  };
  const realtime = createPlayerRealtime({ store });
  const server = createServer((_, response) => response.end('ok'));
  realtime.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws/device', {
    headers: { cookie: DEVICE_SESSION_COOKIE + '=' + token }
  });
  const messages = [];
  let resolveMessages;
  const done = new Promise((resolve, reject) => {
    resolveMessages = resolve;
    setTimeout(() => reject(new Error('WS transport health acknowledgement missing')), 3000).unref?.();
  });
  ws.on('message', (data) => {
    let msg; try { msg = JSON.parse(data.toString()); } catch{ return; }
    messages.push(msg);
    if (msg.type === 'ready') ws.send(JSON.stringify({ type: 'health.check', seq: 123 }));
    if (msg.type === 'health.ack') resolveMessages(msg);
  });
  try {
    const ack = await done;
    assert.equal(ack.seq, 123);
    assert.ok(messages.some((msg) => msg.type === 'ready' && msg.transport_health_protocol === 1));
    assert.deepEqual(realtime.presenceForScreen(7).online, true);
  } finally {
    ws.terminate();
    realtime.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('server attaches a WebSocket error listener and Player keeps the REST fallback independent', async () => {
  const [server, client, sync] = await Promise.all([
    readFile(new URL('../src/realtime/player-realtime.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/web/admin-ui/public/js/player/player-realtime-client.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/web/admin-ui/public/js/player/player-state-sync.js', import.meta.url), 'utf8')
  ]);
  assert.match(server, /ws\.on\('error', \(error\) =>/);
  assert.match(server, /transport_health_protocol:\s*1/);
  assert.match(client, /const HEALTH_CHECK_TIMEOUT_MS = 5_000/);
  assert.match(client, /message\?\.type === 'health\.ack'/);
  assert.match(sync, /reason === 'fallback' \|\| reason === 'network-online' \|\| reason === 'resume'/);
  assert.match(sync, /realtime\.verifyTransport\(\)/);
});
