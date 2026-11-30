// Setup PR status (plan #481 task 7). A hosted project gets a setup pull request (the marker and stack
// rules). Until it is merged the first task is refused with a plain reason. The marker file on the
// default branch is the truth: no extra column, nothing to drift.
import { config } from './config.js';
import { getFile, findPull } from './github.js';

export const SETUP_MARKER = '.openpocket/project.json';
export const SETUP_BRANCH_NAME = 'openpocket/setup';

export type SetupState = { state: 'merged' } | { state: 'waiting'; prUrl: string | null };

interface Repo { repoOwner: string; repoName: string; defaultBranch: string }
export interface SetupDeps {
  /** Only hosted (multi) projects have a setup PR to wait for. */
  enforce: boolean;
  hasMarker(repo: { owner: string; name: string }, branch: string): Promise<boolean>;
  setupPrUrl(repo: { owner: string; name: string }): Promise<string | null>;
}

export const defaultSetupDeps = (): SetupDeps => ({
  enforce: config.mode === 'multi',
  hasMarker: async (repo, branch) => (await getFile(repo, SETUP_MARKER, branch)) !== null,
  setupPrUrl: async (repo) => (await findPull(repo, SETUP_BRANCH_NAME))?.url ?? null,
});

export async function setupState(p: Repo, deps: SetupDeps = defaultSetupDeps()): Promise<SetupState> {
  if (!deps.enforce) return { state: 'merged' };
  const repo = { owner: p.repoOwner, name: p.repoName };
  try {
    if (await deps.hasMarker(repo, p.defaultBranch)) return { state: 'merged' };
    return { state: 'waiting', prUrl: await deps.setupPrUrl(repo).catch(() => null) };
  } catch {
    return { state: 'merged' }; // GitHub unreachable: never block work on a guess
  }
}

export const setupBlockText = (name: string, prUrl: string | null): string =>
  `Merge the setup pull request in ${name} first${prUrl ? ` (${prUrl})` : ''}. It only adds a marker file and the OpenPocket rules, and tasks can't start until it is on your main branch.`;

export class SetupPrWaiting extends Error {
  constructor(name: string, public prUrl: string | null) {
    super(setupBlockText(name, prUrl));
    this.name = 'SetupPrWaiting';
  }
}

export async function assertSetupMerged(p: Repo & { name: string }, deps?: SetupDeps): Promise<void> {
  const s = await setupState(p, deps);
  if (s.state === 'waiting') throw new SetupPrWaiting(p.name, s.prUrl);
}
