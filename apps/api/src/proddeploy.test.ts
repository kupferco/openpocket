import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laterRunsToCheck, NO_DEPLOY_WAIT_MS, NO_RUN_GRACE_MS, RUN_KEPT_MS, collapseBySha, onProdBranch, pickRun, pointlessPrRuns, sameSha, unfinishedProdRun, stageOfRun, stageWithoutRun, type DeployRun } from './proddeploy.js';
import { taskStatus, type StatusInput } from './status.js';
import { isDue, isSweepable } from './sweep.js';

const MERGE = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const run = (o: Partial<DeployRun>): DeployRun => ({
  id: 1, url: 'https://github.com/o/r/actions/runs/1', status: 'completed', conclusion: 'success', headSha: MERGE, event: 'push',
  createdAt: '2026-11-01T10:00:00Z', ...o,
});
const base: StatusInput = {
  state: 'merged', runActive: false, lastNote: null, summary: null, followups: 0,
  previewUrl: null, checks: null, checksDetail: null, conflicts: false,
};
const st = (o: Partial<StatusInput>) => taskStatus({ ...base, ...o });

test('merge → deploying → waiting for approval → live', () => {
  // Right after the merge: not live.
  const merged = st({});
  assert.equal(merged.key, 'deploying');
  assert.equal(merged.stage, 'Going live');
  assert.notEqual(merged.key, 'live');
  // The prod job is held for the production Environment: a waiting run.
  const waiting = stageOfRun(run({ status: 'waiting', conclusion: null }), false);
  assert.equal(waiting, 'approval');
  const a = st({ prodState: waiting, prodRunUrl: 'https://github.com/o/r/actions/runs/1' });
  assert.equal(a.waiting, 'Waiting for GitHub approval');
  assert.equal(a.link, 'https://github.com/o/r/actions/runs/1');
  assert.equal(a.stage, 'Going live');
  // Approved, running.
  assert.equal(stageOfRun(run({ status: 'in_progress', conclusion: null }), false), 'deploying');
  assert.equal(stageOfRun(run({ status: 'queued', conclusion: null }), false), 'deploying');
  // Finished successfully: only now live.
  const live = stageOfRun(run({}), false);
  assert.equal(live, 'live');
  assert.equal(st({ prodState: live }).key, 'live');
});

test('a failed or cancelled prod deploy is a failed stage, never live', () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    assert.equal(stageOfRun(run({ conclusion }), false), 'failed');
  }
  const s = st({ prodState: 'failed' });
  assert.equal(s.key, 'diagnose'); // no cause recorded: never "Send back to fix"
  assert.equal(s.stage, 'Failed');
  assert.doesNotMatch(s.next, /send it back to fix/);
});

test('a failure only the owner can fix is Needs you on a computer, not Failed', () => {
  const s = st({ prodState: 'failed', manual: 'Permission denied on the bucket' });
  assert.equal(s.key, 'manual');
  assert.equal(s.stage, 'Needs you');
});

test('a database pause keeps its stage until the deploy resumes and succeeds', () => {
  // The run that stopped finished, but the change is still waiting: not a result.
  assert.equal(stageOfRun(run({ conclusion: 'success' }), true), 'schema');
  assert.equal(stageOfRun(run({ conclusion: 'failure' }), true), 'schema');
  const s = st({ prodState: 'schema', prodRunUrl: 'https://x/run' });
  assert.equal(s.waiting, 'Waiting for database change');
  assert.notEqual(s.key, 'live');
  // After approval the resumed run (started later) is the one that counts.
  const stopped = run({ id: 1, createdAt: '2026-11-01T10:00:00Z', conclusion: 'success' });
  const resumed = run({ id: 2, createdAt: '2026-11-01T10:30:00Z', event: 'workflow_dispatch', headSha: OTHER, status: 'in_progress', conclusion: null });
  const after = '2026-11-01T10:20:00Z'; // when the approval restarted the deploy
  assert.equal(pickRun([stopped, resumed], MERGE, new Set([2]), after)?.id, 2);
  assert.equal(stageOfRun(resumed, false), 'deploying');
  assert.equal(stageOfRun({ ...resumed, status: 'completed', conclusion: 'success' }, false), 'live');
  // Before the resumed run appears, the stopped one is not read as the result.
  assert.equal(pickRun([stopped], MERGE, new Set(), after), null);
});

