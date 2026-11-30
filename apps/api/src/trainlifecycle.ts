// The prod train and the merge queue as table states, guards and deadlines (milestone R-F of task #420; designs in plans #368
// and #369). Same idea as lifecycle.ts, one level down: a batch (prod_batches row) has its own states, which task moves are
// allowed, which setting limits how long it may stay, and which guard must hold to enter it. prodtrain.ts reads its constants
// from here, so a state added to the table is the only change a new train step needs.
//
// The merge-queue states (#369: integration branch, one check run, bisect, fast-forward) are in the table from the start, marked
// `planned`: the custom queue is not built yet, and until it is no row is ever written in them. Listing them now means the
// diagram, the deadlines and the stuck net already know them when step 1 of #369 lands.
import type { DeadlineKey } from './lifecycle.js';

export type BatchState =
  | 'open' | 'departing' | 'merging' | 'deploying' | 'stalled' | 'done' | 'failed' | 'cancelled'
  // #369, planned
  | 'building' | 'checking' | 'bisecting' | 'fast_forwarding';
export type MemberState = 'boarding' | 'waiting_checks' | 'ready' | 'merged' | 'skipped' | 'left';

/** Guards: named conditions the caller must have checked (they read GitHub or rows, so they are not evaluated here). */
export type Guard = 'project_lock_free' | 'prod_run_idle' | 'window_over_or_cap' | 'no_one_waiting_or_cap' | 'main_unchanged' | 'approved_sha_matches' | 'checks_pass' | 'not_heavy_mix';

export interface BatchInfo {
  /** The project's prod lock is held while in this state (at most one batch per project; the unique index in schema.sql). */
  inFlight: boolean;
  final: boolean;
  /** Setting key that limits how long a batch may stay; null for final states and for stalled (waits for the owner). */
  deadline: DeadlineKey | null;
  /** Owner-owned: the train keeps the lock and waits for a person. */
  owner?: boolean;
  planned?: boolean;
  what: string;
}

export const BATCH_INFO: Record<BatchState, BatchInfo> = {
  open: { inFlight: false, final: false, deadline: 'deadline_queued_for_prod', what: 'Collecting tasks in the window; waits for checks up to the cap' },
  departing: { inFlight: true, final: false, deadline: 'deadline_merging', what: 'Leaving: the lock is taken, carried tasks move on' },
  merging: { inFlight: true, final: false, deadline: 'deadline_merging', what: 'Merging the approved tasks into main one by one' },
  deploying: { inFlight: true, final: false, deadline: 'deadline_prod_deploy_report', what: 'Merged; waiting for the deploy report' },
  stalled: { inFlight: true, final: false, deadline: null, owner: true, what: 'No deploy report in time; keeps the lock until marked live or failed' },
  done: { inFlight: false, final: true, deadline: null, what: 'Live' },
  failed: { inFlight: false, final: true, deadline: null, what: 'The deploy failed' },
  cancelled: { inFlight: false, final: true, deadline: null, what: 'Nothing left to ship' },
  building: { inFlight: true, final: false, deadline: 'deadline_merging', planned: true, what: '#369: building the integration branch from main' },
  checking: { inFlight: true, final: false, deadline: 'deadline_checks', planned: true, what: '#369: one check run on the integration branch tip' },
  bisecting: { inFlight: true, final: false, deadline: 'deadline_checks', planned: true, what: '#369: finding the task that breaks the batch (at most 3 rounds)' },
  fast_forwarding: { inFlight: true, final: false, deadline: 'deadline_merging', planned: true, what: '#369: moving main to the tested sha' },
};
export const BATCH_STATES = Object.keys(BATCH_INFO) as BatchState[];

export interface BatchRow { from: BatchState; to: BatchState; /** What makes it happen. */ on: string; guards: Guard[] }

const r = (from: BatchState, to: BatchState, on: string, guards: Guard[] = []): BatchRow => ({ from, to, on, guards });

