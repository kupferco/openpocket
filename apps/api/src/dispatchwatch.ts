import type { Run } from './github.js';

// A workflow dispatch answers 204 and nothing else: it does not say a run
// exists. So every dispatch is remembered (tasks.pending_dispatch) until a run
// that was created AFTER it shows up on GitHub. Only then is the follow-up
// "ran" and linked to that run. A run from before the dispatch is never it.

export interface PendingDispatch {
  kind: 'run' | 'deploy';
  workflow: string;
  ref: string;
  inputs: Record<string, string>;
  at: string; // when it was dispatched (the newest attempt)
  attempts: number; // 0 = first dispatch, 1 = retried once
  requestIds: number[]; // follow-ups that wait for this run
  env?: 'prod' | 'staging'; // deploy kind
}

// No run this long after the dispatch: try once more, then give up.
export const NO_RUN_MS = 2 * 60_000;
// A run GitHub ended at startup is retried after this short wait.
export const RETRY_WAIT_MS = 20_000;
export const START_FAILED = 'GitHub failed to start the run';

export type Verdict =
  | { action: 'linked'; run: Run }
  | { action: 'wait' }
  | { action: 'retry'; why: string }
  | { action: 'fail'; why: string; runUrl?: string };

// GitHub clock and ours differ a little; a run can only be this much "older" than the dispatch.
const SKEW_MS = 5_000;

// Is this run one the dispatch made (not an older one)?
export function isNewRun(run: Pick<Run, 'createdAt'>, at: string): boolean {
  return new Date(run.createdAt).getTime() >= new Date(at).getTime() - SKEW_MS;
}

export function judgeDispatch(p: Pick<PendingDispatch, 'at' | 'attempts'>, run: Run | null, now: number = Date.now()): Verdict {
  const age = now - new Date(p.at).getTime();
  const seen = run && isNewRun(run, p.at) ? run : null;
  if (seen) {
    if (seen.status === 'completed' && seen.conclusion === 'startup_failure') {
      if (p.attempts === 0) return age >= RETRY_WAIT_MS ? { action: 'retry', why: START_FAILED } : { action: 'wait' };
      return { action: 'fail', why: START_FAILED, runUrl: seen.url };
    }
    return { action: 'linked', run: seen };
  }
  if (age < NO_RUN_MS) return { action: 'wait' };
  if (p.attempts === 0) return { action: 'retry', why: 'No run appeared on GitHub' };
  return { action: 'fail', why: 'No run appeared on GitHub after two tries' };
}

export interface WatchDeps {
  find: (p: PendingDispatch) => Promise<Run | null>;
  redispatch: (p: PendingDispatch) => Promise<void>;
  save: (p: PendingDispatch | null) => Promise<void>;
  linked: (p: PendingDispatch, run: Run) => Promise<void>;
  failed: (p: PendingDispatch, why: string, runUrl?: string) => Promise<void>;
  now?: number;
}

// One look at a dispatch that has not been tied to a run yet. Retries once; a
// second failure (or a failed re-dispatch) is reported through `failed`, never swallowed.
export async function watchDispatch(p: PendingDispatch, d: WatchDeps): Promise<Verdict['action']> {
  const now = d.now ?? Date.now();
  const v = judgeDispatch(p, await d.find(p), now);
  if (v.action === 'linked') {
    await d.save(null);
    await d.linked(p, v.run);
  } else if (v.action === 'retry') {
    const next = { ...p, at: new Date(now).toISOString(), attempts: p.attempts + 1 };
    try {
      await d.save(next);
      await d.redispatch(next);
    } catch (err) {
      await d.save(null);
      await d.failed(p, `${v.why}, and trying again failed: ${(err as Error).message}`);
      return 'fail';
    }
  } else if (v.action === 'fail') {
    await d.save(null);
    await d.failed(p, v.why, v.runUrl);
  }
  return v.action;
}
