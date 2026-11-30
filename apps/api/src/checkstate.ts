// One rule for "are this task's checks done": GitHub's runs for the PR's CURRENT head sha, nothing else.
// Pure, so the same judgement serves refresh, the per-task reconcile and the sweep's safety net.
//
// Why "Checks running" used to stay up after every run had finished (OP #471): the stored value was only
// ever corrected by a reconcile that gave up whenever something else on the row looked busy (`run_active`,
// a stage other than pr_open/preview_ready) and that only looked at tasks the sweep listed. The stored
// value was never wrong about GitHub by itself; it just had no way back when one of those gates held.

import type { ChecksSummary } from './github.js';

export type ChecksValue = 'failed' | 'running' | 'passed' | null;

/** "Checks running" for longer than this is re-read from GitHub by the safety net, whatever else the row says. */
export const STALE_CHECKS_MS = 3 * 60_000;

/** failed wins, then running, then passed; no runs at all means there is nothing to wait for (null). */
export function checksValue(ci: Pick<ChecksSummary, 'total' | 'failed' | 'pending'>): ChecksValue {
  return !ci.total ? null : ci.failed.length ? 'failed' : ci.pending.length ? 'running' : 'passed';
}

/** Stages whose stored checks are re-read from GitHub. The prod train's stages are in: OpenPocket itself moves a branch there. */
export const READABLE_STATES = ['pr_open', 'preview_ready', 'prod_queued', 'waiting_checks'];

/** Can the checks of this task be read from GitHub right now? A running coding session owns the branch, so then not. */
export function mayReadChecks(t: { prNumber: number | null; state: string; runActive: boolean }): boolean {
  return !!t.prNumber && !t.runActive && READABLE_STATES.includes(t.state);
}

/** True when "Checks running" has been up long enough that GitHub is asked again, even if nothing else changed. */
export function checksStale(since: string | Date | null | undefined, now = Date.now(), minMs = STALE_CHECKS_MS): boolean {
  if (!since) return true; // no start time recorded (older rows): treat as old
  return now - new Date(since).getTime() >= minMs;
}

/** Whether a stored value differs from what GitHub says, so a write is needed. */
export function checksChanged(task: { checks: string | null; checksDetail: string | null; previewDeploy: string | null }, next: { checks: ChecksValue; detail: string | null; deploy: string | null }): boolean {
  return next.checks !== task.checks || next.detail !== task.checksDetail || next.deploy !== task.previewDeploy;
}

/** The preview callback arrives while its own run is still running: a read that says running is read again later. */
export function recheckAfterPreview(read: string): boolean { return read === 'running'; }
