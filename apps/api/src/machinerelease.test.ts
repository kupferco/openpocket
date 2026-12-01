import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MISSED_BEATS, SILENT_MS, STOP_QUIET_MS, judgeBeat, lostPlan, machineHappened, orphanedAtStop, placeName } from './machinerelease.js';
import { LEASE_MS } from './machines.js';
import { ASLEEP_MS, WAKE_WAIT_MS } from './placement.js';
import { taskStatus } from './status.js';

const T0 = Date.parse('2026-11-26T09:00:00Z');

test('an agent restart releases at once every job it was running before (OP #532)', () => {
  // Jobs 7 and 8 were leased before the agent came back up at T0 + 10 min; it now runs none.
  const leased = [{ id: 7, leasedAt: T0, missed: 0 }, { id: 8, leasedAt: T0 + 60_000, missed: 0 }];
  const v = judgeBeat(leased, { reported: [], agentStartedAt: T0 + 10 * 60_000 });
  assert.deepEqual(v.release, [{ id: 7, why: 'restart' }, { id: 8, why: 'restart' }]);
  assert.deepEqual(v.missed, []);
  // A job it does run is kept, even when it was leased before (that cannot happen, but the list wins).
  assert.deepEqual(judgeBeat(leased, { reported: [7], agentStartedAt: T0 + 10 * 60_000 }).seen, [7]);
  // A job leased after the agent started is never a restart: it falls to the 2-heartbeat rule.
  const fresh = judgeBeat([{ id: 9, leasedAt: T0 + 11 * 60_000, missed: 0 }], { reported: [], agentStartedAt: T0 + 10 * 60_000 });
  assert.deepEqual(fresh.release, []);
  assert.deepEqual(fresh.missed, [{ id: 9, n: 1 }]);
});

test('a job missing from 2 heartbeats in a row is released; one miss is forgiven', () => {
  assert.equal(MISSED_BEATS, 2);
  const job = { id: 5, leasedAt: T0, missed: 0 };
  const beat = { reported: [], agentStartedAt: T0 - 60_000 };
  const first = judgeBeat([job], beat);
  assert.deepEqual(first.release, []);
  assert.deepEqual(first.missed, [{ id: 5, n: 1 }]);
  const second = judgeBeat([{ ...job, missed: 1 }], beat);
  assert.deepEqual(second.release, [{ id: 5, why: 'missing' }]);
  // Seen again in between: the count starts over.
  assert.deepEqual(judgeBeat([{ ...job, missed: 1 }], { reported: [5], agentStartedAt: T0 - 60_000 }).seen, [5]);
  // An agent too old to send its job list judges nothing.
  assert.deepEqual(judgeBeat([{ ...job, missed: 1 }], { reported: null, agentStartedAt: null }), { release: [], missed: [], seen: [] });
});

test('a released job with nothing pushed moves to the next machine or GitHub by itself, said in plain words', () => {
  const p = lostPlan({ why: 'restart', machineName: 'Demo Mac', pushed: false, attempt: 1, stopping: false, next: placeName({ kind: 'github_actions', name: 'GitHub Actions' }) });
  assert.deepEqual(p, { action: 'move', note: 'Demo Mac restarted, run moved to GitHub' });
  // A second loss still starts again by itself; the third try asks.
  assert.equal(lostPlan({ why: 'silent', machineName: 'Demo Mac', pushed: false, attempt: 2, stopping: false, next: 'GitHub' }).action, 'move');
  const again = lostPlan({ why: 'silent', machineName: 'Demo Mac', pushed: false, attempt: 3, stopping: false, next: 'GitHub' });
  assert.equal(again.action, 'stuck');
  // Nowhere to go: Stuck, with Run again.
  const nowhere = lostPlan({ why: 'restart', machineName: 'Demo Mac', pushed: false, attempt: 1, stopping: false, next: null });
  assert.equal(nowhere.action, 'stuck');
});

test('a machine lost mid-run (locked, asleep, no power) starts the run again by itself, pushed work or not (OP #693 B)', () => {
  const moved = lostPlan({ why: 'silent', machineName: 'Demo Mac', pushed: true, attempt: 1, stopping: false, next: 'Demo Mac' });
  assert.deepEqual(moved, { action: 'move', note: 'Demo Mac stopped answering, run moved to Demo Mac' });
  // Nowhere at all, or too many tries: Stuck with a plain reason and Run again.
  const p = lostPlan({ why: 'restart', machineName: 'Demo Mac', pushed: true, attempt: 1, stopping: false, next: null });
  assert.deepEqual(p, { action: 'stuck', what: 'Demo Mac restarted during the run, and no other machine could take the run', button: 'Run again' });
  const s = taskStatus({ state: 'working', runActive: false, stuck: p.action === 'stuck' ? p.what : null, stuckButton: 'Run again' } as never);
  assert.equal(s.key, 'manual');
  assert.match(s.next, /Run again/);
  assert.equal(machineHappened('M', 'silent'), 'M stopped answering');
});

test('stopping a job its machine no longer runs pauses at once, and what is queued behind it starts', () => {
  const now = T0 + 5 * 60_000;
  // The agent's last heartbeat (after the lease) did not list job 3: the stop is done now.
  assert.equal(orphanedAtStop({ jobId: 3, leasedAt: T0, missed: 0, lastSeenAt: now - 5_000, reported: [], reportedAt: now - 5_000 }, now), 'missing');
  // Already missed once.
  assert.equal(orphanedAtStop({ jobId: 3, leasedAt: T0, missed: 1, lastSeenAt: now - 5_000, reported: null, reportedAt: null }, now), 'missing');
  // The machine went quiet for more than 3 heartbeats.
  assert.equal(orphanedAtStop({ jobId: 3, leasedAt: T0, missed: 0, lastSeenAt: now - STOP_QUIET_MS - 1, reported: [3], reportedAt: now - STOP_QUIET_MS - 1 }, now), 'silent');
  // It still runs it: the stop goes through its next heartbeat as before.
  assert.equal(orphanedAtStop({ jobId: 3, leasedAt: T0, missed: 0, lastSeenAt: now - 5_000, reported: [3], reportedAt: now - 5_000 }, now), null);
  // Released while the task is Paused: the stop completes (handleLostJob then clears "finishing up" and starts the queued follow-up).
  const p = lostPlan({ why: 'restart', machineName: 'Demo Mac', pushed: true, attempt: 1, stopping: true, next: 'GitHub' });
  assert.equal(p.action, 'pause');
  assert.match(p.action === 'pause' ? p.note : '', /^Demo Mac restarted, so the stop is done/);
  const paused = taskStatus({ state: 'stopped', runActive: false } as never);
  assert.equal(paused.key, 'paused');
  assert.doesNotMatch(paused.next, /finishing up/);
});

test('a silent machine is released after the same minute as the wake wait, and the lease is short', () => {
  assert.equal(SILENT_MS, WAKE_WAIT_MS);
  assert.equal(SILENT_MS, ASLEEP_MS);
  assert.equal(LEASE_MS, 60_000);
});
