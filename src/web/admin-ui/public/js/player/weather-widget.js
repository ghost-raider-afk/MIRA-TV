import { replaceChildrenCompat } from '../core/dom-compat.js';

const POSITIONS = new Set(['top-left', 'top-right', 'bottom-left', 'bottom-right']);
const LEGACY_POSITION = Object.freeze({
  'top-left': Object.freeze({ x: 260, y: 190 }),
  'top-right': Object.freeze({ x: 1660, y: 190 }),
  'bottom-left': Object.freeze({ x: 260, y: 890 }),
  'bottom-right': Object.freeze({ x: 1660, y: 890 })
});

export const WEATHER_SCENE_WIDTH = 1920;
export const WEATHER_SCENE_HEIGHT = 1080;

const WEATHER_FONTS = Object.freeze({
  'arial-narrow': "'Arial Narrow', 'Liberation Sans Narrow', Arial, sans-serif",
  'tahoma-bold': "Tahoma, Arial, sans-serif",
  arial: "Arial, 'Liberation Sans', sans-serif",
  'dejavu-condensed': "'DejaVu Sans Condensed', 'DejaVu Sans', sans-serif",
  'liberation-narrow': "'Liberation Sans Narrow', 'Arial Narrow', Arial, sans-serif",
  'system-sans': "'MIRA Sans', Arial, sans-serif",
  'mira-condensed': "'MIRA Sans Condensed', 'DejaVu Sans Condensed', sans-serif",
  'mira-mono': "'MIRA Sans Mono', 'DejaVu Sans Mono', monospace",
  'mira-serif': "'MIRA Serif', Georgia, serif",
  'mira-serif-condensed': "'MIRA Serif Condensed', 'DejaVu Serif Condensed', serif"
});

export const WEATHER_SAMPLE = Object.freeze({
  location_name: 'Хельсинки',
  temperature: 18,
  apparent_temperature: 17,
  humidity: 64,
  wind_speed: 12,
  wind_direction: 225,
  weather_code: 61,
  is_day: true,
  condition: 'Дождь',
  icon: 'rain',
  updated_at: new Date().toISOString(),
  forecast: Object.freeze([
    Object.freeze({ time: '2026-09-07T14:00', temperature: 19, icon: 'rain', precipitation_probability: 70 }),
    Object.freeze({ time: '2026-09-07T16:00', temperature: 17, icon: 'cloud', precipitation_probability: 35 }),
    Object.freeze({ time: '2026-09-07T18:00', temperature: 15, icon: 'partly-cloudy', precipitation_probability: 20 })
  ])
});

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function nullableCoordinate(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function pointSize(value, legacyPercent, basePt, min, max) {
  if (value !== null && value !== undefined && value !== '') {
    const explicit = Number(value);
    if (Number.isFinite(explicit)) return clamp(explicit, min, max, basePt);
  }
  const percent = clamp(legacyPercent, 60, 180, 100);
  return clamp(Math.round(basePt * percent / 100), min, max, basePt);
}

export function normaliseWeatherWidget(source = {}) {
  const value = source && typeof source === 'object' ? source : {};
  const position = POSITIONS.has(value.position) ? value.position : 'top-right';
  const legacy = LEGACY_POSITION[position];
  return {
    enabled: value.enabled === true,
    embedded: value.embedded === true,
    show_location: value.show_location !== false,
    location_name: String(value.location_name || '').trim().slice(0, 120),
    latitude: nullableCoordinate(value.latitude),
    longitude: nullableCoordinate(value.longitude),
    timezone: String(value.timezone || 'auto'),
    preset: 'adaptive',
    position,
    x: clamp(value.x, 0, WEATHER_SCENE_WIDTH, legacy.x),
    y: clamp(value.y, 0, WEATHER_SCENE_HEIGHT, legacy.y),
    scale: clamp(value.scale, 0.4, 2.5, 1),
    refresh_minutes: Math.round(clamp(value.refresh_minutes, 5, 120, 15)),
    width_px: Math.round(clamp(value.width_px, 260, 760, 420)),
    opacity: clamp(value.opacity, .35, 1, .96),
    show_condition: value.show_condition !== false,
    show_feels_like: value.show_feels_like !== false,
    show_humidity: value.show_humidity !== false,
    show_wind: value.show_wind !== false,
    show_forecast: value.show_forecast !== false,
    forecast_items: Math.round(clamp(value.forecast_items, 1, 6, 3)),
    temperature_font_family: WEATHER_FONTS[value.temperature_font_family] ? value.temperature_font_family : 'arial',
    temperature_font_size_pt: pointSize(value.temperature_font_size_pt, value.temperature_size_percent, 48, 24, 96),
    location_font_size_pt: pointSize(value.location_font_size_pt, value.location_size_percent, 14, 8, 32),
    icon_scale_percent: Math.round(clamp(value.icon_scale_percent, 100, 200, 100))
  };
}

function svgIcon(name) {
  const common = 'viewBox="0 0 64 64" aria-hidden="true" focusable="false"';
  if (name === 'sun') return `<svg ${common}><circle cx="32" cy="32" r="15"/><circle cx="32" cy="32" r="21" opacity=".22"/></svg>`;
  if (name === 'moon') return `<svg ${common}><path d="M44 43A22 22 0 1 1 28 9a18 18 0 0 0 16 34Z"/></svg>`;
  if (name === 'rain') return `<svg ${common}><path d="M18 41h30a11 11 0 0 0-2-22 16 16 0 0 0-29 6A8 8 0 0 0 18 41Z"/><path d="m22 48-3 7M34 48l-3 7M46 48l-3 7"/></svg>`;
  if (name === 'snow') return `<svg ${common}><path d="M18 39h30a11 11 0 0 0-2-22 16 16 0 0 0-29 6A8 8 0 0 0 18 39Z"/><path d="M20 50h8M24 46v8M36 50h8M40 46v8"/></svg>`;
  if (name === 'storm') return `<svg ${common}><path d="M17 39h31a11 11 0 0 0-2-22 16 16 0 0 0-29 6A8 8 0 0 0 17 39Z"/><path d="m34 42-8 11h8l-4 7 13-14h-8l4-4Z"/></svg>`;
  if (name === 'fog') return `<svg ${common}><path d="M17 34h31a10 10 0 0 0-2-20 15 15 0 0 0-28 6A8 8 0 0 0 17 34Z"/><path d="M13 43h38M18 51h30"/></svg>`;
  if (name === 'cloud') return `<svg ${common}><path d="M16 43h33a12 12 0 0 0-3-23 17 17 0 0 0-31 7A9 9 0 0 0 16 43Z"/></svg>`;
  if (name === 'cloudy-night') return `<svg ${common}><path d="M43 23A15 15 0 0 1 31 6a17 17 0 0 0 18 24"/><path d="M14 48h34a10 10 0 0 0-2-19 15 15 0 0 0-28 6A8 8 0 0 0 14 48Z"/></svg>`;
  return `<svg ${common}><circle cx="23" cy="21" r="10"/><path d="M16 47h34a11 11 0 0 0-3-21 16 16 0 0 0-29 7A8 8 0 0 0 16 47Z"/></svg>`;
}

function number(value, fallback = 0) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function timeLabel(value, timezone = 'auto') {
  const source = String(value || '').trim();
  const local = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::\d{2})?$/.exec(source);
  if (local) return `${local[1]}:${local[2]}`;
  const date = new Date(source);
  if (!Number.isFinite(date.getTime())) return '—';
  const options = { hour: '2-digit', minute: '2-digit' };
  if (timezone && timezone !== 'auto') options.timeZone = timezone;
  try {
    return new Intl.DateTimeFormat('ru-RU', options).format(date);
  } catch {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(date);
  }
}

