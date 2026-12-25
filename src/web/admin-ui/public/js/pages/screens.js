import { API } from '../core/config.js';
import { api } from '../core/api.js';
import { state } from '../core/state.js';
import { element, makeButton, setMessage, setPending } from '../core/dom.js';
import { formatDate } from '../core/presentation.js';
import { sortLocationsByOperationalPriority } from './tv-network-priority.js';
import { openTvConnectionDiagnostics, disposeTvConnectionDiagnostics } from './tv-connection-diagnostics.js';

const STATUS_REFRESH_MS = 5000;
const PREVIEW_REFRESH_DELAY_MS = 2200;
const pingByScreen = new Map();
let statusTimer = null;
let previewDialog = null;
let previewDialogScreenId = null;
let previewRequestTimer = null;
let previewRequestInFlight = false;
let managementDialog = null;
let managementDialogScreenId = null;
let requestedManagementHandled = false;

function bindingForScreen(screenId) {
  return state.deviceBindings.find((binding) => Number(binding.screen_id) === Number(screenId)) || null;
}

function tvLabel(screen) {
  return `TV ${Number(screen.location_number) || screen.id}`;
}

function latestSeen(binding) {
  return binding?.realtime_last_seen_at || binding?.session_last_seen_at || binding?.device_last_seen_at || null;
}

function statusState(binding) {
  if (!binding) return { key: 'unbound', title: 'TV не подключён' };
  if (binding.online === true) return { key: 'online', title: 'Онлайн' };
  return { key: 'offline', title: 'Офлайн' };
}

function fullscreenCardState(binding) {
  if (!binding) return { title: '—', key: 'unknown' };
  if (binding.online !== true) return { title: 'Нет данных', key: 'unknown' };
  const mode = String(binding.player_fullscreen?.metadata?.mode || '');
  if (['fullscreen-api', 'display-fullscreen', 'standalone'].includes(mode)) return { title: 'Fullscreen', key: 'fullscreen' };
  if (mode === 'browser') return { title: 'Окно', key: 'window' };
  return { title: 'Нет данных', key: 'unknown' };
}

function cardMetaRows(_screen, binding) {
  const status = statusState(binding);
  const display = fullscreenCardState(binding);
  return [
    ['Статус', status.title, status.key],
    ['Показ', display.title, display.key],
    ['Последняя связь', latestSeen(binding) ? formatDate(latestSeen(binding)) : '—', '']
  ];
}

function previewMetaRows(screen, binding) {
  return [
    ...cardMetaRows(screen, binding),
    ['Последний скриншот', binding?.preview_updated_at ? formatDate(binding.preview_updated_at) : '—', '']
  ];
}

function rememberPing(binding) {
  if (!binding?.ping_measured_at) return;
  const rawPing = binding.ping_ms;
  const measuredPing = rawPing === null || rawPing === undefined || rawPing === '' ? null : Number(rawPing);
  pingByScreen.set(Number(binding.screen_id), {
    ms: Number.isFinite(measuredPing) ? measuredPing : null,
    connectedAt: binding.realtime_connected_at || null,
    measuredAt: binding.ping_measured_at
  });
}

async function requestBindings({ measurePing = false } = {}) {
  const suffix = measurePing ? '?measure_ping=1' : '';
  const bindings = await api.get(`${API.deviceBindings}${suffix}`);
  const list = Array.isArray(bindings) ? bindings : [];
  if (measurePing) list.forEach(rememberPing);
  return list;
}

function pingText(screenId, binding) {
  if (!binding?.online) return '—';
  const ping = pingByScreen.get(Number(screenId));
  if (!ping || ping.connectedAt !== (binding.realtime_connected_at || null)) return 'не измерен';
  return Number.isFinite(ping.ms) ? `${Math.round(ping.ms)} мс` : 'нет ответа';
}

