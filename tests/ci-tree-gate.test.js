import test from 'node:test';
import assert from 'node:assert/strict';
import { reusableCheck, mainSecurityStatus } from '../.github/scripts/ci-tree-gate.mjs';

const repo = 'owner/project', sha = 'a'.repeat(40), head = 'b'.repeat(40), tree = 'c'.repeat(40);
function fixture() {
  const job = name => ({ name, status: 'completed', conclusion: 'success' });
  const run = { id: 123, run_attempt: 1, event: 'pull_request', path: '.github/workflows/check.yml',
    head_sha: head, head_repository: { full_name: repo }, repository: { full_name: repo },
    status: 'completed', conclusion: 'success', created_at: '2026-01-01T10:00:00Z', updated_at: '2026-01-01T10:10:00Z' };
  const pr = { number: 12, merged_at: '2026-01-01T10:11:00Z', merge_commit_sha: sha,
    base: { ref: 'main', repo: { full_name: repo } }, head: { sha: head, repo: { full_name: repo } } };
  const commit = { sha: head, tree: { sha: tree } };
  const jobs = [{ ...job('ci-plan'), steps: [job('PR head tree matches tested tree')] },
    ...['node-check', 'compose-check', 'browser-visual'].map(job)];
  const runs = [run];
  const api = async path => {
    if (path.includes('/pulls?'))return [pr];
    if (path.includes('/git/commits/'))return commit;
    if (path.includes('/workflows/check.yml/runs?'))return { total_count: runs.length, workflow_runs: runs };
    if (path.includes('/attempts/1/jobs?'))return { total_count: jobs.length, jobs };
    throw Error('Unexpected API ' + path);
  };
  return { api, repo, sha, tree, pr, commit, run, jobs, runs };
}

test('reuses only a proven successful complete check for the exact merged tree', async() => {
  assert.deepEqual(await reusableCheck(fixture()), { pr: 12, runId: 123, head, tree });
});

for (const [name, mutate] of [
  ['different tree', f => { f.commit.tree.sha = 'd'.repeat(40); }],
  ['unmerged PR', f => { f.pr.merged_at = null; }],
  ['foreign PR', f => { f.pr.head.repo.full_name = 'other/project'; }],
  ['wrong base', f => { f.pr.base.ref = 'other'; }],
  ['unrelated merge commit', f => { f.pr.merge_commit_sha = 'd'.repeat(40); }],
  ['failed check', f => { f.run.conclusion = 'failure'; }],
  ['run after merge', f => { f.run.updated_at = '2026-01-01T10:12:00Z'; }],
  ['foreign run', f => { f.run.head_repository.full_name = 'other/project'; }],
  ['wrong workflow', f => { f.run.path = '.github/workflows/other.yml'; }],
  ['wrong head', f => { f.run.head_sha = 'd'.repeat(40); }],
  ['missing proof', f => { f.jobs[0].steps = []; }],
  ['skipped proof', f => { f.jobs[0].steps[0].conclusion = 'skipped'; }],
  ['skipped browser job', f => { f.jobs[3].conclusion = 'skipped'; }],
  ['missing Compose job', f => { f.jobs.splice(2, 1); }],
  ['duplicate job', f => { f.jobs.push(f.jobs[1]); }],
  ['newer unfinished run', f => { f.runs.push({ ...f.run, id: 124, created_at: '2026-01-01T10:01:00Z', status: 'in_progress', conclusion: null }); }],
  ['API unavailable', f => { f.api = async() => { throw Error('offline'); }; }]
]) {
  test('runs full CI when ' + name, async() => {
    const f = fixture(); mutate(f); assert.equal(await reusableCheck(f), null);
  });
}

test('main security gate requires a completed successful CodeQL job on the exact push SHA', async() => {
  const f = fixture();
  const run = { ...f.run, event: 'push', path: '.github/workflows/security.yml', head_sha: sha, head_branch: 'main' };
  const codeql = { name: 'CodeQL JavaScript security scan', status: 'completed', conclusion: 'success' };
  const api = async path => path.includes('/runs?')
    ? { total_count: 1, workflow_runs: [run] } : { total_count: 1, jobs: [codeql] };
  const input = { api, repo, sha };
  assert.equal(await mainSecurityStatus(input), 'success');
  codeql.conclusion = 'skipped';
  assert.equal(await mainSecurityStatus(input), 'failure');
  run.status = 'in_progress';
  assert.equal(await mainSecurityStatus(input), 'pending');
  run.status = 'completed'; run.conclusion = 'failure';
  assert.equal(await mainSecurityStatus(input), 'failure');
  run.conclusion = 'success'; run.head_sha = head;
  assert.equal(await mainSecurityStatus(input), 'failure');
});
