// The prod train (plan #368 part 2). A train is a prod_batches row with members; any instance can run its
// departure, a lease says which one does. Everything goes through tickBatch, which reads rows only and is safe
// to call twice. This module is the one place that writes those rows (#366 can call it later). No caller yet.
//
// Decisions from the owner's answers: one train waits for a slow task up to a cap (Q1, Q2); a task whose checks
// are still running at the cap stays approved and rides the next train, which is created on demand (Q3); the
// deploy report deadline is 20 minutes and a missed one stalls the batch, keeping the lock (Q7).

import { RetryLater, type Handler, type JobStore } from './jobs.js';
import { BLOCKED_MARK, lockHolderLine, shouldAnnounceBlocked } from './prodlock.js';
import { IN_FLIGHT_STATES, FINAL_STATES, LIVE_MEMBER_STATES, batchMoveAllowed } from './trainlifecycle.js';

export type BatchStatus = 'open' | 'departing' | 'merging' | 'deploying' | 'stalled' | 'done' | 'failed' | 'cancelled';
export type MemberState = 'boarding' | 'waiting_checks' | 'ready' | 'merged' | 'skipped' | 'left';

export const LIVE_MEMBER: MemberState[] = LIVE_MEMBER_STATES;
// At most one batch per project is in one of these (the unique index in schema.sql): the project's prod lock.
export const IN_FLIGHT: BatchStatus[] = IN_FLIGHT_STATES as BatchStatus[];
export const FINAL: BatchStatus[] = FINAL_STATES as BatchStatus[];

// A move the train table does not list is a bug in the caller: logged (like lifecycle bugs, R-B). The write still follows `from`, so nothing changes yet.
export function checkBatchMoves(id: number, from: BatchStatus[], to: BatchStatus): void {
  for (const f of from) if (!batchMoveAllowed(f, to)) console.error(`lifecycle bug: prod batch ${id}: ${f} -> ${to} is not in the train table`);
}

export const DEFAULT_WINDOW_MS = 10_000;
export const MAX_WINDOW_MS = 60_000;            // the soft window never extends past this after opening
export const DEFAULT_MAX_WAIT_MS = 5 * 60_000;  // hard cap for waiting for checks; 0 turns the smart wait off
export const DEFAULT_DEPLOY_DEADLINE_MS = 20 * 60_000;
export const LEASE_MS = 60_000;
const FAST_POLL_MS = 15_000;   // first two minutes of a wait
const SLOW_POLL_MS = 30_000;
const BLOCKED_POLL_MS = 30_000;

export interface Batch {
  id: number;
  projectId: number;
  status: BatchStatus;
  openedAt: number;
  windowClosesAt: number;
  hardDeadlineAt: number;
  lockedBy: string | null;
  lockedUntil: number | null;
  attempts: number;
  deploySha: string | null;
  deployRunId: number | null;
  mergedAt: number | null;
  finishedAt: number | null;
  result: string | null;
  note: string | null;
}

export interface Member {
  batchId: number;
  taskId: number;
  prNumber: number;
  force: boolean;
  approvedSha: string | null;
  state: MemberState;
  waitingSince: number | null;
  skipReason: string | null;
  mergeSha: string | null;
  requestedAt: number;
}

export type BatchPatch = Partial<Pick<Batch, 'windowClosesAt' | 'deploySha' | 'deployRunId' | 'mergedAt' | 'finishedAt' | 'result' | 'note'>>;
export type MemberPatch = Partial<Pick<Member, 'state' | 'skipReason' | 'mergeSha' | 'waitingSince' | 'approvedSha'>>;
// 'blocked': the project already has a batch in flight. 'stale': the batch was not in the expected status.
export type TransitionResult = 'ok' | 'stale' | 'blocked';

