import { idRef } from './taskref.js';
// Stuck safety net (milestone R-C of task #420, plan #366 decision 8). Fix at the source first: every finish is reported by an
// event. This is the net underneath: every 10 minutes, a task whose stage has not changed for 20 minutes past its deadline is a
// BUG (a named event never came). One quiet safe retry, then Needs action "Stuck: <what>" with one button and a push.
// Pure: the judgement here, the doing in service.checkStuck.
import { LIFECYCLE_STATES, STATE_INFO, infoFor, type DeadlineKey, type LifecycleEvent, type LifecycleState } from './lifecycle.js';
import type { Settings } from './settings.js';

export const STUCK_EVERY_MS = 10 * 60_000;
export const STUCK_GRACE_MS = 20 * 60_000;
/** An agent run has no total time limit: this long without progress output, GitHub is asked whether the run is alive. */
export const AGENT_SILENCE_MS = 5 * 60_000;

/** Which deadline phase a pr_open task is in (the table lists several; what is running decides which one counts). */
export type Phase = 'checks' | 'preview' | 'conflict' | 'staging' | 'merging' | null;
const PHASE_KEY: Record<Exclude<Phase, null>, DeadlineKey> = {
  checks: 'deadline_checks', preview: 'deadline_preview', conflict: 'deadline_conflict', staging: 'deadline_staging', merging: 'deadline_merging',
};

export type SafeRetry = 'reread_github' | 'restart_batch' | 'redispatch' | 'check_run';

export interface StuckInput {
  id: number;
  state: string;
  /** When the stage last changed (tasks.updated_at moves only on real change). */
  since: number;
  now: number;
  phase: Phase;
  runActive: boolean;
  /** The newest progress event of the current run, if any. */
  lastProgressAt: number | null;
  /** A dispatch is remembered and no run has shown up. */
  dispatchPending: boolean;
  /** Durable train in use for this project (a lost batch job can be re-created). */
  durableTrain: boolean;
  prodState?: string | null;
  /** Archived or otherwise hidden tasks are not watched. */
  watched?: boolean;
}

export interface Catch {
  taskId: number;
  /** 'unknown' = a state the table has not heard of: shown as needing the owner at once. */
  state: string;
  unknownState: boolean;
  deadlineKey: DeadlineKey | null;
  /** The event that should have moved the task and did not. Logged with the bug. */
  missingEvent: LifecycleEvent | null;
  overdueMinutes: number;
  /** What a person reads after "Stuck:". */
  what: string;
  retry: SafeRetry | null;
  /** The one button on the card. */
  button: 'Retry' | 'Look at it' | 'Run again';
}

const MISSING: Partial<Record<LifecycleState, LifecycleEvent>> = {
  queued: 'agent.started', working: 'agent.finished', pr_open: 'checks.changed', prod_queued: 'pr.merged', merged: 'deploy.reported',
};
const MISSING_BY_PHASE: Record<Exclude<Phase, null>, LifecycleEvent> = {
  checks: 'checks.changed', preview: 'preview.ready', conflict: 'agent.finished', staging: 'deploy.reported', merging: 'pr.merged',
};
const WHAT: Record<string, string> = {
  checks: 'the checks never reported back', preview: 'the preview never reported back', conflict: 'the conflict fix did not finish',
  staging: 'the staging deploy never reported back', merging: 'the merge to main did not finish',
  queued: 'the run was sent but never started', working: 'the agent run went quiet', prod_queued: 'it was approved but never reached the merge', merged: 'the deploy to production never reported',
};

const minutes = (ms: number) => Math.round(ms / 60_000);

