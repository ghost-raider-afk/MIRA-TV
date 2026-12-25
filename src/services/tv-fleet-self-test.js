import { buildConnectionSelfTest, validatedReportTimeZone, workHourWindows } from './tv-connection-self-test.js';

const CACHE_FAILURES = new Set([
  'cache.stage.failed', 'cache.commit.degraded', 'cache.persist.failed',
  'cache.restore.failed', 'state.rollback.previous', 'asset.preload.degraded'
]);
const CORRELATION_MS = 5 * 60_000;
const CROSS_SCREEN_WINDOW_MS = 2 * 60_000;

function inWindows(ms, windows) {
  return windows.some(([start, end]) => ms >= start && ms < end);
}
function formatLocal(ms, timeZone) {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).format(new Date(ms));
}
function safeLabel(value) {
  return String(value || 'Неизвестно').replace(/[\r\n\t\u0000-\u001f]/g, ' ').slice(0, 100);
}
function cacheFailure(event) {
  return CACHE_FAILURES.has(event.event_type) ||
    (event.event_type === 'sync.failed' &&
      ['critical-assets', 'prepare-assets', 'storage', 'cache'].includes(event.metadata?.phase));
}
function eventMs(event) {
  const recv = Date.parse(event.server_received_at);
  if (!Number.isFinite(recv)) return NaN;
  if (String(event.boot_id || '').startsWith('server-')) return recv;
  const device = Date.parse(event.device_timestamp);
  // A queued TV log can arrive much later. Ignore impossible device clocks.
  return Number.isFinite(device) && device <= recv + 300000 && device >= recv - 30 * 86400000
    ? device : recv;
}

