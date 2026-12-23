import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Player boot layer always covers cached scene content until bootstrap finishes', async () => {
  const css = await readFile(new URL('../src/web/admin-ui/public/css/player.css', import.meta.url), 'utf8');
  assert.match(css, /\.player-root\s*\{[^}]*position:\s*fixed;[^}]*width:\s*var\(--mira-player-viewport-width,[^}]*height:\s*var\(--mira-player-viewport-height,/s);
  assert.match(css, /\.player-boot\s*\{[^}]*position:\s*absolute;[^}]*top:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;[^}]*z-index:\s*100;/s);
  assert.match(css, /\.tv-player\s*\{[^}]*position:\s*absolute;[^}]*top:\s*0;[^}]*right:\s*0;[^}]*bottom:\s*0;[^}]*left:\s*0;/s);
});

test('unsupported desktop Player does not render the Android-only label', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/js/player/player.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /MIRA-TV Player — только Android TV/);
  assert.match(source, /!playerInstallSupportedPlatform\(\).*setHidden\(installPlayerButton, true\)/);
});

test('Player shell advances so cached TVs receive the bugfix assets', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/player-sw.js', import.meta.url), 'utf8');
  const retiredVersion = Number(source.match(/^const RETIRED_SHELL_CACHE = 'mira-tv-player-shell-v(\d+)';$/m)?.[1]);
  const activeVersion = Number(source.match(/^const SHELL_CACHE = 'mira-tv-player-shell-v(\d+)';$/m)?.[1]);
  assert.ok(Number.isSafeInteger(retiredVersion), 'retired Player shell cache must be versioned');
  assert.ok(Number.isSafeInteger(activeVersion), 'active Player shell cache must be versioned');
  assert.equal(activeVersion, retiredVersion + 1);
});

test('failed Player shell activation is retried with bounded backoff only while versions differ', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/js/player/player.js', import.meta.url), 'utf8');
  assert.match(source, /const PLAYER_BUILD_RETRY_MIN_MS = 15_000;/);
  assert.match(source, /const PLAYER_BUILD_RETRY_MAX_MS = 300_000;/);
  assert.match(source, /if \(!updated\) schedulePlayerBuildRetry\(serverVersion\);/);
  assert.match(source, /serverVersion === PLAYER_BUILD_VERSION[\s\S]*clearPlayerBuildRetry\(\);/);
});

test('Player reconciles its build after Last Known Good restore without immediate duplicate update', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/js/player/player.js', import.meta.url), 'utf8');
  const reconcile = source.match(/function reconcilePlayerBuild\([\s\S]*?\n}\n\nasync function bootstrapPlayer/)?.[0] || '';
  assert.match(reconcile, /if \(!changedNames\?\.includes\('runtime'\)\) return;/);
  assert.doesNotMatch(reconcile, /source === 'last-known-good'/);
  assert.match(reconcile, /if \(storedReloadVersion\(\) === serverVersion\) \{\s*schedulePlayerBuildRetry\(serverVersion\);\s*return;\s*\}/s);
  assert.doesNotMatch(reconcile, /storedReloadVersion\(\) === serverVersion[\s\S]{0,120}clearReloadVersion\(\)/);
});

test('table content editor opens only from the explicit inspector action', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/js/pages/scene.js', import.meta.url), 'utf8');
  assert.match(source, /openEditor\.textContent = 'Редактировать содержимое';\s*openEditor\.addEventListener\('click', openTableEditor\);/s);
  assert.match(source, /tableLayer\.addEventListener\('click', \(\) => selectOwner\('table'\)\);/);
  assert.doesNotMatch(source, /shouldOpenEditor/);
});

test('Player registers the Offline shell during startup before LKG restore', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/js/player/player.js', import.meta.url), 'utf8');
  const initialise = source.match(/async function initialisePlayer\(\)[\s\S]*?\n}\n\nvoid initialisePlayer/)?.[0] || '';
  assert.match(source, /navigator\.serviceWorker\.register\('\/player-sw\.js', \{ scope: '\/player' \}\)/);
  assert.doesNotMatch(source, /player-sw\.js\?v=|updateViaCache/);
  assert.match(initialise, /void registerOfflinePlayer\(\);\s*const restored = await playerStateSync\.restoreLastKnownGood\(\);/s);
  assert.match(initialise, /playerStateSync\.note\('player\.boot', \{ restored, build:\s*PLAYER_BUILD_VERSION \}\);/);
});

test('Player shell activation is not blocked by optional theme or font assets', async () => {
  const source = await readFile(new URL('../src/web/admin-ui/public/player-sw.js', import.meta.url), 'utf8');
  assert.match(source, /const CORE_SHELL_ASSETS = \[/);
  assert.match(source, /const OPTIONAL_SHELL_ASSETS = \[/);
  assert.match(source, /await cacheShellAssets\(cache, CORE_SHELL_ASSETS, true\)/);
  assert.match(source, /await cacheShellAssets\(cache, OPTIONAL_SHELL_ASSETS, false\)/);
  assert.match(source, /paths\.slice\(offset, offset \+ SHELL_DOWNLOAD_CONCURRENCY\)/);
  assert.match(source, /if \(required\) throw error;/);
  assert.doesNotMatch(source, /cache\.addAll\(SHELL_ASSETS\)/);
});

test('offline boot never deletes the last working shell after an interrupted startup', async () => {
  const [boot, shell, sync] = await Promise.all([
    readFile(new URL('../src/web/admin-ui/public/js/player/player-boot.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/web/admin-ui/public/player-sw.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/web/admin-ui/public/js/player/player-state-sync.js', import.meta.url), 'utf8')
  ]);
  assert.doesNotMatch(boot, /caches\.delete|registration\.unregister/);
  assert.doesNotMatch(shell, /client\.navigate\(/);
  assert.match(shell, /older\[0\]/);
  assert.match(sync, /function scheduleSyncRetry\(\)/);
  assert.match(sync, /if \(result\.revoked\)/);
  const normalUnauthorized = sync.match(/if \(result\.unauthorized\) \{[\s\S]*?const body = result\.body/)?.[0] || '';
  assert.doesNotMatch(normalUnauthorized, /clearLastKnownGood|clearAssetManifests/);
});

test('confirmed administrative unbind clears the Player but generic 401 retains LKG', async () => {
  const [player, sync, routes, realtime] = await Promise.all([
    readFile(new URL('../src/web/admin-ui/public/js/player/player.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/web/admin-ui/public/js/player/player-state-sync.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/api/device/public-routes.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/realtime/player-realtime.js', import.meta.url), 'utf8')
  ]);
  assert.match(player, /async function playerRevoked\(\)/);
  assert.match(player, /await purgePlayerStore\(\)\.catch/);
  assert.match(player, /caches\.delete\(name\)/);
  assert.match(sync, /revoked: response\.headers\.get\('x-mira-device-revoked'\) === '1'/);
  assert.match(routes, /X-MIRA-Device-Revoked/);
  assert.match(realtime, /type:\s*'device\.revoked'/);
});
