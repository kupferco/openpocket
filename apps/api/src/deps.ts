import { idRef } from './taskref.js';
// Task dependencies: a task can wait for another to reach a point. Pure, so
// the service, the status line and the tests agree.

export type Criterion = 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live';
// `auto`: added by the one-at-a-time rules (serial.ts), not chosen by the owner.
// `project`: the other project's name, set when the task it waits for is in a different project.
// `now`: the stage word the task it waits for is in right now ("In feature", "Working"), kept fresh by the release check (OP #746).
// `hold`: 'files' = held by the conflict engine because an earlier task of the same feature changes the same files (OP #756); it ends when that task is approved into the feature, closed, failed or paused.
export interface Dep { taskId: number; criterion: Criterion; auto?: boolean; hold?: 'files'; project?: string; now?: string }

export const DEFAULT_CRITERION: Criterion = 'after_live';
export const CRITERION_WORD: Record<Criterion, string> = { after_ready: 'ready', after_merged: 'merged', after_in_feature: 'in the feature', after_live: 'live' };

// "#47 (live), #48 (ready)"
export const depsText = (deps: Dep[]): string => deps.map((d) => `${d.project ? `${d.project} ` : ''}${idRef(d.taskId)} (${CRITERION_WORD[d.criterion]}${d.auto ? ', automatic' : ''}${d.now ? `; now ${d.now}` : ''})`).join(', ');

export interface BlockerView {
  id: number;
  state: string;
  prodState?: string | null;
  // The task's own stage key, e.g. 'ready', 'live'.
  statusKey: string;
  archiveOverride?: 'archived' | 'active' | null;
  // A follow-up or retry is running or queued on it, so a failure is being fixed.
  fixing?: boolean;
  // OP #746: the task's pull request is merged into its feature's release branch (release_tasks.state 'in_feature'), not into main.
  inFeature?: boolean;
}

/**
 * THE definition of "ready", "merged" and "live" for a dependency (OP #746).
 *  - ready:  the task passed its checks and waits for approval, or is past that (staging, queued, merged, in a feature).
 *  - merged: its pull request is merged: into main, or, for a task in a feature, into the feature's release branch (In feature).
 *  - live:   merged into main and deployed. A task In feature is NOT live until the feature goes live.
 * So an approve into a feature satisfies after_ready and after_merged; only after_live waits for the feature.
 */
export const isReadyStage = (b: BlockerView): boolean => !!b.inFeature || READY_STATES.has(b.state) || b.statusKey === 'ready' || b.statusKey === 'staging';
export const isMergedStage = (b: BlockerView): boolean => b.state === 'merged' || !!b.inFeature;
export const isLiveStage = (b: BlockerView): boolean => b.state === 'merged' && b.prodState === 'live';

const READY_STATES = new Set(['preview_ready', 'on_staging', 'prod_queued', 'merged']);

export type DepResult = { kind: 'met' } | { kind: 'waiting' } | { kind: 'blocked'; why: string };

export function checkDep(dep: Dep, b: BlockerView | null): DepResult {
  if (!b) return { kind: 'blocked', why: `${idRef(dep.taskId)} no longer exists` };
  if (isLiveStage(b)) return { kind: 'met' };
  // Merged (into main, or into its feature) is enough: whatever the deploy does afterwards does not matter here.
  if ((dep.criterion === 'after_merged' || dep.criterion === 'after_in_feature') && isMergedStage(b)) return { kind: 'met' };
  if (dep.criterion === 'after_ready' && isReadyStage(b)) return { kind: 'met' };
  if (b.state === 'closed') return { kind: 'blocked', why: `${idRef(b.id)} was closed` };
  if (b.state === 'failed' && b.fixing) return { kind: 'waiting' };
  if (b.state === 'failed') return { kind: 'blocked', why: `${idRef(b.id)} failed` };
  if (b.state === 'no_changes') return { kind: 'blocked', why: `${idRef(b.id)} made no changes` };
  if (dep.criterion === 'after_live' && b.state === 'merged' && b.prodState === 'failed' && !b.fixing) return { kind: 'blocked', why: `the production deploy of ${idRef(b.id)} failed` };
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
// `sameFeature`: ids of blockers in the waiting task's own feature; with no criterion given they default to after_in_feature (OP #801).
export function normalizeDeps(input: { task_id: number; criterion?: Criterion }[] | undefined, sameFeature: ReadonlySet<number> = new Set()): Dep[] {
  const out = new Map<number, Dep>();
  for (const d of input ?? []) out.set(d.task_id, { taskId: d.task_id, criterion: d.criterion ?? (sameFeature.has(d.task_id) ? 'after_in_feature' : DEFAULT_CRITERION) });
  return [...out.values()];
}

// What an Awaiting task is waiting for, whichever kind of wait it is: a dependency list, an approved
// "deploy after" or a "send after" follow-up. Only the "Live" ones count for the release (#397).
export interface Waiter {
  dependsOn: Dep[];
  deployAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_in_feature' | 'after_live'; mergedIds?: number[] } | null;
  sendAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_in_feature' | 'after_live' } | null;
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
  const ok = (t.deployAfter ?? t.sendAfter)?.criterion === 'after_merged' || (t.deployAfter ?? t.sendAfter)?.criterion === 'after_in_feature' ? isMerged : isLive;
  const merged = t.deployAfter?.mergedIds ?? [];
  return ids.every((id) => (merged.includes(id) ? isMerged : ok)(byId(id)));
}

// A task newly Ready (or on staging): dependents that wait for "ready" can start (OP #746).
export const readyNow = (was: string, now: string): boolean => was !== now && (now === 'ready' || now === 'staging');
