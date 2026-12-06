import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changesCode, hasRequiredReviewers, planRerun, summarizeRuns } from './github.js';

const run = (o: Partial<{ id: number; name: string; path: string; workflow_id: number; event: string; status: string; conclusion: string | null; created_at: string }>) =>
  ({ name: 'Deploy', event: 'pull_request', status: 'completed', conclusion: 'success', created_at: '2026-01-01T00:00:00Z', ...o });

test('a cancelled deploy run is reported as cancelled', () => {
  const r = summarizeRuns([run({ conclusion: 'cancelled' })]);
  assert.equal(r.deploy, 'cancelled');
  assert.deepEqual(r.failed, ['Deploy']);
});

test('a failed deploy run is reported as failed', () => {
  assert.equal(summarizeRuns([run({ conclusion: 'failure' })]).deploy, 'failed');
});

test('a newer success replaces an older cancelled run', () => {
  const r = summarizeRuns([
    run({ conclusion: 'cancelled', created_at: '2026-01-01T00:00:00Z' }),
    run({ conclusion: 'success', created_at: '2026-01-01T00:10:00Z' }),
  ]);
  assert.equal(r.deploy, 'success');
  assert.deepEqual(r.failed, []);
});

test('a cancelled run replaced by a newer running one on the same commit is not a failure', () => {
  const r = summarizeRuns([
    run({ id: 1, conclusion: 'cancelled', created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 2, event: 'push', status: 'in_progress', conclusion: null, created_at: '2026-01-01T00:05:00Z' }),
  ]);
  assert.equal(r.deploy, 'running');
  assert.deepEqual(r.failed, []);
  assert.equal(r.cancelledRunId, null);
});

test('a cancelled run with a newer success from another event is superseded', () => {
  const r = summarizeRuns([
    run({ id: 1, event: 'push', conclusion: 'cancelled', created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 2, conclusion: 'success', created_at: '2026-01-01T00:05:00Z' }),
  ]);
  assert.equal(r.deploy, 'success');
});

test('cancelled with no replacement names the run to re-run', () => {
  const r = summarizeRuns([run({ id: 7, conclusion: 'cancelled' })]);
  assert.equal(r.deploy, 'cancelled');
  assert.equal(r.cancelledRunId, 7);
});

test('a running deploy is running; no deploy run is unknown', () => {
  assert.equal(summarizeRuns([run({ status: 'in_progress', conclusion: null })]).deploy, 'running');
  assert.equal(summarizeRuns([run({ name: 'Other' })]).deploy, null);
});

test('only docs and notes means no code changed', () => {
  assert.equal(changesCode([]), false);
  assert.equal(changesCode(['NOTES.md', 'docs/findings.txt']), false);
  assert.equal(changesCode(['README.md', 'apps/api/src/x.ts']), true);
});

test('required reviewers are only counted when someone is listed', () => {
  assert.equal(hasRequiredReviewers([{ type: 'required_reviewers', reviewers: [{}] }]), true);
  assert.equal(hasRequiredReviewers([{ type: 'required_reviewers', reviewers: [] }]), false);
  assert.equal(hasRequiredReviewers([{ type: 'wait_timer' }]), false);
  assert.equal(hasRequiredReviewers(undefined), false);
});

// --- Dispatch falls back to the pre-rename workflow file ---------------------
import { dispatch, resetWorkflowNames } from './github.js';
import { LEGACY_WORKFLOW_FILE as OLD } from './legacy.js';
import { config } from './config.js';

async function withFiles(files: string[], fn: (calls: string[]) => Promise<void>) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  const env = config.environment;
  (config as { environment: string }).environment = 'production';
  config.allowedOwners.push('o');
  resetWorkflowNames();
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url).split('/workflows/')[1]!.split('/')[0]!);
    const ok = files.some((f) => String(url).includes(`/workflows/${f}/`));
    return new Response(ok ? null : JSON.stringify({ message: 'Not Found' }), { status: ok ? 204 : 404 });
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = real;
    (config as { environment: string }).environment = env;
    config.allowedOwners.pop();
  }
}
const repo = { owner: 'o', name: 'r' };

