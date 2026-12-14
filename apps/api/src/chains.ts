import { LIFECYCLE_STATES, type LifecycleState } from './lifecycle.js';
import type { Waiter } from './deps.js';

// THE CHAIN MANAGER (plan OP-751, task OP-768). "What runs next" after something changes state is written here and nowhere else:
// a plain table (event -> list of steps) read by ONE function, `runChains`. Steps are named functions that return
// done, wait or stop (with a plain reason); they reuse today's code (wired in chainswire.ts). Each step of each event is one row in
// `chain_steps`, unique per (event dedupe key, step): a repeated event adds nothing and a step is claimed with one statement, so it
// never runs twice. The sweep's net stops a step that waits or runs too long, so a chain never stops silently.
// There is no on/off switch (owner decision): you configure rules here and they run. This file knows nothing about the prod
// train, autopilot or the conflict engine, and changes nothing in lifecycle.ts (it only reads its state names).

export const CHAIN_EVENTS = [
  'task.in_feature', 'task.live', 'task.failed', 'task.closed', 'task.ready', 'task.clash',
  'feature.approved', 'feature.clash', 'feature.live', 'feature.failed', 'deploy.finished',
  // Not something that happened: the sweep asks every waiter to look again. Never stored (the steps are the net).
  'chains.sweep',
] as const;
export type ChainEventKind = (typeof CHAIN_EVENTS)[number];

export const STEP_NAMES = ['release_dependents', 'release_deploy_after', 'release_send_after'] as const;
export type StepName = (typeof STEP_NAMES)[number];

/** Every awaiting task is one of these three kinds of wait; `release_dependents` covers dependencies, scheduled tasks and file holds. */
export type WaiterKind = 'dependents' | 'deploy_after' | 'send_after';
export const STEP_WAITER: Record<StepName, WaiterKind> = {
  release_dependents: 'dependents', release_deploy_after: 'deploy_after', release_send_after: 'send_after',
};
export function waiterKind(t: Waiter): WaiterKind {
  return t.deployAfter ? 'deploy_after' : t.sendAfter ? 'send_after' : 'dependents';
}

const RELEASE_WAITERS: readonly StepName[] = ['release_dependents', 'release_deploy_after', 'release_send_after'];

/** When X happens, do these steps in this order. An empty list is an event nothing follows yet (the feature clash comes next). */
export const CHAINS: Record<ChainEventKind, readonly StepName[]> = {
  'task.live': RELEASE_WAITERS,
  'task.ready': RELEASE_WAITERS,
  'task.in_feature': RELEASE_WAITERS,
  // A task that ends or fails: what waits on it can no longer run and is told so, and a file hold on it simply ends.
  'task.closed': RELEASE_WAITERS,
  'task.failed': RELEASE_WAITERS,
  'chains.sweep': RELEASE_WAITERS,
  'task.clash': [],
  'feature.approved': [],
  'feature.clash': [],
  'feature.live': [],
  'feature.failed': [],
  'deploy.finished': [],
};

/** The lifecycle state a task is in when each task event is raised (checked against lifecycle.ts by a test). */
export const EVENT_TASK_STATE: Partial<Record<ChainEventKind, LifecycleState>> = {
  'task.live': 'merged', 'task.closed': 'closed', 'task.failed': 'failed',
};
export const isLifecycleState = (s: string): s is LifecycleState => (LIFECYCLE_STATES as string[]).includes(s);

export interface ChainEvent {
  kind: ChainEventKind;
  subjectType: 'task' | 'feature' | 'deploy' | 'sweep';
  subjectId: number | null;
  projectId: number | null;
  /** What makes a repeat the same event. Default: kind and subject. */
  dedupe?: string;
  /** The step that raised this event, so one chain is one tree. */
  causedBy?: number | null;
}
export const dedupeKey = (ev: ChainEvent): string => ev.dedupe ?? `${ev.kind}:${ev.subjectType}:${ev.subjectId ?? 'all'}`;

export type StepResult = { result: 'done'; note?: string } | { result: 'wait'; note?: string } | { result: 'stop'; reason: string };
export type StepFn = (ev: ChainEvent) => Promise<StepResult>;
export type StepState = 'waiting' | 'running' | 'done' | 'stopped';

export interface StepRow {
  id: number; chainId: string; eventKind: ChainEventKind; dedupeKey: string; subjectType: ChainEvent['subjectType']; subjectId: number | null;
  projectId: number | null; step: StepName; position: number; state: StepState; attempts: number; result: string | null; reason: string | null;
  causedBy: number | null; startedAt: string | null;
}
export type NewStep = Omit<StepRow, 'id' | 'state' | 'attempts' | 'result' | 'reason' | 'startedAt'>;