export interface TrainRepo {
  getBatch(id: number): Promise<Batch | null>;
  members(batchId: number): Promise<Member[]>;
  // The project's open batch, made when there is none (trains exist only while a task is ready to ride one).
  openBatch(projectId: number, o: { now: number; windowClosesAt: number; hardDeadlineAt: number }): Promise<Batch>;
  // False when the task is already in a live batch (a task rides one train at a time).
  addMember(m: Omit<Member, 'skipReason' | 'mergeSha'>): Promise<boolean>;
  // Removes a live member of an open batch. True when a row was removed.
  removeMember(taskId: number): Promise<{ removed: boolean; batchId: number | null }>;
  updateBatch(id: number, patch: BatchPatch): Promise<void>;
  setMember(batchId: number, taskId: number, patch: MemberPatch): Promise<void>;
  moveMembers(fromBatch: number, taskIds: number[], toBatch: number): Promise<void>;
  // Takes the lease when it is free or expired (the same instance may renew its own).
  claim(id: number, me: string, now: number, leaseMs: number): Promise<Batch | null>;
  extendLease(id: number, me: string, now: number, leaseMs: number): Promise<boolean>;
  release(id: number, me: string): Promise<void>;
  transition(id: number, from: BatchStatus[], to: BatchStatus, patch?: BatchPatch): Promise<TransitionResult>;
  // Every member in a live state, across projects (the invariant check).
  liveMembers(): Promise<Member[]>;
  // Batches not in a final status, for the sweep that makes sure each has a pending job.
  nonFinal(): Promise<Batch[]>;
}

// ---- boarding and leaving -------------------------------------------------------------------------------------

export interface BoardOpts {
  projectId: number;
  taskId: number;
  prNumber: number;
  force?: boolean;
  approvedSha: string | null;
  checksPending: boolean;
  now: number;
  windowMs?: number;
  maxWaitMs?: number;
}
export type BoardResult = { ok: true; batchId: number; state: MemberState; windowClosesAt: number; hardDeadlineAt: number } | { ok: false; reason: string };

// Puts an approved task on the project's open train (opening it if needed) and moves the soft window.
export async function boardTask(repo: TrainRepo, o: BoardOpts): Promise<BoardResult> {
  const windowMs = o.windowMs ?? DEFAULT_WINDOW_MS;
  const maxWait = o.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  if (o.checksPending && maxWait <= 0) return { ok: false, reason: 'Checks are still running and waiting for them is switched off for this project' };
  const batch = await repo.openBatch(o.projectId, {
    now: o.now,
    windowClosesAt: o.now + windowMs,
    hardDeadlineAt: o.now + Math.max(maxWait, MAX_WINDOW_MS),
  });
  const state: MemberState = o.checksPending ? 'waiting_checks' : 'boarding';
  const added = await repo.addMember({
    batchId: batch.id, taskId: o.taskId, prNumber: o.prNumber, force: !!o.force, approvedSha: o.approvedSha,
    state, waitingSince: o.checksPending ? o.now : null, requestedAt: o.now,
  });
  if (!added) return { ok: false, reason: 'Already on a prod train' };
  const windowClosesAt = Math.max(batch.windowClosesAt, Math.min(o.now + windowMs, batch.openedAt + MAX_WINDOW_MS));
  if (windowClosesAt !== batch.windowClosesAt) await repo.updateBatch(batch.id, { windowClosesAt });
  return { ok: true, batchId: batch.id, state, windowClosesAt, hardDeadlineAt: batch.hardDeadlineAt };
}

// The owner takes a task off an open train. The last one off cancels the train.
export async function leaveTrain(repo: TrainRepo, taskId: number, now: number): Promise<boolean> {
  const { removed, batchId } = await repo.removeMember(taskId);
  if (!removed || batchId === null) return false;
  if ((await liveMembers(repo, batchId)).length === 0) {
    await repo.transition(batchId, ['open'], 'cancelled', { finishedAt: now, result: 'cancelled', note: 'Every task was taken off the train' });
  }
  return true;
}