function fullscreenModeText(binding) {
  const mode = String(binding?.player_fullscreen?.metadata?.mode || '');
  if (mode === 'fullscreen-api') return 'Полный экран · API';
  if (mode === 'display-fullscreen') return 'Полный экран · приложение';
  if (mode === 'standalone') return 'Приложение · standalone';
  if (mode === 'browser') return 'Браузер';
  return binding ? 'Нет данных' : '—';
}

function fullscreenApiText(binding) {
  const metadata = binding?.player_fullscreen?.metadata;
  if (!binding) return '—';
  if (!metadata) return 'Нет данных';
  if (metadata.request_supported !== true) return 'Не поддерживается';
  return metadata.fullscreen_enabled === true ? 'Доступен' : 'Ограничен браузером';
}

function fullscreenErrorText(binding) {
  const error = String(binding?.player_fullscreen?.metadata?.last_error || '').trim();
  return error || '—';
}

function fullscreenTelemetryText(binding) {
  const receivedAt = binding?.player_fullscreen?.server_received_at;
  return receivedAt ? formatDate(receivedAt) : '—';
}

function previewUrl(screen, binding) {
  if (!binding?.preview_available) return '';
  const version = binding.preview_updated_at || '';
  return `${API.deviceBindings}/${screen.id}/preview?v=${encodeURIComponent(version)}`;
}

function createTvFace(screen, binding, large = false) {
  const status = statusState(binding);
  const face = document.createElement('div');
  face.className = `screen-tv-face is-${status.key}${large ? ' is-large' : ''}`;
  const url = previewUrl(screen, binding);
  if (url) {
    const image = document.createElement('img');
    image.src = url;
    image.alt = `Кадр ${tvLabel(screen)} с TV Player`;
    image.decoding = 'async';
    image.loading = 'eager';
    image.addEventListener('load', () => face.classList.add('has-player-frame'));
    image.addEventListener('error', () => image.remove());
    face.append(image);
  }
  const noise = document.createElement('span');
  noise.className = 'screen-tv-noise';
  noise.setAttribute('aria-hidden', 'true');
  face.append(noise);
  return face;
}

function diagnosticText(binding) {
  if (!binding || binding.online === true) return '';
  const diagnostic = binding.player_diagnostic;
  if (!diagnostic || !['warn', 'error'].includes(diagnostic.level)) return '';
  const phase = String(diagnostic.metadata?.phase || '');
  if (diagnostic.event_type === 'asset.preload.degraded') return 'ресурс сцены недоступен';
  if (diagnostic.event_type === 'session.handoff.pending') return 'браузер не подтвердил сессию TV';
  if (diagnostic.event_type === 'sync.failed') {
    if (phase === 'critical-assets') return 'не загружен ресурс сцены';
    if (phase === 'render') return 'ошибка рендеринга сцены';
    if (phase === 'prepare-assets') return 'ошибка подготовки ресурсов';
    return 'ошибка загрузки Player Context';
  }
  if (diagnostic.event_type === 'websocket.disconnected') return 'realtime-соединение потеряно';
  return '';
}

function metaRows(screen, binding) {
  const status = statusState(binding);
  return [
    ['Статус', status.title, status.key],
    ['Последняя связь', latestSeen(binding) ? formatDate(latestSeen(binding)) : '—', ''],
    ['Производитель', binding?.manufacturer || 'Не определено', ''],
    ['Модель', binding?.model || 'Не определена', ''],
    ['IP-адрес', binding?.remote_address || '—', ''],
    ['Ping', pingText(screen.id, binding), ''],
    ['Режим экрана', fullscreenModeText(binding), ''],
    ['Fullscreen API', fullscreenApiText(binding), ''],
    ['Fullscreen телеметрия', fullscreenTelemetryText(binding), ''],
    ['Ошибка fullscreen', fullscreenErrorText(binding), '']
  ];
}

function fillRows(container, rows) {
  container.replaceChildren();
  for (const [label, value, stateKey] of rows) {
    const row = document.createElement('span');
    row.className = 'screen-tv-meta-row';
    const name = document.createElement('small');
    name.textContent = label;
    const text = document.createElement('strong');
    text.textContent = value;
    if (stateKey) text.className = `is-${stateKey}`;
    row.append(name, text);
    container.append(row);
  }
}

