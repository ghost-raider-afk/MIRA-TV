import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const regexEscape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('installer is syntactically valid and delegates MIRA-TV runtime operations to Docker Compose', async () => {
  const [source, compose, pkg] = await Promise.all([
    readFile('mira-tv.sh', 'utf8'),
    readFile('compose.yaml', 'utf8'),
    readFile('package.json', 'utf8')
  ]);
  const syntax = spawnSync('bash', ['-n', 'mira-tv.sh'], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const version = JSON.parse(pkg).version;
  const escapedVersion = regexEscape(version);

  assert.match(source, /^PROGRAM_NAME="MIRA-TV"$/m);
  assert.match(source, new RegExp(`^SCRIPT_VERSION="${escapedVersion}"$`, 'm'));
  assert.match(source, /^INSTALL_DIR="\/opt\/MIRA-TV"$/m);
  assert.match(source, /^LAUNCHER_PATH="\/usr\/local\/bin\/mira-tv"$/m);
  assert.match(source, /docker compose up -d --build --wait/);
  assert.match(source, /docker compose config --quiet/);
  assert.doesNotMatch(source, /\bdocker\s+(?:run|network|create|rm|stop|start)\b/);
  assert.doesNotMatch(source, /COMPOSE_PROJECT=/);
  assert.doesNotMatch(source, /:2022|file-transfer/i);

  assert.match(compose, /^name: mira-tv$/m);
  assert.match(compose, /^  proxy:$/m);
  assert.match(compose, /container_name: mira-tv-proxy/);
  assert.match(
    compose,
    /image: traefik:v3\.7\.12@sha256:5447d0eaf375d832b8f224f88db0e80c0a2d44554fc973e3ba72c3a52946cfcc/
  );
  assert.doesNotMatch(compose, /image: traefik:v3\.5(?:\s|$)/m);
  assert.doesNotMatch(compose, /external:\s*true/);
});

test('installer follows three-part MIRA-TV stable release tags', async () => {
  const source = await readFile('mira-tv.sh', 'utf8');
  assert.match(source, /v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+/);
  assert.doesNotMatch(source, /v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+/);
});

test('installer opens the menu by default and can elevate a process-substitution bootstrap safely', async () => {
  const [source, readme, installation] = await Promise.all([
    readFile('mira-tv.sh', 'utf8'),
    readFile('README.md', 'utf8'),
    readFile('docs/INSTALLATION.md', 'utf8')
  ]);

  assert.match(source, /case "\$\{1:-menu\}" in/);
  assert.match(source, /menu\) show_menu/);
  assert.match(source, /require_root install/);
  assert.match(source, /mktemp -t 'mira-tv\.bootstrap\.XXXXXX\.sh'/);
  assert.match(source, /sudo bash "\$tmp" "\$action"/);
  assert.match(source, /5\) Логи/);

  for (const document of [readme, installation]) {
    assert.match(document, /https:\/\/api\.github\.com\/repos\/ghost-raider-afk\/MIRA-TV\/releases\/latest/);
    assert.ok(document.includes('https://raw.githubusercontent.com/ghost-raider-afk/MIRA-TV/$tag/mira-tv.sh'));
    assert.doesNotMatch(document, /raw\.githubusercontent\.com\/ghost-raider-afk\/MIRA-TV\/main\/mira-tv\.sh/);
  }
});

