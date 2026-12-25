import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const features = ['specs/001-consolidated-reliability', 'specs/002-seasonal-signin'];

test('Spec Kit core scripts, templates and Codex integration are present and consistent', () => {
  const state = JSON.parse(read('.specify/integration.json'));
  const manifest = JSON.parse(read('.specify/integrations/codex.manifest.json'));
  assert.equal(state.default_integration, 'codex');
  assert.equal(manifest.version, state.version);
  const commands = ['analyze', 'clarify', 'constitution', 'implement', 'converge', 'plan', 'checklist', 'specify', 'tasks'];
  assert.equal(Object.keys(manifest.files).length, commands.length);
  for (const command of commands) {
    const path = '.agents/skills/speckit-' + command + '/SKILL.md';
    const source = read(path);
    assert.ok(source.includes('name: "speckit-' + command + '"'));
    assert.doesNotMatch(source, /\{SCRIPT\}|__SPECKIT_COMMAND_|__AGENT__/);
    assert.equal(createHash('sha256').update(source).digest('hex'), manifest.files[path]);
  }
  for (const name of ['checklist', 'constitution', 'plan', 'spec', 'tasks']) {
    assert.ok(read('.specify/templates/' + name + '-template.md').length > 100);
  }
  for (const name of readdirSync(join(root, '.specify/scripts/bash'))) {
    if (name.endsWith('.sh')) execFileSync('bash', ['-n', join(root, '.specify/scripts/bash', name)]);
  }
});

test('official Spec Kit prerequisites resolve both specifications without persisting local state', () => {
  for (const feature of features) {
    const result = JSON.parse(execFileSync('bash', [
      '.specify/scripts/bash/check-prerequisites.sh', '--json', '--require-spec', '--require-tasks', '--include-tasks'
    ], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, SPECIFY_INIT_DIR: root, SPECIFY_FEATURE_DIRECTORY: feature, SPECIFY_FEATURE_NO_PERSIST: '1' }
    }));
    assert.equal(result.FEATURE_DIR, join(root, feature));
    assert.ok(result.AVAILABLE_DOCS.includes('tasks.md'));
  }
});
