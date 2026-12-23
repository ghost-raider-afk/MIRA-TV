import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

test('Player preserves rare REST liveness checks even if a Chromium WebSocket stays OPEN', async () => {
  const sync = await read('src/web/admin-ui/public/js/player/player-state-sync.js');
  assert.match(sync, /const CONNECTED_HEALTH_POLL_MS = 10 \* 60_000;/);
  assert.match(sync, /websocketConnected\s*\? Math\.max\(CONNECTED_HEALTH_POLL_MS, runtime\.fallbackPollMs\)\s*:\s*runtime\.fallbackPollMs/s);
  assert.doesNotMatch(sync, /if \(!started \|\| websocketConnected \|\| fallbackTimer\) return;/);
  assert.match(sync, /onConnected\(\) \{[\s\S]*?scheduleFallbackPoll\(\);[\s\S]*?syncNow\('websocket-reconcile'\);/);
  assert.match(sync, /onDisconnected\(details = \{\}\) \{[\s\S]*?log\('websocket.disconnected', details, 'warn'\);[\s\S]*?if \(wasConnected\) clearFallbackTimer\(\);\s*scheduleFallbackPoll\(\);/);
  assert.match(sync, /onNetworkOnline\(\) \{\s*void syncNow\('network-online'\);/);
});

test('Player renews valid device sessions through regular delta traffic, without relying on metrics', async () => {
  const source = await read('src/server.js');
  assert.match(source, /app\.use\(\['\/api\/device\/session', '\/api\/device\/metrics', '\/api\/device\/player-delta'\], rotateDeviceSession\);/);
});

test('old Chromium reconnects after a stalled handshake without requiring browser restart', async () => {
  const [socket, player] = await Promise.all([
    read('src/web/admin-ui/public/js/player/player-realtime-client.js'),
    read('src/web/admin-ui/public/js/player/player.js')
  ]);
  assert.match(socket, /const CONNECT_TIMEOUT_MS = 15_000;/);
  assert.match(socket, /connectTimer = setTimeout\(\(\) => \{[\s\S]*?disconnect\(\);[\s\S]*?next\.close\(\);/);
  assert.match(socket, /if \(socket !== next\) return;\s*socket = null;\s*clearConnectTimer\(\);/);
  assert.match(socket, /function stop\(\) \{\s*stopped = true;\s*clearRetry\(\);\s*clearConnectTimer\(\);/);
  assert.match(player, /if \(playerStateSync\?\.hasContext\) void playerStateSync\.syncNow\('resume'\);/);
});
