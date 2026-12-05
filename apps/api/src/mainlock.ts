// OP #714: nothing but a feature's release branch merges into the default branch. Task branches (code, planning, diagnosis alike)
// merge into their feature's branch; only the feature PR takes the work to main. Pure rule; github.ts applies it to every merge.
export const isFeatureBranch = (branch: string): boolean => /^release\//.test(branch);

/** null when the merge is allowed, else the plain reason. Merges into any branch other than the default one are not this rule's business. */
export function mainMergeBlocker(pr: { base: string; head: string }, defaultBranch: string): string | null {
  if (pr.base !== defaultBranch) return null;
  if (isFeatureBranch(pr.head)) return null;
  return `${pr.head} cannot merge into ${defaultBranch}: only a feature's release branch does. Merge the task into its feature, then merge the feature.`;
}
