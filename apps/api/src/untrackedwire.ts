// Untracked pull requests (OP #582): reading them from GitHub, and the two things to do with one: adopt it as a
// task on the same branch and PR, or close it. Pure rules are in untracked.ts.
import { config } from './config.js';
import * as github from './github.js';
import { pool } from './db.js';
import { createTask, updateTask, getTask, type Task } from './repos/tasks.js';
import { getProject, listProjects, type Project } from './repos/projects.js';
import { addRound } from './repos/rounds.js';
import { getUntracked, listUntracked, storedPreview, pruneUntracked, removeUntracked, upsertUntracked } from './repos/untracked.js';
import { cannotTrack, closeComment, closeMessage, isUntracked, withTaskLine, type UntrackedRow } from './untracked.js';
import { prefixTitle } from './tasktitle.js';
import { refresh, continueTask } from './service.js';
import { featureFor, retargetTaskPull } from './releaseengine.js';
import { realDeps as featureDeps } from './releasewire.js';
import { firebaseChannelUrl } from './previewlink.js';

const repoOf = (p: Project): github.Repo => ({ owner: p.repoOwner, name: p.repoName });

async function checksState(repo: github.Repo, sha: string): Promise<'passing' | 'failing' | 'running' | null> {
  const c = await github.readChecks(repo, sha).catch(() => null);
  if (!c || c.total === 0) return null;
  return c.failed.length ? 'failing' : c.pending.length ? 'running' : 'passing';
}

/** Reads one project's open PRs and keeps the untracked ones. Returns how many are untracked. */
export async function syncUntracked(project: Project): Promise<number> {
  if (config.isPreview || !project.enabled) return 0;
  const repo = repoOf(project);
  const open = await github.listOpenPulls(repo);
  if (!open) return 0; // GitHub didn't answer: keep what is stored
  // A PR a task already points at is tracked, even if its description lost the line.
  const tracked = new Set((await pool.query<{ pr_number: number }>('SELECT pr_number FROM tasks WHERE project_id = $1 AND pr_number IS NOT NULL', [project.id])).rows.map((r) => r.pr_number));
  const mine = open.filter((p) => isUntracked(p.body) && !tracked.has(p.number));
  for (const p of mine) {
    const detail = await github.pullDetail(repo, p.number).catch(() => null);
    const checks = await checksState(repo, p.headSha);
    await upsertUntracked(project.id, {
      number: p.number, title: p.title, branch: p.branch, url: p.url, author: p.author, openedAt: p.createdAt, draft: p.draft, fork: p.fork, headSha: p.headSha,
      files: detail?.files ?? null, conflicts: detail?.conflicts ?? null, checks,
    });
  }
  await pruneUntracked(project.id, mine.map((p) => p.number));
  return mine.length;
}

/** Every enabled project; one that fails does not stop the rest. */
export async function syncAllUntracked(): Promise<void> {
  for (const p of await listProjects()) {
    try { await syncUntracked(p); } catch (err) { console.error(`untracked sync of ${p.name} failed`, err); }
  }
}

/** The webhook: a PR changed in this repo. */
export async function syncRepoUntracked(owner: string, name: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM projects WHERE lower(repo_owner) = lower($1) AND lower(repo_name) = lower($2)', [owner, name]);
  for (const r of rows) {
    const p = await getProject(Number(r.id));
    if (p) await syncUntracked(p).catch((err) => console.error('untracked sync failed', err));
  }
}

export { listUntracked };

async function load(id: number, who: { userId?: number; orgId?: number }): Promise<{ row: UntrackedRow; project: Project }> {
  const row = await getUntracked(id, who);
  if (!row) throw new Error("That pull request isn't in the list any more. It may have been closed or tracked already.");
  const project = (await getProject(row.projectId))!;
  if (!project.enabled) throw new Error(`${project.name} is switched off in OpenPocket.`);
  return { row, project };
}

