// OP #744: reads a feature branch head's checks from GitHub, remembers them briefly and never makes a page wait for GitHub.
// A page asks with a short `waitMs`; when GitHub is slower the answer is `unknown` ("Checking…") and the next read has it.
import { checksView, featureChecksState, type FeatureChecksView, type RunFact } from './featurechecks.js';

export const CHECKS_TTL_MS = 20_000;

export interface ChecksReaderDeps {
  runsForSha(repo: { owner: string; name: string }, sha: string): Promise<RunFact[] | null>;
  failedJobLabel(repo: { owner: string; name: string }, runId: number): Promise<string | null>;
  now?: () => number;
}

export function createChecksReader(deps: ChecksReaderDeps) {
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; view: FeatureChecksView }>();
  const inflight = new Map<string, Promise<FeatureChecksView>>();

  const fetchView = async (repo: { owner: string; name: string }, sha: string): Promise<FeatureChecksView> => {
    const runs = await deps.runsForSha(repo, sha);
    if (runs === null) throw new Error('GitHub could not be read');
    let view = featureChecksState({ headSha: sha, runsSha: sha, runs });
    if (view.state === 'failed') {
      const failing = runs.find((r) => r.url === view.url);
      const job = failing?.id ? await deps.failedJobLabel(repo, failing.id).catch(() => null) : null;
      view = featureChecksState({ headSha: sha, runsSha: sha, runs, failedJob: job });
    }
    return view;
  };

  /** The checks of `sha`. Fresh cache answers at once; else one shared read starts and the caller waits at most `waitMs` for it. */
  async function read(repo: { owner: string; name: string }, sha: string | null, waitMs = 0): Promise<FeatureChecksView> {
    if (!sha) return checksView('none', null);
    const key = `${repo.owner}/${repo.name}@${sha}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CHECKS_TTL_MS) return hit.view;
    let p = inflight.get(key);
    if (!p) {
      p = fetchView(repo, sha).then((view) => { cache.set(key, { at: now(), view }); return view; }).finally(() => inflight.delete(key));
      p.catch(() => undefined);
      inflight.set(key, p);
    }
    const fallback = hit?.view ?? checksView('unknown', null);
    if (waitMs <= 0) return fallback;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<FeatureChecksView>((res) => { timer = setTimeout(() => res(fallback), waitMs); });
    try { return await Promise.race([p.catch(() => fallback), late]); } finally { clearTimeout(timer); }
  }
  return { read, clear: () => { cache.clear(); inflight.clear(); } };
}
