import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerMetricsCollector } from '../src/web/admin-ui/public/js/player/player-metrics.js';

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function environment(t, fetcher) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = new Map();
  let sequence = 0;
  const values = {
    document: { visibilityState: 'visible' },
    navigator: { onLine: true },
    requestAnimationFrame: callback => {
      frames.set(++sequence, callback);
      return sequence;
    },
    cancelAnimationFrame: id => frames.delete(id),
    fetch: fetcher
  };
  const previous = Object.entries(values).map(([key]) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const collector = createPlayerMetricsCollector();
  t.after(() => {
    collector.dispose();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  function frame(timestamp) {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(timestamp);
  }
  async function completeSample() {
    frame(0);
    frame(4000);
    await nextTurn();
  }
  return { collector, frames, frame, completeSample };
}

test('metrics resumes normal sampling after a stalled HTTP request', async t => {
  const requests = [];
  const env = environment(t, (_url, options) => {
    requests.push(options);
    if (requests.length === 1) return new Promise(() => {});
    return Promise.resolve({ ok: true, status: 204 });
  });
  env.collector.start({ delay: 1000 });
  t.mock.timers.tick(1000);
  await env.completeSample();
  assert.equal(requests.length, 1);
  t.mock.timers.tick(5000);
  await nextTurn();
  assert.equal(requests[0].signal?.aborted, true);
  t.mock.timers.tick(60_000);
  await env.completeSample();
  assert.equal(requests.length, 2);
});

test('stop cancels an active FPS sample and never publishes it', async t => {
  let requests = 0;
  const env = environment(t, async () => {
    requests++;
    return { ok: true, status: 204 };
  });
  env.collector.start({ delay: 1000 });
  t.mock.timers.tick(1000);
  env.frame(0);
  env.collector.stop();
  const remainingFrames = env.frames.size;
  env.frame(4000);
  await nextTurn();
  assert.equal(remainingFrames, 0);
  assert.equal(requests, 0);
  t.mock.timers.tick(120_000);
  assert.equal(env.frames.size, 0);
});

test('stalled animation frames expire instead of blocking metrics forever', async t => {
  const requests = [];
  const env = environment(t, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return { ok: true, status: 204 };
  });
  env.collector.start({ delay: 1000 });
  t.mock.timers.tick(1000);
  // No animation frames are delivered by the browser.
  t.mock.timers.tick(6000);
  await nextTurn();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].fps_avg, null);
  assert.equal(env.frames.size, 0);
  t.mock.timers.tick(60_000);
  await env.completeSample();
  assert.equal(requests.length, 2);
});

test('stop and restart cannot publish or reschedule the previous FPS sample', async t => {
  let requests = 0;
  const env = environment(t, async () => {
    requests++;
    return { ok: true, status: 204 };
  });
  env.collector.start({ delay: 1000 });
  t.mock.timers.tick(1000);
  env.frame(0);
  env.collector.stop();
  env.collector.start({ delay: 2000 });
  env.frame(4000);
  await nextTurn();
  assert.equal(requests, 0);
  t.mock.timers.tick(2000);
  await env.completeSample();
  assert.equal(requests, 1);
});

test('normal sample retains the configured interval and avoids work while stopped', async t => {
  const requests = [];
  const env = environment(t, async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return { ok: true, status: 204 };
  });
  env.collector.configure({ intervalMs: 90_000 });
  env.collector.start({ delay: 1000 });
  t.mock.timers.tick(1000);
  await env.completeSample();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].fps_avg, 0.25);
  t.mock.timers.tick(89_999);
  assert.equal(env.frames.size, 0);
  t.mock.timers.tick(1);
  await env.completeSample();
  assert.equal(requests.length, 2);
  env.collector.stop();
  t.mock.timers.tick(180_000);
  assert.equal(env.frames.size, 0);
  assert.equal(requests.length, 2);
});
