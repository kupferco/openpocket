// Merged is not live. A task is live only when the production deploy run of
// ITS merge commit finished successfully. Pure, so it can be tested.

export type ProdState = 'deploying' | 'checking' | 'approval' | 'schema' | 'failed' | 'live';

export interface DeployRun {
  id: number;
  url: string;
  status: string; // queued | in_progress | waiting | completed ...
  conclusion: string | null;
  headSha: string;
  event: string;
  // The branch the run was started on (main for production, staging for the staging sync).
  headBranch?: string | null;
  createdAt: string;
  // A re-run keeps id and createdAt; these show the latest attempt.
  startedAt?: string;
  attempt?: number;
  /** OP #778: the job that failed in a run GitHub calls cancelled or failed (read from its jobs), e.g. `unit`. */
  failedJob?: string;
}

export const sameSha = (a: string, b: string): boolean => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

// The run that carries this merge commit. Exact SHA matches win; `descends`
// lists runs of other commits that contain the merge commit (a re-run from
// the main branch after a database approval or a manual step). Runs started
// before `notBefore` are the earlier attempt that stopped, not the result.
// When the latest attempt of the run began: a re-run (by anyone) moves this, createdAt stays.
export const latestStart = (r: DeployRun): string => r.startedAt ?? r.createdAt;

// Only runs started on the production branch can be the production deploy. A push to `staging`
// (the sync that keeps it in step with main) often has the very same commit SHA, so matching on the
// SHA alone would show that run as "Going live". Runs with no known branch are kept.
export const onProdBranch = (runs: DeployRun[], branch: string): DeployRun[] =>
  runs.filter((r) => !r.headBranch || r.headBranch === branch);

// The run a task going live shows: an unfinished one on the production branch, never a staging run.
export const unfinishedProdRun = (runs: DeployRun[], branch: string): DeployRun | null =>
  onProdBranch(runs, branch).find((r) => r.status !== 'completed') ?? null;

// Pull-request runs (previews, checks) that a merge-time push started for a branch that is now merged: they build for nothing.
// Never the merge's own Cleanup run (a `closed` pull_request run, named "Cleanup · <title>" by run-name): it deletes the
// preview service and its database, and cancelling it leaks both.
export const isCleanupRun = (r: { name?: string; title?: string }): boolean => /^cleanup\b/i.test((r.name ?? '').trim()) || /^cleanup\b/i.test((r.title ?? '').trim());
export const pointlessPrRuns = <T extends { event: string; name?: string; title?: string }>(runs: T[]): T[] =>
  runs.filter((r) => (r.event === 'pull_request' || r.event === 'pull_request_target') && !isCleanupRun(r));

// Later runs that may carry this task's merge commit: other commits' runs that finished green (or were dispatched by hand).
// Containment is checked by the caller, which is what proves the code is in them, so a task that nothing has stopped
// needs no start-time floor (a run that began before the stamp can still contain the merge). One that failed or waited
// keeps the floor: an earlier attempt must not count as the result (#616).
export function laterRunsToCheck(runs: DeployRun[], sha: string, untouched: boolean, stampMs: number): DeployRun[] {
  const floor = untouched ? 0 : stampMs - 60_000;
  return runs.filter((r) => !sameSha(r.headSha, sha) && Date.parse(latestStart(r)) >= floor
    && (r.event === 'workflow_dispatch' || (r.status === 'completed' && r.conclusion === 'success')));
}

export function pickRun(runs: DeployRun[], sha: string, descends: Set<number> = new Set(), notBefore?: string | null, ownRunAnyTime = false): DeployRun | null {
  const floor = notBefore ? Date.parse(notBefore) : 0;
  // A re-run attempt (attempt > 1) of this commit's own deploy that went through counts whatever the
  // stored stage's timestamp says: it is the deploy finishing, never the earlier attempt that stopped.
  const rerunOk = (r: DeployRun): boolean => (r.attempt ?? 1) > 1 && sameSha(r.headSha, sha) && r.status === 'completed' && r.conclusion === 'success';
  // The task's own run has no start-time floor while nothing has stopped it (no failure, no database wait):
  // the merge stamp is written after GitHub reads, often seconds after the push run started (#616).
  const ownOk = (r: DeployRun): boolean => ownRunAnyTime && sameSha(r.headSha, sha);
  const mine = runs
    .filter((r) => (sameSha(r.headSha, sha) || descends.has(r.id)) && (Date.parse(latestStart(r)) >= floor || rerunOk(r) || ownOk(r)))
    .sort((a, b) => Date.parse(latestStart(b)) - Date.parse(latestStart(a)) || b.id - a.id);
  return mine[0] ?? null;
}

// Apps whose production deploy is not in deploy.yml (Firebase Hosting, say) have
// several workflows running on the push to main. Per commit, they count as one
// deploy: any failure fails it (and that run is the one linked), anything unfinished
// keeps it deploying, and only all green is success.
const OK = new Set(['success', 'skipped', 'neutral']);
const rank = (r: DeployRun): number =>
  r.status === 'completed' ? (OK.has(r.conclusion ?? '') ? 0 : 4) : r.status === 'waiting' ? 3 : 2;

export function collapseBySha(runs: DeployRun[]): DeployRun[] {
  const groups = new Map<string, DeployRun[]>();
  for (const r of runs) groups.set(r.headSha + ':' + r.event, [...(groups.get(r.headSha + ':' + r.event) ?? []), r]);
  return [...groups.values()].map((g) => {
    // Worst run first; among equals, the newest.
    const worst = [...g].sort((a, b) => rank(b) - rank(a) || Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]!;
    const success = rank(worst) === 0;
    return { ...worst, conclusion: worst.status === 'completed' && success ? 'success' : worst.conclusion };
  });
}

// What a run says about the deploy. A run that finished while a database
// change is still waiting is the pause, not a result.
export function stageOfRun(run: DeployRun, schemaWaiting: boolean): ProdState {
  if (run.status === 'waiting') return 'approval';
  if (run.status !== 'completed') return 'deploying';
  if (schemaWaiting) return 'schema';
  // A deploy that was skipped (nothing deployable changed) is not a failure and has nothing left to wait for.
  return run.conclusion === 'success' || run.conclusion === 'skipped' || run.conclusion === 'neutral' ? 'live' : 'failed';
}

// Nothing runs for a push that only changes *.md, and GitHub keeps runs for
// 90 days. Without a run, those are the two cases that are not a failure.
export const NO_RUN_GRACE_MS = 30 * 60_000;
// A merge that looks like it deploys nothing (notes only) is not Live at the click: a run that does start
// (a workflow with no path filter) must be found first. Only after this wait with no run is it Live.
export const NO_DEPLOY_WAIT_MS = 3 * 60_000;
export const RUN_KEPT_MS = 85 * 86_400_000;

export function stageWithoutRun(t: { codeChanged: boolean | null; mergedAgeMs: number; planning?: boolean }): ProdState | null {
  // Docs/plan-only merge (planning tasks always): no deploy exists, so there is nothing to wait for (no grace).
  if (t.planning) return 'live';
  if (t.codeChanged === false) return t.mergedAgeMs < NO_DEPLOY_WAIT_MS ? 'deploying' : 'live';
  if (t.mergedAgeMs < NO_RUN_GRACE_MS) return 'deploying';
  if (t.mergedAgeMs > RUN_KEPT_MS) return 'live';
  return 'failed';
}
