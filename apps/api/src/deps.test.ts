import './testrefs.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readyNow, blockMessage, checkDep, depsText, normalizeDeps, wouldCycle, type BlockerView } from './deps.js';
import { taskStatus } from './status.js';

const b = (o: Partial<BlockerView>): BlockerView => ({ id: 47, state: 'working', statusKey: 'working', ...o });
const live = { taskId: 47, criterion: 'after_live' as const };
const ready = { taskId: 47, criterion: 'after_ready' as const };

test('after_live is met only once merged and deployed', () => {
  assert.equal(checkDep(live, b({ state: 'preview_ready', statusKey: 'ready' })).kind, 'waiting');
  assert.equal(checkDep(live, b({ state: 'merged', prodState: 'deploying', statusKey: 'deploying' })).kind, 'waiting');
  assert.equal(checkDep(live, b({ state: 'merged', prodState: 'live', statusKey: 'live' })).kind, 'met');
});

test('after_ready is met when the preview is ready', () => {
  assert.equal(checkDep(ready, b({})).kind, 'waiting');
  assert.equal(checkDep(ready, b({ state: 'preview_ready', statusKey: 'ready' })).kind, 'met');
});

test('a closed, failed or archived blocker parks the task with a message', () => {
  for (const o of [{ state: 'closed' }, { state: 'failed' }, { archiveOverride: 'archived' as const }]) {
    assert.equal(checkDep(live, b(o)).kind, 'blocked');
  }
  const r = checkDep(live, b({ state: 'closed' }));
  assert.equal(r.kind === 'blocked' && blockMessage([r.why]), 'OP-47 was closed. Start anyway, re-link or close?');
  assert.equal(checkDep(live, null).kind, 'blocked');
});

test('loops are found', () => {
  const deps = new Map([[2, [3]], [3, [1]]]);
  assert.equal(wouldCycle(1, [{ taskId: 2, criterion: 'after_live' }], (id) => deps.get(id) ?? []), true);
  assert.equal(wouldCycle(1, [{ taskId: 4, criterion: 'after_live' }], (id) => deps.get(id) ?? []), false);
});

test('default criterion is after_live and tasks are not repeated', () => {
  assert.deepEqual(normalizeDeps([{ task_id: 5 }, { task_id: 5, criterion: 'after_ready' }]), [{ taskId: 5, criterion: 'after_ready' }]);
  assert.equal(depsText(normalizeDeps([{ task_id: 47 }])), 'OP-47 (live)');
});

test('status: Awaiting, and Needs attention when blocked', () => {
  const base = { state: 'awaiting', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false, dependsOn: [live] };
  const a = taskStatus(base);
  assert.equal(a.stage, 'Awaiting');
  assert.equal(a.reason, 'OP-47 (live)');
  assert.equal(a.waiting, null);
  const blocked = taskStatus({ ...base, depBlock: 'OP-47 was closed. Start anyway, re-link or close?' });
  assert.equal(blocked.stage, 'Needs you');
  assert.equal(blocked.label, 'Needs attention');
  assert.match(blocked.waiting ?? '', /OP-47 was closed/);
});

test('a backlog task is its own status and keeps its dependencies for later', () => {
  const s = taskStatus({
    state: 'backlog', runActive: false, lastNote: null, summary: null, followups: 0, previewUrl: null, checks: null, checksDetail: null, conflicts: false,
    dependsOn: [live],
  });
  assert.equal(s.key, 'backlog');
  assert.equal(s.stage, 'Not started');
  assert.match(s.reason ?? '', /OP-47 \(live\)/);
});

test('a failed blocker being fixed keeps the dependent awaiting; otherwise it is flagged', () => {
  assert.equal(checkDep(live, b({ state: 'failed', fixing: true })).kind, 'waiting');
  assert.equal(checkDep(live, b({ state: 'failed', fixing: false })).kind, 'blocked');
  assert.equal(checkDep(live, b({ state: 'failed' })).kind, 'blocked');
  assert.equal(checkDep(live, b({ state: 'merged', prodState: 'failed', fixing: true })).kind, 'waiting');
  // closed or stopped-and-idle blockers still need the owner, even if a stale queue is left
  assert.equal(checkDep(live, b({ state: 'closed', fixing: true })).kind, 'blocked');
});

test('a dependency on another project names the project; the check is the same', () => {
  assert.equal(depsText([{ taskId: 314, criterion: 'after_live', project: 'Alpha' }, { taskId: 5, criterion: 'after_ready' }]), 'Alpha OP-314 (live), OP-5 (ready)');
  const r = checkDep({ taskId: 314, criterion: 'after_live', project: 'Alpha' }, b({ id: 314, state: 'closed' }));
  assert.equal(r.kind, 'blocked');
  assert.equal(checkDep({ taskId: 314, criterion: 'after_ready', project: 'Alpha' }, b({ id: 314, state: 'preview_ready', statusKey: 'ready' })).kind, 'met');
  // A loop across projects is still a loop (the graph is by task id).
  assert.equal(wouldCycle(1, [{ taskId: 2, criterion: 'after_live', project: 'B' }], (id) => (id === 2 ? [1] : [])), true);
});

const merged = { taskId: 47, criterion: 'after_merged' as const };

