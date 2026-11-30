// Staging sync switch (OP #538). After a prod deploy, deploy.yml's sync-staging job merges main into staging so staging
// never lags prod. That costs Actions minutes on every deploy, so a project can switch it off: OpenPocket keeps the
// setting `staging_sync` and mirrors it into the repo variable OPENPOCKET_STAGING_SYNC, which the job's `if:` reads.
// A skipped job starts no runner and does not fail the run. "Sync staging now" merges main into staging once, on GitHub,
// with OpenPocket's token, so the push starts staging's own deploy as the job would have.
import type { Repo } from './github.js';

export const STAGING_SYNC_VAR = 'OPENPOCKET_STAGING_SYNC';
export const STAGING_BRANCH = 'staging';

export const variableValue = (on: boolean): 'on' | 'off' => (on ? 'on' : 'off');

// What the workflow will do with this variable value: anything but "off" (unset too) keeps today's behaviour.
export const workflowSyncs = (value: string | null | undefined): boolean => (value ?? '').trim().toLowerCase() !== 'off';

export type StagingState = 'in_sync' | 'behind' | 'no_branch' | 'unknown';

export interface StagingStatus {
  on: boolean;
  state: StagingState;
  // Commits on the default branch that staging does not have.
  behindBy: number | null;
  // Whether GitHub's variable matches the setting; null when GitHub can't say.
  githubMatches: boolean | null;
  text: string;
}

export function describeStaging(input: {
  on: boolean;
  defaultBranch: string;
  compare: { exists: boolean; aheadBy: number } | null;
  variable: string | null | undefined;
}): StagingStatus {
  const { on, defaultBranch, compare, variable } = input;
  const githubMatches = variable === undefined ? null : workflowSyncs(variable) === on;
  const mode = on ? 'Staging catches up after every prod deploy.' : 'Staging is not updated on deploys.';
  const mismatch = githubMatches === false
    ? on ? ' GitHub still skips the sync: re-sync the project or switch it off and on again.' : ' GitHub still runs the sync: re-sync the project or switch it on and off again.'
    : '';
  if (!compare) return { on, state: 'unknown', behindBy: null, githubMatches, text: `${mode} Couldn't read staging from GitHub.${mismatch}` };
  if (!compare.exists) return { on, state: 'no_branch', behindBy: null, githubMatches, text: `${mode} There is no staging branch yet; Sync staging now creates it from ${defaultBranch}.${mismatch}` };
  const n = compare.aheadBy;
  if (n === 0) return { on, state: 'in_sync', behindBy: 0, githubMatches, text: `${mode} Staging is up to date with ${defaultBranch}.${mismatch}` };
  return { on, state: 'behind', behindBy: n, githubMatches, text: `${mode} Staging is out of date: ${n} commit${n === 1 ? '' : 's'} behind ${defaultBranch}.${mismatch}` };
}

export interface StagingGitHub {
  branchExists(repo: Repo, branch: string): Promise<boolean>;
  branchProgress(repo: Repo, base: string, branch: string): Promise<{ exists: boolean; aheadBy: number }>;
  getVariable(repo: Repo, name: string): Promise<string | null | undefined>;
  setVariable(repo: Repo, name: string, value: string): Promise<void>;
  ensureBranch(repo: Repo, branch: string, from: string): Promise<void>;
  mergeBranch(repo: Repo, base: string, head: string, message: string): Promise<{ result: 'merged' | 'nothing' | 'conflict' | 'error'; message?: string }>;
}

export async function readStagingStatus(gh: StagingGitHub, repo: Repo, defaultBranch: string, on: boolean): Promise<StagingStatus> {
  const [compare, variable] = await Promise.all([
    (async () => {
      if (!(await gh.branchExists(repo, STAGING_BRANCH))) return { exists: false, aheadBy: 0 };
      // base staging, head main: ahead_by = commits on main that staging lacks.
      const p = await gh.branchProgress(repo, STAGING_BRANCH, defaultBranch);
      return p.exists ? p : null;
    })().catch(() => null),
    gh.getVariable(repo, STAGING_SYNC_VAR).catch(() => undefined),
  ]);
  return describeStaging({ on, defaultBranch, compare, variable });
}

// Mirrors the setting into GitHub. Returns a plain warning instead of throwing: the setting is saved either way.
export async function pushStagingSync(gh: StagingGitHub, repo: Repo, on: boolean): Promise<string | null> {
  try {
    await gh.setVariable(repo, STAGING_SYNC_VAR, variableValue(on));
    return null;
  } catch (err) {
    return `Saved, but GitHub was not told: ${(err as Error).message}`;
  }
}

export async function syncStagingNow(gh: StagingGitHub, repo: Repo, defaultBranch: string): Promise<{ ok: boolean; text: string }> {
  if (!(await gh.branchExists(repo, STAGING_BRANCH))) {
    await gh.ensureBranch(repo, STAGING_BRANCH, defaultBranch);
    return { ok: true, text: `Created staging from ${defaultBranch}; its deploy starts now.` };
  }
  const r = await gh.mergeBranch(repo, STAGING_BRANCH, defaultBranch, `OpenPocket: bring staging up to date with ${defaultBranch}`);
  if (r.result === 'merged') return { ok: true, text: `Merged ${defaultBranch} into staging; staging's deploy starts now.` };
  if (r.result === 'nothing') return { ok: true, text: `Staging already has everything on ${defaultBranch}.` };
  if (r.result === 'conflict') return { ok: false, text: `${defaultBranch} and staging clash, so staging was not updated. Merge ${defaultBranch} into staging by hand.` };
  return { ok: false, text: `Couldn't update staging: ${r.message ?? 'GitHub refused'}.` };
}