/** Adopts the pull request as a normal task on its branch and PR: the task line goes into the description. */
export async function trackUntracked(id: number, who: { userId?: number; orgId?: number } = {}, note?: string): Promise<Task> {
  const { row, project } = await load(id, who);
  const blocked = cannotTrack(row);
  if (blocked) throw new Error(blocked);
  const repo = repoOf(project);
  const live = await github.pullDetail(repo, row.number);
  if (!live) throw new Error(`GitHub wouldn't show pull request #${row.number}.`);
  const open = await github.getPullTitle(repo, row.number);
  if (!open?.open) {
    await removeUntracked(row.projectId, row.number);
    throw new Error(`Pull request #${row.number} is closed, so there is nothing to track.`);
  }
  if (!isUntracked(live.body)) {
    await removeUntracked(row.projectId, row.number);
    throw new Error(`Pull request #${row.number} is already tracked.`);
  }
  const ask = note?.trim() ?? '';
  const plan = `${ask ? `${ask}\n\n` : ''}Tracked from pull request #${row.number}, opened outside OpenPocket${row.author ? ` by ${row.author}` : ''}.\n\n${live.body.trim() || '_No description was written._'}`;
  const task = await createTask(project.id, row.title, plan, row.branch);
  await updateTask(task.id, { state: 'pr_open', prNumber: row.number, prUrl: row.url, checks: 'running', checksDetail: null, conflicts: false, lastNote: `Tracked from pull request #${row.number}` });
  // OP #696: it lives in a feature like every task, and its pull request now targets the feature branch.
  try {
    const deps = await featureDeps();
    const feature = await featureFor(task.id, null, project.userId, deps);
    await retargetTaskPull((await getTask(task.id))!, feature, deps);
  } catch (err) { console.error(`feature for tracked pull request #${row.number} failed`, (err as Error).message); }
  // The line is what makes OpenPocket recognise the PR from now on; the number in the title is the same as for any task.
  if (!(await github.setPullBody(repo, row.number, withTaskLine(live.body, task.id)))) {
    console.warn(`could not add the task line to pull request #${row.number}`);
  }
  await github.setPullTitle(repo, row.number, prefixTitle(task.id, row.title)).catch(() => false);
  await addRound({ taskId: task.id, kind: 'start', brief: plan, detail: `Tracked from pull request #${row.number}` });
  await removeUntracked(row.projectId, row.number);
  await refresh(task.id).catch((err) => console.error(`refresh of tracked task ${task.id} failed`, err));
  // A note is the owner's first instruction: send the task back with it in the same step. Nothing is approved or merged.
  if (ask) await continueTask(task.id, ask).catch((err) => console.error(`first instruction for tracked task ${task.id} failed`, err));
  return (await getTask(task.id))!;
}

/** Closes the pull request on GitHub without merging; the branch stays. An optional comment is posted first; if that fails the PR is closed anyway and the reply says so. */
export async function closeUntracked(id: number, who: { userId?: number; orgId?: number } = {}, comment?: string): Promise<string> {
  const { row, project } = await load(id, who);
  const repo = repoOf(project);
  const said = closeComment(comment);
  let commentFailed = false;
  if (said) {
    try { await github.commentOnPull(repo, row.number, said); } catch (err) { commentFailed = true; console.warn(`comment on pull request #${row.number} failed`, err); }
  }
  if (!(await github.closePull(repo, row.number))) throw new Error("GitHub wouldn't close the pull request.");
  await github.commentOnPull(repo, row.number, 'Closed from OpenPocket without merging. The branch is kept, so this can be reopened.').catch(() => undefined);
  await removeUntracked(row.projectId, row.number);
  return closeMessage(row.number, row.branch, said, commentFailed);
}

/** Quick preview: the preview of this PR if one exists, else a plain reason. Builds nothing. */
export async function previewUntracked(id: number, who: { userId?: number; orgId?: number } = {}): Promise<{ url: string | null; reason: string | null }> {
  const { row, project } = await load(id, who);
  if (!project.hasPreview) return { url: null, reason: `${project.name} has no preview set up, so this pull request can't be previewed.` };
  const stored = await storedPreview(row.id);
  if (stored) return { url: stored, reason: null };
  if (project.previewKind === 'firebase' || project.previewKind === 'cad') {
    const url = firebaseChannelUrl(await github.pullComments(repoOf(project), row.number).catch(() => []));
    if (url) return { url, reason: null };
  }
  return { url: null, reason: `Pull request #${row.number} has no preview yet. It may still be building, or it can't be previewed. Create task builds one if the project allows it.` };
}
