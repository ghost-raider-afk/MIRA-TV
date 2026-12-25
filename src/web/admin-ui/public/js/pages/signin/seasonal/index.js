import { TIMELINE } from './geometry.js';
import { createParticleRenderer, createSky } from './renderer.js';

function loadSeasonalStyles() {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/css/auth/seasonal-signin.css';
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(false), 1200);
    function finish(ok) {
      window.clearTimeout(timer);
      link.onload = null;
      link.onerror = null;
      if (ok) resolve(link);
      else {
        link.remove();
        reject(new Error('Seasonal stylesheet unavailable'));
      }
    }
    link.onload = () => finish(true);
    link.onerror = () => finish(false);
    document.head.append(link);
  });
}

export async function mountSeasonalSignIn(form, shouldStart, greeting) {
  const card = form.closest('.signin-card'), layout = card?.parentElement;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!card || !layout || motion.matches || document.hidden || !shouldStart()) return;
  const stylesheet = await loadSeasonalStyles();
  if (motion.matches || document.hidden || !shouldStart()) {
    stylesheet.remove();
    return;
  }
  const body = document.body;
  const art = document.createElement('div'), canvas = document.createElement('canvas'), skyCanvas = document.createElement('canvas'), skip = document.createElement('button');
  art.className = 'seasonal-signin';
  art.setAttribute('aria-hidden', 'true');
  canvas.className = 'seasonal-signin__canvas';
  skyCanvas.className = 'seasonal-signin__sky';
  skyCanvas.setAttribute('aria-hidden', 'true');
  skip.className = 'seasonal-signin__skip';
  skip.type = 'button';
  skip.textContent = 'Пропустить заставку';
  art.append(canvas);
  let renderer, sky, observer, timer = 0, deadline = 0, raf = 0, finalTimer = 0, started = 0, painted = -Infinity, width = 1, height = 1, mode = 'intro', disposed = false;
  const view = window.visualViewport;

  function cancelFrame() {
    window.cancelAnimationFrame(raf);
    window.clearTimeout(finalTimer);
    raf = 0;
    finalTimer = 0;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelFrame();
    window.clearTimeout(timer);
    window.clearTimeout(deadline);
    observer?.disconnect();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('resize', resize);
    view?.removeEventListener('resize', resize);
    window.removeEventListener('pagehide', dispose);
    motion.removeEventListener?.('change', motionChanged);
    canvas.removeEventListener('webglcontextlost', dispose);
    skip.removeEventListener('click', skipIntro);
    // Restore the actual sign-in before attempting optional graphics cleanup.
    card.inert = false;
    body.classList.remove('signin-seasonal', 'signin-seasonal-intro', 'signin-seasonal-transition');
    art.remove();
    skyCanvas.remove();
    skip.remove();
    stylesheet.remove();
    try { renderer?.dispose(); } catch { /* Graphics context may already be lost. */ }
    try { sky?.dispose(); } catch { /* The decoration is already removed. */ }
  }

  function fit() {
    // The final slot and the real card are in normal flow; short screens scroll.
    const available = (view?.height || window.innerHeight) - card.offsetHeight - 68;
    const size = Math.min(layout.clientWidth, 280, Math.max(136, available * .8));
    art.style.width = `${Math.max(1, size)}px`;
  }

  function introRect() {
    const w = Math.min(window.innerWidth - 24, (window.innerHeight - 24) * .8, 650);
    width = Math.max(1, w);
    height = width / .8;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.style.left = `${(window.innerWidth - width) / 2}px`;
    canvas.style.top = `${(window.innerHeight - height) / 2}px`;
  }

  function draw(time) {
    if (disposed || document.hidden) return;
    try {
      if (mode !== 'settled') sky.draw(time);
      renderer.draw(time, width, height);
    } catch {
      dispose();
    }
  }

  function settledSize() {
    width = Math.max(1, art.clientWidth);
    height = Math.max(1, art.clientHeight);
  }

  function settle() {
    if (disposed || mode === 'settled') return;
    window.clearTimeout(timer);
    window.clearTimeout(deadline);
    cancelFrame();
    mode = 'settled';
    body.classList.remove('signin-seasonal-intro', 'signin-seasonal-transition');
    card.inert = false;
    canvas.removeAttribute('style');
    skip.hidden = true;
    fit();
    settledSize();
    if (!document.hidden) {
      try {
        sky.draw(TIMELINE.end);
      } catch {
        dispose();
        return;
      }
      draw(Math.max(TIMELINE.end, (performance.now() - started) / 1000));
    }
    schedule();
  }

  function skipIntro() {
    settle();
    form.querySelector('input')?.focus({ preventScroll: true });
  }

  function transition() {
    if (disposed || mode !== 'intro') return;
    mode = 'transition';
    const from = canvas.getBoundingClientRect(), to = art.getBoundingClientRect();
    const scale = to.width / Math.max(1, from.width);
    body.classList.add('signin-seasonal-transition');
    canvas.style.transform = `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`;
    timer = window.setTimeout(settle, (TIMELINE.end - TIMELINE.login) * 1000);
  }

  function tick(now) {
    raf = 0;
    if (disposed || document.hidden || mode === 'settled') return;
    const elapsed = (now - started) / 1000;
    if (elapsed >= TIMELINE.end) {
      settle();
      return;
    }
    if (elapsed >= TIMELINE.login) transition();
    if (now - painted >= 1000 / 30) {
      painted = now;
      draw(elapsed);
    }
    schedule();
  }

  function schedule() {
    if (disposed || document.hidden) return;
    if (mode === 'settled') {
      if (!finalTimer) finalTimer = window.setTimeout(() => {
        finalTimer = 0;
        draw(Math.max(TIMELINE.end, (performance.now() - started) / 1000));
        schedule();
      }, 1000 / 15);
    } else if (!raf) raf = window.requestAnimationFrame(tick);
  }

  function resize() {
    if (disposed) return;
    if (mode === 'transition') {
      settle();
      return;
    }
    try {
      fit();
      sky.resize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
      if (mode === 'settled') settledSize();
      else introRect();
      if (!document.hidden) {
        const time = Math.max(mode === 'settled' ? TIMELINE.end : 0, (performance.now() - started) / 1000);
        if (mode === 'settled') sky.draw(time);
        draw(time);
      }
    } catch {
      dispose();
    }
  }

  function visibility() {
    if (document.hidden) {
      cancelFrame();
      if (mode !== 'settled') settle();
    } else {
      resize();
      schedule();
    }
  }

  function motionChanged(event) {
    if (event.matches) dispose();
  }

  try {
    renderer = createParticleRenderer(canvas, greeting);
    sky = createSky(skyCanvas);
    body.prepend(skyCanvas);
    body.append(skip);
    layout.insertBefore(art, card);
    body.classList.add('signin-seasonal', 'signin-seasonal-intro');
    if (card.contains(document.activeElement)) document.activeElement.blur();
    card.inert = true;
    skip.focus({ preventScroll: true });
    started = performance.now();
    deadline = window.setTimeout(settle, TIMELINE.deadline * 1000);
    canvas.addEventListener('webglcontextlost', dispose);
    skip.addEventListener('click', skipIntro);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('resize', resize);
    view?.addEventListener('resize', resize);
    window.addEventListener('pagehide', dispose, { once: true });
    motion.addEventListener?.('change', motionChanged);
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => {
        if (mode === 'settled') resize();
        else if (mode === 'transition') settle();
        else fit();
      });
      observer.observe(card);
    }
    resize();
    schedule();
  } catch {
    dispose();
  }
}
