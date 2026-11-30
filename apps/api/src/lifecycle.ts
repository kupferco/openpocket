// The task lifecycle as ONE typed table (plan #366, decision 11; milestone R-A of task #420).
// Row: task type, state, event -> next state(s). Per state: who owns it, what the owner is asked, which deadline setting
// (settings.ts keys, per project) limits how long it may stay. Pure and import-light. Everything that wants to know "what may
// happen next" reads this file: XState through `lifecycleMachine`/`move` below, the read-only diagram (`lifecycleMermaid`),
// the transition guard (`checkMove`, used by repos/tasks.ts) and the stuck safety net. Nothing here changes a setting's
// meaning: settings change how long, the table says which move exists.
import { setup, createActor } from 'xstate';
import type { EventType } from './events.js';
import type { TaskType } from './plan.js';
import type { NeedsGroup } from './taskrules.js';
import type { DEADLINE_KEYS } from './settings.js';
import type { FailureCategory } from './failure.js';

export type LifecycleState =
  | 'backlog' | 'awaiting' | 'queued' | 'working' | 'pr_open' | 'preview_ready' | 'on_staging' | 'prod_queued'
  | 'prod_skipped' | 'merged' | 'closed' | 'failed' | 'no_changes' | 'stopped' | 'awaiting_push';
export const LIFECYCLE_STATES: LifecycleState[] = ['backlog', 'awaiting', 'queued', 'working', 'pr_open', 'preview_ready', 'on_staging', 'prod_queued', 'prod_skipped', 'merged', 'closed', 'failed', 'no_changes', 'stopped', 'awaiting_push'];

/** Events from events.ts plus the owner's taps and the system's own moves. */
export type OwnerEvent =
  | 'owner.start' | 'owner.stop' | 'owner.continue' | 'owner.close' | 'owner.park' | 'owner.schedule' | 'owner.unschedule'
  | 'owner.deploy_staging' | 'owner.deploy_prod' | 'owner.cancel_deploy' | 'owner.mark_done'
  | 'owner.choose_computer' | 'owner.pushed';
export type SystemEvent =
  | 'deps.live' | 'deps.blocked' | 'dispatch.failed' | 'usage.held' | 'usage.resumed' | 'pr.opened' | 'pr.reopened'
  | 'train.skipped' | 'resume.deploy' | 'deploy_after.ready' | 'send_after.ready' | 'agent.started' | 'stuck.retry'
  | 'branch.pushed' | 'big.continue' | 'big.step_failed';
export type LifecycleEvent = EventType | OwnerEvent | SystemEvent;

export type DeadlineKey = (typeof DEADLINE_KEYS)[number];
export type Owner = 'machine' | 'owner' | 'none';
/** What the owner is asked in this state. 'facts' = decided from the task (Preview or Review and approve). */
export type Ask = NeedsGroup | 'facts' | null;

export interface StateInfo {
  /** machine: OpenPocket or GitHub is working, the clock runs. owner: waiting for the person (no deadline). none: parked, waiting on tasks, or finished. */
  owner: Owner;
  ask: Ask;
  /** Deadline setting keys that apply while in the state (a state can hold several phases). Empty only for owner/none states. */
  deadlines: DeadlineKey[];
  /** Machine-owned without a total time limit: the agent run is judged by a liveness check instead of a clock (decision 8). */
  liveness?: boolean;
  /** Plain words, for the diagram and docs. */
  what: string;
  /** Still on its way to Live (gates: serial.ts, deploy after). False for closed, failed, empty and parked work. */
  open: boolean;
  /** Something is running or about to: agent work or a deploy. */
  active: boolean;
  /** A prod deploy is in progress (queued for the train, or merged and not yet live). */
  inProdDeploy: boolean;
}

