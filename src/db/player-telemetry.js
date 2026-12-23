import { isoNow } from './helpers.js';
import { ValidationError } from '../shared/errors.js';

function deviceIds(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0))];
}

function readConnectionCursor(value) {
  if (!value) return null;
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ValidationError('Некорректный указатель журнала связи.');
  }
  try {
    const data = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(data) || data.length !== 3 ||
      !Number.isFinite(Date.parse(data[0])) ||
      typeof data[1] !== 'string' || data[1].length > 64 ||
      !Number.isSafeInteger(data[2]) || data[2] < 1) throw new Error('Invalid connection cursor');
    return data;
  } catch {
    throw new ValidationError('Некорректный указатель журнала связи.');
  }
}

function rowMetadata(row) {
  let metadata = {};
  try {
    metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata || '{}') : (row.metadata || {});
  } catch {}
  return {
    device_id: Number(row.device_id),
    boot_id: row.boot_id,
    seq: Number(row.seq),
    level: row.level,
    event_type: row.event_type,
    context_revision: row.context_revision || '',
    device_timestamp: row.device_timestamp || null,
    server_received_at: row.server_received_at,
    metadata
  };
}

export function createPlayerTelemetryRepository(pool) {
  return Object.freeze({
    async insertPlayerLogBatch(deviceId, bootId, events) {
      if (!events.length) return 0;
      const receivedAt = isoNow();
      const params = [deviceId, bootId, receivedAt];
      let acceptedThrough = 0;
      // The public API already bounds the batch to at most 500 events.
      // Keep one INSERT atomic and parameterized; duplicate delivery is safe.
      const values = events.map((event) => {
        const offset = params.length;
        params.push(event.seq, event.device_timestamp || null, event.level,
          event.type, event.revision || '', JSON.stringify(event.data || {}));
        acceptedThrough = Math.max(acceptedThrough, event.seq);
        return '($1, $2, $' + (offset + 1) + ', $' + (offset + 2) + ', $3, $' +
          (offset + 3) + ', $' + (offset + 4) + ', $' + (offset + 5) + ', $' + (offset + 6) + ')';
      });
      await pool.query(
        `INSERT INTO tv_player_logs
           (device_id, boot_id, seq, device_timestamp, server_received_at, level, event_type, context_revision, metadata)
         VALUES ${values.join(',\n         ')}
         ON CONFLICT (device_id, boot_id, seq) DO NOTHING`,
        params
      );
      return acceptedThrough;
    },

    async listLatestPlayerLogsByDeviceIds(deviceIdsValue) {
      const ids = deviceIds(deviceIdsValue);
      if (!ids.length) return [];
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (device_id)
                device_id, boot_id, seq, level, event_type, context_revision, server_received_at, metadata
           FROM tv_player_logs
          WHERE device_id = ANY($1::bigint[])
            AND event_type <> 'fullscreen.state'
            AND event_type NOT LIKE 'connection.%'
          ORDER BY device_id, server_received_at DESC, seq DESC`,
        [ids]
      );
      return rows.map(rowMetadata);
    },

    async listLatestPlayerFullscreenByDeviceIds(deviceIdsValue) {
      const ids = deviceIds(deviceIdsValue);
      if (!ids.length) return [];
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (device_id)
                device_id, boot_id, seq, level, event_type, context_revision, server_received_at, metadata
           FROM tv_player_logs
          WHERE device_id = ANY($1::bigint[])
            AND event_type = 'fullscreen.state'
          ORDER BY device_id, server_received_at DESC, seq DESC`,
        [ids]
      );
      return rows.map(rowMetadata);
    },

    async getDeviceSelfTestEvents(deviceId, { since, until, limit = 6000 } = {}) {
      const id = Number(deviceId);
      const start = Date.parse(since);
      const end = Date.parse(until);
      if (!Number.isSafeInteger(id) || id < 1 ||
          !Number.isFinite(start) || !Number.isFinite(end) || end < start ||
          end - start > 32 * 86400000) {
        throw new ValidationError('Некорректный диапазон отчёта связи.');
      }
      const max = Math.min(6000, Math.max(100, Number(limit) || 6000));
      // Export is read-only and bounded. Unlike the UI CSV, it reads the
      // complete selected period (subject to explicit truncation), not just
      // pages already opened by the administrator.
      const { rows } = await pool.query(
        `SELECT device_id, boot_id, seq, device_timestamp, server_received_at,
                level, event_type, context_revision, metadata
           FROM tv_player_logs
          WHERE device_id = $1 AND server_received_at >= $2::timestamptz
            AND server_received_at <= $3::timestamptz
            AND (event_type LIKE 'connection.%'
                 OR event_type LIKE 'websocket.%'
                 OR event_type LIKE 'sync.%'
                 OR event_type LIKE 'cache.%'
                 OR event_type LIKE 'state.%'
                 OR event_type LIKE 'network.%'
                 OR event_type LIKE 'asset.preload.%'
                 OR level <> 'info')
          ORDER BY server_received_at DESC, boot_id DESC, seq DESC
          LIMIT $4`,
        [id, since, until, max + 1]
      );
      // Include the last known server-side connection edge before the range,
      // otherwise a TV disconnected before 10:00 and recovered at 10:15
      // would appear online for the whole business interval.
      const prior = await pool.query(
        `SELECT device_id, boot_id, seq, device_timestamp, server_received_at,
                level, event_type, context_revision, metadata
           FROM tv_player_logs
          WHERE device_id = $1 AND server_received_at < $2::timestamptz
            AND boot_id LIKE 'server-%'
            AND event_type IN ('connection.offline', 'connection.online')
          ORDER BY server_received_at DESC, boot_id DESC, seq DESC
          LIMIT 1`,
        [id, since]
      );
      return {
        events: [...prior.rows.map(rowMetadata), ...rows.slice(0, max).map(rowMetadata).reverse()],
        truncated: rows.length > max
      };
    },

    async getDeviceConnectionHistory(deviceId, { since, limit = 150, cursor = '' } = {}) {
      const id = Number(deviceId);
      if (!Number.isSafeInteger(id) || id < 1 || !Number.isFinite(Date.parse(since))) {
        throw new ValidationError('Некорректные параметры журнала связи.');
      }
      const pageSize = Math.max(1, Math.min(200, Number(limit) || 150));
      const boundary = readConnectionCursor(cursor);
      const args = [id, since];
      let before = '';
      if (boundary) {
        args.push(...boundary);
        before = 'AND (server_received_at, boot_id, seq) < ($3::timestamptz, $4::text, $5::bigint)';
      }
      args.push(pageSize + 1);
      const [page, summary] = await Promise.all([
        pool.query(
          `SELECT device_id, boot_id, seq, device_timestamp, server_received_at,
                  level, event_type, context_revision, metadata
             FROM tv_player_logs
            WHERE device_id = $1 AND server_received_at >= $2::timestamptz
              ${before}
            ORDER BY server_received_at DESC, boot_id DESC, seq DESC
            LIMIT ${boundary ? '$6' : '$3'}`,
          args
        ),
        pool.query(
          `SELECT COUNT(*)::int AS outages
             FROM tv_player_logs
            WHERE device_id = $1 AND server_received_at >= $2::timestamptz
              AND event_type = 'connection.offline'`,
          [id, since]
        )
      ]);
      const rows = page.rows.slice(0, pageSize);
      const last = rows.at(-1);
      const nextCursor = page.rows.length > pageSize && last
        ? Buffer.from(JSON.stringify([new Date(last.server_received_at).toISOString(), last.boot_id, Number(last.seq)])).toString('base64url')
        : null;
      return {
        events: rows.map(rowMetadata),
        outages: Number(summary.rows[0]?.outages) || 0,
        next_cursor: nextCursor
      };
    },

    async prunePlayerLogs(retentionDays) {
      const { rowCount } = await pool.query(
        `DELETE FROM tv_player_logs
          WHERE server_received_at < NOW() - ($1::int * INTERVAL '1 day')`,
        [retentionDays]
      );
      return rowCount;
    }
  });
}