function fillMeta(container, screen, binding) {
  fillRows(container, metaRows(screen, binding));
}

function fillCardMeta(container, screen, binding) {
  fillRows(container, cardMetaRows(screen, binding));
}

function syncTvUnit(unit, screen, binding) {
  const status = statusState(binding);
  unit.dataset.tvState = status.key;
  const host = unit.querySelector('[data-tv-face-host]');
  if (host) {
    const faceKey = String(binding?.preview_updated_at || '');
    const currentFace = host.querySelector('.screen-tv-face');
    if (host.dataset.tvFaceKey !== faceKey || !currentFace) {
      host.dataset.tvFaceKey = faceKey;
      host.replaceChildren(createTvFace(screen, binding));
    } else {
      currentFace.classList.remove('is-unbound', 'is-online', 'is-offline');
      currentFace.classList.add(`is-${status.key}`);
    }
  }
  const meta = unit.querySelector('[data-tv-meta]');
  if (meta) fillCardMeta(meta, screen, binding);
  const bindAction = unit.querySelector('[data-tv-bind-action]');
  if (bindAction) bindAction.hidden = Boolean(binding);
}

function createTvUnit(screen) {
  const binding = bindingForScreen(screen.id);
  const unit = document.createElement('article');
  unit.className = 'screen-tv-unit';
  unit.dataset.tvUnit = '';
  unit.dataset.screenId = String(screen.id);

  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'screen-tv-card';
  open.setAttribute('aria-label', `Увеличить ${tvLabel(screen)}`);
  open.addEventListener('click', () => openPreview(screen));

  const bezel = document.createElement('div');
  bezel.className = 'screen-tv-bezel';
  const faceHost = document.createElement('div');
  faceHost.dataset.tvFaceHost = '';
  bezel.append(faceHost);
  const stand = document.createElement('span');
  stand.className = 'screen-tv-stand';
  stand.setAttribute('aria-hidden', 'true');
  const label = document.createElement('strong');
  label.className = 'screen-tv-label';
  label.textContent = tvLabel(screen);
  const meta = document.createElement('div');
  meta.className = 'screen-tv-meta';
  meta.dataset.tvMeta = '';
  open.append(bezel, stand, label, meta);

  const actions = document.createElement('div');
  actions.className = 'screen-tv-actions';
  const manage = makeButton('Управление ТВ', 'secondary', () => openManagement(screen));
  manage.classList.add('screen-tv-manage');
  manage.setAttribute('aria-label', `Управление ${tvLabel(screen)}`);
  const scene = document.createElement('a');
  scene.className = 'button button-secondary';
  scene.href = `/scene?screen=${screen.id}`;
  scene.textContent = 'Сцена';
  const bind = document.createElement('a');
  bind.className = 'button button-secondary screen-tv-bind';
  bind.href = `/connect-tv?screen=${encodeURIComponent(screen.id)}`;
  bind.textContent = 'Подключить';
  bind.setAttribute('aria-label', `Подключить ${tvLabel(screen)}`);
  bind.dataset.tvBindAction = '';
  actions.append(manage, scene, bind);

  unit.append(open, actions);
  syncTvUnit(unit, screen, binding);
  return unit;
}


function managementScreen() {
  return state.screens.find((item) => Number(item.id) === Number(managementDialogScreenId)) || null;
}