export function buildFleetSelfTest({ units, since, until, timeZone, appVersion, generatedAt }) {
  const zone = validatedReportTimeZone(timeZone);
  const windows = workHourWindows(since, until, zone);
  const all = [...units].sort((a, b) =>
    String(a.binding?.location_name || '').localeCompare(String(b.binding?.location_name || ''), 'ru') ||
    Number(a.binding?.location_number || 0) - Number(b.binding?.location_number || 0));
  const offline = [];
  const cacheCases = [];
  let incomplete = 0;
  let cacheFaults = 0;
  let records = 0;
  for (const unit of all) {
    if (unit.truncated || unit.error) incomplete += 1;
    const relevant = (unit.events || []).filter((e) => {
      const ms = eventMs(e);
      return Number.isFinite(ms) && inWindows(ms, windows);
    });
    records += relevant.length;
    const serverEdges = (unit.events || []).filter((e) =>
      String(e.boot_id || '').startsWith('server-') &&
      (e.event_type === 'connection.online' || e.event_type === 'connection.offline')
    ).sort((a, b) => eventMs(a) - eventMs(b));
    // Include a server outage that started before 10:00 and is still active
    // when the trading day begins. The 10:00 boundary becomes its impact time.
    const failures = (unit.events || []).filter(cacheFailure);
    cacheFaults += relevant.filter(cacheFailure).length;
    let down = null;
    const impacted = [];
    for (const edge of serverEdges) {
      if (edge.event_type === 'connection.offline') {
        if (down) impacted.push([down, null]);
        down = edge;
      } else if (down) {
        impacted.push([down, edge]);
        down = null;
      }
    }
    if (down) impacted.push([down, null]);
    for (const [outage, recovery] of impacted) {
      const start = eventMs(outage);
      const finish = recovery ? eventMs(recovery) : Date.parse(until);
      if (!Number.isFinite(start) || !Number.isFinite(finish) || finish <= start) continue;
      const window = windows.find(([from, to]) => Math.max(start, from) < Math.min(finish, to));
      if (!window) continue;
      const at = Math.max(start, window[0]);
      offline.push({
        deviceId: Number(unit.binding.device_id),
        screenId: Number(unit.binding.screen_id),
        point: String(unit.binding.location_name || ''),
        at
      });
      const nearby = failures.filter((e) => Math.abs(eventMs(e) - start) <= CORRELATION_MS ||
        Math.abs(eventMs(e) - at) <= CORRELATION_MS);
      if (nearby.length) cacheCases.push({
        unit, at, events: nearby
      });
    }
  }

  const correlated = [], used = new Set();
  offline.sort((a, b) => a.at - b.at);
  for (let i = 0; i < offline.length; i++) {
    if (used.has(i)) continue;
    const batch = offline.filter((event, j) => {
      if (used.has(j) || event.at < offline[i].at || event.at - offline[i].at > CROSS_SCREEN_WINDOW_MS) return false;
      used.add(j);
      return true;
    });
    const screens = new Set(batch.map(x => x.screenId));
    if (screens.size > 1) correlated.push({
      time: batch[0].at, count: screens.size, locations: new Set(batch.map(x => x.point))
    });
  }

  const output = [
    'MIRA-TV SELF-TEST — ОБЩИЙ ОТЧЁТ ПО ВСЕМ ТОРГОВЫМ ТОЧКАМ И ТВ',
    '============================================================',
    `Сформирован: ${formatLocal(Date.parse(generatedAt),zone)} (${zone})`,
    `Версия MIRA-TV: ${safeLabel(appVersion)}`,
    `Период: ${formatLocal(Date.parse(since),zone)} — ${formatLocal(Date.parse(until),zone)}`,
    'Анализ: 10:00–22:00 по часовому поясу сайта MIRA-TV',
    'ВНИМАНИЕ: у торговых точек пока нет отдельного часового пояса; применяется системный часовой пояс сайта.',
    `Торговых точек: ${new Set(all.map(u=>u.binding.location_id)).size}`,
    `Телевизоров с действующей привязкой: ${all.length}`,
    `Событий в рабочее время: ${records}`,
    `Кэш/Local-first: диагностических событий сбоя: ${cacheFaults}`,
    `ТВ с неполным журналом/ошибкой чтения: ${incomplete}`,
    '',
    'СИСТЕМНЫЕ ЗАКОНОМЕРНОСТИ',
    `Групп отключений на нескольких ТВ в пределах двух минут: ${correlated.length}`
  ];
  if (!correlated.length) {
    output.push('Синхронных отключений нескольких ТВ в доступных серверных событиях не обнаружено.');
  }
  for (const entry of correlated) {
    output.push(
      `- ${formatLocal(entry.time,zone)} | ТВ: ${entry.count} | точек: ${entry.locations.size}`,
      entry.locations.size > 1
        ? '  Гипотеза: общий сервер / обратный прокси / внешний канал. Нужны серверные логи; причина не доказана.'
        : '  Гипотеза: общий сегмент сети точки, локальный роутер или сервер. Причина не доказана.'
    );
  }
  output.push('', 'ПРОВЕРКА ГИПОТЕЗЫ О ЛОКАЛЬНОМ КЭШЕ', `Совпадений сбоя Local-first с разрывом WebSocket (±5 минут): ${cacheCases.length}`);
  if (!cacheCases.length) {
    output.push('Прямых зарегистрированных совпадений нет. Это НЕ исключает сбой кэша, особенно при отсутствии локальных логов ТВ.');
  }
  for (const entry of cacheCases) {
    output.push(`- ${formatLocal(entry.at,zone)} | ${safeLabel(entry.unit.binding.location_name)} / ${safeLabel(entry.unit.binding.screen_name)} | ${entry.events.map(e=>safeLabel(e.event_type)).join(', ')}`);
  }
  output.push(
    '',
    'КАК ИНТЕРПРЕТИРОВАТЬ',
    '1. Серверный connection.offline означает прекращение WebSocket, но НЕ доказывает потерю интернета или причину у провайдера. Учитываются также отключения до 10:00, продолжающиеся в рабочие часы.',
    '2. HTTP fallback OK при отключённом WebSocket доказывает, что в этот момент у Player был рабочий HTTP до MIRA-TV.',
    '3. cache.stage.failed / cache.persist.failed / cache.commit.degraded подтверждают проблему локального кэша или хранения, но сами по себе не доказывают, что именно она разорвала WebSocket.',
    '4. Одновременные сбои на разных торговых точках — основание проверить сервер, Traefik и общий канал; для точной причины нужны их журналы.',
    '5. Пока ТВ не подключится и не выгрузит очередь, события устройства могут отсутствовать. При сбросе/очистке IndexedDB потерянные локальные записи недоступны.',
    '',
    'ПОДРОБНОСТИ ПО КАЖДОМУ ТВ'
  );
  for (const unit of all) {
    output.push(
      '',
      '------------------------------------------------------------------------',
      `ТОЧКА: ${safeLabel(unit.binding.location_name)} | ТВ: ${safeLabel(unit.binding.screen_name)} (ID ${Number(unit.binding.screen_id)})`,
      unit.error ? `ОШИБКА ЧТЕНИЯ ЛОГОВ: ${safeLabel(unit.error)}` : '',
      buildConnectionSelfTest({
        screen: {
          id: unit.binding.screen_id,
          name: unit.binding.screen_name,
          location_name: unit.binding.location_name
        },
        binding: unit.binding,
        events: unit.events || [],
        since, until, timeZone: zone, generatedAt,
        appVersion, online: unit.online === true, truncated: unit.truncated || Boolean(unit.error)
      })
    );
  }
  output.push('END FLEET SELF-TEST');
  return output.join('\r\n') + '\r\n';
}
