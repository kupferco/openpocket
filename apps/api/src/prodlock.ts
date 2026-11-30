// The prod lock must never depend on one report arriving (OP #647, part 1 of plan #645). Pure rules: when a batch or a
// going-out feature is released from what GitHub says, the one plain "why it waits" line, the bounded blocked wait and
// the Release-the-lock refusals. service.ts reads GitHub and the rows and calls these.

export interface MemberTask { state: string; prodState: string | null }

// The verdict of a deploying or stalled batch, read from its tasks (which reconcileProd and the deploy report keep
// current). null while any task is still waiting for its run. Closed and archived tasks have nothing to wait for.
export function batchOutcome(tasks: MemberTask[]): 'live' | 'failed' | null {
  if (tasks.length === 0) return 'live'; // no merged member left: nothing holds the lock
  const waiting = tasks.some((t) => t.state === 'merged' && t.prodState !== 'live' && t.prodState !== 'failed');
  if (waiting) return null;
  return tasks.some((t) => t.state === 'merged' && t.prodState === 'failed') && !tasks.some((t) => t.prodState === 'live') ? 'failed' : 'live';
}

// The verdict of a going-out feature from its declared prod run: success (or skipped) releases it as Live, a failed
// run releases it back to Building with the failure kept, a run still going holds the lock.
export function featureRunVerdict(run: { status: string; conclusion: string | null } | null): 'live' | 'failed' | 'wait' {
  if (!run || run.status !== 'completed') return 'wait';
  return run.conclusion === 'success' || run.conclusion === 'skipped' || run.conclusion === 'neutral' ? 'live' : 'failed';
}

export interface WaitFacts {
  batchStatus: 'open' | string;
  windowClosesAt: number | null;
  now: number;
  waitingForChecks: boolean;
  blockedByTask: number | null;     // a merged task of the project whose deploy has no verdict yet
  blockedByFeature: number | null;  // a feature going out
}

// One plain line for why an approved task is not deploying yet. Never "0 s".
export function whyItWaits(f: WaitFacts): string {
  if (f.blockedByTask !== null) return `Waiting for #${f.blockedByTask}'s deploy to finish`;
  if (f.blockedByFeature !== null) return `Waiting for feature #${f.blockedByFeature} to finish going out`;
  if (f.waitingForChecks) return 'Waiting for its checks to pass';
  if (f.batchStatus === 'open' && f.windowClosesAt !== null && f.windowClosesAt > f.now) return 'Waiting a few seconds for other approved tasks to join';
  return 'Starting the deploy';
}

// A deploy held behind another one says so once, after this long.
export const BLOCKED_ANNOUNCE_MS = 5 * 60_000;
export const BLOCKED_MARK = 'Waiting for an earlier deploy to finish';
export function shouldAnnounceBlocked(o: { now: number; windowClosesAt: number; note: string | null }): boolean {
  return o.note !== BLOCKED_MARK && o.now - o.windowClosesAt >= BLOCKED_ANNOUNCE_MS;
}

// Release the lock by hand: never while a GitHub run is active, so a tap cannot start a second deploy.
export function releaseLockBlocker(o: { held: boolean; activeRuns: number }): string | null {
  if (!o.held) return 'Nothing holds the prod lock for this project.';
  if (o.activeRuns > 0) return `A production deploy is still running on GitHub (${o.activeRuns === 1 ? 'one run' : `${o.activeRuns} runs`}), so the lock is not released. It frees itself when the run ends, or stop the run first.`;
  return null;
}

export const lockReleasedLine = (who: string): string => `${who} released the prod lock by hand: no production run was active on GitHub.`;

// OP #659: what holds the lock, said in the waiting line: which batch, which tasks, how long, in what state.
export function lockHolderLine(h: { batchId: number; taskIds: number[]; status: string; since: number | null }, now: number): string {
  const tasks = h.taskIds.length ? ` (${h.taskIds.map((id) => `#${id}`).join(', ')})` : '';
  const mins = h.since === null ? null : Math.max(0, Math.floor((now - h.since) / 60_000));
  const how = h.status === 'stalled' ? 'has not reported' : h.status;
  return `Waiting for the prod lock: batch #${h.batchId}${tasks} is ${how}${mins === null ? '' : `, held for ${mins} min`}`;
}

// A stalled batch (no report by the deadline) is released by itself when GitHub shows no production run active and
// it has been stalled for a grace period. Safe because it is the same guard as the hand release (releaseLockBlocker):
// nothing is running, so a second deploy cannot overlap; its tasks stay merged (never marked live without a run), and
// a later successful run still marks them Live.
export const STALLED_GRACE_MS = 30 * 60_000;
export function stalledReleasable(o: { mergedAt: number | null; deadlineMs: number; now: number; activeRuns: number }): boolean {
  if (o.activeRuns > 0 || o.mergedAt === null) return false;
  return o.now - o.mergedAt >= o.deadlineMs + STALLED_GRACE_MS;
}