function updateManagementRuntime(screen = managementScreen()) {
  if (!screen || !managementDialog?.open) return;
  const binding = bindingForScreen(screen.id);
  const status = statusState(binding);
  const statusNode = managementDialog.querySelector('[data-tv-management-status]');
  if (statusNode) {
    statusNode.textContent = status.title;
    statusNode.className = `screen-tv-management-status is-${status.key}`;
  }
  const meta = managementDialog.querySelector('[data-tv-management-device]');
  if (meta) fillMeta(meta, screen, binding);
  const diagnostic = managementDialog.querySelector('[data-tv-management-diagnostic]');
  if (diagnostic) {
    const text = diagnosticText(binding);
    diagnostic.textContent = text || (binding ? 'Ошибок Player не зафиксировано.' : 'Телевизор ещё не подключён.');
    diagnostic.classList.toggle('is-warning', Boolean(text));
  }
  const connect = managementDialog.querySelector('[data-tv-management-connect]');
  const history = managementDialog.querySelector('[data-tv-management-connection-history]');
  if (history instanceof HTMLButtonElement) history.hidden = !binding;
  const unbind = managementDialog.querySelector('[data-tv-management-unbind]');
  if (connect instanceof HTMLAnchorElement) {
    connect.href = `/connect-tv?screen=${encodeURIComponent(screen.id)}`;
    connect.hidden = Boolean(binding);
  }
  if (unbind instanceof HTMLButtonElement) unbind.hidden = !binding;
}

function populateManagementForm(screen) {
  if (!managementDialog) return;
  managementDialog.querySelector('[data-tv-management-title]').textContent = `${tvLabel(screen)} · ${screen.name}`;
  managementDialog.querySelector('[data-tv-management-location]').textContent = screen.location_name || 'Торговая точка';
  managementDialog.querySelector('[data-tv-management-name]').value = screen.name || '';
  managementDialog.querySelector('[data-tv-management-resolution]').value = screen.resolution || '1920×1080';
  managementDialog.querySelector('[data-tv-management-content-status]').value = screen.status || 'draft';
  managementDialog.querySelector('[data-tv-management-active]').checked = screen.active !== false;
  const scene = managementDialog.querySelector('[data-tv-management-scene]');
  if (scene instanceof HTMLAnchorElement) scene.href = `/scene?screen=${screen.id}`;
}

