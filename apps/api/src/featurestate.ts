// OP #760: a feature's going-out state is derived from GitHub every time it is looked at, not only from events (release PR
// merged, deploy run started, deploy result). An event that never arrives (a deploy workflow that skips the change, a
// dropped webhook, a restart between steps) must never leave a feature stuck or in a state that cannot exist. Pure rules;
// releaseengine.ts `reconcileRelease` reads GitHub and the row, calls `deriveRelease` and writes the result.
import { goingOutDecision, type GoingOutFacts, type RunFact } from './prodlock.js';

export interface StoredGoingOut {
  state: string; prodState: string | null; stage: string;
  mergeSha: string | null; deploySha: string | null; prNumber: number | null;
  goingOutAt: string | null; goOutRequestedAt: string | null;
}

/** What GitHub says about the release branch: merged into the target branch (release PR merged, or its commit contained in it). */
export interface MergeFact { merged: boolean; sha: string | null; prNumber: number | null }

export interface DeployReading {
  run: (RunFact & { url?: string | null; id?: number }) | null;
  later: RunFact | null;
  activeRuns: number;
  /** Runs of any workflow for the merge commit (null: could not be read). */
  commitRuns: number | null;
}

/** A feature that once went out: going out now, or a row that carries the traces of a merge. A revert clears them, so a reverted feature is not one. */
export const mayHaveMerged = (r: Pick<StoredGoingOut, 'state' | 'mergeSha' | 'prNumber'>): boolean =>
  r.state === 'going_out' || (r.state === 'open' && (r.mergeSha !== null || r.prNumber !== null));

export interface Derived {
  /** The state the feature must have. `unchanged` when GitHub could not be read or there is nothing to say. */
  state: 'open' | 'going_out' | 'live' | 'unchanged';
  /** Stored fields to write (only the ones that differ from what is stored). */
  patch: Partial<{ state: 'open' | 'going_out' | 'live'; stage: string; prodState: string | null; mergeSha: string | null; deploySha: string | null; prNumber: number | null; goingOutAt: null }>;
  /** A plain History line for the change, if it needs one. */
  note: string | null;
  /** True when the failed run may still get one automatic re-run (the caller decides). */
  failedRun: boolean;
}

const same = (a: unknown, b: unknown): boolean => a === b;
function diff(stored: StoredGoingOut, want: Derived['patch']): Derived['patch'] {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(want)) if (!same((stored as unknown as Record<string, unknown>)[k], v)) out[k] = v;
  return out as Derived['patch'];
}

export function deriveRelease(stored: StoredGoingOut, merge: MergeFact | null, deploy: DeployReading | null, now: number): Derived {
  const keep: Derived = { state: 'unchanged', patch: {}, note: null, failedRun: false };
  if (stored.state === 'closed') return keep;
  // A live feature has one prod state. Whatever else is stored, live wins.
  if (stored.state === 'live') return { ...keep, patch: diff(stored, { stage: 'live', prodState: 'live' }) };
  if (!mayHaveMerged(stored)) {
    // Nothing merged and nothing going out: an open feature carries no prod state of a deploy that cannot be running.
    return { ...keep, patch: stored.prodState === 'deploying' || stored.prodState === 'approval' || stored.prodState === 'queued' ? { prodState: null } : {} };
  }
  if (!merge) return keep; // GitHub did not answer: change nothing, never guess

  if (!merge.merged) {
    // Never merged: no merge commit, no PR, no deploy can exist.
    if (stored.state === 'going_out') {
      const age = stored.goingOutAt === null ? Infinity : now - Date.parse(stored.goingOutAt);
      if (age < 3 * 60_000) return keep; // the merge may still be recording
      return { state: 'open', patch: { state: 'open', prodState: null, mergeSha: null, deploySha: null, prNumber: null, goingOutAt: null }, note: 'The feature was never merged into main (no commit was recorded, the server probably restarted). It is back to Building; send it on again.', failedRun: false };
    }
    return { state: 'open', patch: diff(stored, { prodState: null, mergeSha: null, deploySha: null, prNumber: null }), note: null, failedRun: false };
  }

  // Merged: it is never Building again. The merge commit, the PR and the deploy follow from GitHub.
  const sha = merge.sha ?? stored.mergeSha ?? stored.deploySha;
  const base = { mergeSha: sha, deploySha: sha, prNumber: merge.prNumber ?? stored.prNumber };
  if (!sha) return { ...keep, state: 'going_out', patch: diff(stored, { state: 'going_out', prodState: 'deploying', prNumber: base.prNumber }) };
  if (!deploy) return { ...keep, state: 'going_out', patch: diff(stored, { state: 'going_out', ...base, prodState: stored.prodState ?? 'deploying' }) };

  const facts: GoingOutFacts = {
    deploySha: sha, goingOutAt: stored.goingOutAt ? Date.parse(stored.goingOutAt) : null, now,
    run: deploy.run, later: deploy.later, activeRuns: deploy.activeRuns, commitRuns: deploy.commitRuns,
  };
  const d = goingOutDecision(facts);
  const run = deploy.run;
  if (d.action === 'live' || d.action === 'nothing') {
    return { state: 'live', patch: diff(stored, { state: 'live', stage: 'live', prodState: 'live', ...base }), note: null, failedRun: false };
  }
  if (d.action === 'failed') {
    return { state: 'going_out', patch: diff(stored, { state: 'going_out', ...base, prodState: 'failed' }), note: `${d.note}${run?.url ? ` (${run.url})` : ''} Look at the run, then retry the deploy.`, failedRun: Boolean(run && run.conclusion === 'failure') };
  }
  if (d.action === 'release') {
    // Merged, but GitHub shows no production run after a long wait and none is active: the feature is still out (merged), so it is failed, not Building.
    return { state: 'going_out', patch: diff(stored, { state: 'going_out', ...base, prodState: 'failed' }), note: 'No production run for the merge commit was found after 20 minutes and none is active on GitHub (check that the workflow runs for this commit).', failedRun: false };
  }
  // wait: the run's own stage, like a task.
  const ps = !run ? (deploy.activeRuns > 0 ? 'queued' : 'deploying') : run.status === 'waiting' ? 'approval' : run.status === 'queued' ? 'queued' : 'deploying';
  return { state: 'going_out', patch: diff(stored, { state: 'going_out', ...base, prodState: ps }), note: null, failedRun: false };
}