const liveMembers = async (repo: TrainRepo, batchId: number) =>
  (await repo.members(batchId)).filter((m) => LIVE_MEMBER.includes(m.state));

// ---- the tick ---------------------------------------------------------------------------------------------------

export type CheckRead =
  | { state: 'pass'; sha: string | null }
  | { state: 'pending'; sha: string | null }
  | { state: 'fail'; sha: string | null; reason: string }
  | { state: 'closed'; sha: string | null };

export type TrainEvent =
  | { type: 'waiting_lock'; taskIds: number[]; reason: string }  // OP #648: the train cannot leave yet, and says why
  | { type: 'held'; taskId: number; upTo: number }              // a train is waiting for this task's checks
  | { type: 'left'; taskId: number; reason: string }            // goes back to Needs action, train carries on
  | { type: 'carried'; taskId: number; batchId: number }        // still approved, rides the next train
  | { type: 'merged'; taskId: number; sha: string | null }
  | { type: 'skipped'; taskId: number; reason: string }
  | { type: 'merging'; batchId: number }
  | { type: 'stalled'; batchId: number; reason: string }
  | { type: 'blocked'; batchId: number; taskIds: number[] }    // held behind an earlier deploy for a while: said once
  | { type: 'cancelled'; batchId: number; reason: string };

export interface TrainDeps {
  now: () => number;
  checks: (m: Member) => Promise<CheckRead>;
  // Merges one member's PR (updating from main first, in whatever way the caller does). Must treat a PR that is
  // already merged as ok: that is what makes a crash between the merge and the row update safe.
  merge: (m: Member, batch: Batch) => Promise<{ ok: true; sha: string | null } | { ok: false; reason: string; defer?: boolean }>;
  // `defer`: its checks are still running, so it is not left out: it moves to a new open train (waiting for checks).
  // Orders the members to merge (orderBatch). Default: request order.
  order?: (m: Member[]) => Member[] | Promise<Member[]>;
  // True while a prod run of the app's workflow is queued, running or waiting on GitHub (a hand merge, say).
  prodRunBusy?: (b: Batch) => Promise<boolean>;
  onEvents?: (b: Batch, events: TrainEvent[]) => Promise<void> | void;
  // How long a deploy may go without a report; per project, so it can be a function of the batch.
  deployDeadlineMs?: number | ((b: Batch) => number | Promise<number>);
  leaseMs?: number;
}

export type TickResult =
  | { kind: 'not_mine' }
  | { kind: 'wait'; runAt: number; events: TrainEvent[] }   // look again at runAt
  | { kind: 'idle'; status: BatchStatus; events: TrainEvent[] } // nothing more to do on a timer (final, or stalled)
  ;

export async function tickBatch(repo: TrainRepo, deps: TrainDeps, batchId: number, me: string): Promise<TickResult> {
  const lease = deps.leaseMs ?? LEASE_MS;
  const peek = await repo.getBatch(batchId);
  if (!peek) return { kind: 'idle', status: 'cancelled', events: [] };
  if (FINAL.includes(peek.status) || peek.status === 'stalled') return { kind: 'idle', status: peek.status, events: [] };
  const batch = await repo.claim(batchId, me, deps.now(), lease);
  if (!batch) return { kind: 'not_mine' };
  const events: TrainEvent[] = [];
  try {
    const res = await step(repo, deps, batch, me, events);
    if (events.length) await deps.onEvents?.(batch, events);
    return res;
  } finally {
    await repo.release(batchId, me);
  }
}

type Step = TickResult;

async function deadlineMs(deps: TrainDeps, b: Batch): Promise<number> {
  const d = deps.deployDeadlineMs;
  return typeof d === 'function' ? d(b) : d ?? DEFAULT_DEPLOY_DEADLINE_MS;
}

