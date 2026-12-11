import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criterionOf, splitAfter, checkAfter, checkAll, heavyDeployBlockers, cannotDeployAfter, deployAfterLine, bouncedNote, cannotSendAfter, sendAfterLine, sendBouncedNote } from './deployafter.js';

const b = (state: string, o: object = {}) => ({ id: 271, state, ...o });

test('met only when the picked task is Live', () => {
  assert.equal(checkAfter(271, b('merged', { prodState: 'live' })).kind, 'met');
  for (const s of [b('merged', { prodState: 'deploying' }), b('prod_queued'), b('preview_ready'), b('working')]) assert.equal(checkAfter(271, s).kind, 'waiting');
});

test('failure cases cancel it: failed, closed, bounced from prod, prod deploy failed, gone, archived', () => {
  assert.match((checkAfter(271, b('failed')) as { why: string }).why, /OP-271 failed/);
  assert.match((checkAfter(271, b('closed')) as { why: string }).why, /closed/);
  assert.match((checkAfter(271, b('prod_skipped')) as { why: string }).why, /bounced back from prod/);
  assert.match((checkAfter(271, b('merged', { prodState: 'failed' })) as { why: string }).why, /production deploy of OP-271 failed/);
  assert.equal(checkAfter(271, null).kind, 'blocked');
  assert.equal(checkAfter(271, b('preview_ready', { archived: true })).kind, 'blocked');
  // A failure that is being fixed is still waiting.
  assert.equal(checkAfter(271, b('failed', { fixing: true })).kind, 'waiting');
});

test('several tasks: all live to go, any failure blocks', () => {
  const live = b('merged', { prodState: 'live' });
  assert.equal(checkAll([1, 2], [live, live]).kind, 'met');
  assert.equal(checkAll([1, 2], [live, b('merged', { prodState: 'deploying' })]).kind, 'waiting');
  const r = checkAll([1, 2], [b('closed'), b('merged', { prodState: 'deploying' })]);
  assert.equal(r.kind, 'blocked');
});

test('a database or workflow deploy waits for the other one in progress, nothing else does', () => {
  const peers = [
    { id: 271, state: 'merged', prodState: 'deploying', kind: 'database' as const, kindAlso: [] },
    { id: 272, state: 'merged', prodState: 'live', kind: 'database' as const, kindAlso: [] },
    { id: 275, state: 'prod_queued', kind: 'preview' as const, kindAlso: [] },
    { id: 276, state: 'prod_queued', kind: 'workflow' as const, kindAlso: [] },
  ];
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'database', kindAlso: ['workflow'] }, peers), [271, 276]);
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'workflow', kindAlso: [] }, peers), [271, 276]);
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'preview', kindAlso: [] }, peers), []);
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'database', kindAlso: [] }, [peers[1]!]), []);
  assert.deepEqual(heavyDeployBlockers({ id: 276, kind: 'workflow', kindAlso: [] }, [peers[3]!]), []);
});

test('only a ready task can be set to deploy after others', () => {
  const t = { id: 273, state: 'preview_ready', runActive: false, prNumber: 5 };
  assert.equal(cannotDeployAfter(t, [271]), null);
  assert.ok(cannotDeployAfter(t, []));
  assert.ok(cannotDeployAfter(t, [273]));
  assert.ok(cannotDeployAfter({ ...t, state: 'awaiting' }, [271]));
  assert.ok(cannotDeployAfter({ ...t, runActive: true }, [271]));
  assert.ok(cannotDeployAfter({ ...t, state: 'failed' }, [271]));
  assert.ok(cannotDeployAfter({ ...t, prNumber: null }, [271]));
});

test('plain texts', () => {
  assert.equal(deployAfterLine([271, 272]), 'Deploys after OP-271, OP-272');
  assert.match(bouncedNote('OP-271 failed'), /^Not deployed: OP-271 failed\./);
});

test('send back after: only a task with a branch and nothing running can wait', () => {
  const t = { id: 160, state: 'preview_ready', runActive: false };
  assert.equal(cannotSendAfter(t, [302]), null);
  assert.equal(cannotSendAfter({ ...t, state: 'failed' }, [302]), null);
  assert.ok(cannotSendAfter(t, []));
  assert.ok(cannotSendAfter(t, [160]));
  assert.ok(cannotSendAfter({ ...t, state: 'awaiting' }, [302]));
  assert.ok(cannotSendAfter({ ...t, state: 'backlog' }, [302]));
  assert.ok(cannotSendAfter({ ...t, runActive: true }, [302]));
});

test('send back after: goes only when all are live; failed or closed blocks with a plain note', () => {
  const live = b('merged', { prodState: 'live' });
  assert.equal(checkAll([302], [live]).kind, 'met');
  assert.equal(checkAll([302], [b('merged', { prodState: 'deploying' })]).kind, 'waiting');
  assert.equal(checkAll([302], [b('closed')]).kind, 'blocked');
  assert.equal(checkAll([302], [b('failed')]).kind, 'blocked');
  assert.equal(sendAfterLine([302]), 'Follow-up waits for OP-302');
  assert.match(sendBouncedNote('OP-302 was closed'), /^Follow-up not sent: OP-302 was closed\./);
});

