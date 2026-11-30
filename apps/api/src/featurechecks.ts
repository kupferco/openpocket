// OP #669 step 2: a feature goes to main only after its own branch's checks passed (each task passed its own, the
// combined branch was never tested). Pure rules; releaseengine.ts reads GitHub and calls this.

export interface FeatureChecksFacts {
  total: number;
  passed: number;
  failed: string[];
  pending: string[];
  /** When the owner asked it to go out (ms), for the "no checks reported at all" bound. */
  requestedAt: number | null;
  now: number;
}

/** A branch whose workflows never report a check is not held forever. */
export const NO_CHECKS_WAIT_MS = 5 * 60_000;

export type FeatureChecksGate = { action: 'go'; line: string } | { action: 'wait'; line: string } | { action: 'failed'; line: string };

export function featureChecksGate(f: FeatureChecksFacts): FeatureChecksGate {
  if (f.failed.length > 0) return { action: 'failed', line: `The feature's checks failed (${f.failed.slice(0, 3).join(', ')}). Fix them on the feature branch, then send it on again.` };
  if (f.pending.length > 0) return { action: 'wait', line: `Waiting for the feature's checks (${f.pending.slice(0, 3).join(', ')}). It goes out by itself when they pass.` };
  if (f.total === 0) {
    const waited = f.requestedAt === null ? 0 : f.now - f.requestedAt;
    return waited >= NO_CHECKS_WAIT_MS
      ? { action: 'go', line: 'No checks reported on the feature branch, going out without them.' }
      : { action: 'wait', line: 'Waiting for the feature branch to report its checks. It goes out by itself when they pass.' };
  }
  return { action: 'go', line: 'The feature’s checks passed.' };
}

/** What the board says while a feature waits or deploys, from `releases.prod_state` (null = nothing to say). */
export function featureWaitingLine(prodState: string | null): string | null {
  switch (prodState) {
    case 'checking': return 'Waiting for the feature branch’s checks. It goes out by itself when they pass.';
    case 'approval': return 'Waiting for the approval on GitHub (the production environment).';
    case 'queued': return 'Waiting for the deploy before it on GitHub. It starts by itself.';
    default: return null;
  }
}
