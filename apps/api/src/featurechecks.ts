// OP #669 step 2: a feature goes to main only after its own branch's checks passed (each task passed its own, the
// combined branch was never tested). Pure rules; releaseengine.ts reads GitHub and calls this.
import { isNonCheckRun, workflowKey } from './github.js';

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

// OP #744: the feature's full-check state, shown on the feature page and in the Features table. One rule, read by the API
// (featurechecksread.ts) and drawn by the web. `unknown` only means "GitHub has not been read yet" and never blocks anything.
export type ChecksState = 'running' | 'passed' | 'failed' | 'none' | 'unknown';

export interface RunFact { id?: number; name: string; path?: string; workflowId?: number; status: string; conclusion: string | null; url: string | null; createdAt?: string }

export interface FeatureChecksView {
  state: ChecksState;
  /** Short chip text: Runs once when ready / Running / Passed / Failed. */
  text: string;
  /** One plain sentence for the tooltip and the page. */
  detail: string;
  url: string | null;
  /** The failing job, "browser: ui:check failed", when known. */
  failedJob: string | null;
}

const OK = new Set(['success', 'neutral', 'skipped']);

/** The run that speaks for each workflow on the commit: newest still going, else newest not cancelled, else newest. Task workflows do not count. */
function latestPerWorkflow(runs: RunFact[]): RunFact[] {
  const groups = new Map<string, RunFact[]>();
  for (const r of runs.filter((x) => !isNonCheckRun(x))) groups.set(workflowKey(r), [...(groups.get(workflowKey(r)) ?? []), r]);
  const at = (r: RunFact) => Date.parse(r.createdAt ?? '') || 0;
  const newest = (xs: RunFact[]) => xs.reduce((a, b) => (at(b) > at(a) ? b : a));
  return [...groups.values()].map((xs) => {
    const live = xs.filter((r) => r.status !== 'completed');
    if (live.length) return newest(live);
    const real = xs.filter((r) => r.conclusion !== 'cancelled');
    return newest(real.length ? real : xs);
  });
}

/** Which state the runs add up to: any failure wins, then anything unfinished, else passed; no runs = none. Also the run to link and the failing run. */
export function pickChecks(runs: RunFact[] | null): { state: Exclude<ChecksState, 'unknown'>; run: RunFact | null } {
  const latest = latestPerWorkflow(runs ?? []);
  if (latest.length === 0) return { state: 'none', run: null };
  const bad = latest.find((r) => r.status === 'completed' && r.conclusion !== null && !OK.has(r.conclusion));
  if (bad) return { state: 'failed', run: bad };
  const active = latest.find((r) => r.status !== 'completed');
  if (active) return { state: 'running', run: active };
  return { state: 'passed', run: latest[0]! };
}

/** The words for a state. `failedJob` is read from the failed run's jobs, when known. */
export function checksView(state: ChecksState, url: string | null, failedJob: string | null = null): FeatureChecksView {
  switch (state) {
    case 'running': return { state, text: 'Running', detail: 'Checks are running on the latest commit of the feature.', url, failedJob: null };
    case 'passed': return { state, text: 'Passed', detail: 'Checks passed on the latest commit of the feature.', url, failedJob: null };
    case 'failed': return { state, text: 'Failed', detail: failedJob ? `${failedJob} on the latest commit of the feature.` : 'Checks failed on the latest commit of the feature.', url, failedJob };
    case 'none': return { state, text: 'Runs once when the feature is ready to go out', detail: 'Main is merged into the feature first, then the full checks run once on the result. Approving tasks into the feature runs nothing.', url: null, failedJob: null };
    default: return { state: 'unknown', text: 'Checking…', detail: 'Reading the checks from GitHub.', url: null, failedJob: null };
  }
}

/** The state for the feature branch's head. Runs of another commit say nothing about it (a stale read counts as not run). */
export function featureChecksState(f: { headSha: string | null; runsSha: string | null; runs: RunFact[] | null; failedJob?: string | null }): FeatureChecksView {
  if (!f.headSha || (f.runsSha && f.runsSha !== f.headSha)) return checksView('none', null);
  const { state, run } = pickChecks(f.runs);
  return checksView(state, run?.url ?? null, state === 'failed' ? f.failedJob ?? null : null);
}

/** Only features still on their way show checks: Building (open) and Deploying (going out). Live and closed show nothing. */
export const showsChecks = (state: string): boolean => state === 'open' || state === 'going_out';