test('runs are matched on the merge commit SHA, not the latest run', () => {
  const mine = run({ id: 10, headSha: MERGE, status: 'waiting', conclusion: null, createdAt: '2026-11-01T10:00:00Z' });
  // A newer successful run of another commit must not make this task live.
  const later = run({ id: 11, headSha: OTHER, conclusion: 'success', createdAt: '2026-11-01T11:00:00Z' });
  assert.equal(pickRun([later, mine], MERGE)?.id, 10);
  assert.equal(pickRun([later], MERGE), null);
  // A dispatch run of a later commit counts only when it contains the merge commit.
  const dispatched = run({ id: 12, headSha: OTHER, event: 'workflow_dispatch', createdAt: '2026-11-01T12:00:00Z' });
  assert.equal(pickRun([mine, dispatched], MERGE, new Set())?.id, 10);
  assert.equal(pickRun([mine, dispatched], MERGE, new Set([12]))?.id, 12);
  // Same commit, newest run wins (a re-run).
  const rerun = run({ id: 13, headSha: MERGE, createdAt: '2026-11-01T10:05:00Z' });
  assert.equal(pickRun([mine, rerun], MERGE)?.id, 13);
  assert.ok(sameSha(MERGE, MERGE.slice(0, 7)));
  assert.ok(!sameSha(MERGE, OTHER));
  assert.ok(!sameSha(MERGE, 'abc'));
});

test('no run: deploying at first, then failed unless nothing was meant to deploy', () => {
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: NO_RUN_GRACE_MS - 1 }), 'deploying');
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: NO_RUN_GRACE_MS + 1 }), 'failed');
  assert.equal(stageWithoutRun({ codeChanged: false, mergedAgeMs: NO_RUN_GRACE_MS + 1 }), 'live');
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: RUN_KEPT_MS + 1 }), 'live');
});

test('a merged task is swept until live', () => {
  assert.ok(isSweepable({ state: 'merged', prodState: null }));
  assert.ok(isSweepable({ state: 'merged', prodState: 'approval' }));
  assert.ok(!isSweepable({ state: 'merged', prodState: 'live' }));
  const t = { state: 'merged' as const, runActive: false, checks: null, previewDeploy: null, prodState: 'approval' as const };
  assert.ok(isDue(t, 0, 61_000));
});

test('a deploying task is not archivable and not closable', async () => {
  const { archiveBlocker, closeBlocker } = await import('./status.js');
  const status = st({ prodState: 'approval' });
  assert.ok(archiveBlocker({ status, runActive: false }));
  assert.ok(closeBlocker({ state: 'merged', status }, null));
});

test('a failed deploy is superseded by a later successful run that contains the merge', () => {
  const failed = run({ id: 1, headSha: 'aaaaaaa1', conclusion: 'failure', createdAt: '2026-01-01T10:00:00Z' });
  const later = run({ id: 2, headSha: 'bbbbbbb2', event: 'workflow_dispatch', conclusion: 'success', createdAt: '2026-01-01T11:00:00Z' });
  assert.equal(stageOfRun(pickRun([failed], 'aaaaaaa1')!, false), 'failed');
  const picked = pickRun([failed, later], 'aaaaaaa1', new Set([2]))!;
  assert.equal(picked.id, 2);
  assert.equal(stageOfRun(picked, false), 'live');
  // A later run that does not contain the merge is ignored.
  assert.equal(pickRun([failed, later], 'aaaaaaa1')!.id, 1);
  // A later push run of a descendant counts as well.
  const push = run({ id: 3, headSha: 'ccccccc3', event: 'push', conclusion: 'success', createdAt: '2026-01-01T12:00:00Z' });
  assert.equal(pickRun([failed, push], 'aaaaaaa1', new Set([3]))!.id, 3);
});

test('Firebase-style project: merge, green push-to-main runs, task becomes Live', () => {
  // Other workflows on the push (checks, the "Live (merge to main)" deploy) share the merge commit.
  const checks = run({ id: 10, url: 'https://github.com/o/r/actions/runs/10' });
  const hosting = run({ id: 11, url: 'https://github.com/o/r/actions/runs/11', status: 'in_progress', conclusion: null });
  const running = pickRun(collapseBySha([checks, hosting]), MERGE);
  assert.equal(stageOfRun(running!, false), 'deploying');
  const done = pickRun(collapseBySha([checks, { ...hosting, status: 'completed', conclusion: 'success' }]), MERGE);
  assert.equal(stageOfRun(done!, false), 'live');
  assert.equal(st({ prodState: 'live' }).key, 'live');
});

test('Firebase-style project: a real failure links the failing run', () => {
  const ok = run({ id: 10 });
  const bad = run({ id: 12, url: 'https://github.com/o/r/actions/runs/12', conclusion: 'failure' });
  const picked = pickRun(collapseBySha([ok, bad]), MERGE)!;
  assert.equal(stageOfRun(picked, false), 'failed');
  assert.equal(picked.url, bad.url);
  assert.equal(picked.id, 12);
});

