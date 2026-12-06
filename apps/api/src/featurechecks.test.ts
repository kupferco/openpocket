import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureChecksGate, featureWaitingLine, NO_CHECKS_WAIT_MS } from './featurechecks.js';

const base = { total: 3, passed: 3, failed: [] as string[], pending: [] as string[], requestedAt: 0, now: 1000 };

test('a feature waits for its branch checks (OP #669 step 2)', () => {
  assert.equal(featureChecksGate(base).action, 'go');
  assert.equal(featureChecksGate({ ...base, passed: 1, pending: ['test'] }).action, 'wait');
  assert.match(featureChecksGate({ ...base, pending: ['test'] }).line, /Waiting for the feature's checks \(test\)/);
  const f = featureChecksGate({ ...base, failed: ['typecheck'] });
  assert.equal(f.action, 'failed');
  assert.match(f.line, /typecheck/);
});

test('no checks at all is bounded, never a forever wait', () => {
  const none = { ...base, total: 0, passed: 0 };
  assert.equal(featureChecksGate(none).action, 'wait');
  assert.equal(featureChecksGate({ ...none, now: NO_CHECKS_WAIT_MS }).action, 'go');
});

test('the board line says what a feature waits for', () => {
  assert.match(featureWaitingLine('approval')!, /approval on GitHub/);
  assert.match(featureWaitingLine('checking')!, /checks/);
  assert.match(featureWaitingLine('queued')!, /deploy before it/);
  assert.equal(featureWaitingLine('deploying'), null);
  assert.equal(featureWaitingLine(null), null);
});

// OP #744: the state shown on the feature page and in the table
import { checksView, featureChecksState, showsChecks, type RunFact } from './featurechecks.js';
import { createChecksReader } from './featurechecksread.js';
let n744 = 0;
const rf = (status: string, conclusion: string | null, extra: Partial<RunFact> = {}): RunFact => ({ id: ++n744, name: `wf${n744}`, status, conclusion, url: `https://run/${n744}`, createdAt: new Date(1_000 + n744).toISOString(), ...extra });

test('OP #744: running, passed, failed and none', () => {
  assert.equal(featureChecksState({ headSha: 'a', runsSha: 'a', runs: [rf('completed', 'success'), rf('in_progress', null)] }).state, 'running');
  assert.equal(featureChecksState({ headSha: 'a', runsSha: 'a', runs: [rf('completed', 'success'), rf('completed', 'skipped')] }).state, 'passed');
  const failed = featureChecksState({ headSha: 'a', runsSha: 'a', runs: [rf('in_progress', null), rf('completed', 'failure')], failedJob: 'browser: ui:check failed' });
  assert.equal(failed.state, 'failed'); assert.equal(failed.failedJob, 'browser: ui:check failed'); assert.match(failed.detail, /browser: ui:check failed/);
  const none = featureChecksState({ headSha: 'a', runsSha: 'a', runs: [] });
  assert.equal(none.state, 'none'); assert.equal(none.url, null); assert.equal(none.text, 'Runs once when the feature is ready to go out');
});
test('OP #744: runs of another commit do not count (stale commit)', () => {
  assert.equal(featureChecksState({ headSha: 'new', runsSha: 'old', runs: [rf('completed', 'failure')] }).state, 'none');
  assert.equal(featureChecksState({ headSha: null, runsSha: null, runs: [rf('completed', 'success')] }).state, 'none');
});
test('OP #744: a cancelled duplicate of a workflow that passed does not fail the checks; the task workflow is not a check', () => {
  const ok = rf('completed', 'success', { workflowId: 5 });
  const dupe = rf('completed', 'cancelled', { workflowId: 5 });
  assert.equal(featureChecksState({ headSha: 'a', runsSha: 'a', runs: [ok, dupe] }).state, 'passed');
  assert.equal(featureChecksState({ headSha: 'a', runsSha: 'a', runs: [rf('completed', 'failure', { path: '.github/workflows/openpocket.yml@refs/heads/x' })] }).state, 'none');
});
test('OP #744: only Building and Deploying features show checks', () => {
  assert.equal(showsChecks('open'), true); assert.equal(showsChecks('going_out'), true);
  assert.equal(showsChecks('live'), false); assert.equal(showsChecks('closed'), false);
});

test('OP #744: the reader caches, names the failing job and never waits longer than asked', async () => {
  let reads = 0; let t = 0;
  const failing = rf('completed', 'failure');
  const reader = createChecksReader({ runsForSha: async () => { reads++; return [failing]; }, failedJobLabel: async () => 'browser: ui:check failed', now: () => t });
  const repo = { owner: 'o', name: 'r' };
  const first = await reader.read(repo, 'sha1', 500);
  assert.equal(first.state, 'failed'); assert.equal(first.failedJob, 'browser: ui:check failed');
  await reader.read(repo, 'sha1', 0); assert.equal(reads, 1);
  t = 60_000; await reader.read(repo, 'sha1', 500); assert.equal(reads, 2);
  assert.equal((await reader.read(repo, null)).state, 'none');
  const slow = createChecksReader({ runsForSha: () => new Promise(() => undefined), failedJobLabel: async () => null });
  assert.equal((await slow.read(repo, 'x', 20)).state, 'unknown');
  assert.equal((await slow.read(repo, 'x', 0)).state, 'unknown');
  assert.equal(checksView('unknown', null).text, 'Checking…');
});
