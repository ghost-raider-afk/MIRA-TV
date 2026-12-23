import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayerRealtimeClient } from '../src/web/admin-ui/public/js/player/player-realtime-client.js';

function replace(name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => original
    ? Object.defineProperty(globalThis, name, original)
    : delete globalThis[name];
}

function harness({ online = true } = {}) {
  const sockets = [];
  const timers = new Map();
  let timerId = 0;
  let failConstructor = 0;
  class FakeSocket extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      if (failConstructor-- > 0) throw new Error('Handshake failed');
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    }
    close(code, reason) {
      this.closeDetails = { code, reason };
      this.closed = true;
      this.readyState = 3;
    }
    end() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
    send() {}
    receive(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
  }
  const fakeWindow = new EventTarget();
  const restores = [
    replace('window', fakeWindow),
    replace('navigator', { onLine: online }),
    replace('location', { protocol: 'https:', host: 'mira.example', origin: 'https://mira.example', href: 'https://mira.example/player' }),
    replace('WebSocket', FakeSocket),
    replace('CustomEvent', globalThis.CustomEvent || class CustomEvent extends Event {
      constructor(type, opts = {}) {
        super(type);
        this.detail = opts.detail;
      }
    }),
    replace('setTimeout', (callback, ms) => {
      const id = ++timerId;
      timers.set(id, { callback, ms });
      return id;
    }),
    replace('clearTimeout', (id) => timers.delete(id))
  ];
  const run = (ms) => {
    const found = [...timers.entries()].find(([, value]) => value.ms === ms);
    assert.ok(found, `Expected pending timeout ${ms}, got ${[...timers.values()].map(x => x.ms)}`);
    timers.delete(found[0]);
    found[1].callback();
  };
  return {
    sockets, timers, run, fakeWindow,
    throwNext(count) { failConstructor = count; },
    cleanup() { for (const fn of restores.reverse()) fn(); }
  };
}

