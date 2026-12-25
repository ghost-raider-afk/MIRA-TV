import { replaceChildrenCompat } from '../core/dom-compat.js';
import { normaliseWeatherWidget, renderWeatherWidget } from './weather-widget.js';
import { fetchWithTimeout } from './fetch-timeout.js';
import { hasWeatherCoordinates } from '../themes/weather-ownership.js';

const LEGACY_CACHE_KEY = 'mira-tv.weather.last.v1';
const CACHE_PREFIX = 'mira-tv.weather.last.v2.';
const PREVIEW_CACHE_KEY = 'mira-tv.weather.preview.last.v1';
const PREVIEW_RETRY_MS = 1500;
// The server may attempt both providers sequentially, each configured up to 30 s.
const WEATHER_REQUEST_TIMEOUT_MS = 65_000;

function validScreenId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function cachedRecord(key) {
  try {
    const record = JSON.parse(localStorage.getItem(key) || 'null');
    return record && typeof record === 'object' ? record : null;
  } catch {
    return null;
  }
}

function weatherSourceKey(settings) {
  return JSON.stringify([
    String(settings?.location_name || '').trim(),
    settings?.latitude !== null && settings?.latitude !== '' && Number.isFinite(Number(settings?.latitude)) ? Number(settings.latitude) : null,
    settings?.longitude !== null && settings?.longitude !== '' && Number.isFinite(Number(settings?.longitude)) ? Number(settings.longitude) : null,
    String(settings?.timezone || 'auto')
  ]);
}

