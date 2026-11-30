// The shape and display rules of an untracked pull request. No imports: the web app uses this file too (OP #582).

export interface UntrackedRow {
  id: number;
  projectId: number;
  projectName: string;
  number: number;
  title: string;
  branch: string;
  url: string;
  author: string;
  draft: boolean;
  fork: boolean;
  files: number | null;
  conflicts: boolean | null;
  checks: 'passing' | 'failing' | 'running' | null;
  openedAt: string;
}

/** The chips of a row: only what needs a look. */
export function untrackedChips(r: Pick<UntrackedRow, 'conflicts' | 'checks' | 'draft' | 'fork'>): string[] {
  const out: string[] = [];
  if (r.conflicts) out.push('Merge conflict');
  if (r.checks === 'failing') out.push('Checks failing');
  if (r.checks === 'running') out.push('Checks running');
  if (r.draft) out.push('Draft');
  if (r.fork) out.push('From a fork');
  return out;
}

/** Why a PR can't be tracked, or null. Only a branch in the project's own repo can carry an OpenPocket task. */
export const cannotTrack = (r: Pick<UntrackedRow, 'fork' | 'number'>): string | null =>
  r.fork ? `Pull request #${r.number} comes from a fork. Ask for the branch to be pushed to this repo, then it can be tracked.` : null;
