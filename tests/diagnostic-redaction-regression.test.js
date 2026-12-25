import assert from 'node:assert/strict';
import test from 'node:test';
import { managerErrorReportInput, createManagerErrorReport } from '../src/services/manager-error-report-service.js';
import { createDiagnosticsRouter } from '../src/api/diagnostics/routes.js';

const secrets = ['JSON_SECRET_01', 'JSON_SECRET_02', 'HEADER_SECRET_01', 'HEADER_SECRET_02', 'QUERY_SECRET_01', 'DEVICE_SECRET_01', 'AUTH_SECRET_01'];
const diagnostic = [
  '{"password":"JSON_SECRET_01 with spaces", "refreshToken":"JSON_SECRET_02", "status":401}',
  'Cookie: a=HEADER_SECRET_01; b=HEADER_SECRET_02',
  'at /app.js?token=QUERY_SECRET_01&screen=7',
  'x-device-activation-secret: DEVICE_SECRET_01',
  'Authorization: Basic AUTH_SECRET_01',
  'TypeError: original stack frame'
].join('\n');

function assertRedacted(value) {
  const encoded = JSON.stringify(value);
  for (const secret of secrets) assert.equal(encoded.includes(secret), false, secret);
}

test('manager error strips quoted JSON credentials and full Cookie and Authorization headers', () => {
  const report = managerErrorReportInput({ message: diagnostic, stack: diagnostic });
  assertRedacted(report);
  assert.match(report.stack, /original stack frame/);
  assert.match(report.message, /"status":401/);
  assert.match(report.stack, /screen=7/);
});

test('manager report redacts escaped quoted password and preserves subsequent JSON fields', () => {
  const report = managerErrorReportInput({ message: '{"password":"JSON_SECRET_01 \\"quoted\\" text","status":403}' });
  assertRedacted(report);
  assert.equal(JSON.parse(report.message).status, 403);
});

test('manager error redacts before truncation, including partly reported quoted values', () => {
  const report = managerErrorReportInput({ message: 'x'.repeat(970) + ' password="JSON_SECRET_01 with more spaces' });
  assertRedacted(report);
  assert.ok(report.message.length <= 1000);
});

test('manager persistent CRM card, history and audit redact diagnostic user agent and position fields', async () => {
  const records = [];
  const store = { transaction: async (run) => run({
    createMessageCard: async (value) => {
      records.push(value);
      return { id: 1 };
    },
    recordProposalEvent: async (...args) => records.push(args),
    recordActivity: async (value) => records.push(value)
  }) };
  await createManagerErrorReport(store, { managerUsername: 'manager', userAgent: 'test token=JSON_SECRET_01', raw: { message: 'failure', positions: [{ new_value: 'password="JSON_SECRET_02"' }] } });
  assertRedacted(records);
  assert.match(JSON.stringify(records), /failure/);
});

test('frontend-error journal redacts input before persistence and excludes page query/fragment', async () => {
  const records = [];
  const store = { recordActivity: async (entry) => records.push(entry), pruneEvents: async() => {} };
  const router = createDiagnosticsRouter({ store, config: { eventJournalRetentionDays: 30, eventJournalMaxEntries: 1000 } });
  const handler = router.stack.find((layer) => layer.route?.path === '/frontend-errors' && layer.route.methods.post).route.stack[0].handle;
  const response = { status(code) {
    this.code = code;
    return this;
  }, end() {} };
  await handler({ body: { error_type: 'error', message: diagnostic, stack: diagnostic, page: '/manager?other=JSON_SECRET_01#JSON_SECRET_02', source: '/main.js?token=QUERY_SECRET_01', line_number: 12, column_number: 3 }, session: { sub: 'admin' }, get: () => 'Cookie: a=HEADER_SECRET_01; b=HEADER_SECRET_02' }, response);
  assert.equal(response.code, 204);
  assertRedacted(records);
  assert.equal(records[0].metadata.page, '/manager');
  assert.equal(records[0].metadata.line_number, 12);
  assert.match(records[0].details, /original stack frame/);
});

test('ordinary diagnostics and CRM values remain unchanged', () => {
  const report = managerErrorReportInput({ message: 'Ошибка цены: товар не найден', page: '/manager?request=7', positions: [{ product_id: 7, product_name: 'Лагер', new_value: '220' }] });
  assert.equal(report.message, 'Ошибка цены: товар не найден');
  assert.equal(report.page, '/manager');
  assert.equal(report.positions[0].new_value, '220');
});

test('partial quoted values ending in escape and continued Cookie headers are redacted', () => {
  const report = managerErrorReportInput({ message: '{"password":"abc JSON_SECRET_01 more words\\', stack: 'Cookie: a=HEADER_SECRET_01;\r\n b=HEADER_SECRET_02\r\nHTTP 400' });
  assertRedacted(report);
  assert.match(report.stack, /HTTP 400/);
});
