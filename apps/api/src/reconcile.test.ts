import test from 'node:test';
import assert from 'node:assert/strict';
import { staleWorking, needsReconcile, checksGreenNow, rerunPlan, type ReconcileView } from './reconcile.js';

const now = Date.parse('2026-12-01T12:00:00Z');
const base: ReconcileView = { state: 'working', runActive: false, hasOpenJob: false, prNumber: 7, checks: null, stuck: false, failed: false, updatedAt: now - 10 * 60_000 };

test('OP #693 E: a task shown as Working whose run has ended is stale', () => {
  assert.equal(staleWorking(base, now), true);
  assert.equal(staleWorking({ ...base, runActive: true }, now), false);
  assert.equal(staleWorking({ ...base, hasOpenJob: true }, now), false);
  assert.equal(staleWorking({ ...base, updatedAt: now - 10_000 }, now), false); // just changed
  assert.equal(staleWorking({ ...base, pendingDispatchAt: now - 5_000 }, now), false); // a dispatch in the making
  assert.equal(staleWorking({ ...base, state: 'pr_open' }, now), false);
});

test('OP #693 E: Working, Stuck, Failed and running or failed checks are looked at again; quiet green ones are not', () => {
  assert.equal(needsReconcile(base, now), true);
  assert.equal(needsReconcile({ ...base, state: 'pr_open', stuck: true }, now), true);
  assert.equal(needsReconcile({ ...base, state: 'failed' }, now), true);
  assert.equal(needsReconcile({ ...base, state: 'pr_open', checks: 'running' }, now), true);
  assert.equal(needsReconcile({ ...base, state: 'pr_open', checks: 'passed' }, now), false);
  assert.equal(needsReconcile({ ...base, state: 'pr_open', checks: 'failed', updatedAt: now - 30_000 }, now), false);
  assert.equal(needsReconcile({ ...base, state: 'closed', prNumber: null }, now), false);
});

test('OP #693 E: only a green read on the head commit opens Approve; a stale failed or running flag does not decide', () => {
  assert.equal(checksGreenNow('passed'), true);
  for (const r of ['failed', 'running', 'none', 'skipped'] as const) assert.equal(checksGreenNow(r), false);
});

test('OP #693 F: Re-run checks asks GitHub first and falls back to an empty commit with no coding session', () => {
  assert.equal(rerunPlan({ rerun: 2, total: 2 }), 'github');
  assert.equal(rerunPlan({ rerun: 0, total: 2 }), 'empty_commit');
  assert.equal(rerunPlan({ rerun: 0, total: 0 }), 'empty_commit');
});