test('heavy deploy blockers can come from the train rows instead of task states', () => {
  const peers = [
    { id: 271, state: 'merged', prodState: 'live', kind: 'database' as const, kindAlso: [] },
    { id: 276, state: 'merged', prodState: 'live', kind: 'workflow' as const, kindAlso: [] },
  ];
  // the rows say 276 is still in a batch in flight; the task state alone would say nothing is
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'database', kindAlso: [] }, peers, new Set([276])), [276]);
  assert.deepEqual(heavyDeployBlockers({ id: 273, kind: 'database', kindAlso: [] }, peers, new Set()), []);
});

test('after_merged: met once merged, whatever the prod deploy does', () => {
  for (const s of [b('merged', { prodState: 'deploying' }), b('merged', { prodState: 'failed' }), b('merged', { prodState: 'live' })]) assert.equal(checkAfter(271, s, 'after_merged').kind, 'met');
  for (const s of [b('prod_queued'), b('preview_ready'), b('working')]) assert.equal(checkAfter(271, s, 'after_merged').kind, 'waiting');
  // The default still waits for Live.
  assert.equal(checkAfter(271, b('merged', { prodState: 'deploying' })).kind, 'waiting');
});

test('after_merged: closed, failed or archived tasks still block', () => {
  for (const s of [b('closed'), b('failed'), b('no_changes'), b('prod_skipped'), b('merged', { archived: true, prodState: 'deploying' })]) {
    // an archived merged task is already merged, so only the unmerged ones block
    const r = checkAfter(271, s, 'after_merged');
    assert.equal(r.kind, s.state === 'merged' ? 'met' : 'blocked');
  }
  assert.equal(checkAll([1, 2], [b('merged'), b('closed', { id: 2 })], 'after_merged').kind, 'blocked');
  assert.equal(checkAll([1, 2], [b('merged'), b('merged', { id: 2 })], 'after_merged').kind, 'met');
});

test('after_merged wording', () => {
  assert.equal(deployAfterLine([5], 'after_merged'), 'Deploys after OP-5 is merged');
  assert.equal(deployAfterLine([5]), 'Deploys after OP-5');
  assert.equal(sendAfterLine([5, 6], 'after_merged'), 'Follow-up waits for OP-5, OP-6 to be merged');
});

test('per-task criterion: some merged, some live', () => {
  const b = (state: string, extra: object = {}) => ({ id: 1, state, prodState: null, ...extra });
  // #1 only needs to be merged, #2 must be Live
  assert.equal(checkAll([1, 2], [b('merged'), b('merged', { id: 2 })], 'after_live', [1]).kind, 'waiting');
  assert.equal(checkAll([1, 2], [b('merged'), b('merged', { id: 2, prodState: 'live' })], 'after_live', [1]).kind, 'met');
  assert.equal(checkAll([1, 2], [b('pr_open'), b('merged', { id: 2, prodState: 'live' })], 'after_live', [1]).kind, 'waiting');
  // a failed or closed dependency still drops it, whichever criterion it has
  assert.equal(checkAll([1, 2], [b('closed'), b('merged', { id: 2, prodState: 'live' })], 'after_live', [1]).kind, 'blocked');
  // a failed prod deploy does not block a merge-only id
  assert.equal(checkAll([1], [b('merged', { prodState: 'failed' })], 'after_live', [1]).kind, 'met');
  assert.equal(checkAll([1], [b('merged', { prodState: 'failed' })], 'after_live', []).kind, 'blocked');
  assert.equal(criterionOf(1, 'after_live', [1]), 'after_merged');
  assert.equal(criterionOf(2, 'after_live', [1]), 'after_live');
});

test('splitAfter: lists to criteria', () => {
  assert.deepEqual(splitAfter([3], [2]), { ids: [2, 3], merged: [2] });
  assert.deepEqual(splitAfter([3], [3]), { ids: [3], merged: [] }); // in both lists: Live wins
  assert.deepEqual(splitAfter([3, 4], [], 'after_merged'), { ids: [3, 4], merged: [3, 4] });
  assert.deepEqual(splitAfter([3], [5], 'after_merged'), { ids: [3, 5], merged: [3, 5] });
});

test('mixed wording', () => {
  assert.equal(deployAfterLine([2, 3], 'after_live', [2]), 'Deploys after OP-3 is live and OP-2 is merged');
  assert.equal(deployAfterLine([2], 'after_live', [2]), 'Deploys after OP-2 is merged');
});

test('after_in_feature is met when merged into the feature', () => {
  assert.equal(checkAfter(5, { id: 5, state: 'preview_ready' }, 'after_in_feature').kind, 'waiting');
  assert.equal(checkAfter(5, { id: 5, state: 'preview_ready', inFeature: true }, 'after_in_feature').kind, 'met');
  assert.equal(checkAfter(5, { id: 5, state: 'closed' }, 'after_in_feature').kind, 'blocked');
  assert.equal(sendAfterLine([5], 'after_in_feature'), 'Follow-up waits for OP-5 to be merged into the feature');
});