test('after_merged is met once merged, without waiting for the prod deploy', () => {
  assert.equal(checkDep(merged, b({ state: 'preview_ready', statusKey: 'ready' })).kind, 'waiting');
  assert.equal(checkDep(merged, b({ state: 'prod_queued', statusKey: 'queued_prod' })).kind, 'waiting');
  assert.equal(checkDep(merged, b({ state: 'merged', prodState: 'deploying', statusKey: 'deploying' })).kind, 'met');
  assert.equal(checkDep(merged, b({ state: 'merged', prodState: 'failed', statusKey: 'failed' })).kind, 'met');
  assert.equal(checkDep(merged, b({ state: 'merged', prodState: 'live', statusKey: 'live' })).kind, 'met');
});

test('after_merged still parks the task when the blocker is closed, failed or gone', () => {
  for (const o of [{ state: 'closed' }, { state: 'failed' }, { state: 'no_changes' }, { archiveOverride: 'archived' as const }]) {
    assert.equal(checkDep(merged, b(o)).kind, 'blocked');
  }
  assert.equal(checkDep(merged, null).kind, 'blocked');
});

test('after_merged reads as "merged" and is never the default', () => {
  assert.equal(depsText([{ taskId: 47, criterion: 'after_merged' }]), 'OP-47 (merged)');
  assert.equal(normalizeDeps([{ task_id: 47 }])[0]!.criterion, 'after_live');
  assert.equal(normalizeDeps([{ task_id: 47, criterion: 'after_merged' }])[0]!.criterion, 'after_merged');
});

// OP #746: what "ready", "merged" and "live" mean for a task merged into a feature's branch (not main).
test('a dependency that is In feature is ready and merged, never live', () => {
  const inFeature = { id: 704, state: 'preview_ready', prodState: null, statusKey: 'infeature', inFeature: true };
  const at = (criterion: 'after_ready' | 'after_merged' | 'after_live') => checkDep({ taskId: 704, criterion }, inFeature).kind;
  assert.equal(at('after_ready'), 'met');
  assert.equal(at('after_merged'), 'met');
  assert.equal(at('after_live'), 'waiting');
});

test('a dependency that is not yet approved is none of the three', () => {
  const working = { id: 704, state: 'working', prodState: null, statusKey: 'working' };
  for (const c of ['after_ready', 'after_merged', 'after_live'] as const) assert.equal(checkDep({ taskId: 704, criterion: c }, working).kind, 'waiting');
});

test('ready, merged and live on main keep their meaning', () => {
  const ready = { id: 1, state: 'pr_open', prodState: null, statusKey: 'ready' };
  assert.equal(checkDep({ taskId: 1, criterion: 'after_ready' }, ready).kind, 'met');
  assert.equal(checkDep({ taskId: 1, criterion: 'after_merged' }, ready).kind, 'waiting');
  const merged = { id: 1, state: 'merged', prodState: 'deploying', statusKey: 'deploying' };
  assert.equal(checkDep({ taskId: 1, criterion: 'after_merged' }, merged).kind, 'met');
  assert.equal(checkDep({ taskId: 1, criterion: 'after_live' }, merged).kind, 'waiting');
  assert.equal(checkDep({ taskId: 1, criterion: 'after_live' }, { ...merged, prodState: 'live' }).kind, 'met');
});

test('the Awaiting line names the task by its ref and where it is now', () => {
  assert.match(depsText([{ taskId: 704, criterion: 'after_ready', now: 'Working' }]), /\(ready; now Working\)/);
});

test('the release is wired to both moments, not only to Live', () => {
  const svc = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  assert.match(svc, /readyNow\(task\.status\.key, fresh\.status\.key\)/);
  assert.match(readFileSync(new URL('./releasewire.ts', import.meta.url), 'utf8'), /taskApproved/);
  assert.match(readFileSync(new URL('./releaseengine.ts', import.meta.url), 'utf8'), /deps\.taskApproved/);
});

test('readyNow fires when a task first becomes Ready or on staging', () => {
  assert.equal(readyNow('working', 'ready'), true);
  assert.equal(readyNow('ready', 'staging'), true);
  assert.equal(readyNow('ready', 'ready'), false);
  assert.equal(readyNow('working', 'fixing'), false);
});

test('after_in_feature is met once merged into the feature, and blocked like the others', () => {
  const d = { taskId: 47, criterion: 'after_in_feature' as const };
  assert.equal(checkDep(d, b({ state: 'preview_ready', statusKey: 'ready' })).kind, 'waiting');
  assert.equal(checkDep(d, b({ state: 'preview_ready', statusKey: 'ready', inFeature: true })).kind, 'met');
  assert.equal(checkDep(d, b({ state: 'closed' })).kind, 'blocked');
  assert.equal(checkDep(d, b({ state: 'failed' })).kind, 'blocked');
  assert.equal(checkDep(d, b({ archiveOverride: 'archived' })).kind, 'blocked');
});

test('blockers in the same feature default to after_in_feature, others to after_live', () => {
  const deps = normalizeDeps([{ task_id: 1 }, { task_id: 2 }, { task_id: 3, criterion: 'after_live' }], new Set([1, 3]));
  assert.deepEqual(deps.map((x) => x.criterion), ['after_in_feature', 'after_live', 'after_live']);
});