test('installer update is one guarded flow with temporary backup and automatic rollback', async () => {
  const source = await readFile('mira-tv.sh', 'utf8');

  assert.match(source, /2\) Проверить обновление/);
  assert.doesNotMatch(source, /6\) Проверить обновление/);
  assert.match(source, /У вас установлена последняя версия MIRA-TV/);
  assert.match(source, /Обновить\? \[y\/N\]/);

  assert.match(source, /^TEMP_BACKUP_DIR=""$/m);
  assert.match(source, /source\.tar\.gz/);
  assert.match(source, /git-revision/);
  assert.match(source, /database\.dump/);
  assert.match(source, /pg_dump/);
  assert.match(source, /pg_restore/);
  assert.match(source, /restore_temporary_backup/);
  assert.match(source, /recover_failed_update/);
  assert.match(source, /предыдущая версия, настройки и база данных автоматически восстановлены/);

  const backupFunction = source.match(/create_temporary_backup\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.match(backupFunction, /installer_source="\$\{INSTALL_DIR\}\/mira-tv\.sh"/);
  assert.match(backupFunction, /installer_source="\$LAUNCHER_PATH"/);
  assert.doesNotMatch(backupFunction, /BASH_SOURCE/);

  assert.match(source, /reset-admin-password\.js/);
  assert.match(source, /Удалить приложение\?'; then/);
  assert.match(source, /Удалить приложение и ВСЕ данные\?'; then/);
  assert.match(source, /\[YES\/NO\]/);
});

test('failed update diagnostics are captured before rollback removes the unhealthy app container', async () => {
  const source = await readFile('mira-tv.sh', 'utf8');
  const diagnostics = source.match(/capture_update_failure_diagnostics\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  const recovery = source.match(/recover_failed_update\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';

  assert.match(diagnostics, /last-update-failure\.log/);
  assert.match(diagnostics, /compose ps -a/);
  assert.match(diagnostics, /docker inspect mira-tv --format/);
  assert.match(diagnostics, /docker logs --tail 200 mira-tv/);
  assert.doesNotMatch(diagnostics, /cat .*\.env|printenv|docker inspect mira-tv\s*$/m);

  assert.match(recovery, /capture_update_failure_diagnostics "\$stage"/);
  assert.ok(
    recovery.indexOf('capture_update_failure_diagnostics') < recovery.indexOf('restore_temporary_backup'),
    'diagnostics must be captured before rollback removes the failed container'
  );
  assert.match(source, /docker compose up -d --build --wait \|\| recover_failed_update 'docker compose up --build --wait'/);
  assert.match(source, /wait_ready \|\| recover_failed_update 'wait \/readyz'/);
});

test('fresh install records the selected release version, not the bootstrap version', async () => {
  const source = await readFile('mira-tv.sh', 'utf8');
  const writeEnv = source.match(/^write_env\(\) \{[\s\S]*?^\}/m)?.[0];
  const mergeDefaults = source.match(/^merge_env_defaults\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(writeEnv);
  assert.ok(mergeDefaults);
  assert.ok(source.includes('write_env "$domain" "$email" "$admin" "$admin_password" "${tag#v}"'));
  const root = await mkdtemp(join(tmpdir(), 'mira-install-version-'));
  try {
    const installDir = join(root, 'install');
    const persistDir = join(root, 'persist');
    await mkdir(installDir);
    await mkdir(persistDir);
    const example = [
      'MIRA_TV_VERSION=1.99.0',
      'MIRA_TV_DOMAIN=example.test',
      'MIRA_TV_ACME_EMAIL=admin@example.test',
      'POSTGRES_PASSWORD=placeholder',
      'SESSION_SECRET=placeholder',
      'BOOTSTRAP_ADMIN_USERNAME=admin',
      'BOOTSTRAP_ADMIN_PASSWORD=placeholder',
      ''
    ].join('\n');
    await writeFile(join(installDir, '.env.example'), example);
    const script = [
      'set -Eeuo pipefail',
      'SCRIPT_VERSION=1.98.0',
      'INSTALL_DIR="$1"',
      'PERSIST_DIR="$2"',
      'PERSIST_ENV="$PERSIST_DIR/install.env"',
      'random_hex() { printf test-generated-value; }',
      'persist_env() { cp "$INSTALL_DIR/.env" "$PERSIST_ENV"; }',
      mergeDefaults,
      writeEnv,
      'write_env mira.example.test admin@example.test admin test-password 1.99.0'
    ].join('\n');
    const run = () => spawnSync('bash', ['-c', script, 'test', installDir, persistDir], { encoding: 'utf8' });
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.match(await readFile(join(installDir, '.env'), 'utf8'), /^MIRA_TV_VERSION=1\.99\.0$/m);
    await writeFile(join(persistDir, 'install.env'), example.replace('1.99.0', '1.97.0').replace('POSTGRES_PASSWORD=placeholder', 'POSTGRES_PASSWORD=keep-existing'));
    const restored = run();
    assert.equal(restored.status, 0, restored.stderr);
    const env = await readFile(join(installDir, '.env'), 'utf8');
    assert.match(env, /^MIRA_TV_VERSION=1\.99\.0$/m);
    assert.match(env, /^POSTGRES_PASSWORD=keep-existing$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
