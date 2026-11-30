import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotParkInBacklog, cannotSchedule, chainDeps, chainText, scheduledFollowup, DEFAULT_FOLLOWUP } from './schedule.js';

const v = (state: string, o: object = {}) => ({ id: 7, state, runActive: false, followups: 0, ...o });

test('every idle stage can be scheduled', () => {
  for (const s of ['pr_open', 'preview_ready', 'failed', 'stopped', 'prod_skipped', 'on_staging']) assert.equal(cannotSchedule(v(s)), null, s);
});

test('running, queued, waiting, backlog, merged and closed tasks cannot', () => {
  for (const s of ['working', 'queued', 'awaiting', 'backlog', 'merged', 'closed']) assert.ok(cannotSchedule(v(s)), s);
  assert.ok(cannotSchedule(v('pr_open', { runActive: true })));
  assert.ok(cannotSchedule(v('pr_open', { followups: 1 })));
});

test('chain in order: each waits on the one before', () => {
  assert.deepEqual(chainDeps([124, 125, 120]), [
    { taskId: 124, deps: [] },
    { taskId: 125, deps: [{ taskId: 124, criterion: 'after_live' }] },
    { taskId: 120, deps: [{ taskId: 125, criterion: 'after_live' }] },
  ]);
  assert.deepEqual(chainDeps([1, 1, 2]).map((c) => c.taskId), [1, 2]);
});

test('the follow-up is the default merge-main one unless a custom instruction is given', () => {
  assert.equal(scheduledFollowup(null), DEFAULT_FOLLOWUP);
  assert.equal(scheduledFollowup('  '), DEFAULT_FOLLOWUP);
  assert.equal(scheduledFollowup('Rebase and rerun'), 'Rebase and rerun');
  assert.match(DEFAULT_FOLLOWUP, /conflicts keeping both sides/);
});

test('chain text reads aloud', () => {
  assert.equal(chainText([{ taskId: 124, criterion: 'after_live' }]), 'after #124 is live');
  assert.equal(chainText([{ taskId: 124, criterion: 'after_live' }, { taskId: 5, criterion: 'after_ready' }]), 'after #124 is live and #5 is ready');
});

import { taskStatus, type StatusInput } from './status.js';
import { readFileSync } from 'node:fs';

test('a scheduled task shows in Awaiting with what it waits for, and blocked says how to get out', () => {
  const input = { state: 'awaiting', runActive: false, followups: 0, scheduled: true, dependsOn: [{ taskId: 124, criterion: 'after_live' }] } as unknown as StatusInput;
  const st = taskStatus(input);
  assert.equal(st.key, 'awaiting');
  assert.match(st.reason ?? '', /#124 \(live\)/);
  const blocked = taskStatus({ ...input, depBlock: '#124 failed.' });
  assert.equal(blocked.key, 'blocked');
  assert.match(blocked.next, /remove the schedule/);
});

test('the follow-up goes out once: the release is a single claiming statement and only the winner sends it', () => {
  const repo = readFileSync(new URL('./repos/tasks.ts', import.meta.url), 'utf8');
  const claim = repo.slice(repo.indexOf('export async function claimScheduled'), repo.indexOf('export async function claimBacklog'));
  assert.match(claim, /state = 'awaiting' AND schedule_prev_state IS NOT NULL/);
  assert.match(claim, /FOR UPDATE/);
  const svc = readFileSync(new URL('./service.ts', import.meta.url), 'utf8');
  const rel = svc.slice(svc.indexOf('async function releaseScheduled'), svc.indexOf('export async function scheduleTask'));
  assert.match(rel, /if \(!claimed\) return false;/);
  assert.equal(rel.match(/runFollowups\(/g)?.length, 1);
});

test('moving to the backlog: idle tasks yes, running, queued, deploying, waiting, merged, closed no', () => {
  for (const s of ['pr_open', 'preview_ready', 'failed', 'stopped', 'prod_skipped', 'on_staging', 'no_changes']) assert.equal(cannotParkInBacklog(v(s)), null, s);
  for (const s of ['working', 'queued', 'prod_queued', 'awaiting', 'backlog', 'merged', 'closed']) assert.ok(cannotParkInBacklog(v(s)), s);
  assert.ok(cannotParkInBacklog(v('pr_open', { runActive: true })));
  assert.ok(cannotParkInBacklog(v('pr_open', { followups: 2 })));
});

test('R2: the default update-from-main follow-up is skipped only when the branch contains main', async () => {
  const { canSkipScheduledRun, isDefaultFollowup } = await import('./schedule.js');
  assert.equal(canSkipScheduledRun(null, true), true);
  assert.equal(canSkipScheduledRun('  ', true), true);
  assert.equal(canSkipScheduledRun(null, false), false);
  assert.equal(canSkipScheduledRun(null, null), false); // unknown: run it
  assert.equal(canSkipScheduledRun(undefined, undefined), false);
  assert.equal(canSkipScheduledRun('Rebase and rerun', true), false); // the owner's own instruction always runs
  assert.equal(isDefaultFollowup(null), true);
});