async function step(repo: TrainRepo, deps: TrainDeps, b: Batch, me: string, events: TrainEvent[]): Promise<Step> {
  const now = deps.now();
  switch (b.status) {
    case 'open': return stepOpen(repo, deps, b, me, events);
    case 'departing': return stepDeparting(repo, deps, b, me, events);
    case 'merging': return stepMerging(repo, deps, b, me, events);
    case 'deploying': {
      const ms = await deadlineMs(deps, b);
      const deadline = (b.mergedAt ?? now) + ms;
      if (now < deadline) return { kind: 'wait', runAt: deadline, events };
      const reason = `No deploy report in ${Math.round(ms / 60_000)} minutes`;
      const r = await repo.transition(b.id, ['deploying'], 'stalled', { result: 'timeout', note: reason });
      if (r === 'ok') events.push({ type: 'stalled', batchId: b.id, reason });
      return { kind: 'idle', status: 'stalled', events };
    }
    default: return { kind: 'idle', status: b.status, events };
  }
}

async function stepOpen(repo: TrainRepo, deps: TrainDeps, b: Batch, me: string, events: TrainEvent[]): Promise<Step> {
  const now = deps.now();
  const pastCap = now >= b.hardDeadlineAt;
  // Look at the tasks whose checks were pending.
  for (const m of await repo.members(b.id)) {
    if (m.state !== 'waiting_checks') continue;
    const c = await deps.checks(m);
    if (c.state === 'closed') await leave(repo, b, m, 'The pull request was closed', events);
    else if (m.approvedSha && c.sha && c.sha !== m.approvedSha) await leave(repo, b, m, 'A new commit was pushed after you approved, so the approval no longer applies', events);
    else if (c.state === 'fail') await leave(repo, b, m, `Checks failed (${c.reason}). It did not go to prod; the rest did`, events);
    else if (c.state === 'pass') await repo.setMember(b.id, m.taskId, { state: 'ready' });
  }
  const live = await liveMembers(repo, b.id);
  if (live.length === 0) {
    await repo.transition(b.id, ['open'], 'cancelled', { finishedAt: now, result: 'cancelled', note: 'No task left on the train' });
    events.push({ type: 'cancelled', batchId: b.id, reason: 'No task left on the train' });
    return { kind: 'idle', status: 'cancelled', events };
  }
  const waiting = live.filter((m) => m.state === 'waiting_checks');
  // The train never leaves early because of the wait: the first moment the soft window is over and nobody who
  // can still make it is missing, or the hard cap.
  if (now < b.windowClosesAt) return { kind: 'wait', runAt: Math.min(b.windowClosesAt, pollAt(b, now, waiting.length > 0)), events };
  if (waiting.length > 0 && !pastCap) {
    for (const m of waiting) events.push({ type: 'held', taskId: m.taskId, upTo: b.hardDeadlineAt });
    return { kind: 'wait', runAt: Math.min(b.hardDeadlineAt, pollAt(b, now, true)), events };
  }
  if (await deps.prodRunBusy?.(b)) return blockedWait(repo, b, live, now, events, 'Waiting for the prod deploy that is running to finish');
  const r = await repo.transition(b.id, ['open'], 'departing');
  if (r === 'blocked') return blockedWait(repo, b, live, now, events, await holderLine(repo, b, now)); // another deploy in flight: stay open
  if (r === 'stale') return { kind: 'wait', runAt: now + 1000, events };
  const next = await repo.getBatch(b.id);
  return stepDeparting(repo, deps, next ?? { ...b, status: 'departing' }, me, events);
}

// Which batch holds the project's lock, and for how long (never silent: it goes in the note and the log).
async function holderLine(repo: TrainRepo, b: Batch, now: number): Promise<string> {
  const h = (await repo.nonFinal()).find((x) => x.projectId === b.projectId && x.id !== b.id && ['departing', 'merging', 'deploying', 'stalled'].includes(x.status));
  if (!h) return "Waiting for the project's prod lock: an earlier deploy has not reported yet";
  const taskIds = (await repo.members(h.id)).filter((m) => m.state === 'merged').map((m) => m.taskId);
  const line = lockHolderLine({ batchId: h.id, taskIds, status: h.status, since: h.mergedAt }, now);
  console.log(`prod train: batch ${b.id} of project ${b.projectId} is blocked. ${line}`);
  return line;
}

