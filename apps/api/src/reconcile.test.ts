import test from 'node:test';
import assert from 'node:assert/strict';
import { staleWorking, needsReconcile, checksGreenNow, rerunPlan, featureReconcile, runFact, CORRECTED, type ReconcileView, type FeatureFacts } from './reconcile.js';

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

// OP #695: the two real shapes. Feature 31 (Feature UI updates): tasks 642, 644 and 646 merged into the release branch, the
// release pull request merged into main, deploy run on main green. Feature 34 (Fix preview): the same, one task, one deploy.
const MERGE = '5fdba0800000000000000000000000000000000a';
const f31: FeatureFacts = {
  number: 31, state: 'open', prodState: null, deploySha: null,
  tasks: [642, 644, 646].map((n) => ({ taskId: n, ref: `OP-${n}`, state: 'in_feature', mergedIntoFeature: null })),
  releasePr: { number: 69, merged: true, mergeSha: MERGE }, run: 'success', runUrl: null,
};
const f34: FeatureFacts = {
  number: 34, state: 'open', prodState: null, deploySha: null,
  tasks: [{ taskId: 654, ref: 'OP-654', state: 'waiting', mergedIntoFeature: { prNumber: 70, sha: 'aaaaaaa1' } }],
  releasePr: { number: 71, merged: true, mergeSha: MERGE }, run: 'success', runUrl: null,
};

test('OP #695 b: feature 31 with its release PR merged and a green deploy run becomes Live, with a History line', () => {
  const fixes = featureReconcile(f31);
  assert.deepEqual(fixes.map((x) => x.kind), ['live']);
  assert.ok(fixes[0]!.kind === 'live' && fixes[0]!.line.startsWith(CORRECTED) && fixes[0]!.sha === MERGE);
});

test('OP #695 a: feature 34 counts a task merged into the release branch outside the engine, then goes Live', () => {
  const fixes = featureReconcile(f34);
  assert.deepEqual(fixes.map((x) => x.kind), ['task_in_feature', 'live']);
  assert.ok(fixes.every((x) => x.line.startsWith(CORRECTED)));
});

test('OP #695 b: a deploy still running is Going live; a failed one shows the failure; neither is Live', () => {
  assert.deepEqual(featureReconcile({ ...f31, run: 'running' }).map((x) => x.kind), ['going_out']);
  assert.deepEqual(featureReconcile({ ...f31, run: 'none' }).map((x) => x.kind), ['going_out']);
  const failed = featureReconcile({ ...f31, run: 'failed', runUrl: 'https://example.invalid/run/1' });
  assert.deepEqual(failed.map((x) => x.kind), ['failed']);
  assert.match(failed[0]!.line, /failed/);
});

test('OP #695 c: all tasks in but the release PR not merged stays Building and says what is missing', () => {
  const open = featureReconcile({ ...f31, releasePr: { number: 69, merged: false, mergeSha: null }, run: 'none' });
  assert.deepEqual(open.map((x) => x.kind), ['note']);
  assert.match(open[0]!.line, /not merged/);
  assert.match(featureReconcile({ ...f31, releasePr: null, run: 'none' })[0]!.line, /not opened yet/);
  assert.deepEqual(featureReconcile({ ...f31, tasks: [...f31.tasks, { taskId: 700, ref: 'OP-700', state: 'waiting', mergedIntoFeature: null }], releasePr: null, run: 'none' }), []);
});

test('OP #695 d: never Live without a successful run; a skipped run (deploy job skipped for a PR into a feature branch) is neither Live nor failed', () => {
  assert.equal(runFact({ status: 'completed', conclusion: 'skipped' }), 'unconfirmed');
  assert.equal(runFact({ status: 'completed', conclusion: 'success' }), 'success');
  assert.equal(runFact({ status: 'completed', conclusion: 'cancelled' }), 'failed');
  assert.equal(runFact(null), 'none');
  const fixes = featureReconcile({ ...f31, run: 'unconfirmed' });
  assert.deepEqual(fixes.map((x) => x.kind), ['note']);
  for (const run of ['none', 'running', 'unconfirmed', 'failed'] as const) assert.ok(!featureReconcile({ ...f31, run }).some((x) => x.kind === 'live'));
});