export const STATE_INFO: Record<LifecycleState, StateInfo> = {
  backlog: { owner: 'none', ask: null, deadlines: [], what: 'Parked; nothing runs until started', open: false, active: false, inProdDeploy: false },
  awaiting: { owner: 'none', ask: null, deadlines: [], what: 'Waiting for other tasks to be live', open: true, active: false, inProdDeploy: false },
  queued: { owner: 'machine', ask: null, deadlines: [], liveness: true, what: 'Run dispatched, not yet running', open: true, active: true, inProdDeploy: false },
  working: { owner: 'machine', ask: null, deadlines: [], liveness: true, what: 'The agent is working', open: true, active: true, inProdDeploy: false },
  pr_open: { owner: 'machine', ask: 'facts', deadlines: ['deadline_checks', 'deadline_preview', 'deadline_conflict', 'deadline_staging'], what: 'Pull request open: checks, preview, conflict fix; then ready for the owner', open: true, active: false, inProdDeploy: false },
  preview_ready: { owner: 'owner', ask: 'preview', deadlines: [], what: 'Preview is up; the owner looks and approves', open: true, active: false, inProdDeploy: false },
  on_staging: { owner: 'owner', ask: 'review', deadlines: [], what: 'On staging; the owner approves going live', open: true, active: false, inProdDeploy: false },
  prod_queued: { owner: 'machine', ask: null, deadlines: ['deadline_queued_for_prod', 'deadline_merging'], what: 'Approved; waiting for the train and merging', open: true, active: true, inProdDeploy: true },
  prod_skipped: { owner: 'owner', ask: 'review', deadlines: [], what: 'Left out of the batch (conflict or failing checks)', open: true, active: false, inProdDeploy: false },
  merged: { owner: 'machine', ask: null, deadlines: ['deadline_prod_deploy_report'], what: 'Merged; deploying until the deploy report says live', open: true, active: true, inProdDeploy: true },
  closed: { owner: 'none', ask: null, deadlines: [], what: 'Closed', open: false, active: false, inProdDeploy: false },
  failed: { owner: 'owner', ask: 'computer', deadlines: [], what: 'Failed; sent back by OpenPocket up to twice, then the owner', open: false, active: false, inProdDeploy: false },
  no_changes: { owner: 'none', ask: null, deadlines: [], what: 'The run changed nothing', open: false, active: false, inProdDeploy: false },
  stopped: { owner: 'owner', ask: null, deadlines: [], what: 'Paused', open: true, active: false, inProdDeploy: false },
  // A2b: "Do it on your computer". No deadline, no reminder, never cancelled by the system; the owner pushes the branch.
  awaiting_push: { owner: 'owner', ask: 'computer', deadlines: [], what: 'Waiting for the owner to push the branch built on their computer', open: true, active: false, inProdDeploy: false },
};

export interface Row {
  /** Task type the row applies to; omitted = both. */
  type?: TaskType;
  from: LifecycleState;
  event: LifecycleEvent;
  /** Possible next states: the outcome is decided by what the event says (a run that failed vs opened a PR). */
  to: LifecycleState[];
}

const IDLE: LifecycleState[] = ['pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped', 'no_changes'];
const row = (from: LifecycleState | LifecycleState[], event: LifecycleEvent, to: LifecycleState[], type?: TaskType): Row[] =>
  (Array.isArray(from) ? from : [from]).map((f) => ({ from: f, event, to, ...(type ? { type } : {}) }));

// Moves only a change task has: previews and staging. A planning task has neither.
const CHANGE_ONLY: LifecycleState[] = ['preview_ready', 'on_staging'];
const notChangeOnly = (s: LifecycleState[]) => s.filter((x) => !CHANGE_ONLY.includes(x));

