import { idRef } from './taskref.js';
// Task dependencies: a task can wait for another to reach a point. Pure, so
// the service, the status line and the tests agree.

export type Criterion = 'after_ready' | 'after_merged' | 'after_live';
// `auto`: added by the one-at-a-time rules (serial.ts), not chosen by the owner.
// `project`: the other project's name, set when the task it waits for is in a different project.
export interface Dep { taskId: number; criterion: Criterion; auto?: boolean; project?: string }

export const DEFAULT_CRITERION: Criterion = 'after_live';
export const CRITERION_WORD: Record<Criterion, string> = { after_ready: 'ready', after_merged: 'merged', after_live: 'live' };

// "#47 (live), #48 (ready)"
export const depsText = (deps: Dep[]): string => deps.map((d) => `${d.project ? `${d.project} ` : ''}${idRef(d.taskId)} (${CRITERION_WORD[d.criterion]}${d.auto ? ', automatic' : ''})`).join(', ');

export interface BlockerView {
  id: number;
  state: string;
  prodState?: string | null;
  // The task's own stage key, e.g. 'ready', 'live'.
  statusKey: string;
  archiveOverride?: 'archived' | 'active' | null;
  // A follow-up or retry is running or queued on it, so a failure is being fixed.
  fixing?: boolean;
}

const READY_STATES = new Set(['preview_ready', 'on_staging', 'prod_queued', 'merged']);

export type DepResult = { kind: 'met' } | { kind: 'waiting' } | { kind: 'blocked'; why: string };

export function checkDep(dep: Dep, b: BlockerView | null): DepResult {
  if (!b) return { kind: 'blocked', why: `${idRef(dep.taskId)} no longer exists` };
  const live = b.state === 'merged' && b.prodState === 'live';
  if (live) return { kind: 'met' };
  // Merged into main is enough: whatever the production deploy does afterwards does not matter here.
  if (dep.criterion === 'after_merged' && b.state === 'merged') return { kind: 'met' };
  if (dep.criterion === 'after_ready' && (READY_STATES.has(b.state) || b.statusKey === 'ready' || b.statusKey === 'staging')) return { kind: 'met' };
  if (b.state === 'closed') return { kind: 'blocked', why: `${idRef(b.id)} was closed` };
  if (b.state === 'failed' && b.fixing) return { kind: 'waiting' };
  if (b.state === 'failed') return { kind: 'blocked', why: `${idRef(b.id)} failed` };
  if (b.state === 'no_changes') return { kind: 'blocked', why: `${idRef(b.id)} made no changes` };
  if (dep.criterion !== 'after_ready' && dep.criterion !== 'after_merged' && b.state === 'merged' && b.prodState === 'failed' && !b.fixing) return { kind: 'blocked', why: `the production deploy of ${idRef(b.id)} failed` };
  if (b.archiveOverride === 'archived') return { kind: 'blocked', why: `${idRef(b.id)} was archived` };
  return { kind: 'waiting' };
}

export const blockMessage = (reasons: string[]): string =>
  `${reasons.join('; ')}. Start anyway, re-link or close?`.replace(/^./, (c) => c.toUpperCase());

// Would making `taskId` wait on `deps` create a loop? `depsOf` reads a task's current dependencies.
export function wouldCycle(taskId: number, deps: Dep[], depsOf: (id: number) => number[]): boolean {
  const seen = new Set<number>();
  const stack = deps.map((d) => d.taskId);
  while (stack.length) {
    const id = stack.pop()!;
    if (id === taskId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...depsOf(id));
  }
  return false;
}

// Normalises user input: default criterion, one entry per task.
export function normalizeDeps(input: { task_id: number; criterion?: Criterion }[] | undefined): Dep[] {
  const out = new Map<number, Dep>();
  for (const d of input ?? []) out.set(d.task_id, { taskId: d.task_id, criterion: d.criterion ?? DEFAULT_CRITERION });
  return [...out.values()];
}

// What an Awaiting task is waiting for, whichever kind of wait it is: a dependency list, an approved
// "deploy after" or a "send after" follow-up. Only the "Live" ones count for the release (#397).
export interface Waiter {
  dependsOn: Dep[];
  deployAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_live'; mergedIds?: number[] } | null;
  sendAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_live' } | null;
}
export function liveWaitIds(t: Waiter): number[] {
  if (t.deployAfter) return t.deployAfter.ids;
  if (t.sendAfter) return t.sendAfter.ids;
  return t.dependsOn.filter((d) => d.criterion === 'after_live').map((d) => d.taskId);
}
/** Does this waiting task wait on `taskId`? (any criterion, any kind of wait) */
export function waitsOn(t: Waiter, taskId: number): boolean {
  return liveWaitIds(t).includes(taskId) || t.dependsOn.some((d) => d.taskId === taskId);
}
/** The earlier task's pull request is merged into the default branch (live or not). */
export const isMerged = (b: { state: string } | null | undefined): boolean => !!b && b.state === 'merged';
export const isLive = (b: { state: string; prodState?: string | null } | null | undefined): boolean => !!b && b.state === 'merged' && b.prodState === 'live';
/** True when the wait has only "live" conditions and every one of them is Live: it should not still be waiting. */
export function shouldHaveStarted(t: Waiter, byId: (id: number) => { state: string; prodState?: string | null } | null | undefined): boolean {
  const ids = liveWaitIds(t);
  if (!ids.length) return false;
  if (!t.deployAfter && !t.sendAfter && t.dependsOn.some((d) => d.criterion !== 'after_live')) return false;
  const ok = (t.deployAfter ?? t.sendAfter)?.criterion === 'after_merged' ? isMerged : isLive;
  const merged = t.deployAfter?.mergedIds ?? [];
  return ids.every((id) => (merged.includes(id) ? isMerged : ok)(byId(id)));
}
