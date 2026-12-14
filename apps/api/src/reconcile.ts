// OP #693 E and F: one place that says when a task's shown state may disagree with GitHub and the run records, and what to do
// about it. Pure rules; service.reconcileTask does the reading and writing. No AI, no new commit.
import { RUN_GRACE_MS } from './runstate.js';

export interface ReconcileView {
  state: string;
  runActive: boolean;
  hasOpenJob: boolean;
  prNumber: number | null;
  checks: string | null;
  stuck: boolean;
  failed: boolean;
  /** Last change of the row (ms since epoch). */
  updatedAt: number;
  pendingDispatchAt?: number | null;
}

/** Shown as in progress (Coding / Working) though nothing is running: no run flag and no open machine job, past the dispatch grace. */
export function staleWorking(t: ReconcileView, now = Date.now()): boolean {
  if (!['queued', 'working'].includes(t.state)) return false;
  if (t.hasOpenJob) return false;
  if (t.pendingDispatchAt && now - t.pendingDispatchAt < RUN_GRACE_MS) return false;
  return !t.runActive && now - t.updatedAt >= RUN_GRACE_MS;
}

/** Which tasks the list, the sweep and the timer look at again: Working, Stuck, Failed, or checks that say running/failed. */
export const RECHECK_AFTER_MS = 2 * 60_000;
export function needsReconcile(t: ReconcileView, now = Date.now()): boolean {
  if (!t.prNumber && !['queued', 'working'].includes(t.state)) return false;
  if (now - t.updatedAt < RECHECK_AFTER_MS) return false;
  if (['queued', 'working'].includes(t.state) || t.runActive) return true;
  if (t.stuck || t.failed || t.state === 'failed') return true;
  return ['pr_open', 'preview_ready'].includes(t.state) && (t.checks === 'running' || t.checks === 'failed');
}

/** Approve into the feature is possible whenever GitHub's latest checks on the head commit are green, whatever flag is stored. */
export function checksGreenNow(read: 'failed' | 'running' | 'passed' | 'none' | 'skipped'): boolean {
  return read === 'passed';
}

/** What "Re-run checks" does: ask GitHub to re-run the runs of the head commit; when it cannot, push an empty commit from the server. */
export type RerunAttempt = { rerun: number; total: number };
export function rerunPlan(a: RerunAttempt): 'github' | 'empty_commit' {
  return a.total > 0 && a.rerun > 0 ? 'github' : 'empty_commit';
}

// ---- Features follow GitHub (OP #695, part E of OP #655) --------------------------------------------------------------
// A feature record that disagrees with GitHub is moved toward GitHub, never the other way: nothing here merges, reverts or
// deploys. `featureReconcile` is pure; reconcilefeatures.ts reads GitHub and writes the result.

/** What the production deploy run for the release pull request's merge commit says (workflow run, never a pull request run). */
export type FeatureRunFact = 'success' | 'failed' | 'running' | 'none' | 'unconfirmed';

/** A run's conclusion as a fact. Skipped/neutral is "unconfirmed": never Live, never a failure (the deploy job is skipped for pull requests into a feature branch). */
export function runFact(run: { status: string; conclusion: string | null } | null): FeatureRunFact {
  if (!run) return 'none';
  if (run.status !== 'completed') return 'running';
  if (run.conclusion === 'success') return 'success';
  if (run.conclusion === 'skipped' || run.conclusion === 'neutral') return 'unconfirmed';
  return 'failed';
}

export interface FeatureFacts {
  number: number;
  state: string;
  prodState: string | null;
  deploySha: string | null;
  tasks: { taskId: number; ref: string; state: string; mergedIntoFeature: { prNumber: number; sha: string | null } | null }[];
  /** The pull request from the release branch into the target branch, when merged (and merged after the last reopen). */
  releasePr: { number: number; merged: boolean; mergeSha: string | null } | null;
  run: FeatureRunFact;
  runUrl?: string | null;
  /** OP #742: the release branch is fully contained in the default branch (read from GitHub), whatever pull request did it. Needs the main head sha. */
  branchInMain?: { mainSha: string } | null;
}

export type FeatureFix =
  | { kind: 'task_in_feature'; taskId: number; sha: string | null; line: string }
  | { kind: 'live'; prNumber: number; sha: string; line: string }
  | { kind: 'going_out'; prNumber: number; sha: string; line: string }
  | { kind: 'failed'; prNumber: number; sha: string; line: string }
  | { kind: 'contained'; sha: string; line: string }
  | { kind: 'note'; line: string };

export const CORRECTED = 'Board corrected from GitHub';
const said = (s: string): string => `${CORRECTED}: ${s}`;

