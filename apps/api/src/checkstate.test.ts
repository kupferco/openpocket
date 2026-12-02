import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRuns, isNonCheckRun } from './github.js';
import { checksValue, mayReadChecks, checksStale, checksChanged, STALE_CHECKS_MS } from './checkstate.js';

const NOW = Date.parse('2026-11-23T13:00:00Z');
const run = (o: Record<string, unknown>) => ({ id: 1, name: 'Control UI hosting', event: 'pull_request', path: '.github/workflows/control-ui.yml', status: 'completed', conclusion: 'success', created_at: '2026-11-23T12:16:58Z', run_started_at: '2026-11-23T12:16:58Z', ...o }) as Parameters<typeof summarizeRuns>[0][number];
const value = (raw: Parameters<typeof summarizeRuns>[0]) => checksValue(summarizeRuns(raw));

// Example app task (a PR): one workflow on the head sha, finished successfully (its jobs "deploy" and
// "Deploy Preview" are inside it, not separate runs).
test('Two-job success: the only run on the head sha finished, so checks passed', () => {
  assert.equal(value([run({ id: 45172808796 })]), 'passed');
});

test('Two-job success: the dispatched task run on the same sha is not a check, whatever its name or path form', () => {
  const dispatch = run({ id: 45170596181, name: 'OpenPocket #464: Hide reach test from sim', event: 'workflow_dispatch', path: '.github/workflows/openpocket.yml', status: 'in_progress', conclusion: null });
  assert.equal(value([run({}), dispatch]), 'passed');
  assert.equal(isNonCheckRun({ name: 'x', path: '.github/workflows/openpocket.yml@refs/heads/feat/hide-reach-test-from-sim' }), true);
  assert.equal(isNonCheckRun({ name: 'x', path: '.github/workflows/openpocket.yml@refs/pull/92/merge' }), true);
  assert.equal(isNonCheckRun({ name: 'Control UI hosting', path: '.github/workflows/control-ui.yml@refs/pull/92/merge' }), false);
});

test('Two-job success: several suites on one sha, all finished (success, skipped), is passed', () => {
  assert.equal(value([run({ id: 1 }), run({ id: 2, name: 'Deploy', event: 'push' }), run({ id: 3, name: 'cleanup', conclusion: 'skipped' })]), 'passed');
});

test('a re-run run is judged by its newest attempt', () => {
  const failedFirst = run({ id: 5, conclusion: 'failure', run_started_at: '2026-11-23T12:00:00Z' });
  const passedAgain = run({ id: 6, conclusion: 'success', run_started_at: '2026-11-23T12:30:00Z' });
  assert.equal(value([failedFirst, passedAgain]), 'passed');
});

test('still running while a run is genuinely in progress', () => {
  assert.equal(value([run({ id: 1 }), run({ id: 2, name: 'Deploy', event: 'push', status: 'in_progress', conclusion: null, run_started_at: '2026-11-23T12:50:00Z', created_at: '2026-11-23T12:50:00Z' })]), 'running');
});

// The earlier case (OP #468): checks that fail must still show as failed.
test('failure path: a finished failing run is failed, and failed wins over running', () => {
  assert.equal(value([run({ conclusion: 'failure' })]), 'failed');
  assert.deepEqual(summarizeRuns([run({ conclusion: 'failure' })]).failed, ['Control UI hosting']);
  assert.equal(value([run({ conclusion: 'timed_out' }), run({ id: 2, name: 'Deploy', path: '.github/workflows/deploy.yml', status: 'in_progress', conclusion: null, run_started_at: '2026-11-23T12:55:00Z', created_at: '2026-11-23T12:55:00Z' })]), 'failed');
  assert.equal(value([run({ conclusion: 'cancelled' })]), 'failed');
});

test('no runs at all is nothing to wait for (null), never running', () => {
  assert.equal(value([]), null);
  assert.equal(value([run({ name: 'OpenPocket #1', path: '.github/workflows/openpocket.yml', event: 'workflow_dispatch' })]), null);
});

// The gates that kept the old reconcile from ever reading GitHub.
test('mayReadChecks: needs a PR, an open stage and no coding run in flight', () => {
  const t = { prNumber: 92, state: 'preview_ready', runActive: false };
  assert.equal(mayReadChecks(t), true);
  assert.equal(mayReadChecks({ ...t, state: 'pr_open' }), true);
  assert.equal(mayReadChecks({ ...t, runActive: true }), false);
  assert.equal(mayReadChecks({ ...t, prNumber: null }), false);
  assert.equal(mayReadChecks({ ...t, state: 'working' }), false);
});

test('checksStale: running for a few minutes (or since an unknown time) is re-read', () => {
  assert.equal(checksStale(new Date(NOW - STALE_CHECKS_MS - 1000), NOW), true);
  assert.equal(checksStale(new Date(NOW - 30_000), NOW), false);
  assert.equal(checksStale(null, NOW), true);
});

test('checksChanged: a write only when GitHub disagrees with the stored value', () => {
  const stored = { checks: 'running', checksDetail: null, previewDeploy: null };
  assert.equal(checksChanged(stored, { checks: 'passed', detail: null, deploy: null }), true);
  assert.equal(checksChanged(stored, { checks: 'running', detail: null, deploy: null }), false);
});

test('the train stages are read from GitHub, a closed one is not', () => {
  for (const state of ['prod_queued', 'waiting_checks']) assert.equal(mayReadChecks({ prNumber: 1, state, runActive: false }), true);
  assert.equal(mayReadChecks({ prNumber: 1, state: 'closed', runActive: false }), false);
});