export interface ChainStore {
  /** Inserts the rows (state waiting). A row whose (dedupe key, step) exists is skipped. Returns only the new ones. */
  add(rows: NewStep[]): Promise<StepRow[]>;
  /** waiting -> running in one statement. False when someone else has it or it is no longer waiting. */
  claim(id: number): Promise<boolean>;
  finish(id: number, state: StepState, patch?: { result?: string | null; reason?: string | null; attempts?: number }): Promise<void>;
  /** Rows that wait (a retry, what an earlier wait left), oldest first. */
  waiting(): Promise<StepRow[]>;
  /** Rows in `state` since before `before`. */
  older(state: 'running' | 'waiting', before: Date): Promise<StepRow[]>;
}

export interface ChainDeps {
  store: ChainStore;
  steps: Record<StepName, StepFn>;
  /** Tell the owner, once, in plain words, that a step stopped. */
  tell(row: StepRow, reason: string): Promise<void>;
  now?: () => Date;
}

/** GitHub unreachable, a cancelled run, a dropped connection: worth one quiet retry. Anything else is a real failure. */
export function isHiccup(err: unknown): boolean {
  const m = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network|rate limit|\b(502|503|504)\b|cancell?ed|unreachable/i.test(m);
}
export const plainReason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 300);

export const HICCUP_RETRIES = 1;
export const RUNNING_LIMIT_MS = 10 * 60_000;
export const WAITING_LIMIT_MS = 60 * 60_000;

async function stop(row: StepRow, reason: string, d: ChainDeps, attempts: number): Promise<'stopped'> {
  await d.store.finish(row.id, 'stopped', { reason, attempts });
  await d.tell(row, reason).catch((e) => console.error('chain notice failed', e));
  return 'stopped';
}

/** Runs one step row that is waiting: claim, run, record. Returns how it ended ('running' = someone else has it). */
async function runRow(row: StepRow, ev: ChainEvent, d: ChainDeps): Promise<StepState> {
  if (!(await d.store.claim(row.id))) return 'running';
  try {
    const r = await d.steps[row.step]({ ...ev, causedBy: row.id });
    if (r.result === 'done') { await d.store.finish(row.id, 'done', { result: r.note ?? 'done' }); return 'done'; }
    if (r.result === 'wait') { await d.store.finish(row.id, 'waiting', { result: r.note ?? 'waiting' }); return 'waiting'; }
    return await stop(row, r.reason, d, row.attempts);
  } catch (err) {
    if (isHiccup(err) && row.attempts < HICCUP_RETRIES) {
      await d.store.finish(row.id, 'waiting', { result: 'hiccup, trying once more', attempts: row.attempts + 1 });
      return 'waiting';
    }
    return stop(row, plainReason(err), d, row.attempts + 1);
  }
}

/** THE function: an event happened, run what the table says follows it. Steps run in order; a step that waits or stops holds back the rest of its chain. */
export async function runChains(ev: ChainEvent, d: ChainDeps): Promise<{ steps: number; done: number; stopped: number }> {
  const names = CHAINS[ev.kind];
  const out = { steps: names.length, done: 0, stopped: 0 };
  if (!names.length) return out;
  // The sweep is the net itself, so it is not stored: asking again is its whole job.
  if (ev.kind === 'chains.sweep') {
    for (const name of names) {
      try { await d.steps[name](ev); out.done++; } catch (err) { console.error(`chain step ${name} (sweep) failed`, err); out.stopped++; }
    }
    return out;
  }
  const key = dedupeKey(ev);
  const rows = await d.store.add(names.map((step, position) => ({ chainId: key, eventKind: ev.kind, dedupeKey: key, subjectType: ev.subjectType, subjectId: ev.subjectId, projectId: ev.projectId, step, position, causedBy: ev.causedBy ?? null })));
  for (const row of [...rows].sort((a, b) => a.position - b.position)) {
    const s = await runRow(row, ev, d);
    if (s === 'done') out.done++;
    else { if (s === 'stopped') out.stopped++; break; }
  }
  return out;
}

const eventOf = (row: StepRow): ChainEvent => ({ kind: row.eventKind, subjectType: row.subjectType, subjectId: row.subjectId, projectId: row.projectId, dedupe: row.dedupeKey, causedBy: row.causedBy });

/** The sweep's net: stops what sat too long (said out loud), then runs what waits (a hiccup's second try, what an earlier wait left). */
export async function resumeChains(d: ChainDeps): Promise<{ resumed: number; stuck: number }> {
  const now = (d.now ?? (() => new Date()))();
  let stuck = 0;
  for (const [state, ms] of [['running', RUNNING_LIMIT_MS], ['waiting', WAITING_LIMIT_MS]] as const) {
    for (const row of await d.store.older(state, new Date(now.getTime() - ms))) {
      await stop(row, 'stuck', d, row.attempts);
      stuck++;
    }
  }
  let resumed = 0;
  const byChain = new Map<string, StepRow[]>();
  for (const r of await d.store.waiting()) byChain.set(r.chainId, [...(byChain.get(r.chainId) ?? []), r]);
  for (const rows of byChain.values()) {
    for (const row of rows.sort((a, b) => a.position - b.position)) {
      resumed++;
      if ((await runRow(row, eventOf(row), d)) !== 'done') break;
    }
  }
  return { resumed, stuck };
}