const COMMON: Row[] = [
  // The run
  ...row(['queued', 'working'], 'agent.started', ['working']),
  ...row('queued', 'agent.finished', ['pr_open', 'failed', 'no_changes']),
  ...row('working', 'agent.finished', ['pr_open', 'failed', 'no_changes']),
  ...row(['queued', 'working'], 'agent.run_ended', ['failed', 'stopped']),
  ...row(['queued', 'awaiting'], 'dispatch.failed', ['failed']),
  ...row(['queued', 'working', 'awaiting'], 'usage.held', ['stopped']),
  ...row('stopped', 'usage.resumed', ['queued']),
  ...row(['queued', 'working'], 'owner.stop', ['stopped']),
  ...row('failed', 'pr.opened', ['pr_open']),
  ...row(['queued', 'working'], 'pr.opened', ['pr_open']),
  // A big task (one fresh session per feature, #446): a run that stopped after finished steps continues by itself; a failing step is sent
  // back twice automatically, then it is Needs action ('failed' naming the step) and continues from that step when the owner continues.
  ...row(['queued', 'working'], 'big.continue', ['queued']),
  ...row(['queued', 'working'], 'big.step_failed', ['queued', 'failed']),
  // "Do it on your computer" (A2b): the PR appears when the branch is pushed; the owner can cancel or move it back to OpenPocket.
  ...row('awaiting_push', 'branch.pushed', ['pr_open']),
  ...row('awaiting_push', 'pr.opened', ['pr_open']),
  ...row('awaiting_push', 'owner.pushed', ['awaiting_push', 'pr_open']),
  ...row('awaiting_push', 'owner.close', ['closed']),
  ...row('awaiting_push', 'pr.merged', ['merged']),
  // Backlog, awaiting, schedules
  ...row('backlog', 'owner.start', ['queued', 'awaiting']),
  ...row('backlog', 'owner.start', IDLE), // a parked task goes back to the stage it came from
  ...row('awaiting', 'owner.start', ['queued']),
  ...row('awaiting', 'deps.live', ['queued', ...IDLE]),  // scheduled tasks resume as follow-ups, so queued; others return where they were
  ...row('awaiting', 'deps.blocked', ['awaiting']),
  ...row('awaiting', 'owner.unschedule', IDLE),
  ...row('awaiting', 'deploy_after.ready', ['prod_queued']),
  ...row('awaiting', 'send_after.ready', ['queued']),
  ...row(['queued', 'pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped', 'no_changes'], 'owner.park', ['backlog']),
  ...row('queued', 'owner.park', ['awaiting']),
  ...row('queued', 'owner.choose_computer', ['awaiting_push']),
  ...row(['pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped'], 'owner.schedule', ['awaiting']),
  // Review and ship
  ...row('pr_open', 'preview.ready', ['preview_ready']),
  ...row(['pr_open', 'preview_ready', 'on_staging'], 'checks.changed', ['pr_open', 'preview_ready']),
  ...row(['pr_open', 'prod_skipped', 'failed', 'stopped', 'prod_queued'], 'checks.changed', ['pr_open']),
  ...row(['pr_open', 'on_staging', 'prod_skipped', 'failed', 'stopped'], 'owner.deploy_prod', ['prod_queued']),
  ...row('preview_ready', 'owner.deploy_prod', ['prod_queued']),
  ...row(['pr_open', 'preview_ready', 'prod_skipped'], 'owner.deploy_staging', ['on_staging']),
  ...row('prod_queued', 'owner.cancel_deploy', ['pr_open']),
  ...row('prod_queued', 'train.skipped', ['prod_skipped']),
  ...row(['prod_skipped'], 'resume.deploy', ['prod_queued', 'on_staging']),
  ...row(['prod_queued', 'pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped', 'queued', 'working', 'no_changes'], 'pr.merged', ['merged']),
  ...row(['pr_open', 'preview_ready', 'on_staging', 'prod_queued', 'prod_skipped', 'failed', 'stopped', 'no_changes', 'queued', 'working', 'closed'], 'pr.changed', ['closed', 'pr_open']), // closed, or reopened
  ...row('closed', 'pr.reopened', ['pr_open']),
  ...row('merged', 'deploy.reported', ['merged']),
  ...row('merged', 'deploy.observed', ['merged']),
  ...row('merged', 'task.live', ['merged']),
  ...row('merged', 'owner.mark_done', ['closed']),
  ...row(['on_staging'], 'deploy.reported', ['on_staging']),
  // Owner: continue and close
  ...row([...IDLE, 'closed', 'merged'], 'owner.continue', ['queued']),
  ...row(['backlog', 'awaiting', ...IDLE], 'owner.close', ['closed']),
];

export const LIFECYCLE: Row[] = COMMON;

/** The ask rows of the central rules table (plan #366 section A, first match wins) that #446 adds. Read by status.ts and the tests. */
export interface AskRow { id: string; when: string; lead: string; group: NeedsGroup; primary: string }
export const ASK_ROWS: AskRow[] = [
  { id: 'A1b', when: 'planning task, all questions answered, the chain is long and small steps dominate, no size chosen yet', lead: 'Choose', group: 'answer', primary: 'One big task (recommended by default) / Milestones / Small tasks / On my computer' },
  { id: 'A2b', when: 'state awaiting_push (a computer task)', lead: 'Do it', group: 'computer', primary: 'Copy prompt; Done, I pushed it' },
];

