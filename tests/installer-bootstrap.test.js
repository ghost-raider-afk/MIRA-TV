import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('documented bootstrap runs only a fully downloaded stable release installer', async () => {
  const [readme, installation] = await Promise.all([
    readFile('README.md', 'utf8'),
    readFile('docs/INSTALLATION.md', 'utf8')
  ]);
  const extract = document => document.match(/~~~bash\n(bash -c '[\s\S]*?\n')\n~~~/)?.[1];
  const command = extract(readme);
  assert.ok(command);
  assert.equal(extract(installation), command);

  const root = await mkdtemp(path.join(tmpdir(), 'mira-bootstrap-'));
  try {
    const bin = path.join(root, 'bin');
    const downloads = path.join(root, 'downloads');
    await mkdir(bin);
    await mkdir(downloads);
    const mock = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'while [[ "$1" == -* ]]; do',
      '  case "$1" in --proto|--proto-redir) shift 2 ;; *) shift ;; esac',
      'done',
      'case "$1" in',
      '  https://api.github.com/repos/ghost-raider-afk/MIRA-TV/releases/latest)',
      '    if [[ "$MOCK_MODE" == api-failure ]]; then exit 22; fi',
      '    if [[ "$MOCK_MODE" == invalid-tag ]]; then echo \'{"tag_name":"main"}\'; else echo \'{"tag_name":"v1.18.32"}\'; fi',
      '    ;;',
      '  https://raw.githubusercontent.com/ghost-raider-afk/MIRA-TV/v1.18.32/mira-tv.sh)',
      '    [[ "$2" == -o ]]',
      '    printf "%s\\n" \'echo bootstrap-executed\' > "$3"',
      '    if [[ "$MOCK_MODE" == download-failure ]]; then exit 18; fi',
      '    if [[ "$MOCK_MODE" == empty-download ]]; then : > "$3"; fi',
      '    ;;',
      '  *) exit 99 ;;',
      'esac'
    ].join('\n') + '\n';
    await writeFile(path.join(bin, 'curl'), mock, { mode: 0o755 });

    for (const mode of ['success', 'api-failure', 'invalid-tag', 'download-failure', 'empty-download']) {
      const result = spawnSync('bash', ['-c', command], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: bin + path.delimiter + process.env.PATH,
          TMPDIR: downloads,
          MOCK_MODE: mode
        }
      });
      if (mode === 'success') {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), 'bootstrap-executed');
      } else {
        assert.notEqual(result.status, 0, mode);
        assert.doesNotMatch(result.stdout, /bootstrap-executed/, mode);
      }
      assert.deepEqual(await readdir(downloads), [], mode + ': temporary installer was not removed');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
