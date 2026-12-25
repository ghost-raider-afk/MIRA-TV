import { fetchWithTimeout } from './fetch-timeout.js';

const DEFAULT_INTERVAL_MS = 60_000;
const FPS_SAMPLE_MS = 4000;

function positiveInterval(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 30_000 ? Math.min(number, 600_000) : DEFAULT_INTERVAL_MS;
}

function bounded(value, minimum, maximum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : null;
}

function heapUsedBytes() {
  const memory = performance?.memory;
  const used = Number(memory?.usedJSHeapSize);
  return Number.isFinite(used) && used >= 0 ? Math.round(used) : null;
}

function deviceMemoryGb() {
  return bounded(navigator?.deviceMemory, 0.25, 256);
}

function hardwareConcurrency() {
  const value = Number(navigator?.hardwareConcurrency);
  return Number.isFinite(value) && value >= 1 ? Math.round(Math.min(512, value)) : null;
}

function measureFps(durationMs = FPS_SAMPLE_MS) {
  if (document.visibilityState === 'hidden') return { promise: Promise.resolve(null), cancel() {} };
  let frame = null;
  let deadline = null;
  let finish;
  const promise = new Promise((resolve) => {
    let first = null;
    let frames = 0;
    let settled = false;
    finish = (value) => {
      if (settled) return;
      settled = true;
      if (frame !== null) cancelAnimationFrame(frame);
      if (deadline !== null) clearTimeout(deadline);
      resolve(value);
    };
    const tick = (timestamp) => {
      frame = null;
      if (settled) return;
      if (document.visibilityState === 'hidden') {
        finish(null);
        return;
      }
      if (first === null) first = timestamp;
      else {
        frames += 1;
        const elapsed = timestamp - first;
        if (elapsed >= durationMs) {
          finish(bounded(frames * 1000 / elapsed, 0, 240));
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    // Old Chromium may stop delivering frames without a visibility event.
    deadline = setTimeout(() => finish(null), durationMs + 2000);
    frame = requestAnimationFrame(tick);
  });
  return { promise, cancel: () => finish(null) };
}

export function createPlayerMetricsCollector({ endpoint = '/api/device/metrics' } = {}) {
  let intervalMs = DEFAULT_INTERVAL_MS;
  let timer = null;
  let running = false;
  let inFlight = false;
  let generation = 0;
  let cancelFps = null;
  let lastWindowAt = performance.now();
  let longTaskMs = 0;
  let longTaskSupported = false;
  let observer = null;

  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTaskMs += Math.max(0, Number(entry.duration) || 0);
    });
    observer.observe({ type: 'longtask', buffered: true });
    longTaskSupported = true;
  } catch {
    observer = null;
  }

  function configure({ intervalMs: nextInterval } = {}) {
    intervalMs = positiveInterval(nextInterval);
    if (running) schedule(intervalMs);
  }

  function resetWindow(now = performance.now()) {
    const elapsed = Math.max(1, now - lastWindowAt);
    const load = longTaskSupported ? bounded(longTaskMs / elapsed * 100, 0, 100) : null;
    longTaskMs = 0;
    lastWindowAt = now;
    return load;
  }

  function schedule(delay = intervalMs) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!running) return;
    timer = setTimeout(() => void sample(), Math.max(1000, Number(delay) || intervalMs));
  }

  async function sample() {
    timer = null;
    if (!running || inFlight) {
      schedule();
      return;
    }
    if (document.visibilityState === 'hidden' || !navigator.onLine) {
      resetWindow();
      schedule();
      return;
    }

    inFlight = true;
    const sampleGeneration = generation;
    const measuredAt = performance.now();
    const playerLoad = resetWindow(measuredAt);
    try {
      const measurement = measureFps();
      cancelFps = measurement.cancel;
      const fps = await measurement.promise;
      cancelFps = null;
      if (!running || generation !== sampleGeneration || document.visibilityState === 'hidden' || !navigator.onLine) return;
      const body = {
        sampled_at: new Date().toISOString(),
        fps_avg: fps,
        player_load_percent: playerLoad,
        js_heap_used_bytes: heapUsedBytes(),
        device_memory_gb: deviceMemoryGb(),
        hardware_concurrency: hardwareConcurrency(),
        uptime_seconds: Math.round(performance.now() / 1000)
      };
      const response = await fetchWithTimeout(endpoint, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }, 5000);
      if (!response.ok && response.status !== 401 && response.status !== 403) {
        throw new Error(`Player metrics HTTP ${response.status}`);
      }
    } catch (error) {
      console.debug('TV Player metrics skipped', error);
    } finally {
      inFlight = false;
      if (generation === sampleGeneration) schedule();
    }
  }

  function start({ delay = 5000 } = {}) {
    if (running) return;
    running = true;
    lastWindowAt = performance.now();
    longTaskMs = 0;
    schedule(delay);
  }

  function stop() {
    running = false;
    generation += 1;
    cancelFps?.();
    cancelFps = null;
    if (timer) clearTimeout(timer);
    timer = null;
    longTaskMs = 0;
    lastWindowAt = performance.now();
  }

  function dispose() {
    stop();
    observer?.disconnect?.();
    observer = null;
  }

  return Object.freeze({ configure, start, stop, dispose });
}