test('OP #695: idempotent. Live, closed, or already corrected records give no fixes', () => {
  assert.deepEqual(featureReconcile({ ...f31, state: 'live' }), []);
  assert.deepEqual(featureReconcile({ ...f31, state: 'closed' }), []);
  assert.deepEqual(featureReconcile({ ...f31, state: 'going_out', prodState: 'deploying', deploySha: MERGE, run: 'running' }), []);
  assert.deepEqual(featureReconcile({ ...f31, state: 'open', prodState: 'failed', deploySha: MERGE, run: 'failed' }), []);
  const after = { ...f34, tasks: f34.tasks.map((t) => ({ ...t, state: 'in_feature', mergedIntoFeature: null })) };
  assert.deepEqual(featureReconcile({ ...after, run: 'none', releasePr: null }).map((x) => x.kind), ['note']);
});

test('OP #742: a feature whose tasks are all in and whose branch is already in main becomes Live, even with no release pull request', () => {
  const facts: FeatureFacts = { number: 28, state: 'open', prodState: null, deploySha: null, tasks: [{ taskId: 1, ref: 'OP-1', state: 'in_feature', mergedIntoFeature: null }], releasePr: null, run: 'none', branchInMain: { mainSha: 'abcdef1234' } };
  const fixes = featureReconcile(facts);
  assert.deepEqual(fixes.map((x) => x.kind), ['contained']);
  assert.ok(fixes[0]!.kind === 'contained' && fixes[0]!.line.startsWith(CORRECTED) && fixes[0]!.sha === 'abcdef1234');
  assert.deepEqual(featureReconcile(facts).length, 1);
  assert.deepEqual(featureReconcile({ ...facts, state: 'live' }), [], 'idempotent: a Live feature is left alone');
});

test('OP #742: a new feature branch (no task in it) or one with a task still waiting is never Live because it is "in main"', () => {
  const base: FeatureFacts = { number: 9, state: 'open', prodState: null, deploySha: null, tasks: [], releasePr: null, run: 'none', branchInMain: { mainSha: 'abcdef1234' } };
  assert.deepEqual(featureReconcile(base), []);
  const waiting = featureReconcile({ ...base, tasks: [{ taskId: 1, ref: 'OP-1', state: 'in_feature', mergedIntoFeature: null }, { taskId: 2, ref: 'OP-2', state: 'waiting', mergedIntoFeature: null }] });
  assert.ok(!waiting.some((x) => x.kind === 'contained'));
});

// ---- OP #804: tasks follow GitHub -------------------------------------------------------------------------------------
import { taskReconcile } from './reconcile.js';
const stored = { state: 'pr_open', checks: 'running', checksDetail: null, conflicts: false };
const open = { state: 'open' as const, merged: false };

test('a task whose run finished and passed leaves Checking', () => {
  const d = taskReconcile(stored, { pr: open, checks: 'passed', checksDetail: null, conflicts: false });
  assert.equal(d.checks, 'passed');
  assert.equal(d.changed, true);
});
test('a failed run shows the failing checks', () => {
  const d = taskReconcile(stored, { pr: open, checks: 'failed', checksDetail: 'unit', conflicts: false });
  assert.deepEqual([d.checks, d.checksDetail], ['failed', 'unit']);
});
test('a merged pull request moves the stage; a closed one too', () => {
  assert.equal(taskReconcile(stored, { pr: { state: 'closed', merged: true }, checks: 'unread', checksDetail: null, conflicts: null }).stageChanged, 'merged');
  assert.equal(taskReconcile(stored, { pr: { state: 'closed', merged: false }, checks: 'unread', checksDetail: null, conflicts: null }).stageChanged, 'closed');
  assert.equal(taskReconcile({ ...stored, state: 'merged' }, { pr: { state: 'closed', merged: true }, checks: 'unread', checksDetail: null, conflicts: null }).changed, false);
});
test('unreadable GitHub keeps the last state', () => {
  assert.equal(taskReconcile(stored, { pr: null, checks: 'unread', checksDetail: null, conflicts: null }).changed, false);
  const d = taskReconcile({ ...stored, conflicts: true }, { pr: open, checks: 'unread', checksDetail: null, conflicts: null });
  assert.deepEqual([d.checks, d.conflicts, d.changed], ['running', true, false]);
});
test('a stale conflict flag clears when GitHub says mergeable', () => {
  const d = taskReconcile({ ...stored, checks: 'passed', conflicts: true }, { pr: open, checks: 'passed', checksDetail: null, conflicts: false });
  assert.equal(d.conflicts, false);
  assert.equal(d.changed, true);
});
test('no runs at all is nothing to wait for', () => {
  assert.equal(taskReconcile(stored, { pr: open, checks: 'none', checksDetail: null, conflicts: false }).checks, null);
});