test('a re-run attempt of the failed deploy (same run id) is picked up and shows deploying', () => {
  const failedAt = '2026-11-01T10:20:00Z'; // when the task went to "failed"
  const failed = run({ id: 5, createdAt: '2026-11-01T10:00:00Z', conclusion: 'failure' });
  // Before the re-run, the old attempt is not the result.
  assert.equal(pickRun([failed], MERGE, new Set(), failedAt), null);
  // Someone clicks "Re-run failed jobs": same id and createdAt, new start time and attempt.
  const rerun = { ...failed, status: 'in_progress', conclusion: null, startedAt: '2026-11-01T11:00:00Z', attempt: 2 };
  const picked = pickRun([rerun], MERGE, new Set(), failedAt)!;
  assert.equal(picked.id, 5);
  assert.equal(stageOfRun(picked, false), 'deploying');
  assert.equal(stageOfRun({ ...picked, status: 'completed', conclusion: 'success' }, false), 'live');
  assert.equal(stageOfRun({ ...picked, status: 'completed', conclusion: 'failure' }, false), 'failed');
});

test('a deploy re-run that succeeds on attempt 2 is live, even if the stored stage changed after it started', () => {
  const mergeAt = '2026-11-19T17:00:00Z';
  const rerun = run({ id: 7, createdAt: mergeAt, startedAt: '2026-11-19T17:20:00Z', attempt: 2, status: 'completed', conclusion: 'success' });
  // The stage was last written (deploying) after the re-run began: the old floor hid the run.
  const floor = '2026-11-19T17:25:00Z';
  assert.equal(pickRun([rerun], MERGE, new Set(), floor)?.id, 7);
  assert.equal(stageOfRun(pickRun([rerun], MERGE, new Set(), floor)!, false), 'live');
  // Attempt 1 that failed before the floor is still the earlier attempt, not a result.
  assert.equal(pickRun([run({ id: 8, createdAt: mergeAt, attempt: 1, conclusion: 'cancelled' })], MERGE, new Set(), floor), null);
  // A re-run that is still running before the floor is not picked either.
  assert.equal(pickRun([{ ...rerun, status: 'in_progress', conclusion: null }], MERGE, new Set(), floor), null);
});

test('merged and live, or queued, with a stale stored stage: lists settle them through refresh', async () => {
  const { needsProdSettle, settleProd } = await import('./sweep.js');
  assert.equal(needsProdSettle({ state: 'merged', prodState: 'deploying' }), true);
  assert.equal(needsProdSettle({ state: 'merged', prodState: null }), true);
  assert.equal(needsProdSettle({ state: 'prod_queued', prodState: null }), true);
  assert.equal(needsProdSettle({ state: 'merged', prodState: 'live' }), false);
  assert.equal(needsProdSettle({ state: 'pr_open', prodState: null }), false);
  const seen: number[] = [];
  const last = new Map<number, number>();
  const tasks = [
    { id: 1, state: 'merged' as const, prodState: 'deploying' as const },
    { id: 2, state: 'prod_queued' as const, prodState: null },
    { id: 3, state: 'merged' as const, prodState: 'live' as const },
  ];
  assert.equal(await settleProd(tasks, async (id) => { seen.push(id); }, last, 1000), true);
  assert.deepEqual(seen, [1, 2]);
  // Throttled on the next list, read again later; a throwing refresh doesn't stop the others.
  assert.equal(await settleProd(tasks, async (id) => { seen.push(id); }, last, 5000), false);
  assert.equal(await settleProd(tasks, async (id) => { if (id === 1) throw new Error('x'); seen.push(id); }, last, 30_000), true);
  assert.deepEqual(seen, [1, 2, 2]);
});

test('a merged task live in production does not keep a "Live on staging" note', async () => {
  const { staleStagingNote } = await import('./service.js');
  assert.equal(staleStagingNote({ state: 'merged', prodState: 'live', lastNote: 'Live on staging' }), true);
  assert.equal(staleStagingNote({ state: 'merged', prodState: 'live', lastNote: 'Live on production' }), false);
  assert.equal(staleStagingNote({ state: 'merged', prodState: 'deploying', lastNote: 'Live on staging' }), false);
  assert.equal(staleStagingNote({ state: 'on_staging', prodState: null, lastNote: 'Live on staging' }), false);
});

