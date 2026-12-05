import { config } from './config.js';
import * as github from './github.js';
import { onboard, type OnboardResult } from './onboard.js';
import { storeContract, checkProject } from './contractwire.js';
import { hookUrl } from './webhooksetup.js';
import { announce } from './activity.js';
import { findProjectByRepo, updateProject, type Project } from './repos/projects.js';
import { listTasks } from './repos/tasks.js';
import { addPreviousRepo, historyLine, moveBlockers, parseRepoRef, refusalText, repoKey, sameRepo, type MoveTask, type RepoRef } from './projectmove.js';

// OP #652: "move this project to another repository". The project row keeps its id, code, task numbers, settings and history;
// only the repo it points at changes, and the old one is remembered in `previous_repos`.

export interface MoveDeps {
  tasks: (projectId: number) => Promise<MoveTask[]>;
  repoInfo: (repo: RepoRef) => Promise<{ defaultBranch: string } | null>;
  existing: (repo: RepoRef) => Promise<Project | null>;
  onboard: (repo: RepoRef, extra: string[]) => Promise<OnboardResult>;
  update: typeof updateProject;
  store: typeof storeContract;
  contract: (p: Project) => Promise<{ text: string; fix: string }[]>;
  removeOldHook: (p: Project) => Promise<string | null>;
  record: (p: Project, line: string) => Promise<void>;
}

async function removeOldHook(p: Project): Promise<string | null> {
  const old = { owner: p.repoOwner, name: p.repoName };
  try {
    const url = hookUrl(config.publicUrl);
    const mine = (await github.listHooks(old)).filter((h) => h.id === p.webhookId || h.config?.url === url);
    for (const h of mine) await github.deleteHook(old, h.id);
    return null;
  } catch (err) {
    return `Checklist: remove the OpenPocket webhook on ${repoKey(old)} by hand (${(err as Error).message}).`;
  }
}

export const defaultMoveDeps: MoveDeps = {
  tasks: async (projectId) => (await listTasks({ projectId, limit: 5000 })).map((t) => ({ id: t.id, ref: t.ref, number: t.number, state: t.state, prodState: t.prodState, runActive: t.runActive })),
  repoInfo: (repo) => github.getRepo(repo),
  existing: (repo) => findProjectByRepo(repo.owner, repo.name),
  onboard: (repo, extra) => onboard(repo, extra),
  update: updateProject,
  store: storeContract,
  contract: (p) => checkProject(p),
  removeOldHook,
  record: (p, line) => announce({ projectId: p.id, kind: 'info', title: `${p.name}: moved to another repository`, body: line }),
};

export interface MoveResult { project: Project; steps: string[]; text: string }

/** Moves the project. `confirm` must be true. Throws a plain sentence when it will not (nothing is changed then). */
export async function moveProject(project: Project, targetInput: string, opts: { confirm: boolean; who: string }, deps: MoveDeps = defaultMoveDeps): Promise<MoveResult> {
  if (opts.confirm !== true) throw new Error('Moving a project changes which repository OpenPocket builds, merges and deploys from. Ask the owner to confirm, then send confirm: true.');
  const target = parseRepoRef(targetInput);
  const from: RepoRef = { owner: project.repoOwner, name: project.repoName };
  if (sameRepo(from, target)) throw new Error(`${project.name} already uses ${repoKey(target)}.`);
  const other = await deps.existing(target);
  if (other) throw new Error(`${repoKey(target)} is already the project ${other.name}.`);
  const blockers = moveBlockers(await deps.tasks(project.id));
  if (blockers.length) throw new Error(refusalText(blockers));
  if (!(await deps.repoInfo(target))) throw new Error(`OpenPocket's GitHub token can't see ${repoKey(target)}. Add the repo to the token (and the GitHub App), then try again.`);

  // Re-sync the new repo first: it writes the workflow, the CLAUDE.md block, the secrets and the webhook there, and changes nothing here if it fails.
  const result = await deps.onboard(target, project.extraSecrets);
  const updated = await deps.update(project.id, {
    repoOwner: target.owner, repoName: target.name, previousRepos: addPreviousRepo(project.previousRepos, from, target),
    defaultBranch: result.defaultBranch, onboardedAt: new Date(), workflowDropped: result.dropped,
  });
  if (!updated) throw new Error('The project went away while it was being moved.');
  await deps.store(updated, { contract: result.contract, names: result.workflowNames, webhookId: result.webhookId }).catch((err) => console.error('store contract failed', err));

  const steps = [`Re-synced ${repoKey(target)}`, ...result.steps];
  const hookNote = await deps.removeOldHook(project);
  steps.push(hookNote ?? `Removed the OpenPocket webhook on ${repoKey(from)}`);
  const issues = await deps.contract(updated).catch((err) => [{ text: `The contract check could not read GitHub (${(err as Error).message}).`, fix: 'Run the check again.' }]);
  steps.push(issues.length ? `Checklist: ${issues.map((i) => `${i.text} ${i.fix}`).join(' ')}` : 'Project contract met on the new repository');

  const line = historyLine(opts.who, from, target);
  await deps.record(updated, line);
  const text = `${project.name} now uses ${repoKey(target)}. ${issues.length ? 'The contract check found something to fix, see the checklist.' : 'The contract check passes.'}`;
  return { project: updated, steps, text };
}