test('a repo with only the old workflow file is dispatched through the fallback, then remembered', async () => {
  await withFiles([OLD], async (calls) => {
    await dispatch(repo, 'openpocket.yml', 'main', {});
    assert.deepEqual(calls, ['openpocket.yml', OLD]);
    await dispatch(repo, 'openpocket.yml', 'main', {});
    assert.deepEqual(calls, ['openpocket.yml', OLD, OLD]);
  });
});

test('a repo with openpocket.yml uses it directly', async () => {
  await withFiles(['openpocket.yml', OLD], async (calls) => {
    await dispatch(repo, 'openpocket.yml', 'main', {});
    assert.deepEqual(calls, ['openpocket.yml']);
  });
});

test('a repo with neither workflow gets a plain-words error', async () => {
  await withFiles([], async () => {
    await assert.rejects(dispatch(repo, 'openpocket.yml', 'main', {}), /has no openpocket\.yml or .* workflow/);
  });
});

import { findTaskPull } from './github.js';
const prJson = { number: 45, html_url: 'u', state: 'open', merged_at: null, draft: false, title: 't', head: { sha: 'abc' } };
async function withPulls(answer: (url: string) => { status: number; body: unknown }, fn: () => Promise<void>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const a = answer(String(url));
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
  try { await fn(); } finally { globalThis.fetch = real; }
}

test('a task PR is found by its number when the head lookup finds nothing', async () => {
  await withPulls((u) => (u.includes('/pulls?') ? { status: 200, body: [] } : { status: 200, body: prJson }), async () => {
    const pr = await findTaskPull(repo, 'feat/x', 45);
    assert.equal(pr?.number, 45);
    assert.equal(pr?.state, 'open');
  });
});

test('a GitHub error is thrown, not read as "no pull request"', async () => {
  await withPulls(() => ({ status: 502, body: { message: 'bad gateway' } }), async () => {
    await assert.rejects(() => findTaskPull(repo, 'feat/x', 45), /GitHub answered 502/);
  });
});

test('no pull request anywhere is null', async () => {
  await withPulls((u) => (u.includes('/pulls?') ? { status: 200, body: [] } : { status: 404, body: { message: 'Not Found' } }), async () => {
    assert.equal(await findTaskPull(repo, 'feat/x', 45), null);
    assert.equal(await findTaskPull(repo, 'feat/x', null), null);
  });
});

import { summarizeRuns as sumRuns, failedRunIds as failedIds } from './github.js';

