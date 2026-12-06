import test from 'node:test';
import assert from 'node:assert/strict';
import { needsGroup, hasVisual, NEEDS_LABEL, NEEDS_ORDER, moveTargets, moveNote, canMoveToAnotherFeature } from './taskrules.js';

const base = { kind: 'preview' as const, statusKey: 'ready', previewUrl: 'https://p', changeType: 'app' };

test('four asks, in order: Answer, Preview, Review and approve, Do it', () => {
  assert.deepEqual(NEEDS_ORDER.map((g) => NEEDS_LABEL[g]), ['Answer', 'Preview', 'Review and approve', 'Do it']);
});
test('a visible app change is Preview', () => assert.equal(needsGroup(base), 'preview'));
test('docs and backend-only without a preview are Review', () => {
  assert.equal(needsGroup({ ...base, kind: 'review', changeType: 'repo' }), 'review');
  assert.equal(needsGroup({ ...base, previewUrl: null }), 'review');
  assert.equal(hasVisual({ ...base, kind: 'review' }), false);
});
test('a 3D model is Preview even with no preview URL', () => assert.equal(needsGroup({ ...base, kind: 'review', previewUrl: null, models: [{}] }), 'preview'));
test('plan questions are Answer', () => {
  assert.equal(needsGroup({ ...base, kind: 'planning', statusKey: 'plan' }), 'answer');
});
test('database and workflow are chips, not asks: database-only is Review and approve, with an app part it is Preview', () => {
  assert.equal(needsGroup({ ...base, kind: 'database' }), 'review');
  assert.equal(needsGroup({ ...base, kind: 'workflow', changeType: 'pipeline' }), 'review');
  assert.equal(needsGroup({ ...base, schemaWait: 'prod' }), 'preview');
});
test('manual steps are Do on the computer', () => {
  assert.equal(needsGroup({ ...base, agentSteps: ['run `x`'] }), 'computer');
  assert.equal(needsGroup({ ...base, statusKey: 'manual' }), 'computer');
});
test('several kinds: a blocking step first, then plan questions, then the visual, else Review and approve', () => {
  assert.equal(needsGroup({ ...base, kindAlso: ['database', 'workflow'] }), 'preview');
  assert.equal(needsGroup({ ...base, agentSteps: ['x'], schemaWait: 'prod' }), 'computer');
  assert.equal(needsGroup({ ...base, kind: 'planning', statusKey: 'plan', agentSteps: ['x'] }), 'computer');
  assert.equal(needsGroup({ ...base, kind: 'planning', statusKey: 'plan', kindAlso: ['preview'] }), 'answer');
  assert.equal(needsGroup({ ...base, kindAlso: ['review'] }), 'preview');
});

import { taskFacts } from './taskrules.js';
test('facts: chips are flags, several at once', () => {
  assert.deepEqual(taskFacts({ ...base, kindAlso: ['database', 'workflow'] }).chips, ['database', 'code', 'workflow']);
  assert.deepEqual(taskFacts({ ...base, kind: 'review', changeType: 'repo' }).chips, []);
  assert.deepEqual(taskFacts({ ...base, schemaWait: 'prod' }).chips, ['database', 'code']);
});
test('facts: risk level and heavy', () => {
  assert.equal(taskFacts({ ...base, kind: 'database' }).risk, 'high');
  assert.equal(taskFacts({ ...base, kind: 'workflow' }).heavy, true);
  assert.equal(taskFacts(base).risk, 'medium');
  assert.equal(taskFacts({ ...base, kind: 'review', changeType: 'repo' }).risk, 'low');
  assert.equal(taskFacts(base).heavy, false);
});
test('facts: visual and blocking steps', () => {
  assert.equal(taskFacts(base).visual, true);
  assert.equal(taskFacts({ ...base, needsPreview: false }).visual, false);
  assert.deepEqual(taskFacts({ ...base, agentSteps: ['a'] }).blockingSteps, ['a']);
  assert.equal(taskFacts({ ...base, statusKey: 'manual' }).blocked, true);
  assert.equal(taskFacts(base).blocked, false);
});

test('feature strip, stage word and checks choices (OP #673)', async () => {
  const r = await import('./taskrules.js');
  const f = { id: 3, number: 7, title: 'Checkout', stageLabel: 'Building', taskState: 'in_feature' as const, tasksIn: 2, tasksTotal: 5, machine: 'Always GitHub', agent: 'Sonnet' };
  assert.deepEqual(r.featureStripRows(f), { partOf: { label: '#7 Checkout', status: 'Building · 2 of 5 in' }, runsWith: { machine: 'Always GitHub', agent: 'Sonnet' } });
  assert.equal(r.featureStripRows(null), null);
  assert.equal(r.featureStage(f, 'Live'), 'In feature');
  assert.equal(r.featureStage({ taskState: 'waiting' }, 'Going live'), 'In feature');
  assert.equal(r.featureStage({ taskState: 'waiting' }, 'Needs action'), 'Needs action');
  assert.equal(r.featureStage(null, 'Live'), 'Live');
  assert.deepEqual(r.CHECKS_CHOICES.map((c) => c.id), ['full', 'cheap', 'none']);
});

