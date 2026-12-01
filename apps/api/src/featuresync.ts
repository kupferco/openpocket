// OP #693 C: keeping a task branch up to date with its feature branch. A plain git merge (GitHub's merge API) is tried first;
// an AI session starts only when that merge really conflicts. A session that finds nothing to change is never started.
export type MergeResult = 'merged' | 'nothing' | 'conflict' | 'error';

/** 'plain': the merge did the job (or there was nothing to merge), no session. 'ai': a real conflict or GitHub refused. */
export function featureSyncPlan(result: MergeResult): 'plain' | 'ai' {
  return result === 'merged' || result === 'nothing' ? 'plain' : 'ai';
}
