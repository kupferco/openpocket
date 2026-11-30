// A follow-up that ends without a new commit while the PR's checks were red:
// CI would never run again, so OpenPocket re-runs it (see service.rerunChecks).
export function needsRecheck(i: { pushed: boolean; outcome: string; interrupted: boolean; pushFailed: boolean; checks: string | null }): boolean {
  return !i.pushed && i.outcome === 'success' && !i.interrupted && !i.pushFailed && i.checks === 'failed';
}
