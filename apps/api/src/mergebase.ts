// OP #818: a fix round brings in the branch the pull request targets (a feature branch, or the branch a task builds on),
// not only the default branch. One rule for the app's own merges; the workflow and the agent carry the same rule in shell / JS.
export function mergeTarget(defaultBranch: string, baseBranch?: string | null): string {
  const b = (baseBranch ?? '').trim();
  return b || defaultBranch;
}