// Held behind another deploy: keep looking, and say so once after BLOCKED_ANNOUNCE_MS (the sweep frees a lock GitHub has a verdict for).
async function blockedWait(repo: TrainRepo, b: Batch, live: Member[], now: number, events: TrainEvent[], reason: string): Promise<Step> {
  events.push({ type: 'waiting_lock', taskIds: live.map((m) => m.taskId), reason });
  if (shouldAnnounceBlocked({ now, windowClosesAt: b.windowClosesAt, note: b.note })) {
    await repo.updateBatch(b.id, { note: BLOCKED_MARK });
    events.push({ type: 'blocked', batchId: b.id, taskIds: live.map((m) => m.taskId) });
  }
  return { kind: 'wait', runAt: now + BLOCKED_POLL_MS, events };
}

const pollAt = (b: Batch, now: number, waiting: boolean): number =>
  now + (waiting ? (now - b.openedAt < 2 * 60_000 ? FAST_POLL_MS : SLOW_POLL_MS) : BLOCKED_POLL_MS);

async function leave(repo: TrainRepo, b: Batch, m: Member, reason: string, events: TrainEvent[]): Promise<void> {
  await repo.setMember(b.id, m.taskId, { state: 'left', skipReason: reason });
  events.push({ type: 'left', taskId: m.taskId, reason });
}

async function stepDeparting(repo: TrainRepo, deps: TrainDeps, b: Batch, me: string, events: TrainEvent[]): Promise<Step> {
  const now = deps.now();
  const members = await repo.members(b.id);
  // Checks still running at the cap: stay approved and ride the next train (created now, on demand). Re-entrant:
  // a crash after the move leaves the rest of this step to run again.
  const carry = members.filter((m) => m.state === 'waiting_checks');
  if (carry.length) {
    const next = await repo.openBatch(b.projectId, { now, windowClosesAt: now + DEFAULT_WINDOW_MS, hardDeadlineAt: now + Math.max(b.hardDeadlineAt - b.openedAt, MAX_WINDOW_MS) });
    await repo.moveMembers(b.id, carry.map((m) => m.taskId), next.id);
    for (const m of carry) events.push({ type: 'carried', taskId: m.taskId, batchId: next.id });
  }
  const ready = members.filter((m) => m.state === 'boarding' || m.state === 'ready');
  if (ready.length === 0) {
    await repo.transition(b.id, ['departing'], 'cancelled', { finishedAt: now, result: 'cancelled', note: 'Nothing was ready to leave' });
    events.push({ type: 'cancelled', batchId: b.id, reason: 'Nothing was ready to leave' });
    return { kind: 'idle', status: 'cancelled', events };
  }
  const r = await repo.transition(b.id, ['departing'], 'merging');
  if (r !== 'ok') return { kind: 'wait', runAt: now + 1000, events };
  events.push({ type: 'merging', batchId: b.id });
  return stepMerging(repo, deps, { ...b, status: 'merging' }, me, events);
}