function ensureManagementDialog() {
  if (managementDialog?.isConnected) return managementDialog;
  const dialog = document.createElement('dialog');
  dialog.className = 'screen-tv-management-dialog';
  dialog.innerHTML = `
    <form class="screen-tv-management-form" data-tv-management-form>
      <header class="screen-tv-management-head">
        <div>
          <p class="eyebrow">TV-СЕТЬ</p>
          <h2 data-tv-management-title>Управление ТВ</h2>
          <span class="screen-tv-management-status" data-tv-management-status></span>
        </div>
        <button class="screen-tv-management-close" type="button" aria-label="Закрыть">×</button>
      </header>
      <div class="screen-tv-management-grid">
        <section class="screen-tv-management-section">
          <div class="screen-tv-management-section-head">
            <div><p class="eyebrow">МОНИТОР</p><h3>Параметры</h3></div>
            <span data-tv-management-location></span>
          </div>
          <div class="screen-tv-management-fields">
            <label class="field"><span>Название</span><input data-tv-management-name maxlength="120" required /></label>
            <label class="field"><span>Разрешение</span><input data-tv-management-resolution maxlength="32" required /></label>
            <label class="field"><span>Статус контента</span><select data-tv-management-content-status><option value="draft">Черновик</option><option value="ready">Готово</option><option value="published">Опубликовано</option></select></label>
          </div>
          <label class="toggle-row screen-tv-management-toggle">
            <span><strong>Активен</strong><small>Разрешить доступ TV Player к этому монитору</small></span>
            <input data-tv-management-active type="checkbox" /><i aria-hidden="true"></i>
          </label>
        </section>
        <section class="screen-tv-management-section">
          <div class="screen-tv-management-section-head"><div><p class="eyebrow">УСТРОЙСТВО</p><h3>Связь и диагностика</h3></div></div>
          <div class="screen-tv-meta is-management" data-tv-management-device></div>
          <p class="screen-tv-management-diagnostic" data-tv-management-diagnostic></p>
          <div class="screen-tv-management-device-actions">
            <a class="button button-secondary" data-tv-management-connect href="/connect-tv">Подключить ТВ</a>
            <button class="button button-secondary" data-tv-management-connection-history type="button">Диагностика связи</button>
            <button class="button button-secondary screen-tv-unbind" data-tv-management-unbind type="button">Отвязать ТВ</button>
          </div>
        </section>
      </div>
      <div class="screen-tv-management-danger">
        <div><strong>Удаление монитора</strong><span>Удаляет монитор, его сцену и привязку физического ТВ.</span></div>
        <button class="button button-danger" data-tv-management-delete type="button">Удалить монитор</button>
      </div>
      <footer class="screen-tv-management-actions">
        <a class="button button-secondary" data-tv-management-scene href="/scene">Редактировать сцену</a>
        <button class="button button-secondary" data-tv-management-cancel type="button">Закрыть</button>
        <button class="button button-primary" data-tv-management-save type="submit">Сохранить</button>
      </footer>
    </form>`;

  const close = () => dialog.close();
  dialog.querySelector('.screen-tv-management-close')?.addEventListener('click', close);
  dialog.querySelector('[data-tv-management-cancel]')?.addEventListener('click', close);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) close(); });
  dialog.addEventListener('close', () => { managementDialogScreenId = null; });

  dialog.querySelector('[data-tv-management-form]')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const screen = managementScreen();
    const save = dialog.querySelector('[data-tv-management-save]');
    if (!screen || !(save instanceof HTMLButtonElement)) return;
    setPending(save, true, 'Сохраняем…');
    try {
      const saved = await api.put(`${API.screens}/${screen.id}`, {
        name: dialog.querySelector('[data-tv-management-name]').value.trim(),
        resolution: dialog.querySelector('[data-tv-management-resolution]').value.trim(),
        status: dialog.querySelector('[data-tv-management-content-status]').value,
        active: dialog.querySelector('[data-tv-management-active]').checked
      });
      state.screens = state.screens.map((item) => Number(item.id) === Number(saved.id) ? saved : item);
      renderScreens();
      setMessage('screens-message', `${tvLabel(saved)} сохранён.`, 'success');
      dialog.close();
    } catch (error) {
      setMessage('screens-message', error.message);
    } finally {
      setPending(save, false, 'Сохраняем…');
    }
  });

  dialog.querySelector('[data-tv-management-connection-history]')?.addEventListener('click', () => {
    const screen = managementScreen();
    if (screen && bindingForScreen(screen.id)) openTvConnectionDiagnostics(screen);
  });

  dialog.querySelector('[data-tv-management-unbind]')?.addEventListener('click', async () => {
    const screen = managementScreen();
    if (!screen) return;
    await unbindScreen(screen);
    updateManagementRuntime(managementScreen());
  });

  dialog.querySelector('[data-tv-management-delete]')?.addEventListener('click', async () => {
    const screen = managementScreen();
    if (!screen) return;
    if (await deleteScreen(screen)) dialog.close();
  });

  document.body.append(dialog);
  managementDialog = dialog;
  return dialog;
}

function openManagement(screen) {
  managementDialogScreenId = Number(screen.id);
  const dialog = ensureManagementDialog();
  populateManagementForm(screen);
  if (!dialog.open) dialog.showModal();
  updateManagementRuntime(screen);
}

function openRequestedManagement() {
  if (requestedManagementHandled) return;
  requestedManagementHandled = true;
  const requested = Number(new URLSearchParams(window.location.search).get('manage'));
  if (!Number.isInteger(requested) || requested < 1) return;
  const screen = state.screens.find((item) => Number(item.id) === requested);
  if (screen) openManagement(screen);
}

function createSourceSelect() {
  const select = document.createElement('select');
  select.className = 'screen-copy-source';
  select.setAttribute('aria-label', 'Образец нового монитора');
  select.append(new Option('Пустой монитор', ''));
  state.screens.forEach((screen) => {
    select.append(new Option(`По образцу: ${screen.location_name} · ${screen.name}`, String(screen.id)));
  });
  return select;
}

