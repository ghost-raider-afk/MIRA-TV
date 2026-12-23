// On-demand connection report: reuse stored Player/server events, never probe TVs
// or infer an ISP/router fault from a WebSocket disconnect alone.
const WINDOW_START_HOUR = 10;
const WINDOW_END_HOUR = 22;
const KEYS = Object.freeze([
  'cause', 'close_code', 'code', 'reason', 'was_clean', 'uptime_ms',
  'kind', 'phase', 'message', 'http', 'websocket', 'local_first',
  'assets', 'duration_ms', 'revision', 'navigator_online',
  'visibility_state', 'sw_controller', 'cache_stage_in_progress',
  'cache_persist_in_progress', 'sync_in_progress', 'last_http_ok_at'
]);
const SERVER_EVENT = (entry) =>
  String(entry.boot_id || '').startsWith('server-') &&
  String(entry.event_type || '').startsWith('connection.');

function formatter(timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
}

export function validatedReportTimeZone(value) {
  const name = String(value || '').trim();
  if (!name) throw new RangeError('Часовой пояс MIRA-TV не настроен.');
  // Reject invalid IANA names instead of silently shifting business hours to UTC.
  formatter(name).format(new Date());
  return name;
}

function zonedParts(time, format) {
  return Object.fromEntries(
    format.formatToParts(new Date(time))
      .filter((entry) => entry.type !== 'literal')
      .map((entry) => [entry.type, Number(entry.value)])
  );
}

function offsetMs(time, format) {
  const p = zonedParts(time, format);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
    - Math.floor(time / 1000) * 1000;
}

function localHourToInstant(day, hour, format) {
  const desired = Date.UTC(day.year, day.month - 1, day.day, hour);
  let current = desired;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = desired - offsetMs(current, format);
    if (next === current) break;
    current = next;
  }
  return current;
}

export function workHourWindows(since, until, timeZone) {
  const start = Date.parse(since), end = Date.parse(until);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 32 * 86400000) {
    throw new RangeError('Период диагностики некорректен.');
  }
  const format = formatter(validatedReportTimeZone(timeZone));
  const windows = [], days = new Set();
  for (let cursor = Math.floor(start / 86400000) * 86400000 - 2 * 86400000;
       cursor <= end + 2 * 86400000; cursor += 86400000) {
    const z = zonedParts(cursor, format);
    const key = `${z.year}-${z.month}-${z.day}`;
    if (days.has(key)) continue;
    days.add(key);
    const from = localHourToInstant(z, WINDOW_START_HOUR, format);
    const to = localHourToInstant(z, WINDOW_END_HOUR, format);
    if (to > start && from < end) windows.push([Math.max(from, start), Math.min(to, end)]);
  }
  return windows.sort((a, b) => a[0] - b[0]);
}

function included(ms, windows) {
  return windows.some(([start, end]) => ms >= start && ms < end);
}

function overlapMs(start, end, windows) {
  return windows.reduce((total, [from, to]) =>
    total + Math.max(0, Math.min(end, to) - Math.max(start, from)), 0);
}

function eventTime(entry) {
  const received = Date.parse(entry.server_received_at);
  if (SERVER_EVENT(entry)) return { ms: received, clock: 'server' };
  const device = Date.parse(entry.device_timestamp);
  // Device clocks can be wrong and queued logs may arrive hours after an outage.
  if (Number.isFinite(device) && device <= received + 5 * 60000 &&
      device >= received - 30 * 86400000) {
    return { ms: device, clock: 'TV' };
  }
  return { ms: received, clock: 'server (TV clock unavailable/unreliable)' };
}

function sanitized(value, maxLength = 180) {
  return String(value ?? '')
    .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ')
    .slice(0, maxLength);
}

function technicalDetails(entry) {
  const data = entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {};
  return KEYS.filter((key) => Object.hasOwn(data, key))
    .map((key) => `${key}=${sanitized(data[key])}`).join(', ');
}

function reason(entry) {
  const cause = entry.metadata?.cause;
  switch (cause) {
    case 'server_shutdown':
      return { verdict: 'ПОДТВЕРЖДЕНО: остановка сервера', operational: false };
    case 'admin_revoked':
    case 'admin_unbind':
      return { verdict: 'ПОДТВЕРЖДЕНО: отключение администратором', operational: false };
    case 'normal_close':
      return { verdict: 'Штатное закрытие WebSocket (не подтверждает сетевую аварию)', operational: false };
    case 'heartbeat_timeout':
      return { verdict: 'Нет ответа на heartbeat: возможен обрыв сети, зависание браузера или перегрузка ТВ', operational: true };
    case 'heartbeat_send_failed':
      return { verdict: 'Сервер не смог отправить heartbeat; причина транспорта не подтверждена', operational: true };
    default:
      return { verdict: 'Транспорт WebSocket разорван; точная причина (TV/сеть/прокси/сервер) неизвестна', operational: true };
  }
}