test('failed runs of the task workflow, or of an invalid workflow file, are not checks', () => {
  const t = '2026-01-01T10:00:00Z';
  const runs = [
    { id: 1, name: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', created_at: t },
    { id: 2, name: '.github/workflows/openpocket.yml', event: 'push', status: 'completed', conclusion: 'failure', created_at: t },
    { id: 3, name: 'OpenPocket', path: '.github/workflows/openpocket.yml', event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', created_at: t },
    { id: 4, name: 'Old task workflow', path: `.github/workflows/${OLD}`, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', created_at: t },
    { id: 5, name: '.github/workflows/other.yml', event: 'push', status: 'completed', conclusion: 'failure', created_at: t },
  ];
  const s = sumRuns(runs);
  assert.deepEqual(s.failed, []);
  assert.equal(s.total, 1);
  assert.deepEqual(failedIds(runs), []);
  assert.deepEqual(sumRuns([{ id: 6, name: 'CI', status: 'completed', conclusion: 'failure', created_at: t }]).failed, ['CI']);
});

// OP #691: a cancelled duplicate run on the same commit never marks the task Failed.
test('a newer cancelled run does not outrank a passed sibling of the same workflow', () => {
  const r = summarizeRuns([
    run({ id: 1, created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 2, conclusion: 'cancelled', created_at: '2026-01-01T00:00:05Z' }),
  ]);
  assert.deepEqual(r.failed, []);
  assert.equal(r.deploy, 'success');
});

test('a real failing run is still failed, also next to a cancelled one', () => {
  const r = summarizeRuns([
    run({ id: 1, conclusion: 'failure', created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 2, conclusion: 'cancelled', created_at: '2026-01-01T00:00:05Z' }),
  ]);
  assert.deepEqual(r.failed, ['Deploy']);
});

test('only cancelled runs still count as cancelled; a running run is pending', () => {
  assert.equal(summarizeRuns([run({ conclusion: 'cancelled' })]).deploy, 'cancelled');
  assert.deepEqual(summarizeRuns([run({ id: 1 }), run({ id: 2, status: 'in_progress', conclusion: null, created_at: '2026-01-01T00:00:09Z' })]).pending, ['Deploy']);
});

// OP #693 A: duplicate cancelled runs on one commit, any workflow, any event, any creation order.
test('a cancelled push run created after its passing pull_request twin is no failure, also for a workflow not called Deploy', () => {
  const r = summarizeRuns([
    run({ id: 1, name: 'Nightly', event: 'pull_request', conclusion: 'success', created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 2, name: 'Nightly', event: 'push', conclusion: 'cancelled', created_at: '2026-01-01T00:00:09Z' }),
    run({ id: 3, name: 'Deploy', event: 'push', conclusion: 'success', created_at: '2026-01-01T00:00:00Z' }),
    run({ id: 4, name: 'Deploy', event: 'pull_request', conclusion: 'cancelled', created_at: '2026-01-01T00:00:09Z' }),
  ]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.pending, []);
  assert.equal(r.deploy, 'success');
  assert.equal(r.total, 2);
});

test('a cancelled duplicate beside a run that is still going is not a failure, and a lone cancelled run still is', () => {
  const going = summarizeRuns([
    run({ id: 1, event: 'push', conclusion: 'cancelled', created_at: '2026-01-01T00:00:09Z' }),
    run({ id: 2, event: 'pull_request', status: 'in_progress', conclusion: null, created_at: '2026-01-01T00:00:00Z' }),
  ]);
  assert.deepEqual(going.failed, []);
  assert.equal(going.deploy, 'running');
  const lone = summarizeRuns([run({ id: 5, name: 'Other', conclusion: 'cancelled' })]);
  assert.deepEqual(lone.failed, ['Other']);
});

// OP #693 A (OP-642, task 680): the run name carries the pull request title, which changes once the task is in a feature.
// The cancelled Preview run and the green run of the same workflow on the same head commit must not be told apart by name.
test('a cancelled Preview run is no failure beside the green run of the same workflow with another run name', () => {
  const wf = { path: '.github/workflows/deploy.yml', workflow_id: 7, event: 'pull_request' };
  const r = summarizeRuns([
    run({ id: 46649595000, name: 'OpenPocket #680: Task window', path: '.github/workflows/openpocket.yml', workflow_id: 3, event: 'workflow_dispatch', conclusion: 'success' }),
    run({ ...wf, id: 46649596834, name: 'Preview · OpenPocket #680: Task window: move to another feature', conclusion: 'cancelled', created_at: '2026-12-01T12:47:00Z' }),
    run({ ...wf, id: 46649599730, name: 'OP-642: Task window: move to another feature into feature #31', conclusion: 'success', created_at: '2026-12-01T12:47:03Z' }),
    run({ ...wf, event: 'push', id: 46649599715, name: 'OP-642: Task window: move to another feature into feature #31', conclusion: 'success', created_at: '2026-12-01T12:47:02Z' }),
  ]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.pending, []);
  assert.equal(r.deploy, 'success');
});

test('re-running the checks ignores the cancelled run when the same workflow passed under another name', () => {
  const base = { workflowId: 7, path: '.github/workflows/deploy.yml', status: 'completed', url: 'u' };
  const plan = planRerun([
    { ...base, id: 1, name: 'Preview · OpenPocket #680: x', conclusion: 'cancelled', createdAt: '2026-12-01T12:47:00Z' },
    { ...base, id: 2, name: 'OP-642: x into feature #31', conclusion: 'success', createdAt: '2026-12-01T12:47:03Z' },
  ]);
  assert.equal(plan.action, 'refuse');
});

test('OP #728: a failed deploy run names the run to re-run', () => {
  const r = summarizeRuns([run({ id: 9, conclusion: 'failure' })]);
  assert.equal(r.deploy, 'failed');
  assert.equal(r.failedRunId, 9);
  assert.equal(r.cancelledRunId, null);
});