function text(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

function windDirectionLabel(value) {
  const degrees = Number(value);
  if (!Number.isFinite(degrees)) return '';
  const labels = ['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ'];
  return labels[Math.round((((degrees % 360) + 360) % 360) / 45) % labels.length];
}

function fact(label, value) {
  const item = document.createElement('span');
  item.className = 'weather-widget-fact';
  item.append(text('small', 'weather-widget-fact-label', label), text('strong', 'weather-widget-fact-value', value));
  return item;
}

export function weatherVisualState(snapshot = WEATHER_SAMPLE) {
  const code = Number(snapshot?.weather_code);
  const isDay = snapshot?.is_day !== false;
  if ([95, 96, 99].includes(code)) return 'storm';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'rain';
  if ([51, 53, 55, 56, 57].includes(code)) return 'drizzle';
  if ([45, 48].includes(code)) return 'fog';
  if (code === 3) return 'cloudy';
  if ([1, 2].includes(code)) return isDay ? 'partly-cloudy-day' : 'partly-cloudy-night';
  if (code === 0) return isDay ? 'clear-day' : 'clear-night';
  return isDay ? 'cloudy' : 'partly-cloudy-night';
}

function createContent(config, data, state) {
  const card = document.createElement('section');
  card.className = 'weather-widget weather-widget-adaptive';
  card.dataset.weatherDraggable = 'true';
  card.style.setProperty('--weather-width', `${config.width_px}px`);
  card.style.setProperty('--weather-opacity', String(config.opacity));
  card.style.setProperty('--weather-x', String(config.x));
  card.style.setProperty('--weather-y', String(config.y));
  card.style.setProperty('--weather-scale', String(config.scale));
  const temperatureScale = config.temperature_font_size_pt / 48;
  const locationScale = config.location_font_size_pt / 14;
  const iconScale = config.icon_scale_percent / 100;
  card.style.setProperty('--weather-temperature-px', `${config.temperature_font_size_pt * (4 / 3)}px`);
  card.style.setProperty('--weather-location-px', `${config.location_font_size_pt * (4 / 3)}px`);
  card.style.setProperty('--weather-temperature-cqw', `${12 * temperatureScale}cqw`);
  card.style.setProperty('--weather-temperature-cqh', `${20 * temperatureScale}cqh`);
  card.style.setProperty('--weather-location-cqw', `${3.5 * locationScale}cqw`);
  card.style.setProperty('--weather-location-cqh', `${6.2 * locationScale}cqh`);
  card.style.setProperty('--weather-icon-size-px', `${83 * iconScale}px`);
  card.style.setProperty('--weather-icon-column-px', `${85 * iconScale}px`);
  card.style.setProperty('--weather-icon-cqw', `${18 * iconScale}cqw`);
  card.style.setProperty('--weather-icon-cqh', `${24 * iconScale}cqh`);
  card.style.setProperty('--weather-icon-max-px', `${96 * iconScale}px`);
  card.style.setProperty('--weather-icon-column-percent', `${Math.min(46, 28 * iconScale)}%`);
  card.style.setProperty('--weather-forecast-icon-size-px', `${23 * iconScale}px`);
  card.style.setProperty('--weather-forecast-icon-column-px', `${25 * iconScale}px`);
  card.style.setProperty('--weather-forecast-icon-column-percent', `${Math.min(30, 18 * iconScale)}%`);
  card.style.setProperty('--weather-temperature-font', WEATHER_FONTS[config.temperature_font_family] || WEATHER_FONTS.arial);
  if (config.embedded) {
    card.dataset.weatherEmbedded = 'true';
    card.style.left = '0';
    card.style.top = '0';
  } else {
    card.style.left = `${(config.x / WEATHER_SCENE_WIDTH) * 100}%`;
    card.style.top = `${(config.y / WEATHER_SCENE_HEIGHT) * 100}%`;
  }

  const content = document.createElement('div');
  content.className = 'weather-widget-content';
  if (config.show_location) {
    content.append(text('strong', 'weather-widget-location', data.location_name || config.location_name || 'Погода'));
  }

  const top = document.createElement('div');
  top.className = 'weather-widget-main';

  const summary = document.createElement('div');
  summary.className = 'weather-widget-summary';

  const icon = document.createElement('div');
  icon.className = 'weather-widget-icon';
  icon.innerHTML = svgIcon(data.icon || 'cloud');

  const primary = document.createElement('div');
  primary.className = 'weather-widget-primary';
  primary.append(text('span', 'weather-widget-temperature', `${Math.round(number(data.temperature))}°`));
  if (config.show_condition) primary.append(text('span', 'weather-widget-condition', data.condition || 'Погода'));
  summary.append(icon, primary);

  top.append(summary);
  content.append(top);

  const facts = document.createElement('div');
  facts.className = 'weather-widget-facts';
  if (config.show_feels_like) {
    facts.append(fact('Ощущается', `${Math.round(number(data.apparent_temperature, data.temperature))}°`));
  }
  if (config.show_humidity) {
    facts.append(fact('Влажность', `${Math.round(number(data.humidity))}%`));
  }
  if (config.show_wind) {
    const direction = windDirectionLabel(data.wind_direction);
    facts.append(fact('Ветер', `${direction ? direction + ' · ' : ''}${Math.round(number(data.wind_speed))} км/ч`));
  }
  if (facts.childElementCount) content.append(facts);

  if (config.show_forecast) {
    const forecast = document.createElement('div');
    forecast.className = 'weather-widget-forecast';
    for (const item of (Array.isArray(data.forecast) ? data.forecast : []).slice(0, config.forecast_items)) {
      const entry = document.createElement('div');
      entry.className = 'weather-widget-forecast-item';
      entry.append(text('span', '', timeLabel(item.time, data.timezone || config.timezone)));
      const mini = document.createElement('i');
      mini.innerHTML = svgIcon(item.icon || 'cloud');
      entry.append(mini, text('strong', '', `${Math.round(number(item.temperature))}°`));
      forecast.append(entry);
    }
    if (forecast.childElementCount) content.append(forecast);
  }

  card.append(content);
  return card;
}

export function renderWeatherWidget(layer, settings, snapshot = WEATHER_SAMPLE) {
  if (!(layer instanceof HTMLElement)) return;
  const config = normaliseWeatherWidget(settings);
  replaceChildrenCompat(layer);
  layer.className = 'weather-widget-layer';
  const sceneScale = Number(layer.dataset.weatherSceneScale);
  if (!Number.isFinite(sceneScale) || sceneScale <= 0) layer.dataset.weatherSceneScale = '1';
  layer.dataset.weatherEnabled = config.enabled ? 'true' : 'false';
  layer.dataset.weatherEmbedded = config.embedded ? 'true' : 'false';
  if (!config.enabled) return;

  const data = snapshot && typeof snapshot === 'object' ? snapshot : WEATHER_SAMPLE;
  const state = weatherVisualState(data);
  layer.dataset.weatherState = state;
  const widget = createContent(config, data, state);
  widget.dataset.weatherState = state;
  layer.append(widget);
}