import { CopilotApi, CopilotLifecycle, QUOTA, type CopilotPr } from './copilot.js';
import { copilotEngine } from './copilotengine.js';
import { registerEngine } from './engine.js';
import { userToken } from './githubsignin.js';
import { pgAppStore } from './githubappstore.js';
import { githubApp } from './idp.js';
import { getTask, updateTask } from './repos/tasks.js';
import { getProject } from './repos/projects.js';
import { prefixTitle } from './tasktitle.js';
import { announce } from './activity.js';

// Registers the Copilot engine on a multi-mode instance that has the GitHub App (it needs user-to-server tokens).
export function registerCopilot(): void {
  const app = githubApp();
  if (!app) return;
  registerEngine(copilotEngine({
    api: new CopilotApi(app.http),
    userToken: (userId) => userToken(app, pgAppStore, userId),
    setIssue: async (taskId, n) => { await updateTask(taskId, { issueNumber: n }); },
  }));
}

// Copilot's draft PR is this task's: store the branch (not `feat/...`) and PR, rename it `OpenPocket #n: title`.
// A draft means Copilot is still working; ready for review means it finished, so the task reads as an open PR.
export async function linkCopilotPr(taskId: number, pr: CopilotPr): Promise<void> {
  const task = await getTask(taskId);
  if (!task || task.engine !== 'copilot' || ['merged', 'closed'].includes(task.state)) return;
  await updateTask(taskId, {
    branch: pr.branch,
    prNumber: pr.prNumber,
    ...(pr.draft ? { lastNote: 'Copilot opened a draft pull request and is working on it.' } : { state: 'pr_open', runActive: false }),
  });
  const app = githubApp();
  const project = await getProject(task.projectId);
  if (!app || !project) return;
  try {
    const token = await userToken(app, pgAppStore, task.userId);
    await new CopilotLifecycle(new CopilotApi(app.http)).renamePr(token, { owner: project.repoOwner, name: project.repoName }, pr.prNumber, prefixTitle(task.id, task.title));
  } catch (err) {
    console.error('copilot pr rename failed', err instanceof Error ? err.name : 'error');
  }
}

// Copilot refused for lack of quota: Paused with the plain sentence, no silent retry.
export async function copilotQuota(taskId: number): Promise<void> {
  const task = await getTask(taskId);
  if (!task || task.engine !== 'copilot' || ['merged', 'closed', 'stopped'].includes(task.state)) return;
  await updateTask(taskId, { state: 'stopped', runActive: false, lastNote: QUOTA });
  await announce({ projectId: task.projectId, taskId, kind: 'waiting', status: 'Paused: Copilot plan used up', title: task.title, summary: QUOTA, action: 'Upgrade the plan or add a Claude API key.', body: QUOTA }, true);
}