function clearPreviewRequestTimer() {
  if (previewRequestTimer) clearTimeout(previewRequestTimer);
  previewRequestTimer = null;
}

function updatePreviewRequestControl(binding) {
  const button = previewDialog?.querySelector('[data-tv-preview-request]');
  if (!(button instanceof HTMLButtonElement)) return;
  button.disabled = previewRequestInFlight || binding?.online !== true;
  button.textContent = previewRequestInFlight ? 'Запрашиваем…' : 'Запросить скриншот';
  button.title = !binding
    ? 'TV не подключён'
    : binding.online === true
      ? 'Запросить новый скриншот TV Player'
      : 'TV Player офлайн';
}

async function requestPreviewScreenshot() {
  const screenId = Number(previewDialogScreenId);
  if (!Number.isInteger(screenId) || screenId < 1 || previewRequestInFlight) return;
  const binding = bindingForScreen(screenId);
  if (binding?.online !== true) return;

  const previousUpdatedAt = String(binding.preview_updated_at || '');
  const status = previewDialog?.querySelector('[data-tv-preview-request-status]');
  previewRequestInFlight = true;
  if (status) status.textContent = 'Запрашиваем новый скриншот…';
  updatePreviewRequestControl(binding);

  try {
    await api.post(`${API.deviceBindings}/${screenId}/preview`, {});
    if (Number(previewDialogScreenId) !== screenId || !previewDialog?.open) {
      previewRequestInFlight = false;
      return;
    }
    if (status) status.textContent = 'Запрос отправлен TV Player.';
    clearPreviewRequestTimer();
    previewRequestTimer = setTimeout(async () => {
      previewRequestTimer = null;
      let refreshError = null;
      try {
        await refreshRuntimeStatus();
      } catch (error) {
        refreshError = error;
      }
      previewRequestInFlight = false;
      if (Number(previewDialogScreenId) !== screenId || !previewDialog?.open) return;
      const screen = state.screens.find((item) => Number(item.id) === screenId);
      if (screen) updatePreviewDialog(screen);
      const current = bindingForScreen(screenId);
      const updatedAt = String(current?.preview_updated_at || '');
      if (status) {
        status.textContent = refreshError
          ? refreshError.message
          : updatedAt && updatedAt !== previousUpdatedAt
            ? 'Скриншот обновлён.'
            : 'Запрос отправлен. Новый кадр ещё не получен.';
      }
    }, PREVIEW_REFRESH_DELAY_MS);
  } catch (error) {
    previewRequestInFlight = false;
    if (status) status.textContent = error.message;
    updatePreviewRequestControl(bindingForScreen(screenId));
  }
}

function ensurePreviewDialog() {
  if (previewDialog?.isConnected) return previewDialog;
  const dialog = document.createElement('dialog');
  dialog.className = 'screen-tv-preview-dialog';
  dialog.innerHTML = `
    <div class="screen-tv-preview-shell">
      <button class="screen-tv-preview-close" type="button" aria-label="Закрыть">×</button>
      <div class="screen-tv-preview-visual" data-tv-preview-visual></div>
      <div class="screen-tv-preview-info">
        <p class="eyebrow">TV PLAYER</p>
        <h2 data-tv-preview-title>TV</h2>
        <div class="screen-tv-meta is-dialog" data-tv-preview-meta></div>
        <button class="button button-secondary screen-tv-preview-request" data-tv-preview-request type="button">Запросить скриншот</button>
        <small class="screen-tv-preview-request-status" data-tv-preview-request-status aria-live="polite"></small>
      </div>
    </div>`;
  dialog.querySelector('.screen-tv-preview-close')?.addEventListener('click', () => dialog.close());
  dialog.querySelector('[data-tv-preview-request]')?.addEventListener('click', () => void requestPreviewScreenshot());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    previewDialogScreenId = null;
    previewRequestInFlight = false;
    clearPreviewRequestTimer();
  });
  document.body.append(dialog);
  previewDialog = dialog;
  return dialog;
}