/** The rows for one task type: a planning task never has a preview or staging. */
export function rowsFor(type: TaskType): Row[] {
  if (type === 'change') return LIFECYCLE.filter((r) => !r.type || r.type === 'change');
  // A diagnosis follows the planning path (plan #510 Q6): the same rows, no preview, no staging.
  return LIFECYCLE.filter((r) => (!r.type || r.type === 'planning' || r.type === 'diagnosis') && !CHANGE_ONLY.includes(r.from))
    .map((r) => ({ ...r, to: notChangeOnly(r.to) })).filter((r) => r.to.length > 0);
}

/** Next states an event can lead to from a state ([] = the table has no such move). */
export function nextStates(type: TaskType, state: string, event: LifecycleEvent): LifecycleState[] {
  const out = new Set<LifecycleState>();
  for (const r of rowsFor(type)) if (r.from === state && r.event === event) for (const t of r.to) out.add(t);
  return [...out];
}

/**
 * What to offer after a failure (task #470). The ONE place for these rules; status.ts, the web buttons and the tools read it.
 *  1. Cause unknown (or no failure recorded): never "Send back to fix". Next step is `find_out` (read the run and logs, explain, then offer the right action).
 *     Once `find_out` has run (`Failure.diagnosed`) and the cause is still unknown, `send_back` and `retry_checks` are offered: never a dead end.
 *  2. The failure is in the production deploy (not the task's own code or checks): `retry_deploy` and `deploy_after` (pick the task that fixes the pipeline).
 *  3. `send_back` only when the failure is known to be in the task's own code or checks (code bug, merge conflict), and its cause is
 *     known (`causeKnown`, failure.ts `knownCause`: the failing test or error, not just the step). A code failure whose cause is not
 *     known yet offers `find_out` first: an investigate-only agent run that reads the run and reports the cause, changing no code.
 *  4. Temporary trouble in checks/preview (infra): `retry_checks`, no coding session.
 *  5. Never rely on the owner to spot a stale branch: before a task is Ready (service.refresh) and again before merging (syncWithMain in
 *     staging, batch and deploy-after), a branch behind main whose files main also changed is updated by OpenPocket itself. If that
 *     conflicts and can't be resolved, the next step says so (status `fixing`, "Merge conflicts with main"), never approve.
 *  Every one of these has a button in the app and a tool for the agent (find_out = task_status, retry_* = rerun_failed_checks, deploy_after = goes_live_with).
 */
export type FailureStep = 'find_out' | 'send_back' | 'retry_deploy' | 'deploy_after' | 'retry_checks';
export interface FailureFacts { where: 'prod_deploy' | 'task'; category: FailureCategory | null; diagnosed?: boolean; causeKnown?: boolean }
export function failureSteps(f: FailureFacts): FailureStep[] {
  // Read once and still unknown: never a dead end. The owner may send it back (with what is known) or re-run the checks.
  if ((!f.category || f.category === 'unknown') && f.diagnosed) return f.where === 'prod_deploy' ? ['retry_deploy', 'deploy_after'] : ['send_back', 'retry_checks'];
  if (!f.category || f.category === 'unknown') return ['find_out'];
  if (f.where === 'prod_deploy') return ['retry_deploy', 'deploy_after'];
  if (f.category === 'conflict') return ['send_back'];
  // Only the step is known ("Tests failed at 'Coding run'"): find out what failed first, unless that was already done.
  if (f.category === 'code') return f.causeKnown === false && !f.diagnosed ? ['find_out'] : ['send_back'];
  return ['retry_checks'];
}
export const FAILURE_STEP_LABEL: Record<FailureStep, string> = {
  find_out: 'Find out what failed',
  send_back: 'Send back to fix',
  retry_deploy: 'Retry deploy',
  deploy_after: 'Deploy after another task',
  retry_checks: 'Re-run the failed checks',
};

export const isMachineOwned =(s: LifecycleState): boolean => STATE_INFO[s].owner === 'machine';
export const infoFor = (s: string): StateInfo | null => (s in STATE_INFO ? STATE_INFO[s as LifecycleState] : null);

/** What the owner is asked in a state; unknown states count as needing the owner (decision 8). */
export function askFor(state: string): Ask | 'unknown' {
  const i = infoFor(state);
  return i ? i.ask : 'unknown';
}