import { featureTaskActions, featureTaskWaitsForOwner } from './taskrules.js';
test('a task in a feature offers Approve and Reject only when it is ready for review', () => {
  const at = (statusKey: string, state: 'waiting' | 'in_feature' | 'rejected' | 'taken_out' = 'waiting', featureOpen = true) => featureTaskActions({ featureOpen, state, statusKey });
  assert.deepEqual(at('ready'), ['approve', 'reject']);
  for (const k of ['working', 'fixing', 'awaiting', 'manual', 'paused']) assert.deepEqual(at(k), [], k);
  assert.equal(featureTaskWaitsForOwner({ state: 'waiting', statusKey: 'working' }), false);
  assert.equal(featureTaskWaitsForOwner({ state: 'waiting', statusKey: 'ready' }), true);
  assert.deepEqual(at('working', 'in_feature'), ['take_out']);
  assert.deepEqual(at('working', 'rejected'), ['put_back']);
  assert.deepEqual(at('ready', 'waiting', false), []);
});

// ---- OP #680: move a task to another feature ----
const moveAll = [
  { id: 1, number: 1, title: 'Task codes', state: 'open', stage: 'building', projectId: 7, tasksIn: 1, tasksTotal: 3 },
  { id: 2, number: 2, title: 'Search', state: 'open', stage: 'building', projectId: 7, tasksIn: 1, tasksTotal: 2 },
  { id: 3, number: 3, title: 'On staging', state: 'open', stage: 'staging', projectId: 7, tasksIn: 2, tasksTotal: 2 },
  { id: 4, number: 4, title: 'Other project', state: 'open', stage: 'building', projectId: 8, tasksIn: 0, tasksTotal: 0 },
  { id: 6, number: 6, title: 'Live', state: 'live', stage: 'building', projectId: 7, tasksIn: 0, tasksTotal: 1 },
];
test('move targets: only the other open, building features of the project', () => {
  assert.deepEqual(moveTargets({ id: 1 }, 7, moveAll), [{ id: 2, label: '#2 Search', status: 'Building · 1 of 2 tasks done' }]);
});
test('move note: warns about the revert for a merged task, else says nothing is undone', () => {
  const merged = moveNote('OP-665', { taskState: 'in_feature', title: 'Task codes' }, 'the new feature');
  assert.equal(merged.kind, 'revert_first');
  assert.equal(merged.tone, 'warning');
  assert.match(merged.text, /reverted/);
  const waiting = moveNote('OP-665', { taskState: 'waiting', title: 'Task codes' }, 'Search');
  assert.equal(waiting.kind, 'nothing_undone');
  assert.match(waiting.text, /nothing is undone/);
  assert.equal(canMoveToAnotherFeature({ stageLabel: 'Building' }), true);
  assert.equal(canMoveToAnotherFeature({ stageLabel: 'On staging' }), false);
  assert.equal(canMoveToAnotherFeature(null), false);
});