export class PlayerWeatherRuntime {
  constructor(stage, { layer = null, endpoint = '/api/device/weather', preview = false, cacheOwner = 'scene', onRender = null, renderWidget = renderWeatherWidget, autoDiscoverLayer = true } = {}) {
    if (!(stage instanceof HTMLElement)) throw new TypeError('Weather runtime requires an HTMLElement stage.');
    this.stage = stage;
    this.autoDiscoverLayer = autoDiscoverLayer !== false;
    this.layer = layer instanceof HTMLElement
      ? layer
      : (this.autoDiscoverLayer ? stage.querySelector('[data-weather-layer]') : null);
    this.settings = normaliseWeatherWidget();
    this.endpoint = String(endpoint || '/api/device/weather');
    this.preview = preview === true;
    this.cacheOwner = cacheOwner === 'theme' ? 'theme' : 'scene';
    this.onRender = typeof onRender === 'function' ? onRender : null;
    this.renderWidget = typeof renderWidget === 'function' ? renderWidget : renderWeatherWidget;
    this.snapshot = null;
    this.timer = null;
    this.generation = 0;
    this.refreshGeneration = null;
    this.screenId = null;
    this.sourceKey = '';
    this.active = this.preview || stage.dataset.playerActive === 'true';
    this.visible = document.visibilityState !== 'hidden';
    this.destroyed = false;

    this.handlePlayerActivity = (event) => {
      const next = this.preview || event?.detail?.active === true;
      if (next === this.active) return;
      this.active = next;
      if (this.active) this.schedule(1000);
      else {
        this.generation += 1;
        this.clearTimer();
      }
    };
    this.handleVisibilityChange = () => {
      const next = document.visibilityState !== 'hidden';
      if (next === this.visible) return;
      this.visible = next;
      if (this.visible) this.schedule(1000);
      else {
        this.generation += 1;
        this.clearTimer();
      }
    };
    this.stage.addEventListener('mira:player-active', this.handlePlayerActivity);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  setLayer(layer) {
    const next = layer instanceof HTMLElement ? layer : null;
    if (next === this.layer) return;
    replaceChildrenCompat(this.layer);
    this.layer = next;
    if (this.layer) this.render();
  }

  ensureLayer() {
    if (this.layer?.isConnected) return this.layer;
    if (!this.autoDiscoverLayer) {
      this.layer = null;
      return null;
    }
    const layer = this.stage.querySelector('[data-weather-layer], [data-scene-weather-mount]');
    if (layer instanceof HTMLElement) {
      this.layer = layer;
      return layer;
    }
    return null;
  }

  cacheKey() {
    const ownerSuffix = this.cacheOwner === 'theme' ? '.theme' : '';
    if (this.preview) return `${PREVIEW_CACHE_KEY}${ownerSuffix}`;
    return this.screenId ? `${CACHE_PREFIX}${this.screenId}${ownerSuffix}` : '';
  }

  syncMenuPalette() {
    const section = this.stage.querySelector('[data-player-menu-layer] .table-section rect');
    const primary = this.stage.querySelector('[data-player-menu-layer] .table-item.tone-light .item-name')
      || this.stage.querySelector('[data-player-menu-layer] .item-name');
    const accent = section?.getAttribute?.('fill');
    const text = primary?.getAttribute?.('fill');
    if (/^#[0-9a-f]{6}$/i.test(String(accent || ''))) this.stage.style.setProperty('--mira-menu-accent', accent);
    if (/^#[0-9a-f]{6}$/i.test(String(text || ''))) this.stage.style.setProperty('--mira-menu-text', text);
  }

  render() {
    if (this.destroyed) return;
    const target = this.ensureLayer();
    if (!target) return;
    if (this.settings.enabled) this.syncMenuPalette();
    if (this.settings.enabled && this.snapshot) this.renderWidget(target, this.settings, this.snapshot);
    else replaceChildrenCompat(target);
    this.onRender?.(target);
  }

  loadCachedWeather(expectedSettings = this.settings) {
    const key = this.cacheKey();
    if (!key) return;
    let record = cachedRecord(key);
    const matchesSource = (candidate) => candidate && weatherSourceKey(candidate.settings) === weatherSourceKey(expectedSettings);
    if (!matchesSource(record)) {
      const sharedKey = this.preview ? PREVIEW_CACHE_KEY : `${CACHE_PREFIX}${this.screenId}`;
      const shared = this.cacheOwner === 'theme' ? cachedRecord(sharedKey) : null;
      const legacy = this.preview ? null : cachedRecord(LEGACY_CACHE_KEY);
      const legacyScreenId = validScreenId(legacy?.settings?.screen_id);
      if (matchesSource(shared)) record = shared;
      else if (legacyScreenId === this.screenId && matchesSource(legacy)) record = legacy;
      else return;
      // A matching old snapshot remains usable after upgrading either owner.
      try { localStorage.setItem(key, JSON.stringify(record)); } catch {}
    }
    this.snapshot = record.snapshot && typeof record.snapshot === 'object' ? record.snapshot : null;
  }

  saveCachedWeather() {
    const key = this.cacheKey();
    if (!key) return;
    try {
      if (!this.settings.enabled || !this.snapshot) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify({
        screen_id: this.preview ? undefined : this.screenId,
        settings: this.preview ? { ...this.settings } : { ...this.settings, screen_id: this.screenId },
        snapshot: this.snapshot,
        saved_at: new Date().toISOString()
      }));
    } catch {}
  }

  switchScreen(value) {
    const next = validScreenId(value);
    if (!next || next === this.screenId) return false;
    this.screenId = next;
    this.snapshot = null;
    return true;
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  schedule(delay) {
    this.clearTimer();
    if (this.destroyed || !this.settings.enabled || !hasWeatherCoordinates(this.settings) || !this.active || !this.visible
        || this.refreshGeneration === this.generation) return;
    const wait = Number.isFinite(Number(delay)) ? Number(delay) : this.settings.refresh_minutes * 60_000;
    const minimumDelay = this.preview ? 200 : 1000;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, Math.max(minimumDelay, wait));
  }

  requestUrl() {
    if (!this.preview) return this.endpoint;
    const url = new URL(this.endpoint, window.location.origin);
    url.searchParams.set('name', this.settings.location_name || '');
    url.searchParams.set('latitude', String(this.settings.latitude));
    url.searchParams.set('longitude', String(this.settings.longitude));
    url.searchParams.set('timezone', this.settings.timezone || 'auto');
    return url.href;
  }

  async refresh({ configurationChanged = false } = {}) {
    if (this.destroyed || !this.active || !this.visible || !this.settings.enabled || !hasWeatherCoordinates(this.settings)
        || this.refreshGeneration === this.generation) return;
    this.clearTimer();
    const currentGeneration = ++this.generation;
    this.refreshGeneration = currentGeneration;
    const isCurrent = () => currentGeneration === this.generation && !this.destroyed;
    let nextDelay;
    try {
      const { status, body } = await fetchWithTimeout(this.requestUrl(), {
        cache: 'no-store', credentials: 'include'
      }, WEATHER_REQUEST_TIMEOUT_MS, async (response) => {
        if (response.status === 204 || response.status === 401 || response.status === 403) {
          return { status: response.status, body: null };
        }
        if (!response.ok) throw new Error(`Weather HTTP ${response.status}`);
        return { status: response.status, body: await response.json() };
      });
      if (!isCurrent()) return;
      if (status === 204) {
        this.snapshot = null;
        this.render();
        // The current scene still enables weather; keep the last successful disk snapshot.
        return;
      }
      if (status === 401 || status === 403) return;
      if (this.preview) {
        this.snapshot = body && typeof body === 'object' ? body : null;
      } else {
        const responseScreenId = validScreenId(body?.settings?.screen_id);
        // The current scene owns configuration, not the live weather endpoint.
        // The server can already have a newer draft than the displayed LKG.
        if ((responseScreenId && responseScreenId !== this.screenId)
            || (body?.settings && hasWeatherCoordinates(body.settings)
              && weatherSourceKey(body.settings) !== this.sourceKey)) return;
        this.snapshot = body?.snapshot || this.snapshot;
      }
      this.render();
      this.saveCachedWeather();
      nextDelay = configurationChanged ? Math.min(this.settings.refresh_minutes * 60_000, 60_000) : undefined;
    } catch (error) {
      if (!isCurrent()) return;
      console.warn('MIRA-TV weather refresh failed', error);
      nextDelay = this.preview ? PREVIEW_RETRY_MS : 60_000;
    } finally {
      if (this.refreshGeneration === currentGeneration) this.refreshGeneration = null;
      if (isCurrent()) this.schedule(nextDelay);
    }
  }

  applyContext(settings, screenId, { configurationChanged = false, menuChanged = false } = {}) {
    if (this.destroyed) return;
    const nextSettings = normaliseWeatherWidget(settings);
    const nextSourceKey = weatherSourceKey(nextSettings);
    const screenChanged = this.switchScreen(screenId);
    const sourceChanged = nextSourceKey !== this.sourceKey;
    const enabledChanged = nextSettings.enabled !== this.settings.enabled;
    const intervalChanged = nextSettings.refresh_minutes !== this.settings.refresh_minutes;
    this.settings = nextSettings;
    this.sourceKey = nextSourceKey;

    if (screenChanged || sourceChanged || enabledChanged) {
      this.generation += 1;
      this.clearTimer();
      this.snapshot = null;
      if (this.settings.enabled) this.loadCachedWeather(this.settings);
    }

    if (!this.settings.enabled || !hasWeatherCoordinates(this.settings)) {
      this.snapshot = null;
      this.clearTimer();
      if (enabledChanged || sourceChanged || screenChanged) this.render();
      return;
    }

    if (menuChanged || screenChanged || sourceChanged || enabledChanged || configurationChanged) this.render();
    if (this.active && this.visible && (screenChanged || sourceChanged || enabledChanged)) {
      this.schedule(sourceChanged ? 250 : 1000);
    } else if (intervalChanged || !this.timer) {
      this.schedule();
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.generation += 1;
    this.clearTimer();
    this.stage.removeEventListener('mira:player-active', this.handlePlayerActivity);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    replaceChildrenCompat(this.layer);
    this.layer = null;
    this.snapshot = null;
    this.onRender = null;
    this.renderWidget = null;
  }
}