export function featureReconcile(f: FeatureFacts): FeatureFix[] {
  if (f.state !== 'open' && f.state !== 'going_out') return [];
  const fixes: FeatureFix[] = [];
  const tasks = f.tasks.map((t) => (t.state === 'waiting' && t.mergedIntoFeature ? { ...t, state: 'in_feature' } : t));
  for (const t of f.tasks) {
    if (t.state === 'waiting' && t.mergedIntoFeature) fixes.push({ kind: 'task_in_feature', taskId: t.taskId, sha: t.mergedIntoFeature.sha, line: said(`${t.ref} is merged into the feature on GitHub (pull request #${t.mergedIntoFeature.prNumber}), so it counts as in the feature.`) });
  }
  const pr = f.releasePr;
  if (pr?.merged && pr.mergeSha) {
    const sha = pr.mergeSha;
    const same = f.deploySha === sha;
    if (f.run === 'success') fixes.push({ kind: 'live', prNumber: pr.number, sha, line: said(`the feature's pull request #${pr.number} is merged and the production deploy of ${sha.slice(0, 7)} succeeded, so the feature and its tasks are Live.`) });
    else if (f.run === 'failed') {
      if (!(f.state === 'open' && f.prodState === 'failed' && same)) fixes.push({ kind: 'failed', prNumber: pr.number, sha, line: said(`the feature's pull request #${pr.number} is merged but the production deploy of ${sha.slice(0, 7)} failed${f.runUrl ? ` (${f.runUrl})` : ''}. It is not Live.`) });
    } else if (f.run === 'running' || f.run === 'none') {
      if (!(f.state === 'going_out' && same)) fixes.push({ kind: 'going_out', prNumber: pr.number, sha, line: said(`the feature's pull request #${pr.number} is merged; the production deploy of ${sha.slice(0, 7)} ${f.run === 'running' ? 'is running' : 'has not started yet'}.`) });
    } else fixes.push({ kind: 'note', line: said(`the feature's pull request #${pr.number} is merged, but the production run of ${sha.slice(0, 7)} did not deploy (it was skipped), so it is not marked Live.`) });
    return fixes;
  }
  const inCount = tasks.filter((t) => t.state === 'in_feature').length;
  const open = tasks.filter((t) => t.state === 'waiting').length;
  // OP #742: a feature whose work is already in main is Live. A branch with no merged task proves nothing (a new feature branch starts from main).
  if (f.branchInMain && inCount > 0 && open === 0) {
    return [...fixes, { kind: 'contained', sha: f.branchInMain.mainSha, line: said(`the feature's branch is already in the main branch on GitHub (${f.branchInMain.mainSha.slice(0, 7)}), so the feature and its ${inCount === 1 ? 'task are' : 'tasks are'} Live.`) }];
  }
  if (inCount > 0 && open === 0) {
    fixes.push({ kind: 'note', line: said(`all ${inCount} tasks are in the feature, but the feature's pull request into the main branch is ${pr ? `#${pr.number} and is not merged` : 'not opened yet'}. It stays Building.`) });
  }
  return fixes;
}

// ---- Tasks follow GitHub too (OP #804) ---------------------------------------------------------------------------------
// Same rule as features: what GitHub says about the pull request and its latest check runs wins over a stored value that a
// missed webhook left behind. Pure; `reconcileTaskNow` (service.ts) reads GitHub and writes the result. A read GitHub did not
// answer is `null` and keeps the stored value.
export type TaskChecksFact = 'passed' | 'running' | 'failed' | null;

export interface TaskGithubFacts {
  /** The task's pull request as GitHub shows it; null when it could not be read (nothing is changed then). */
  pr: { state: 'open' | 'closed'; merged: boolean } | null;
  /** The checks on the head commit: 'none' = no runs at all (nothing to wait for); null = unreadable. */
  checks: TaskChecksFact | 'none' | 'unread';
  checksDetail: string | null;
  /** GitHub's mergeable answer: true = has conflicts, false = clean, null = unreadable or not computed yet. */
  conflicts: boolean | null;
}
export interface TaskStored { state: string; checks: string | null; checksDetail: string | null; conflicts: boolean }
export interface TaskDerived {
  checks: TaskChecksFact;
  checksDetail: string | null;
  conflicts: boolean;
  /** The pull request was merged or closed on GitHub: the full refresh moves the stage. */
  stageChanged: 'merged' | 'closed' | null;
  changed: boolean;
}

export function taskReconcile(t: TaskStored, g: TaskGithubFacts): TaskDerived {
  const keep: TaskDerived = { checks: t.checks as TaskChecksFact, checksDetail: t.checksDetail, conflicts: t.conflicts, stageChanged: null, changed: false };
  if (!g.pr) return keep;
  if (g.pr.merged) return { ...keep, stageChanged: t.state === 'merged' ? null : 'merged', changed: t.state !== 'merged' };
  if (g.pr.state === 'closed') return { ...keep, stageChanged: t.state === 'closed' ? null : 'closed', changed: t.state !== 'closed' };
  const checks = g.checks === 'unread' ? t.checks as TaskChecksFact : g.checks === 'none' ? null : g.checks;
  const detail = g.checks === 'unread' ? t.checksDetail : g.checks === 'failed' ? g.checksDetail : null;
  const conflicts = g.conflicts ?? t.conflicts;
  return { checks, checksDetail: detail, conflicts, stageChanged: null, changed: checks !== t.checks || detail !== t.checksDetail || conflicts !== t.conflicts };
}
