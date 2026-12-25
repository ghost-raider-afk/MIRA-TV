import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../src/web/admin-ui/public/', import.meta.url);
async function load(path) { return readFile(new URL(path, root), 'utf8'); }

test('manager locations id is unique and the shared navigation has exactly three tabs', async() => {
  const html = await load('manager.html');
  assert.equal([...html.matchAll(/id="manager-locations"/g)].length, 1);
  assert.match(html, /class="manager-locations" id="manager-locations"/);
  const navigation = await load('js/core/navigation.js');
  const routes = navigation.slice(
    navigation.indexOf('export const MANAGER_PRIMARY_ROUTES'),
    navigation.indexOf('export const DESKTOP_PRIMARY_ROUTES')
  );
  assert.match(routes, /label:\s*'Торговые точки'/);
  assert.match(routes, /label:\s*'Каталог'/);
  assert.match(routes, /label:\s*'Мои заявки'/);
  assert.equal([...routes.matchAll(/\bkey:\s*'/g)].length, 3);
});

test('request card has one centered uppercase topic and preserves approved journal columns', async() => {
  const admin = await load('approvals.html');
  const manager = await load('manager.html');
  for (const html of [admin, manager]) assert.match(html, /class="crm-request-title" id="(?:catalog-approval-title|manager-request-title)"/);
  const styles = await load('css/pages/requests.css');
  assert.match(styles, /\.crm-request-title\s*\{[^}]*text-align:\s*center/);
  assert.match(styles, /\.crm-request-title\s*\{[^}]*text-transform:\s*uppercase/);
  const presentation = await load('js/core/requests.js');
  const columns = ['№', 'Дата создания', 'Тема', 'Статус', 'Дата'];
  for (const name of columns)assert.ok(presentation.includes(name), 'Missing journal column ' + name);
});

test('all five statuses share one bold compact badge with distinct tones', async() => {
  const shared = await load('css/components.css');
  const requests = await load('css/pages/requests.css');
  assert.match(shared, /\.crm-status\s*\{[^}]*padding:\s*2px 5px/);
  assert.match(shared, /\.crm-status\s*\{[^}]*font-size:\s*14px;\s*font-weight:\s*700/);
  for (const status of ['pending', 'rework', 'approved', 'resolved', 'rejected', 'conflict'])
    assert.match(shared, new RegExp('\\.status-' + status + '\\b'));
  assert.match(shared, /status-rejected\s*\{\s*--crm-status-tone:\s*var\(--ui-text-muted\)/);
  assert.match(shared, /status-conflict\s*\{\s*--crm-status-tone:\s*var\(--ui-danger\)/);
  assert.doesNotMatch(requests, /\.request-journal-row \.request-journal-status\s*\{[^}]*padding:/);
});
