import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('admin preview GET stays passive while explicit POST requests a new frame', async () => {
  const [deviceAdmin, manager] = await Promise.all([
    read('src/api/device/admin-routes.js'),
    read('src/api/managers/view-routes.js')
  ]);
  const getPreview = deviceAdmin.match(/router\.get\('\/bindings\/:screenId\/preview'[\s\S]*?\n  \}\);/)?.[0] || '';
  assert.match(deviceAdmin, /router\.post\('\/bindings\/:screenId\/preview'[\s\S]*requestScreenPreview\?\.\(screenId\)/);
  assert.doesNotMatch(getPreview, /requestScreenPreview/);
  assert.match(deviceAdmin, /preview_available:\s*Boolean\(preview\)/);
  assert.match(deviceAdmin, /screenPreview\?\.\(screenId\)/);
  assert.doesNotMatch(manager, /requestedPreview|requestScreenPreview/);
  assert.doesNotMatch(manager, /screenPreview\?\.\(id\)/);
  assert.match(manager, /fullPlayerContext\(state\)/);
});

test('TV preview exposes manual screenshot refresh, capture time and uncropped frame', async () => {
  const [screens, styles, capture] = await Promise.all([
    read('src/web/admin-ui/public/js/pages/screens.js'),
    read('src/web/admin-ui/public/css/pages/screens.css'),
    read('src/web/admin-ui/public/js/player/player-preview-capture.js')
  ]);
  assert.match(screens, /Последний скриншот/);
  assert.match(screens, /data-tv-preview-request/);
  assert.match(screens, /api\.post\(`\$\{API\.deviceBindings\}\/\$\{screenId\}\/preview`, \{\}\)/);
  assert.match(screens, /const PREVIEW_REFRESH_DELAY_MS = 2200;/);
  assert.match(styles, /\.screen-tv-face img\s*\{[^}]*object-fit:\s*contain/);
  assert.match(capture, /stage\.cloneNode\(true\)/);
});

test('Player publishes a frame on first missing LKG and after applied content changes', async () => {
  const [realtime, sync] = await Promise.all([
    read('src/realtime/player-realtime.js'),
    read('src/web/admin-ui/public/js/player/player-state-sync.js')
  ]);
  assert.match(realtime, /const screenId = Number\(session\.screen_id\)/);
  assert.match(realtime, /if \(forcePreview \|\| !screenPreviews\.has\(screenId\)\) send\(ws, \{ type:\s*'preview\.request' \}\)/);
  assert.match(sync, /source !== 'last-known-good'.*changedNames\.length > 0/);
  assert.match(sync, /mira:player-preview-request/);
});
