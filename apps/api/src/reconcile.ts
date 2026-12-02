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