async function stepMerging(repo: TrainRepo, deps: TrainDeps, b: Batch, me: string, events: TrainEvent[]): Promise<Step> {
  const lease = deps.leaseMs ?? LEASE_MS;
  const all = await repo.members(b.id);
  const todo = await (deps.order ?? ((x: Member[]) => [...x].sort((a, c) => a.requestedAt - c.requestedAt || a.taskId - c.taskId)))(
    all.filter((m) => m.state === 'boarding' || m.state === 'ready'),
  );
  for (const m of todo) {
    // Heartbeat: a long merge must not be stolen.
    if (!(await repo.extendLease(b.id, me, deps.now(), lease))) return { kind: 'not_mine' };
    const res = await deps.merge(m, b);
    if (!res.ok && res.defer) {
      const next = await repo.openBatch(b.projectId, { now: deps.now(), windowClosesAt: deps.now() + DEFAULT_WINDOW_MS, hardDeadlineAt: deps.now() + MAX_WINDOW_MS });
      await repo.moveMembers(b.id, [m.taskId], next.id);
      await repo.setMember(next.id, m.taskId, { state: 'waiting_checks' });
      events.push({ type: 'carried', taskId: m.taskId, batchId: next.id });
      continue;
    }
    if (res.ok) {
      await repo.setMember(b.id, m.taskId, { state: 'merged', mergeSha: res.sha });
      events.push({ type: 'merged', taskId: m.taskId, sha: res.sha });
    } else {
      await repo.setMember(b.id, m.taskId, { state: 'skipped', skipReason: res.reason });
      events.push({ type: 'skipped', taskId: m.taskId, reason: res.reason });
    }
  }
  const merged = (await repo.members(b.id)).filter((m) => m.state === 'merged');
  const now = deps.now();
  if (merged.length === 0) {
    await repo.transition(b.id, ['merging'], 'cancelled', { finishedAt: now, result: 'cancelled', note: 'Nothing could be merged' });
    events.push({ type: 'cancelled', batchId: b.id, reason: 'Nothing could be merged' });
    return { kind: 'idle', status: 'cancelled', events };
  }
  // The deploy sha is the last merge in the order they were merged (the batch's final main sha).
  const sha = [...merged].reverse().map((m) => m.mergeSha).find((s) => !!s) ?? null;
  await repo.transition(b.id, ['merging'], 'deploying', { deploySha: sha, mergedAt: now });
  return { kind: 'wait', runAt: now + (await deadlineMs(deps, b)), events };
}

// ---- the exits from deploying -----------------------------------------------------------------------------------

// The deploy report (or reconcileProd) for the batch: releases the lock. Also from stalled (marked live by hand).
export async function finishDeploy(repo: TrainRepo, batchId: number, result: 'live' | 'failed', now: number, note?: string): Promise<boolean> {
  const r = await repo.transition(batchId, ['deploying', 'stalled'], result === 'live' ? 'done' : 'failed', { finishedAt: now, result, note: note ?? null });
  return r === 'ok';
}

// The owner re-ran the deploy of a stalled batch: the lock stays, the deadline starts again.
export async function rerunStalled(repo: TrainRepo, batchId: number, now: number): Promise<boolean> {
  return (await repo.transition(batchId, ['stalled'], 'deploying', { mergedAt: now, result: null, note: null })) === 'ok';
}

// ---- jobs -------------------------------------------------------------------------------------------------------

export const batchJobKey = (batchId: number): string => `prod.batch:${batchId}`;

// The key is the row id, unique across instances and restarts.
export const enqueueTick = (store: JobStore, batchId: number, runAt: number): Promise<void> =>
  store.enqueue({ kind: 'prod.batch', payload: { batchId }, runAt, dedupeKey: batchJobKey(batchId) });

// The `prod.batch` handler. Returns (job done) only when the batch needs no more timer; "not mine" and "look
// again later" throw RetryLater so the job is never deleted early.
export function batchHandler(repo: TrainRepo, deps: TrainDeps, instanceId: string): Handler {
  return async (payload) => {
    const batchId = Number(payload.batchId);
    if (!Number.isInteger(batchId)) throw new Error('prod.batch job without a batchId');
    const res = await tickBatch(repo, deps, batchId, instanceId);
    if (res.kind === 'not_mine') throw new RetryLater(deps.now() + 15_000, `batch ${batchId} is being worked on by another instance`);
    if (res.kind === 'wait') throw new RetryLater(res.runAt, `batch ${batchId} looks again at ${new Date(res.runAt).toISOString()}`);
  };
}

// ---- in-memory repo, same rules as the tables (tests) -----------------------------------------------------------

