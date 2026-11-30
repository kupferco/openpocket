// "Merge and close" for planning and diagnosis tasks (OP #660): their pull request only adds a document, so one action merges it
// (squash) and finishes the task. Pure rules; the work is `service.mergeAndCloseTask`.
export type MergeCloseTask = {
  taskType?: string | null;
  state: string;
  runActive: boolean;
  checks: string | null;
  prNumber: number | null;
  planTotal?: number | null;
  planAnswered?: number | null;
};

export const openQuestions = (t: Pick<MergeCloseTask, 'planTotal' | 'planAnswered'>): number => Math.max(0, (t.planTotal ?? 0) - (t.planAnswered ?? 0));

/** Why this task can't be merged and closed, or null. With open plan questions it answers `needs_confirm:` until `confirmOpen`. */
export function mergeCloseBlocker(t: MergeCloseTask, pr: { state: string; merged: boolean } | null, confirmOpen: boolean): string | null {
  if (t.taskType !== 'planning' && t.taskType !== 'diagnosis') {
    return 'This task changes code. Merge and close is only for plans and diagnoses; a code task keeps the normal approve and go-live flow.';
  }
  if (t.state === 'merged' || pr?.merged) return 'That pull request is already merged.';
  if (t.state === 'closed') return 'That task is already closed.';
  if (t.runActive || t.state === 'working' || t.state === 'queued') return 'It is still running. Merge it when the run has finished.';
  if (!t.prNumber || !pr || pr.state !== 'open') return 'There is no open pull request to merge.';
  if (t.checks === 'failed') return 'The checks failed. Send it back to fix first.';
  if (t.checks === 'running') return 'The checks are still running. Try again when they have passed.';
  const open = t.taskType === 'planning' ? openQuestions(t) : 0;
  if (open > 0 && !confirmOpen) {
    return `needs_confirm: ${open} plan question${open === 1 ? ' is' : 's are'} still open. Merging records the assumed defaults as the answers. Confirm to merge anyway.`;
  }
  return null;
}