// ---- Is a write allowed? (used by transition(), R-B) --------------------------------------------------------------------

export type Verdict = { ok: true } | { ok: false; reason: string };

/** A change of state: allowed when some row, for this task type, goes from -> to (on the event when one is named). */
export function checkMove(type: TaskType, from: string | null, to: string, event?: string): Verdict {
  if (from === null) return to === 'queued' || to === 'awaiting' || to === 'backlog' ? { ok: true } : { ok: false, reason: `a task cannot start as ${to}` };
  if (from === to) return { ok: true };
  const rows = rowsFor(type).filter((r) => r.from === from && r.to.includes(to as LifecycleState));
  if (!infoFor(from)) return { ok: false, reason: `unknown state ${from}` };
  if (!infoFor(to)) return { ok: false, reason: `unknown state ${to}` };
  if (rows.length === 0) return { ok: false, reason: `${from} -> ${to} is not in the lifecycle table for ${type} tasks` };
  if (event && rows.some((r) => r.event === event)) return { ok: true };
  if (event && isKnownEvent(event)) return { ok: false, reason: `${from} -> ${to} is not allowed on ${event}` };
  return { ok: true };
}

const KNOWN = new Set<string>(LIFECYCLE.map((r) => r.event));
export const isKnownEvent = (e: string): boolean => KNOWN.has(e);

// ---- XState reads the table (pure wrapper) ------------------------------------------------------------------------------
// One machine per task type, built from the rows. An event with several possible outcomes carries `to`, the outcome the
// caller observed; the guard lets only that one through. No timers, no persistence: state lives in Postgres.

export function lifecycleMachine(type: TaskType) {
  const states: Record<string, { on: Record<string, { target: string; guard: string }[]> }> = {};
  for (const s of LIFECYCLE_STATES) states[s] = { on: {} };
  for (const r of rowsFor(type)) {
    const on = states[r.from]!.on;
    (on[r.event] ??= []);
    for (const t of r.to) if (!on[r.event]!.some((x) => x.target === t)) on[r.event]!.push({ target: t, guard: `to:${t}` });
  }
  const guards = Object.fromEntries(LIFECYCLE_STATES.map((s) => [`to:${s}`, ({ event }: { event: { to?: string } }) => event.to === s]));
  return setup({ guards: guards as never }).createMachine({ id: `task-${type}`, initial: 'queued', states } as never);
}

const machines = new Map<TaskType, ReturnType<typeof lifecycleMachine>>();

/** Where an event takes a task, read through XState. `to` picks the outcome when there are several; with exactly one possible outcome it may be left out. Null: no such move. */
export function move(type: TaskType, state: string, event: LifecycleEvent, to?: string): LifecycleState | null {
  if (!infoFor(state)) return null;
  const options = nextStates(type, state, event);
  if (options.length === 0) return null;
  const pick = to ?? (options.length === 1 ? options[0] : undefined);
  if (!pick) return null;
  let m = machines.get(type);
  if (!m) { m = lifecycleMachine(type); machines.set(type, m); }
  const snap = m.resolveState({ value: state } as never);
  if (!snap.can({ type: event, to: pick } as never)) return null;
  const actor = createActor(m, { snapshot: snap });
  actor.start();
  actor.send({ type: event, to: pick } as never);
  const v = actor.getSnapshot().value as LifecycleState;
  actor.stop();
  return v;
}

// ---- Read-only diagram --------------------------------------------------------------------------------------------------

export function lifecycleMermaid(type: TaskType = 'change'): string {
  const lines = ['stateDiagram-v2', '  [*] --> queued'];
  for (const s of LIFECYCLE_STATES) {
    const i = STATE_INFO[s];
    const bits = [i.owner === 'owner' ? 'owner' : i.owner === 'machine' ? 'machine' : '', i.deadlines.length ? i.deadlines.join('/') : i.liveness ? 'liveness' : ''].filter(Boolean);
    if (bits.length) lines.push(`  ${s}: ${s} (${bits.join(', ')})`);
  }
  for (const r of rowsFor(type)) for (const t of r.to) if (!(r.from === t)) lines.push(`  ${r.from} --> ${t}: ${r.event}`);
  return [...new Set(lines)].join('\n');
}