test('pass 1: failed WebSocket constructor still backs off and reconnects', () => {
  const h = harness();
  h.throwNext(1);
  const client = createPlayerRealtimeClient();
  try {
    client.start();
    assert.equal(h.sockets.length, 0);
    const retryMs = [...h.timers.values()][0]?.ms;
    assert.ok(retryMs >= 1000 && retryMs < 1300);
    h.run(retryMs);
    assert.equal(h.sockets.length, 1);
    h.sockets[0].open();
    assert.equal(client.connected, true);
    assert.equal(h.timers.size, 0, 'handshake watchdog cleared on open');
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('pass 1: CONNECTING timeout starts reconnect even if old browser emits no close', () => {
  const h = harness();
  let disconnected = 0;
  const client = createPlayerRealtimeClient({ onDisconnected: () => { disconnected++; } });
  try {
    client.start();
    assert.equal(h.sockets.length, 1);
    h.run(15_000);
    assert.equal(h.sockets[0].closed, true);
    assert.equal(disconnected, 1);
    h.sockets[0].end();
    assert.equal(disconnected, 1, 'late close must be ignored');
    const retry = [...h.timers.values()][0]?.ms;
    assert.ok(retry >= 1000 && retry < 1300);
    h.run(retry);
    assert.equal(h.sockets.length, 2);
    h.sockets[1].open();
    assert.equal(client.connected, true);
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('WebSocket ignores false offline hints, retries closes and stale events', () => {
  const h = harness({ online: false });
  let connected = 0, disconnected = 0, rechecks = 0;
  const client = createPlayerRealtimeClient({
    onConnected: () => { connected++; },
    onDisconnected: () => { disconnected++; },
    onNetworkOnline: () => { rechecks++; }
  });
  try {
    client.start();
    assert.equal(h.sockets.length, 1, 'offline hint must not block connection');
    assert.equal(h.sockets[0].url, 'wss://mira.example/ws/device');
    h.sockets[0].open();
    assert.equal(connected, 1);
    h.fakeWindow.dispatchEvent(new Event('offline'));
    assert.equal(client.connected, true);
    assert.equal(h.sockets[0].closed, false);
    h.fakeWindow.dispatchEvent(new Event('online'));
    assert.equal(rechecks, 1, 'online must force delta while socket looks healthy');
    assert.equal(h.sockets.length, 1);
    assert.equal(disconnected, 0);
    h.sockets[0].end();
    assert.equal(disconnected, 1);
    const retry = [...h.timers.values()][0]?.ms;
    h.run(retry);
    h.sockets[1].open();
    assert.equal(connected, 2);
    h.sockets[0].end();
    assert.equal(disconnected, 1, 'old socket event ignored after reconnect');
    assert.equal(client.connected, true);
    assert.equal(h.timers.size, 0);
    client.stop();
    assert.deepEqual(h.sockets[1].closeDetails, { code: 1000, reason: 'player stopped' });
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('pass 2: revocation stops websocket reconnection and clears handshake timers', () => {
  const h = harness();
  let revoked = 0;
  const client = createPlayerRealtimeClient({ onRevoked: () => { revoked++; } });
  try {
    client.start();
    assert.equal(h.timers.size, 1);
    h.sockets[0].open();
    h.sockets[0].receive({ type: 'device.revoked' });
    assert.equal(revoked, 1);
    assert.equal(client.connected, false);
    assert.equal(h.timers.size, 0);
    h.sockets[0].end();
    assert.equal(h.timers.size, 0, 'revoked device must not reconnect');
    h.fakeWindow.dispatchEvent(new Event('online'));
    assert.equal(h.sockets.length, 1);
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('pass 2: invalid socket data is ignored, changes reconcile once, stop prevents late callbacks', () => {
  const h = harness();
  let changes = 0, disconnected = 0;
  const client = createPlayerRealtimeClient({
    onChanged: () => { changes++; },
    onDisconnected: () => { disconnected++; }
  });
  try {
    client.start();
    h.sockets[0].open();
    h.sockets[0].receive({ type: 'unexpected' });
    h.sockets[0].receive({ type: 'context.changed', revision: 'new' });
    assert.equal(changes, 1);
    client.stop();
    h.sockets[0].end();
    assert.equal(disconnected, 0);
    assert.equal(h.timers.size, 0);
  } finally {
    client.stop();
    h.cleanup();
  }
});


test('health challenge succeeds without disturbing healthy WebSocket or retry timers', () => {
  const h = harness();
  let disconnected = 0;
  const client = createPlayerRealtimeClient({ onDisconnected: () => { disconnected++; } });
  try {
    client.start();
    const ws = h.sockets[0];
    const sent = [];
    ws.send = (text) => sent.push(JSON.parse(text));
    ws.open();
    ws.receive({ type: 'ready', transport_health_protocol: 1 });
    assert.equal(client.verifyTransport(), true);
    assert.equal(client.verifyTransport(), false, 'do not issue overlapping probes');
    assert.deepEqual(sent.map((message) => message.type), ['health.check']);
    assert.equal([...h.timers.values()].filter((item) => item.ms === 5_000).length, 1);
    ws.receive({ type: 'health.ack', seq: sent[0].seq });
    assert.equal(h.timers.size, 0, 'successful acknowledgement clears timeout');
    assert.equal(disconnected, 0);
    assert.equal(client.connected, true);
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('half-open Chromium WebSocket is replaced when HTTP-triggered health acknowledgement never arrives', () => {
  const h = harness();
  const reasons = [];
  const client = createPlayerRealtimeClient({ onDisconnected: (details) => reasons.push(details.reason) });
  try {
    client.start();
    const stale = h.sockets[0];
    stale.send = () => undefined; // OPEN but blackholed, no close/error event
    stale.open();
    stale.receive({ type: 'ready', transport_health_protocol: 1 });
    assert.equal(client.connected, true);
    assert.equal(client.verifyTransport(), true);
    h.run(5_000);
    assert.equal(client.connected, false);
    assert.deepEqual(reasons, ['health_check_timeout']);
    assert.equal(stale.closed, true);
    stale.end();
    assert.deepEqual(reasons, ['health_check_timeout'], 'late close of stale socket must be ignored');
    const retry = [...h.timers.values()][0]?.ms;
    assert.ok(retry >= 1000 && retry < 1300);
    h.run(retry);
    h.sockets[1].open();
    assert.equal(client.connected, true);
    assert.equal(reasons.length, 1);
  } finally {
    client.stop();
    h.cleanup();
  }
});

test('WebSocket error without close event recovers and stops cleanly', () => {
  const h = harness();
  let disconnected = 0;
  const client = createPlayerRealtimeClient({ onDisconnected: () => { disconnected++; } });
  try {
    client.start();
    h.sockets[0].open();
    h.sockets[0].dispatchEvent(new Event('error')); // old Chromium may never emit close
    assert.equal(disconnected, 1);
    assert.equal(client.connected, false);
    const retry = [...h.timers.values()][0]?.ms;
    assert.ok(retry >= 1000 && retry < 1300);
    h.run(retry);
    h.sockets[1].open();
    assert.equal(client.connected, true);
    client.stop();
    assert.equal(h.timers.size, 0);
  } finally {
    client.stop();
    h.cleanup();
  }
});
