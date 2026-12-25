import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFleetSelfTest } from '../src/services/tv-fleet-self-test.js';

const since = '2026-11-29T00:00:00Z';
const until = '2026-11-29T14:00:00Z';
function event(type, date, boot = 'server-1', metadata = {}) {
  return {
    event_type: type, boot_id: boot, seq: 1,
    server_received_at: date, device_timestamp: date,
    level: 'warn', metadata
  };
}
function unit(screenId, locationName, events) {
  return {
    binding: {
      device_id: screenId, screen_id: screenId, location_id: locationName === 'Центр' ? 1 : 2,
      screen_name: 'ТВ ' + screenId, location_name: locationName, location_number: screenId
    },
    events, online: true, truncated: false
  };
}
function build(units) {
  return buildFleetSelfTest({
    units, since, until, timeZone: 'Asia/Vladivostok',
    generatedAt: until, appVersion: '1.18.28'
  });
}
test('correlates two TVs at different locations without claiming router or ISP guilt', () => {
  const text = build([
    unit(2, 'Центр', [
      event('connection.offline', '2026-11-29T00:05:00Z'),
      event('connection.online', '2026-11-29T00:10:00Z')
    ]),
    unit(4, 'Северная', [
      event('connection.offline', '2026-11-29T00:05:50Z'),
      event('connection.online', '2026-11-29T00:10:50Z')
    ])
  ]);
  assert.match(text, /Групп отключений на нескольких ТВ в пределах двух минут: 1/);
  assert.match(text, /ТВ: 2 \| точек: 2/);
  assert.match(text, /Нужны серверные логи; причина не доказана/);
  assert.doesNotMatch(text, /ПОДТВЕРЖДЕНО: проблема провайдера/);
});

test('a cache failure before opening is included as diagnostic context for an in-hours outage', () => {
  const text = build([unit(2, 'Центр', [
    event('cache.stage.failed', '2026-11-28T23:59:30Z', 'client-1', { phase: 'critical-assets' }),
    event('connection.offline', '2026-11-28T23:59:55Z'),
    event('connection.online', '2026-11-29T00:10:00Z')
  ])]);
  assert.match(text, /Совпадений сбоя Local-first с разрывом WebSocket \(±5 минут\): 1/);
  assert.match(text, /суммарное время без WebSocket в рабочие часы: 600 с/i);
  assert.match(text, /ТЕХНИЧЕСКИЙ КОНТЕКСТ ВНЕ РАБОЧИХ ЧАСОВ/);
  assert.match(text, /cache.stage.failed/);
});

test('a cache-only failure cannot be classified as an Internet outage', () => {
  const text = build([unit(2, 'Центр', [
    event('cache.persist.failed', '2026-11-29T00:05:00Z', 'client-1', { phase: 'persist-local-first' })
  ])]);
  assert.match(text, /Кэш\/Local-first: диагностических событий сбоя: 1/);
  assert.match(text, /Групп отключений на нескольких ТВ в пределах двух минут: 0/);
  assert.match(text, /Отрезков недоступности WebSocket, затрагивающих рабочие часы: 0/);
});
