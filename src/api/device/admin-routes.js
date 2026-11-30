import crypto from 'node:crypto';
import express from 'express';
import { positiveId } from '../../contracts/input.js';
import { parseReserveCode, parseScanPayload, tokenHash } from '../../services/device-session-service.js';
import { activity, conflict, notFound } from '../helpers.js';
import { buildFleetSelfTest } from '../../services/tv-fleet-self-test.js';

function activationId(value) {
  const id = String(value || '').trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

function activationSummary(record) {
  return {
    activation_id: record.id,
    status: record.status,
    expires_at: record.expires_at,
    user_agent: record.user_agent || '',
    remote_address: record.remote_address || ''
  };
}

// Capture the identity at the time of the operation, not from today's
// screen/location mapping when an old journal entry is displayed.
function screenActivity(store, request, screen, entry) {
  const locationName = String(screen.location_name || '').trim();
  return activity(store, request, {
    ...entry,
    entity_type:'screen',
    entity_id:screen.id,
    message:entry.message + ' Точка: ' + (locationName || 'не определена') + '. ID монитора: ' + screen.id + '.',
    metadata:{
      ...entry.metadata,
      screen_name:screen.name || '',
      location_id:screen.location_id ?? null,
      location_name:locationName || null
    }
  });
}

export function createDeviceAdminRouter({ store, realtime, config }) {
  const router = express.Router();

  router.post('/resolve', async (request, response) => {
    const scanToken = parseScanPayload(request.body?.scan_payload);
    const reserveCode = parseReserveCode(request.body?.reserve_code);
    if ((scanToken ? 1 : 0) + (reserveCode ? 1 : 0) !== 1) {
      return response.status(400).json({ error: 'Передайте QR-код или один 6-значный резервный код.' });
    }

    const activation = scanToken
      ? await store.getDeviceActivationByScanTokenHash(tokenHash(scanToken))
      : await store.getDeviceActivationByReserveCodeHash(tokenHash(reserveCode));
    if (!activation) throw notFound('Заявка подключения не найдена или уже истекла.');
    return response.json(activationSummary(activation));
  });

  router.post('/authorize', async (request, response) => {
    const id = activationId(request.body?.activation_id);
    if (!id) return response.status(400).json({ error: 'Некорректная заявка подключения.' });
    const screenId = positiveId(request.body?.screen_id, 'screen_id');
    const replaceExisting = request.body?.replace_existing === true;

    const result = await store.transaction(async (tx) => {
      const activation = await tx.getDeviceActivation(id, { lock: true });
      if (!activation) throw notFound('Заявка подключения не найдена.');
      if (Date.parse(activation.expires_at) <= Date.now()) throw conflict('Срок действия кода подключения истёк.');
      if (activation.status === 'consumed') throw conflict('Этот код уже использован для подключения телевизора.');
      if (activation.status === 'approved') {
        if (activation.approved_screen_id !== screenId) throw conflict('Этот код уже подтверждён для другого монитора.');
        return { activation, screen: await tx.getScreen(screenId), replacesExisting: false };
      }

      const screen = await tx.getScreen(screenId);
      if (!screen || screen.active === false) throw notFound('Активный монитор не найден.');

      const binding = await tx.getActiveDeviceBindingByScreen(screenId, { lock: true });
      const samePhysicalTv = binding && activation.device_key && binding.device_key === activation.device_key;
      if (binding && !samePhysicalTv && !replaceExisting) {
        throw conflict('К этому монитору уже подключён другой ТВ.', {
          reason: 'screen_already_bound',
          screen_id: screenId,
          screen_name: screen.name,
          current_tv_last_seen_at: binding.session_last_seen_at || binding.device_last_seen_at || null
        });
      }

      const approved = await tx.approveDeviceActivation(id, screenId, request.session.sub);
      if (!approved) throw conflict('Код подключения уже изменился или истёк.');
      return { activation: approved, screen, replacesExisting: Boolean(binding && !samePhysicalTv) };
    });

    if (!result.screen) throw notFound('Монитор не найден.');
    await screenActivity(store, request, result.screen, {
      action: result.replacesExisting ? 'device.reassigned' : 'device.authorized',
      message: result.replacesExisting
        ? `Подтверждена замена ТВ у монитора «${result.screen.name}».`
        : `Разрешено подключение телевизора к монитору «${result.screen.name}».`
    });
    return response.json({
      status: 'approved',
      activation_id: result.activation.id,
      replaces_existing: result.replacesExisting,
      screen: {
        id: result.screen.id,
        name: result.screen.name,
        location_id: result.screen.location_id,
        location_name: result.screen.location_name,
        location_number: result.screen.location_number
      }
    });
  });

  router.get('/bindings', async (request, response) => {
    const bindings = await store.listDeviceBindings();
    const deviceIds = bindings.map((binding) => binding.device_id);
    const [diagnostics, fullscreenDiagnostics] = await Promise.all([
      typeof store.listLatestPlayerLogsByDeviceIds === 'function'
        ? store.listLatestPlayerLogsByDeviceIds(deviceIds)
        : [],
      typeof store.listLatestPlayerFullscreenByDeviceIds === 'function'
        ? store.listLatestPlayerFullscreenByDeviceIds(deviceIds)
        : []
    ]);
    const diagnosticByDevice = new Map(diagnostics.map((entry) => [Number(entry.device_id), entry]));
    const fullscreenByDevice = new Map(fullscreenDiagnostics.map((entry) => [Number(entry.device_id), entry]));
    const measurePing = request.query.measure_ping === '1';
    const pingResults = new Map();
    if (measurePing) {
      await Promise.all(bindings.map(async (binding) => {
        const value = await realtime?.pingScreen(binding.screen_id);
        pingResults.set(Number(binding.screen_id), Number.isFinite(value) ? value : null);
      }));
    }
    const measuredAt = measurePing ? new Date().toISOString() : null;
    response.json(bindings.map((binding) => {
      const presence = realtime?.presenceForScreen(binding.screen_id)
        || { online:false, connections:0, connected_at:null, realtime_last_seen_at:null };
      const preview = realtime?.screenPreviewMeta(binding.screen_id);
      const measuredPing = measurePing ? pingResults.get(Number(binding.screen_id)) : null;
      const online = presence.online === true;
      return {
        ...binding,
        online,
        realtime_connections: presence.connections || 0,
        realtime_connected_at: presence.connected_at || null,
        realtime_last_seen_at: presence.realtime_last_seen_at || null,
        preview_available:Boolean(preview),
        preview_updated_at:preview?.updated_at || null,
        ping_ms: measurePing && Number.isFinite(measuredPing) ? measuredPing : null,
        ping_measured_at: measuredAt,
        player_diagnostic: diagnosticByDevice.get(Number(binding.device_id)) || null,
        player_fullscreen: fullscreenByDevice.get(Number(binding.device_id)) || null
      };
    }));
  });

  router.get('/bindings/:screenId/diagnostics', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const hours = Number(request.query.hours ?? 24);
    if (![24, 168, 720].includes(hours)) {
      return response.status(400).json({ error:'Допустимый период журнала: 24 часа, 7 или 30 дней.' });
    }
    const cursor = request.query.cursor ?? '';
    if (typeof cursor !== 'string' || cursor.length > 512) {
      return response.status(400).json({ error:'Некорректный указатель журнала связи.' });
    }
    const binding = await store.getActiveDeviceBindingByScreen(screenId);
    if (!binding) throw notFound('Телевизор не подключён к этому монитору.');
    const since = new Date(Date.now() - hours * 3_600_000).toISOString();
    const history = await store.getDeviceConnectionHistory(binding.device_id, { since, cursor });
    const presence = realtime?.presenceForScreen(screenId)
      || { online:false, connections:0, connected_at:null, realtime_last_seen_at:null };
    const measurePing = request.query.measure_ping === '1' && presence.online === true;
    const ping = measurePing ? await realtime?.pingScreen(screenId) : null;
    response.setHeader('Cache-Control', 'private, no-store');
    return response.json({
      screen_id:screenId,
      device_id:binding.device_id,
      online:presence.online === true,
      connections:presence.connections || 0,
      connected_at:presence.connected_at || null,
      last_seen_at:presence.realtime_last_seen_at || binding.session_last_seen_at || null,
      ping_ms:measurePing && Number.isFinite(ping) ? ping : null,
      ping_measured:measurePing,
      since,
      hours,
      ...history
    });
  });

  router.get('/self-test', async (request, response) => {
    const hours = Number(request.query.hours ?? 168);
    if (![24, 168, 720].includes(hours)) {
      return response.status(400).json({ error:'Допустимый период self-test: 24 часа, 7 или 30 дней.' });
    }
    const until = new Date();
    const since = new Date(until.getTime() - hours * 3600000);
    const [bindings, settings] = await Promise.all([
      store.listDeviceBindings(), store.getSiteSettings()
    ]);
    const units = new Array(bindings.length);
    // Keep diagnostics read-only, on-demand and bounded even for many TVs.
    // Avoid flooding PostgreSQL during a fleet-wide export.
    let index = 0;
    async function worker() {
      while (index < bindings.length) {
        const at = index++;
        const binding = bindings[at];
        try {
          const snapshot = await store.getDeviceSelfTestEvents(binding.device_id, {
            since: since.toISOString(), until: until.toISOString(), limit:2000
          });
          units[at] = {
            binding, ...snapshot,
            online:realtime?.presenceForScreen(binding.screen_id)?.online === true
          };
        } catch {
          units[at] = { binding, events:[], truncated:true, error:'Не удалось получить журнал ТВ из PostgreSQL.' };
        }
      }
    }
    await Promise.all(Array.from({ length:Math.min(4,bindings.length) },worker));
    const text = buildFleetSelfTest({
      units, since:since.toISOString(), until:until.toISOString(),
      generatedAt:until.toISOString(), timeZone:settings.timezone,
      appVersion:config?.appVersion || ''
    });
    const filename = `mira-tv-self-test-all-tv-${until.toISOString().slice(0,10)}.txt`;
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return response.type('text/plain; charset=utf-8').send('\ufeff' + text);
  });

  router.post('/bindings/:screenId/apply', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const screen = await store.getScreen(screenId);
    if (!screen || screen.active === false) throw notFound('Активный монитор не найден.');
    const binding = await store.getActiveDeviceBindingByScreen(screenId);
    if (!binding) throw notFound('Телевизор не подключён к этому монитору.');

    const revisions = await store.markScreenRenderChanged(
      [screenId],
      ['screen', 'menu', 'scene', 'runtime'],
      'screen.force_applied',
      request.session.sub
    );
    const revision = revisions[0];
    if (!revision) throw conflict('Не удалось подготовить состояние монитора для повторного применения.');

    const commandId = crypto.randomUUID();
    const dispatched = realtime?.requestReprovision?.(screenId, revision.revision, commandId);
    if (!dispatched) throw conflict('Не удалось подготовить принудительную синхронизацию TV Player.');

    await screenActivity(store, request, screen, {
      action: 'screen.force_applied',
      message: `Запрошена полная синхронизация TV Player «${screen.name}» без повторной регистрации.`
    });
    return response.status(202).json({
      screen_id:screenId,
      revision:revision.revision,
      command_id:commandId,
      status:dispatched.delivered ? 'delivered' : 'pending'
    });
  });

  router.get('/bindings/:screenId/apply/:commandId', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const commandId = activationId(request.params.commandId);
    if (!commandId) return response.status(400).json({ error: 'Некорректная команда синхронизации ТВ.' });
    const binding = await store.getActiveDeviceBindingByScreen(screenId);
    if (!binding) throw notFound('Телевизор не подключён к этому монитору.');
    const status = realtime?.reprovisionStatus?.(screenId, commandId) || null;
    if (!status) throw notFound('Команда синхронизации ТВ не найдена или уже истекла.');
    return response.json({ screen_id:screenId, ...status });
  });

  router.post('/bindings/:screenId/preview', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const binding = await store.getActiveDeviceBindingByScreen(screenId);
    if (!binding) throw notFound('Телевизор не подключён к этому монитору.');
    const delivered = Number(realtime?.requestScreenPreview?.(screenId) || 0);
    if (delivered < 1) throw conflict('TV Player сейчас офлайн. Скриншот не запрошен.');
    return response.status(202).json({
      screen_id:screenId,
      status:'requested',
      delivered_connections:delivered
    });
  });

  router.get('/bindings/:screenId/preview', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const binding = await store.getActiveDeviceBindingByScreen(screenId);
    if (!binding) throw notFound('Телевизор не подключён к этому монитору.');
    const preview = realtime?.screenPreview?.(screenId) || null;
    if (!preview) return response.status(404).json({ error: 'Кадр TV Player ещё не получен.' });
    response.setHeader('Cache-Control', 'private, no-cache');
    response.setHeader('ETag', preview.etag);
    if (request.get('if-none-match') === preview.etag) return response.status(304).end();
    response.type(preview.contentType);
    return response.send(preview.buffer);
  });

  router.delete('/bindings/:screenId', async (request, response) => {
    const screenId = positiveId(request.params.screenId, 'screen_id');
    const screen = await store.getScreen(screenId);
    if (!screen) throw notFound();
    const revoked = await store.revokeDeviceByScreen(screenId);
    if (revoked) {
      if (realtime?.revokeScreen) realtime.revokeScreen(screenId);
      else realtime?.disconnectScreen(screenId);
      await screenActivity(store, request, screen, {
        action: 'device.revoked',
        message: `Отключён телевизор от монитора «${screen.name}».`
      });
    }
    response.status(204).end();
  });

  return router;
}
