import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConnectionSelfTest, validatedReportTimeZone, workHourWindows } from '../src/services/tv-connection-self-test.js';
import { createPlayerTelemetryRepository } from '../src/db/player-telemetry.js';

const since = '2026-11-29T00:00:00.000Z';
const until = '2026-11-29T14:00:00.000Z';
const server = (kind, when, metadata = {}, seq = 1) => ({
  device_id: 9, boot_id: 'server-boot', seq, level: 'warn',
  event_type: 'connection.' + kind, server_received_at: when,
  device_timestamp: when, metadata
});
const player = (type, occurred, received, metadata = {}, seq = 1) => ({
  device_id: 9, boot_id: 'client-boot', seq, level: 'warn',
  event_type: type, server_received_at: received,
  device_timestamp: occurred, metadata
});
function report(events, overrides = {}) {
  return buildConnectionSelfTest({
    screen: { id: 4, name: 'ТВ 4', location_name: 'Магазин' },
    binding: { device_id: 9, model: 'Test TV' },
    events, since, until, timeZone: 'Asia/Vladivostok',
    generatedAt: until, appVersion: '1.18.28', online: true, ...overrides
  });
}

test('business hours are 10:00 inclusive and 22:00 exclusive in the configured site zone', () => {
  const ranges = workHourWindows(since, until, 'Asia/Vladivostok');
  assert.deepEqual(ranges, [[Date.parse(since), Date.parse('2026-11-29T12:00:00.000Z')]]);
  assert.throws(() => validatedReportTimeZone('Not/A_Real_Zone'), RangeError);
});

test('DST conversion uses the same local 10:00–22:00 on both sides of spring change', () => {
  const ranges = workHourWindows('2026-03-28T00:00:00Z', '2026-03-30T00:00:00Z', 'Europe/Amsterdam');
  const matched = ranges.filter(([a]) => a >= Date.parse('2026-03-28T00:00:00Z'));
  assert.ok(matched.some(([a, b]) => a === Date.parse('2026-03-28T09:00:00Z')
    && b === Date.parse('2026-03-28T21:00:00Z')));
  assert.ok(matched.some(([a, b]) => a === Date.parse('2026-03-29T08:00:00Z')
    && b === Date.parse('2026-03-29T20:00:00Z')));
});

test('self-test correlates server outage and delayed Player evidence without inventing ISP fault', () => {
  const result = report([
    server('offline', '2026-11-29T00:05:00Z', { cause: 'heartbeat_timeout', close_code: 1006 }, 1),
    player('connection.http_fallback_ok', '2026-11-29T00:06:00Z', '2026-11-29T00:30:00Z', { http: 'ok' }, 3),
    player('sync.failed', '2026-11-29T00:07:00Z', '2026-11-29T00:30:00Z', { message: 'fetch failed' }, 4),
    server('online', '2026-11-29T00:15:00Z', {}, 2)
  ]);
  assert.match(result, /Суммарное время без WebSocket в рабочие часы: 600 с/i);
  assert.match(result, /Успешная работа HTTP при отсутствии WebSocket: 1 свидетельств/);
  assert.match(result, /Ошибки синхронизации: 1/);
  assert.match(result, /Нет ответа на heartbeat/);
  assert.match(result, /HTTP работал без WebSocket: зафиксировано Player/);
  assert.match(result, /Player.*connection.http_fallback_ok.*время: TV/);
  assert.doesNotMatch(result, /ПОДТВЕРЖДЕНО: виноват провайдер/);
});

test('crossing the 22:00 boundary counts only working minutes, not after hours', () => {
  const result = report([
    server('offline', '2026-11-29T11:58:00Z', { cause: 'transport_closed' }, 1),
    server('online', '2026-11-29T12:10:00Z', {}, 2)
  ]);
  assert.match(result, /суммарное время без WebSocket в рабочие часы: 120 с/i);
  assert.match(result, /Продолжительность внутри 10:00–22:00: 120 с/);
});

test('an outage beginning before opening time still counts the portion after 10:00', () => {
  const result = report([
    server('offline', '2026-11-28T23:58:00Z', { cause: 'transport_closed' }, 1),
    server('online', '2026-11-29T00:10:00Z', {}, 2)
  ]);
  assert.match(result, /суммарное время без WebSocket в рабочие часы: 600 с/i);
  assert.match(result, /Отрезков недоступности WebSocket, затрагивающих рабочие часы: 1/);
});

test('overnight-only events are not included in the business-hours incident count', () => {
  const result = report([
    server('offline', '2026-11-29T12:05:00Z', {}, 1),
    server('online', '2026-11-29T12:30:00Z', {}, 2)
  ]);
  assert.match(result, /Отрезков недоступности WebSocket, затрагивающих рабочие часы: 0/);
  assert.doesNotMatch(result, /1\. Начало:/);
});

test('server shutdown is labelled confirmed service shutdown, not ISP issue', () => {
  const result = report([
    server('offline', '2026-11-29T00:05:00Z', { cause: 'server_shutdown' }, 1),
    server('online', '2026-11-29T00:06:00Z', {}, 2)
  ]);
  assert.match(result, /ПОДТВЕРЖДЕНО: остановка сервера/);
  assert.match(result, /Из них с нештатным\/неясным завершением: 0/);
});

test('missing reconnection and truncated history are explicitly marked incomplete', () => {
  const result = report([server('offline', '2026-11-29T00:05:00Z', {}, 1)],
    { truncated: true });
  assert.match(result, /Продолжительность внутри 10:00–22:00: НЕИЗВЕСТНА/);
  assert.match(result, /Ограничение выгрузки: ДА, журнал обрезан/);
  assert.match(result, /Суммарное время без WebSocket в рабочие часы: 0 с/i);
});

test('report renders curated metadata as one safe line, excluding untrusted secrets', () => {
  const result = report([
    server('offline', '2026-11-29T00:05:00Z', {
      cause: 'heartbeat_timeout', reason: 'line1\nline2',
      authorization: 'should-never-be-printed', password: 'private'
    }, 1),
    server('online', '2026-11-29T00:06:00Z', {}, 2)
  ]);
  assert.match(result, /reason=line1 line2/);
  assert.doesNotMatch(result, /should-never-be-printed|private/);
});

test('self-test repository queries on demand with a hard event limit and no database mutation', async () => {
  const queries = [];
  const store = createPlayerTelemetryRepository({
    async query(sql, args) {
      queries.push({ sql, args });
      return { rows: [] };
    }
  });
  const result = await store.getDeviceSelfTestEvents(9, { since, until, limit: 10_000 });
  assert.deepEqual(result, { events: [], truncated: false });
  assert.equal(queries.length, 2, 'include the connection edge before the requested period');
  assert.match(queries[0].sql, /FROM tv_player_logs/);
  assert.match(queries[0].sql, /WHERE device_id = \$1/);
  assert.match(queries[0].sql, /ORDER BY server_received_at DESC/);
  assert.match(queries[1].sql, /event_type IN \('connection.offline', 'connection.online'\)/);
  assert.ok(queries.every(({ sql }) => !/DELETE|UPDATE|INSERT/i.test(sql)));
  assert.equal(queries[0].args[3], 6001);
  await assert.rejects(() => store.getDeviceSelfTestEvents(9, { since, until: '2027-01-30T00:00:00Z' }));
});