export const BATCH_ROWS: BatchRow[] = [
  r('open', 'departing', 'window over and nobody who can still make it is missing, or the cap', ['window_over_or_cap', 'no_one_waiting_or_cap', 'prod_run_idle', 'project_lock_free']),
  r('open', 'cancelled', 'no task left on the train'),
  r('departing', 'merging', 'something is ready to leave'),
  r('departing', 'cancelled', 'nothing was ready to leave'),
  r('merging', 'deploying', 'at least one task merged'),
  r('merging', 'cancelled', 'nothing could be merged'),
  r('deploying', 'done', 'deploy reported live'),
  r('deploying', 'failed', 'deploy reported failed'),
  r('deploying', 'stalled', 'deadline_prod_deploy_report passed with no report'),
  r('stalled', 'deploying', 'the batch was re-run'),
  r('stalled', 'done', 'marked live by hand or reconciled'),
  r('stalled', 'failed', 'marked failed by hand or reconciled'),
  // #369 (planned): replaces departing -> merging when the custom queue is on
  r('departing', 'building', 'queue on: build the integration branch', ['not_heavy_mix']),
  r('building', 'checking', 'integration branch pushed'),
  r('building', 'cancelled', 'every task dropped on conflicts'),
  r('checking', 'fast_forwarding', 'green and main is still at base_sha', ['checks_pass', 'main_unchanged']),
  r('checking', 'bisecting', 'red: find the culprit'),
  r('checking', 'building', 'main moved: rebuild once', []),
  r('bisecting', 'checking', 'culprit dropped; re-test the subset'),
  r('bisecting', 'merging', 'three bisect rounds used: fall back to merging one by one'),
  r('fast_forwarding', 'deploying', 'main fast-forwarded; the push-to-main run reuses the green result'),
  r('fast_forwarding', 'building', 'main moved meanwhile: one retry'),
];

// The planned queue states are left out until #369 is built: the unique index on prod_batches (schema.sql) names only today's in-flight statuses.
export const IN_FLIGHT_STATES = BATCH_STATES.filter((s) => BATCH_INFO[s].inFlight && !BATCH_INFO[s].planned);
export const FINAL_STATES = BATCH_STATES.filter((s) => BATCH_INFO[s].final);

export function batchMoveAllowed(from: string, to: string): boolean {
  return BATCH_ROWS.some((x) => x.from === from && x.to === to);
}
export const guardsFor = (from: BatchState, to: BatchState): Guard[] => BATCH_ROWS.find((x) => x.from === from && x.to === to)?.guards ?? [];

export interface MemberRow { from: MemberState; to: MemberState; on: string }
export const MEMBER_INFO: Record<MemberState, { live: boolean; final: boolean }> = {
  boarding: { live: true, final: false }, waiting_checks: { live: true, final: false }, ready: { live: true, final: false },
  merged: { live: false, final: true }, skipped: { live: false, final: true }, left: { live: false, final: true },
};
export const MEMBER_STATES = Object.keys(MEMBER_INFO) as MemberState[];
export const LIVE_MEMBER_STATES = MEMBER_STATES.filter((s) => MEMBER_INFO[s].live);
export const MEMBER_ROWS: MemberRow[] = [
  { from: 'boarding', to: 'waiting_checks', on: 'approved while checks run (smart wait)' },
  { from: 'boarding', to: 'ready', on: 'checks pass' },
  { from: 'boarding', to: 'merged', on: 'merge succeeded' },
  { from: 'boarding', to: 'skipped', on: 'conflict or failing checks at merge' },
  { from: 'boarding', to: 'left', on: 'taken off the train by the owner' },
  { from: 'waiting_checks', to: 'ready', on: 'checks pass on the approved sha' },
  { from: 'waiting_checks', to: 'left', on: 'checks fail, PR closed, new commit after approval' },
  { from: 'ready', to: 'merged', on: 'merge succeeded' },
  { from: 'ready', to: 'skipped', on: 'conflict or failing checks at merge' },
  { from: 'ready', to: 'left', on: 'taken off the train by the owner' },
];
export const memberMoveAllowed = (from: string, to: string): boolean => from === to || MEMBER_ROWS.some((x) => x.from === from && x.to === to);

export function trainMermaid(): string {
  const lines = ['stateDiagram-v2', '  [*] --> open'];
  for (const s of BATCH_STATES) { const d = BATCH_INFO[s].deadline; if (d) lines.push(`  ${s}: ${s} (${d}${BATCH_INFO[s].planned ? ', planned #369' : ''})`); }
  for (const x of BATCH_ROWS) lines.push(`  ${x.from} --> ${x.to}: ${x.on.length > 40 ? x.on.slice(0, 37) + '...' : x.on}`);
  return lines.join('\n');
}
