// The link to a feature's pull request on GitHub (OP #748). One pure rule shared by the API and the web:
// open or merged pull request into main when its number is stored, else the compare page, else nothing.
// It reads only stored data (`releases.pr_number`, `releases.branch`, `releases.head_sha`), never GitHub.

export interface FeaturePrFacts {
  repoOwner: string; repoName: string;
  /** `release/<n>-<slug>`. */
  branch: string;
  /** The stored pull request number into main, when one was opened. */
  prNumber: number | null;
  /** The branch head OpenPocket stored once a task was approved in; empty means the branch holds nothing yet. */
  headSha: string | null;
  /** The default branch the pull request goes into. */
  base?: string;
}

const seg = (s: string): string => s.split('/').map(encodeURIComponent).join('/');

/** Null when there is nothing to open: no repo, or no release branch yet (no task approved in and no pull request). */
export function featurePrUrl(f: FeaturePrFacts): string | null {
  if (!f.repoOwner || !f.repoName) return null;
  const repo = `https://github.com/${encodeURIComponent(f.repoOwner)}/${encodeURIComponent(f.repoName)}`;
  if (f.prNumber && f.prNumber > 0) return `${repo}/pull/${f.prNumber}`;
  if (!f.branch || !f.headSha) return null;
  return `${repo}/compare/${seg(f.base ?? 'main')}...${seg(f.branch)}`;
}