export function memoryTrainRepo(): TrainRepo & { batches: Batch[]; allMembers: Member[] } {
  const batches: Batch[] = [];
  const allMembers: Member[] = [];
  let seq = 0;
  const open = (p: number) => batches.find((b) => b.projectId === p && b.status === 'open');
  const inflight = (p: number) => batches.find((b) => b.projectId === p && IN_FLIGHT.includes(b.status));
  return {
    batches, allMembers,
    async getBatch(id) { const b = batches.find((x) => x.id === id); return b ? { ...b } : null; },
    async members(batchId) { return allMembers.filter((m) => m.batchId === batchId).map((m) => ({ ...m })); },
    async openBatch(projectId, o) {
      const ex = open(projectId);
      if (ex) return { ...ex };
      const b: Batch = {
        id: ++seq, projectId, status: 'open', openedAt: o.now, windowClosesAt: o.windowClosesAt, hardDeadlineAt: o.hardDeadlineAt,
        lockedBy: null, lockedUntil: null, attempts: 0, deploySha: null, deployRunId: null, mergedAt: null, finishedAt: null, result: null, note: null,
      };
      batches.push(b);
      return { ...b };
    },
    async addMember(m) {
      if (allMembers.some((x) => x.taskId === m.taskId && LIVE_MEMBER.includes(x.state))) return false;
      allMembers.push({ ...m, skipReason: null, mergeSha: null });
      return true;
    },
    async removeMember(taskId) {
      const i = allMembers.findIndex((m) => m.taskId === taskId && LIVE_MEMBER.includes(m.state) && batches.find((b) => b.id === m.batchId)?.status === 'open');
      if (i < 0) return { removed: false, batchId: null };
      const m = allMembers.splice(i, 1)[0]!;
      return { removed: true, batchId: m.batchId };
    },
    async updateBatch(id, patch) { Object.assign(batches.find((b) => b.id === id)!, patch); },
    async setMember(batchId, taskId, patch) {
      const m = allMembers.find((x) => x.batchId === batchId && x.taskId === taskId);
      if (!m) return;
      if (patch.state && LIVE_MEMBER.includes(patch.state) && allMembers.some((x) => x !== m && x.taskId === taskId && LIVE_MEMBER.includes(x.state))) throw new Error('task already live in a batch');
      Object.assign(m, patch);
    },
    async moveMembers(from, taskIds, to) {
      for (const m of allMembers) if (m.batchId === from && taskIds.includes(m.taskId)) m.batchId = to;
    },
    async claim(id, me, now, leaseMs) {
      const b = batches.find((x) => x.id === id);
      if (!b || (b.lockedUntil !== null && b.lockedUntil >= now)) return null;
      b.lockedBy = me; b.lockedUntil = now + leaseMs; b.attempts++;
      return { ...b };
    },
    async extendLease(id, me, now, leaseMs) {
      const b = batches.find((x) => x.id === id);
      if (!b || b.lockedBy !== me) return false;
      b.lockedUntil = now + leaseMs;
      return true;
    },
    async release(id, me) {
      const b = batches.find((x) => x.id === id);
      if (b && b.lockedBy === me) { b.lockedBy = null; b.lockedUntil = null; }
    },
    async transition(id, from, to, patch = {}) {
      checkBatchMoves(id, from, to);
      const b = batches.find((x) => x.id === id);
      if (!b || !from.includes(b.status)) return 'stale';
      if (IN_FLIGHT.includes(to) && !IN_FLIGHT.includes(b.status) && inflight(b.projectId)) return 'blocked';
      b.status = to;
      Object.assign(b, patch);
      return 'ok';
    },
    async liveMembers() { return allMembers.filter((m) => LIVE_MEMBER.includes(m.state)).map((m) => ({ ...m })); },
    async nonFinal() { return batches.filter((b) => !FINAL.includes(b.status)).map((b) => ({ ...b })); },
  };
}