function updatePreviewDialog(screen) {
  const dialog = ensurePreviewDialog();
  const binding = bindingForScreen(screen.id);
  const status = statusState(binding);
  dialog.querySelector('[data-tv-preview-title]').textContent = tvLabel(screen);
  const visual = dialog.querySelector('[data-tv-preview-visual]');
  const previewKey = String(binding?.preview_updated_at || '');
  const currentFace = visual?.querySelector('.screen-tv-face');
  if (visual && (visual.dataset.tvPreviewKey !== previewKey || !currentFace)) {
    visual.dataset.tvPreviewKey = previewKey;
    visual.replaceChildren(createTvFace(screen, binding, true));
  } else if (currentFace) {
    currentFace.classList.remove('is-unbound', 'is-online', 'is-offline');
    currentFace.classList.add(`is-${status.key}`);
    currentFace.classList.add('is-large');
  }
  fillRows(dialog.querySelector('[data-tv-preview-meta]'), previewMetaRows(screen, binding));
  updatePreviewRequestControl(binding);
}

function openPreview(screen) {
  previewDialogScreenId = Number(screen.id);
  const dialog = ensurePreviewDialog();
  const requestStatus = dialog.querySelector('[data-tv-preview-request-status]');
  if (requestStatus) requestStatus.textContent = '';
  updatePreviewDialog(screen);
  if (!dialog.open) dialog.showModal();
}

function refreshOpenPreview() {
  if (!previewDialogScreenId || !previewDialog?.open) return;
  const screen = state.screens.find((item) => Number(item.id) === Number(previewDialogScreenId));
  if (screen) updatePreviewDialog(screen);
}

function sortedLocations() {
  return sortLocationsByOperationalPriority(state.locations, state.screens, state.deviceBindings);
}

function reorderLocationGroups() {
  const list = document.querySelector('[data-screen-hierarchy]');
  if (!list) return;
  const groups = new Map([...list.querySelectorAll('[data-location-id]')]
    .map((group) => [Number(group.dataset.locationId), group]));
  for (const location of sortedLocations()) {
    const group = groups.get(Number(location.id));
    if (group) list.append(group);
  }
}

function renderScreens() {
  const list = document.querySelector('[data-screen-hierarchy]');
  const empty = document.querySelector('[data-screens-empty]');
  if (!list || !empty) return;
  const groups = sortedLocations().map((location) => {
    const group = document.createElement('article');
    group.className = 'screen-location-group';
    group.dataset.locationId = String(location.id);

    const header = document.createElement('header');
    header.className = 'screen-location-header';
    const title = document.createElement('div');
    title.className = 'screen-location-title';
    const heading = document.createElement('h2');
    heading.textContent = location.name;
    heading.title = location.name;
    const details = document.createElement('p');
    details.textContent = location.address || 'Адрес не указан';
    title.append(heading, details);

    const create = document.createElement('div');
    create.className = 'screen-create-control';
    const source = createSourceSelect();
    const add = makeButton('+ TV', '', () => void createScreenAtLocation(location, source.value));
    add.classList.add('screen-location-add');
    create.append(source, add);
    header.append(title, create);

    const screens = state.screens.filter((screen) => Number(screen.location_id) === Number(location.id));
    const items = document.createElement('div');
    items.className = 'screen-location-items';
    screens.forEach((screen) => items.append(createTvUnit(screen)));
    if (!screens.length) {
      const hint = document.createElement('p');
      hint.className = 'empty-state compact-empty';
      hint.textContent = 'Телевизоров пока нет.';
      items.append(hint);
    }
    group.append(header, items);
    return group;
  });
  list.replaceChildren(...groups);
  empty.classList.toggle('is-hidden', state.locations.length !== 0);
}

async function loadScreens({ measurePing = true } = {}) {
  const [locations, screens, bindings] = await Promise.all([
    api.get(API.locations),
    api.get(API.screens),
    requestBindings({ measurePing })
  ]);
  state.locations = locations;
  state.screens = screens;
  state.deviceBindings = bindings;
  renderScreens();
  refreshOpenPreview();
  openRequestedManagement();
  updateManagementRuntime(managementScreen());
}