/** Is this task stuck? Null = no (or not yet). */
export function judgeStuck(t: StuckInput, settings: Settings): Catch | null {
  if (t.watched === false) return null;
  const info = infoFor(t.state);
  if (!info) {
    return { taskId: t.id, state: t.state, unknownState: true, deadlineKey: null, missingEvent: null, overdueMinutes: 0, what: `it is in a state OpenPocket does not know (${t.state})`, retry: null, button: 'Look at it' };
  }
  if (info.owner !== 'machine') return null;
  const idle = t.now - t.since;

  // Agent: no total limit. After 5 minutes without output, ask GitHub if the run is alive; stuck only when it is not.
  if (t.state === 'working' && t.runActive) {
    const quiet = t.now - (t.lastProgressAt ?? t.since);
    if (quiet < AGENT_SILENCE_MS) return null;
    return catchFor(t, 'working', null, 'check_run', quiet, 0);
  }
  if (info.liveness) {
    // queued: a dispatch that never produced a run is the one case with a clock (the dispatch watcher gives up after 2 minutes; this is its net).
    if (t.state === 'queued' && idle > STUCK_GRACE_MS) return catchFor(t, 'queued', null, 'redispatch', idle, STUCK_GRACE_MS);
    return null;
  }

  const key = pickDeadline(t);
  if (!key) return null;
  const limit = (settings[key] as number) * 60_000 + STUCK_GRACE_MS;
  if (idle <= limit) return null;
  const phase = t.state === 'pr_open' ? t.phase : t.state === 'prod_queued' && key === 'deadline_merging' ? 'merging' : null;
  const retry: SafeRetry = t.state === 'prod_queued' ? (t.durableTrain ? 'restart_batch' : 'reread_github') : 'reread_github';
  return catchFor(t, phase ?? t.state, key, retry, idle, (settings[key] as number) * 60_000 + STUCK_GRACE_MS);
}

function pickDeadline(t: StuckInput): DeadlineKey | null {
  const keys = STATE_INFO[t.state as LifecycleState].deadlines;
  if (!keys.length) return null;
  if (t.state === 'pr_open') return t.phase ? PHASE_KEY[t.phase] : null; // pr_open with nothing running is Ready for the owner
  if (t.state === 'prod_queued') return t.phase === 'merging' ? 'deadline_merging' : 'deadline_queued_for_prod';
  if (t.state === 'merged') return t.prodState && t.prodState !== 'live' && t.prodState !== 'failed' && t.prodState !== 'approval' && t.prodState !== 'schema' ? 'deadline_prod_deploy_report' : null;
  return keys[0]!;
}

function catchFor(t: StuckInput, whatKey: string, deadlineKey: DeadlineKey | null, retry: SafeRetry, idle: number, limit: number): Catch {
  const state = t.state as LifecycleState;
  const phase = (['checks', 'preview', 'conflict', 'staging', 'merging'] as const).find((p) => p === whatKey);
  return {
    taskId: t.id, state: t.state, unknownState: false, deadlineKey,
    missingEvent: phase ? MISSING_BY_PHASE[phase] : MISSING[state] ?? null,
    overdueMinutes: Math.max(0, minutes(idle - limit)),
    what: WHAT[whatKey] ?? 'nothing has happened for a long time',
    retry, button: 'Retry',
  };
}

/** The bug line logged for a catch: names the missing event. */
export function bugLine(c: Catch): string {
  return `BUG: task ${idRef(c.taskId)} stuck in ${c.state}${c.deadlineKey ? ` past ${c.deadlineKey}` : ''} (${c.overdueMinutes} min over): ${c.missingEvent ? `the event ${c.missingEvent} never arrived` : 'no event named'}; ${c.what}`;
}

export interface StuckRecord { what: string; missingEvent: string | null; state: string; since: string; retriedAt: string | null; /** Shown to the owner (Needs action). Before that the record only remembers the quiet retry. */ marked: boolean; button: string }

/** What to do with a catch given what was done before: one quiet retry, then mark it as stuck; after that leave it. */
export function nextStep(c: Catch, prev: StuckRecord | null): 'retry' | 'mark' | 'wait' {
  if (c.unknownState) return prev?.marked ? 'wait' : 'mark';
  if (!prev || prev.state !== c.state) return c.retry ? 'retry' : 'mark';
  return prev.marked ? 'wait' : 'mark';
}
export const knownStates = LIFECYCLE_STATES;