function timeString(ms, formatterInstance) {
  return Number.isFinite(ms) ? formatterInstance.format(new Date(ms)) : 'нет данных';
}

function label(entry) {
  return SERVER_EVENT(entry) ? 'Сервер' : 'Player';
}

export function buildConnectionSelfTest({
  screen, binding, events, since, until, timeZone, generatedAt = new Date().toISOString(),
  online = false, truncated = false, appVersion = ''
}) {
  const zone = validatedReportTimeZone(timeZone);
  const localFormat = formatter(zone);
  const windows = workHourWindows(since, until, zone);
  const end = Date.parse(until);
  const annotated = (events || []).map((entry) => {
    const clock = eventTime(entry);
    return { ...entry, at: clock.ms, clock: clock.clock };
  }).filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => a.at - b.at || Number(a.seq || 0) - Number(b.seq || 0));
  const workingEvents = annotated.filter((event) => included(event.at, windows));
  const serverEvents = annotated.filter(SERVER_EVENT);
  const incidents = [];

  // Correlate only server-originated connection edges. Player log delivery
  // is asynchronous and must never be treated as an exact outage endpoint.
  let pending = null;
  for (const event of serverEvents) {
    if (event.event_type === 'connection.offline') {
      if (pending) incidents.push({ start: pending, finish: null, gap: true });
      pending = event;
    } else if (event.event_type === 'connection.online' && pending) {
      incidents.push({ start: pending, finish: event, gap: false });
      pending = null;
    }
  }
  if (pending) incidents.push({ start: pending, finish: null, gap: true });

  const impacted = incidents.map((incident) => ({
    ...incident,
    durationMs: incident.finish
      ? overlapMs(incident.start.at, incident.finish.at, windows)
      : null,
    intersects: incident.finish
      ? overlapMs(incident.start.at, incident.finish.at, windows) > 0
      : windows.some(([from, to]) => incident.start.at < to && end > from)
  })).filter((incident) => incident.intersects);

  const suspicious = impacted.filter(({ start }) => reason(start).operational);
  const confirmedEnds = impacted.filter(({ durationMs }) => durationMs !== null);
  const fallback = workingEvents.filter((e) => e.event_type === 'connection.http_fallback_ok');
  const failures = workingEvents.filter((e) => e.event_type === 'sync.failed');
  const timestampUncertainty = workingEvents.filter((e) => e.clock.startsWith('server ('));
  // Keep the journal 24/7. Include relevant pre/post-incident evidence even
  // when it falls outside operational hours; do not count that time as downtime.
  const contextEvents = annotated.filter((event) =>
    !included(event.at, windows) && impacted.some(({ start, finish }) =>
      Math.abs(event.at - start.at) <= 30 * 60000 ||
      (finish && Math.abs(event.at - finish.at) <= 30 * 60000)
    )
  );
  const lines = [
    'MIRA-TV SELF-TEST / ДИАГНОСТИКА СВЯЗИ',
    '====================================',
    `Сформирован: ${timeString(Date.parse(generatedAt), localFormat)} (${zone})`,
    `Версия MIRA-TV: ${sanitized(appVersion || 'не указана')}`,
    `Торговая точка: ${sanitized(screen.location_name || binding.location_name || 'неизвестна')}`,
    `Монитор: ${sanitized(screen.name || binding.screen_name || 'неизвестен')} (ID ${Number(screen.id)})`,
    `TV: ${sanitized(binding.manufacturer || 'неизвестен')} / ${sanitized(binding.model || 'неизвестна')} (device ID ${Number(binding.device_id)})`,
    `Часовой пояс: ${zone} (настройки сайта MIRA-TV)`,
    'Анализируемые рабочие часы: 10:00 включительно — 22:00 исключительно',
    `Период данных: ${timeString(Date.parse(since), localFormat)} — ${timeString(end, localFormat)}`,
    `Состояние WebSocket при экспорте: ${online ? 'онлайн' : 'офлайн'}`,
    '',
    'СВОДКА',
    `Отрезков недоступности WebSocket, затрагивающих рабочие часы: ${impacted.length}`,
    `Из них с нештатным/неясным завершением: ${suspicious.length}`,
    `Из них с известными обеими границами: ${confirmedEnds.length}`,
    `Подтверждённое суммарное время без WebSocket в рабочие часы: ${Math.round(confirmedEnds.reduce((sum, item) => sum + item.durationMs, 0) / 1000)} с (неполные интервалы не включены)`,
    `Успешная работа HTTP при отсутствии WebSocket: ${fallback.length} свидетельств`,
    `Ошибки синхронизации: ${failures.length}`,
    `Ошибки Local-first/Cache: ${workingEvents.filter(e => /^cache\\..*(failed|degraded)$/.test(e.event_type)).length}`,
    `Этапы подготовки кэша: ${workingEvents.filter(e => e.event_type === 'cache.stage.started').length}`,
    `Событий в рабочие часы: ${workingEvents.length}`,
    `Событий вне графика, связанных с инцидентами (±30 мин): ${contextEvents.length}`,
    `Время Player недостоверно в ${timestampUncertainty.length} событии(ях), использовано время получения сервером.`,
    `Ограничение выгрузки: ${truncated ? 'ДА, журнал обрезан; выводы неполные' : 'нет'}`,
    '',
    'ИНЦИДЕНТЫ СВЯЗИ В РАБОЧЕЕ ВРЕМЯ'
  ];

  if (!impacted.length) {
    lines.push('Нет подтверждённых сервером интервалов отключения в выбранное время.');
  }
  impacted.forEach((incident, index) => {
    const { start, finish, durationMs } = incident;
    const verdict = reason(start);
    const matchingFallback = fallback.some((e) => e.at >= start.at - 120000 &&
      e.at <= (finish?.at ?? end) + 120000);
    const matchingFailures = failures.filter((e) => e.at >= start.at - 120000 &&
      e.at <= (finish?.at ?? end) + 120000);
    lines.push(
      `\n${index + 1}. Начало: ${timeString(start.at, localFormat)} (${zone})`,
      `   Восстановление: ${finish ? timeString(finish.at, localFormat) : 'не зафиксировано'}`,
      `   Продолжительность внутри 10:00–22:00: ${durationMs === null ? 'НЕИЗВЕСТНА' : Math.round(durationMs / 1000) + ' с'}`,
      `   Заключение: ${verdict.verdict}`,
      `   HTTP работал без WebSocket: ${matchingFallback ? 'зафиксировано Player' : 'нет свидетельства (не означает отказ HTTP)'}`,
      `   Ошибок синхронизации рядом: ${matchingFailures.length}`,
      `   Сервер: ${technicalDetails(start) || 'нет дополнительных данных'}`
    );
  });

  lines.push('', 'ХРОНОЛОГИЯ СОБЫТИЙ В РАБОЧЕЕ ВРЕМЯ');
  if (!workingEvents.length) lines.push('События отсутствуют в доступном журнале.');
  for (const event of workingEvents) {
    const details = technicalDetails(event);
    lines.push(
      `[${timeString(event.at, localFormat)}] [${label(event)}] [${sanitized(event.level)}] ${sanitized(event.event_type)}` +
      ` | время: ${event.clock}` +
      (details ? ` | ${details}` : '')
    );
  }
  lines.push('', 'ТЕХНИЧЕСКИЙ КОНТЕКСТ ВНЕ РАБОЧИХ ЧАСОВ (±30 МИНУТ ОТ ИНЦИДЕНТА)');
  if (!contextEvents.length) lines.push('Дополнительных событий нет.');
  for (const event of contextEvents) {
    const details = technicalDetails(event);
    lines.push(
      `[${timeString(event.at, localFormat)}] [${label(event)}] [${sanitized(event.level)}] ${sanitized(event.event_type)}` +
      ` | время: ${event.clock}` +
      (details ? ` | ${details}` : '')
    );
  }
  lines.push(
    '',
    'ОГРАНИЧЕНИЯ И ДОКАЗАТЕЛЬНОСТЬ',
    'Отключение WebSocket не тождественно потере интернета. Серверный heartbeat указывает на отсутствие ответа, но не определяет, виноваты ли роутер, провайдер, прокси или Android TV.',
    'Время серверных событий достовернее времени Player. События Player могут поступить с задержкой после восстановления HTTP; неверные часы ТВ снижают точность хронологии.',
    'Упавший/перезапущенный без штатного завершения сервер может не записать событие отключения. Пробелы в журнале не доказывают, что связь не прерывалась.',
    'Длительности указаны только для парных серверных отключений/подключений. Данные ограничены сроком хранения журнала, выбранным периодом и отметкой обрезки.',
    'Для установления причины на стороне маршрутизатора/провайдера нужны журналы роутера, DNS, Traefik и показатели сети за те же минуты.',
    '',
    'END SELF-TEST'
  );
  return lines.join('\r\n') + '\r\n';
}
