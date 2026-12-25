import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/;
const REQUIRED_JOBS = ['node-check', 'compose-check', 'browser-visual'];
const PROOF_STEP = 'PR head tree matches tested tree';

function validRun(run, repo, sha, event, path) {
  return run?.head_sha === sha && run.event === event && run.path === path
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo
    && Number.isSafeInteger(run.id) && run.id > 0
    && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0;
}

function newest(runs) {
  return [...runs].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0];
}

function passed(job) {
  return job?.status === 'completed' && job.conclusion === 'success';
}

function uniqueJob(jobs, name) {
  const found = jobs.filter(job => job.name === name);
  return found.length === 1 ? found[0] : null;
}

async function jobsFor(api, repo, run) {
  const result = await api(`repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  if (!Array.isArray(result.jobs) || result.total_count !== result.jobs.length) throw Error('Incomplete jobs response');
  return result.jobs;
}

// The API's PR run head SHA is not necessarily the actual checked merge SHA.
// The proof step records that the exact tested merge tree equalled that head.
// Never reuse from a fork, unmerged PR, failed/skipped job, or different tree.
export async function reusableCheck({ api, repo, sha, tree }) {
  if (!SHA.test(sha) || !SHA.test(tree)) return null;
  try {
    const associated = await api(`repos/${repo}/commits/${sha}/pulls?per_page=100`);
    const matches = associated.filter(pr => pr.merged_at && pr.merge_commit_sha === sha
      && pr.base?.ref === 'main' && pr.base.repo?.full_name === repo
      && pr.head?.repo?.full_name === repo && SHA.test(pr.head.sha));
    if (matches.length !== 1) return null;
    const pr = matches[0];
    const head = pr.head.sha;
    const commit = await api(`repos/${repo}/git/commits/${head}`);
    if (commit.sha !== head || commit.tree?.sha !== tree) return null;
    const result = await api(`repos/${repo}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${head}&per_page=100`);
    if (!Array.isArray(result.workflow_runs) || result.total_count !== result.workflow_runs.length) return null;
    const run = newest(result.workflow_runs);
    if (!validRun(run, repo, head, 'pull_request', '.github/workflows/check.yml')
      || !passed(run) || !(Date.parse(run.updated_at) <= Date.parse(pr.merged_at))) return null;
    const jobs = await jobsFor(api, repo, run);
    if (!REQUIRED_JOBS.every(name => passed(uniqueJob(jobs, name)))) return null;
    const plan = uniqueJob(jobs, 'ci-plan');
    if (!passed(plan) || !plan.steps?.some(step => step.name === PROOF_STEP && passed(step))) return null;
    return { pr: pr.number, runId: run.id, head, tree };
  } catch {
    // Unavailable API, missing records, expired/deleted branch, etc. must
    // cause a full check, not a bypass or a broken release pipeline.
    return null;
  }
}

export async function mainSecurityStatus({ api, repo, sha }) {
  if (!SHA.test(sha)) return 'failure';
  const result = await api(`repos/${repo}/actions/workflows/security.yml/runs?event=push&head_sha=${sha}&per_page=100`);
  if (!Array.isArray(result.workflow_runs) || result.total_count !== result.workflow_runs.length) return 'failure';
  const run = newest(result.workflow_runs);
  if (!run) return 'pending';
  if (!validRun(run, repo, sha, 'push', '.github/workflows/security.yml') || run.head_branch !== 'main') return 'failure';
  if (run.status !== 'completed') return 'pending';
  if (!passed(run)) return 'failure';
  const jobs = await jobsFor(api, repo, run);
  return passed(uniqueJob(jobs, 'CodeQL JavaScript security scan')) ? 'success' : 'failure';
}

function ghApi(path) {
  return JSON.parse(execFileSync('gh', ['api', path], {
    encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024
  }));
}
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

async function plan() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  if (!SHA.test(sha) || git('rev-parse', 'HEAD') !== sha) throw Error('Unexpected checkout');
  const tree = git('rev-parse', 'HEAD^{tree}');
  let proof = false;
  let reused = null;
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    try {
      const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
      const head = pr.head.sha;
      if (pr.base.ref === 'main' && pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo && SHA.test(head)) {
        const commit = await ghApi(`repos/${repo}/git/commits/${head}`);
        proof = commit.sha === head && commit.tree?.sha === tree;
      }
    } catch { /* No proof, but still execute every test. */ }
  } else if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/main') {
    reused = await reusableCheck({ api: ghApi, repo, sha, tree });
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `reuse=${Boolean(reused)}\npr_tree_matches=${proof}\n`);
  const summary = reused
    ? `Reuse complete CI from PR #${reused.pr}, run ${reused.runId}, head ${reused.head}; identical tree ${tree}.`
    : `Full CI required for ${sha}; tree ${tree}.`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
}

async function requireSecurity() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.EXPECTED_SHA;
  if (!SHA.test(sha) || git('rev-parse', 'HEAD') !== sha) throw Error('Unexpected smoke checkout');
  // CodeQL remains on main for default-branch alert tracking. It runs in
  // parallel with check, so the usual case needs no additional waiting.
  const deadline = Date.now() + 5 * 60_000;
  do {
    const status = await mainSecurityStatus({ api: ghApi, repo, sha });
    if (status === 'success') {
      console.log('Main security scan verified for ' + sha);
      return;
    }
    if (status === 'failure') throw Error('Main security scan failed or has invalid evidence');
    await new Promise(resolve => setTimeout(resolve, 10000));
  } while (Date.now() < deadline);
  throw Error('Main security scan did not complete within the gate timeout');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'plan') await plan();
  else if (process.argv[2] === 'security') await requireSecurity();
  else throw Error('Unknown CI gate command');
}