async function refreshRuntimeStatus() {
  const bindings = await requestBindings({ measurePing: false });
  state.deviceBindings = bindings;
  document.querySelectorAll('[data-tv-unit][data-screen-id]').forEach((unit) => {
    const screen = state.screens.find((item) => Number(item.id) === Number(unit.dataset.screenId));
    if (screen) syncTvUnit(unit, screen, bindingForScreen(screen.id));
  });
  reorderLocationGroups();
  refreshOpenPreview();
  updateManagementRuntime(managementScreen());
}

async function unbindScreen(screen) {
  if (!window.confirm(`Отвязать телевизор от «${tvLabel(screen)}»? На ТВ снова появится экран подключения.`)) return false;
  try {
    await api.delete(`${API.deviceBindings}/${screen.id}`);
    pingByScreen.delete(Number(screen.id));
    setMessage('screens-message', `${tvLabel(screen)} отвязан.`, 'success');
    await loadScreens({ measurePing: false });
    return true;
  } catch (error) {
    setMessage('screens-message', error.message);
    return false;
  }
}

async function deleteScreen(screen) {
  const binding = bindingForScreen(screen.id);
  const warning = binding ? ' Подключённый ТВ также потеряет эту привязку.' : '';
  if (!window.confirm(`Удалить «${tvLabel(screen)}»?${warning}`)) return false;
  try {
    await api.delete(`${API.screens}/${screen.id}`);
    pingByScreen.delete(Number(screen.id));
    await loadScreens({ measurePing: false });
    return true;
  } catch (error) {
    setMessage('screens-message', error.message);
    return false;
  }
}

async function createScreenAtLocation(location, sourceId) {
  try {
    const payload = sourceId ? { source_screen_id: Number(sourceId) } : {};
    const screen = await api.post(`${API.locations}/${location.id}/screens`, payload);
    await loadScreens({ measurePing: false });
    const created = state.screens.find((item) => Number(item.id) === Number(screen.id));
    if (created) openManagement(created);
  } catch (error) {
    setMessage('screens-message', error.message);
  }
}

export function initialiseScreens() {
  if (!document.querySelector('[data-screen-hierarchy]')) return undefined;
  let disposed = false;
  const refreshButton = element('refresh-screens');
  const selfTestPeriod = element('self-test-period');
  const selfTestDownload = element('self-test-download');
  const updateSelfTestPeriod = () => {
    if (!selfTestPeriod || !selfTestDownload) return;
    selfTestDownload.href = '/api/device-admin/self-test?hours=' +
      encodeURIComponent(selfTestPeriod.value);
  };
  selfTestPeriod?.addEventListener('change', updateSelfTestPeriod);
  updateSelfTestPeriod();
  const fullRefresh = () => {
    if (disposed) return;
    void loadScreens({ measurePing: true }).catch ((error) => setMessage('screens-message', error.message));
  };
  refreshButton?.addEventListener('click', fullRefresh);
  fullRefresh();
  statusTimer = setInterval(() => {
    if (disposed || document.visibilityState === 'hidden') return;
    void refreshRuntimeStatus().catch (() => undefined);
  }, STATUS_REFRESH_MS);

  return {
    dispose() {
      disposed = true;
      if (statusTimer) clearInterval(statusTimer);
      statusTimer = null;
      clearPreviewRequestTimer();
      previewRequestInFlight = false;
      refreshButton?.removeEventListener('click', fullRefresh);
      selfTestPeriod?.removeEventListener('change', updateSelfTestPeriod);
      previewDialog?.close();
      previewDialog?.remove();
      previewDialog = null;
      previewDialogScreenId = null;
      managementDialog?.close();
      managementDialog?.remove();
      managementDialog = null;
      managementDialogScreenId = null;
      requestedManagementHandled = false;
      disposeTvConnectionDiagnostics();
    }
  };
}
