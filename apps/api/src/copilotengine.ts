import type { Engine, EngineSession } from './engine.js';
import { CopilotApi, CopilotLifecycle, startCopilotTask } from './copilot.js';
import type { Project } from './repos/projects.js';
import type { Task } from './repos/tasks.js';

export const COPILOT = 'copilot';

export interface CopilotEngineDeps {
  api: CopilotApi;
  /** A usable user-to-server token for the task's user (refreshed when needed); throws "sign in again" when there is none. */
  userToken(userId: number): Promise<string>;
  setIssue(taskId: number, issueNumber: number): Promise<void>;
}

const noPr = () => new Error('Copilot has not opened a pull request for this task yet, so there is nothing to send it to.');

const repo = (p: Project) => ({ owner: p.repoOwner, name: p.repoName });

export function copilotEngine(deps: CopilotEngineDeps): Engine {
  const life = new CopilotLifecycle(deps.api);
  return {
    name: COPILOT,
    async start(project: Project, task: Task, session: EngineSession) {
      const token = await deps.userToken(task.userId);
      const n = await startCopilotTask(deps.api, token, { owner: project.repoOwner, name: project.repoName, defaultBranch: project.defaultBranch }, { id: task.id, number: task.number, title: task.title }, session.text);
      await deps.setIssue(task.id, n);
    },
    // Follow-up: an @copilot comment on the PR, with the user's token. The PR and branch stay the same.
    async continue(project: Project, task: Task, session: EngineSession) {
      if (!task.prNumber) throw noPr();
      const token = await deps.userToken(task.userId);
      await life.comment(token, repo(project), task.prNumber, `@copilot ${session.text.trim()}`);
    },
    // Stop: say "stop", close the PR, unassign. Copilot sessions cannot always be cancelled, so the answer is always
    // "stopped": OpenPocket marks the task Paused whatever the session does next.
    async stop(project: Project, task: Task) {
      const token = await deps.userToken(task.userId);
      const r = repo(project);
      if (task.prNumber) {
        await life.comment(token, r, task.prNumber, 'stop').catch(() => undefined);
        await life.closePr(token, r, task.prNumber).catch(() => undefined);
      }
      if (task.issueNumber) await life.unassign(token, r, task.issueNumber).catch(() => undefined);
      return { outcome: 'stopped' as const };
    },
    async status() { return null; },
    async linkPr(_p: Project, task: Task) { return task.prNumber ? { number: task.prNumber, url: '' } : null; },
    async syncBranch(project: Project, task: Task) {
      if (!task.prNumber) return 'error' as const;
      return life.updateBranch(await deps.userToken(task.userId), repo(project), task.prNumber);
    },
  };
}