// OP #705: the approve label and target are decided here only.
import { approveDecision, APPROVE_INTO_FEATURE_LABEL } from './taskrules.js';
import { readFileSync } from 'node:fs';
test('approveDecision: in an open feature the target is the feature, never main', () => {
  const f = (stageLabel: string, taskState: string) => ({ stageLabel, taskState: taskState as 'waiting', ref: 'OP-F47', number: 47 });
  const d = approveDecision(f('Building', 'waiting'), 'Approve');
  assert.deepEqual([d.show, d.target, d.label], [true, 'feature', APPROVE_INTO_FEATURE_LABEL]);
  assert.equal(d.line, 'Merges into feature OP-F47, goes live when the feature does');
  for (const s of ['in_feature', 'rejected', 'taken_out']) assert.equal(approveDecision(f('On staging', s), 'Approve').show, false);
  assert.equal(approveDecision(f('Live', 'in_feature'), 'Approve').target, 'main');
  assert.deepEqual(approveDecision(null, 'Approve'), { show: true, target: 'main', label: 'Approve', line: null });
});
test('screens never write the "Approve into feature" label themselves', () => {
  for (const file of ['../../web/src/features.tsx', '../../web/src/App.tsx', '../../web/src/tasks.ts']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/['">]Approve into feature['"<]/.test(src.replace(/Approve \$\{[^`]*into the feature/g, '')), `${file} hard-codes the label`);
  }
});

// ---- OP #730: Stale, and Live means merged into the default branch ----
import { isStale, mergedIntoDefault, mergedIntoOtherBranch, wronglyMergedIntoFeature, STALE_LABEL } from './taskrules.js';

test('stale: closed or archived, never merged, no feature', () => {
  assert.equal(STALE_LABEL, 'Stale');
  assert.equal(isStale({ state: 'closed', feature: null }), true);
  assert.equal(isStale({ state: 'failed', archiveOverride: 'archived', feature: null }), true);
});

test('stale: merged tasks are never stale, a leftover feature row never hides a closed task', () => {
  assert.equal(isStale({ state: 'merged', archiveOverride: 'archived', feature: null }), false);
  assert.equal(isStale({ state: 'closed', feature: { id: 1 } }), true);
  assert.equal(isStale({ state: 'merged', archiveOverride: 'archived', feature: { id: 1 } }), false);
  assert.equal(isStale({ state: 'pr_open', feature: null }), false); // open work is not stale
});

test('Live needs the default branch: a merge into a release branch is only In feature', () => {
  assert.equal(mergedIntoDefault({ merged: true, base: 'main' }, 'main'), true);
  assert.equal(mergedIntoDefault({ merged: true }, 'main'), true); // unknown base reads as before
  assert.equal(mergedIntoDefault({ merged: true, base: 'release/69-x' }, 'main'), false);
  assert.equal(mergedIntoOtherBranch({ merged: true, base: 'release/69-x' }, 'main'), true);
  assert.equal(mergedIntoOtherBranch({ merged: false, base: 'release/69-x' }, 'main'), false);
});

test('a task wrongly recorded as merged (only merged into its open feature) is found; one that also reached main is not', () => {
  const into = { merged: true, base: 'release/69-x' }; const main = { merged: true, base: 'main' };
  assert.equal(wronglyMergedIntoFeature({ state: 'merged' }, { state: 'open' }, [into], 'main', 'release/69-x'), true);
  assert.equal(wronglyMergedIntoFeature({ state: 'merged' }, { state: 'open' }, [into, main], 'main', 'release/69-x'), false);
  assert.equal(wronglyMergedIntoFeature({ state: 'merged' }, { state: 'going_out' }, [into], 'main', 'release/69-x'), false);
  assert.equal(wronglyMergedIntoFeature({ state: 'pr_open' }, { state: 'open' }, [into], 'main', 'release/69-x'), false);
});

test('OP #733: a feature is Backlog only when it has tasks and none has started', async () => {
  const { featureIsBacklog } = await import('./taskrules.js');
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 2 }), true);
  assert.equal(featureIsBacklog({ tasksTotal: 1, notStarted: 1 }), true);
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 1 }), false);
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 0 }), false);
  assert.equal(featureIsBacklog({ tasksTotal: 0, notStarted: 0 }), false, 'an empty feature is not Backlog');
});

test('OP #733: a not-started task sits in Needs action, there is no Backlog group', async () => {
  const { groupOf, TASK_GROUPS } = await import('./taskgroups.js');
  assert.ok(!(TASK_GROUPS as string[]).includes('backlog'));
  assert.equal(groupOf({ status: { key: 'backlog', waiting: null } as never, updatedAt: new Date().toISOString() }), 'needs_action');
});

test('OP #742: a feature has work when it has a task and not all of them are unstarted', async () => {
  const { featureHasWork } = await import('./taskrules.js');
  assert.equal(featureHasWork({ tasksTotal: 0, notStarted: 0 }), false);
  assert.equal(featureHasWork({ tasksTotal: 2, notStarted: 2 }), false);
  assert.equal(featureHasWork({ tasksTotal: 2, notStarted: 1 }), true);
  assert.equal(featureHasWork({ tasksTotal: 1, notStarted: 0 }), true);
});

// OP #764: one outcome, one place; a leftover feature row never hides a closed task.
test('a closed unmerged task is stale and Closed whether or not a feature row is left; a feature says Live or Closed', async () => {
  const r = await import('./taskrules.js');
  assert.equal(r.isStale({ state: 'closed', feature: { id: 1 } }), true);
  assert.equal(r.isStale({ state: 'closed' }), true);
  assert.equal(r.isStale({ state: 'merged', archiveOverride: 'archived' }), false);
  assert.equal(r.taskOutcome({ state: 'closed', feature: { id: 1 } } as never), 'Closed');
  assert.equal(r.taskOutcome({ state: 'merged' }), 'Live');
  assert.equal(r.taskOutcome({ state: 'working' }), null);
  assert.equal(r.featureOutcome('live'), 'Live');
  assert.equal(r.featureOutcome('closed'), 'Closed');
  assert.equal(r.featureOutcome('open'), null);
  assert.notEqual(r.STALE_HINT.toLowerCase().includes('archived'), true);
});

test('OP #728: a missing, stale or failed preview never blocks approving into a feature', () => {
  const at = (statusKey: string, extra: { previewDeploy?: string | null; checks?: string | null; conflicts?: boolean } = {}) => featureTaskActions({ featureOpen: true, state: 'waiting', statusKey, ...extra });
  assert.deepEqual(at('nopreview'), ['approve', 'reject']);
  assert.deepEqual(at('fixing', { previewDeploy: 'failed', checks: 'passed' }), ['approve', 'reject']);
  assert.deepEqual(at('fixing', { previewDeploy: 'cancelled', checks: 'passed' }), ['approve', 'reject']);
  assert.deepEqual(at('fixing', { previewDeploy: 'failed', checks: 'passed', conflicts: true }), []);
  assert.deepEqual(at('fixing', { previewDeploy: null, checks: 'failed' }), []);
  assert.equal(featureTaskWaitsForOwner({ state: 'waiting', statusKey: 'nopreview' }), true);
});