test('planning merge is Live at once; a notes-only merge only after waiting for a run that never came (#562)', () => {
  assert.equal(stageWithoutRun({ codeChanged: false, mergedAgeMs: 1000 }), 'deploying');
  assert.equal(stageWithoutRun({ codeChanged: false, mergedAgeMs: NO_DEPLOY_WAIT_MS + 1 }), 'live');
  assert.equal(stageWithoutRun({ codeChanged: null, planning: true, mergedAgeMs: 1000 }), 'live');
});

test('a mixed change still waits for the deploy and fails only after the grace', () => {
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: 1000 }), 'deploying');
  assert.equal(stageWithoutRun({ codeChanged: true, mergedAgeMs: NO_RUN_GRACE_MS + 1 }), 'failed');
});

test('while deploying, the status link is the prod deploy run', () => {
  const s = st({ state: 'merged', prodState: 'deploying', prodRunUrl: 'https://github.com/o/r/actions/runs/9' } as Partial<StatusInput>);
  assert.equal(s.key, 'deploying');
  assert.equal(s.link, 'https://github.com/o/r/actions/runs/9');
});

test('runs of non-deploy workflows are not deploy runs', async () => {
  const { isDeployWorkflowPath } = await import('./github.js');
  assert.equal(isDeployWorkflowPath('.github/workflows/deploy.yml'), true);
  assert.equal(isDeployWorkflowPath('.github/workflows/firebase-hosting-merge.yml'), true);
  for (const p of ['.github/workflows/test.yml', '.github/workflows/ci.yml', '.github/workflows/lint.yml', '.github/workflows/preview.yml']) assert.equal(isDeployWorkflowPath(p), false);
});

test('#562 a deploy run still running is never Live; success is; failure and cancel are failed', () => {
  const base: DeployRun = { id: 1, url: 'u', status: 'in_progress', conclusion: null, headSha: 'abc1234', event: 'push', createdAt: '2026-11-27T09:00:00Z' };
  assert.equal(stageOfRun(base, false), 'deploying');
  assert.equal(stageOfRun({ ...base, status: 'queued' }, false), 'deploying');
  assert.equal(stageOfRun({ ...base, status: 'completed', conclusion: 'success' }, false), 'live');
  assert.equal(stageOfRun({ ...base, status: 'completed', conclusion: 'failure' }, false), 'failed');
  assert.equal(stageOfRun({ ...base, status: 'completed', conclusion: 'cancelled' }, false), 'failed');
});

test('pointlessPrRuns cancels preview runs but never the Cleanup run', () => {
  const runs = [
    { id: 1, event: 'pull_request', name: 'Preview · OpenPocket #560: x', title: 'Preview · OpenPocket #560: x' },
    { id: 2, event: 'pull_request', name: 'Cleanup · OpenPocket #560: x', title: 'Cleanup · OpenPocket #560: x' },
    { id: 3, event: 'push', name: 'Deploy prod · OpenPocket #560', title: 'Deploy prod · OpenPocket #560' },
  ];
  assert.deepEqual(pointlessPrRuns(runs).map((r) => r.id), [1]);
});

test('#616: the task\'s own green run counts although the merge stamp was written after the run started', () => {
  // #603: merged 19:58:33, run started 19:58:36, the webhook stamped the task at 19:58:38.
  const own = run({ id: 603, createdAt: '2026-11-26T19:58:36Z', conclusion: 'success' });
  const stamp = '2026-11-26T19:58:38Z';
  assert.equal(pickRun([own], MERGE, new Set(), stamp), null); // old behaviour with the floor
  assert.equal(pickRun([own], MERGE, new Set(), stamp, true)?.id, 603);
  assert.equal(stageOfRun(pickRun([own], MERGE, new Set(), stamp, true)!, false), 'live');
  // Other commits still need the floor.
  const other = run({ id: 5, headSha: OTHER, createdAt: '2026-11-26T19:58:30Z' });
  assert.equal(pickRun([other], MERGE, new Set([5]), stamp, true), null);
});

test('laterRunsToCheck drops the floor only for a task nothing has stopped (#616)', () => {
  const later: DeployRun = { id: 2, url: 'u', status: 'completed', conclusion: 'success', headSha: 'bbbbbbb1', event: 'push', createdAt: '2026-11-28T19:58:00Z' };
  const stamp = Date.parse('2026-11-28T20:30:00Z');
  assert.equal(laterRunsToCheck([later], 'aaaaaaa1', true, stamp).length, 1);
  assert.equal(laterRunsToCheck([later], 'aaaaaaa1', false, stamp).length, 0);
  assert.equal(laterRunsToCheck([{ ...later, headSha: 'aaaaaaa1' }], 'aaaaaaa1', true, stamp).length, 0);
});
