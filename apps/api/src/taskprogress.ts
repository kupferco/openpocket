import * as github from './github.js';
import { WORKFLOW_FILE } from './onboard.js';
import { LEGACY_WORKFLOW_FILE } from './legacy.js';
import { listEvents } from './repos/events.js';
import { sayStep } from './progress.js';
import { unfinishedProdRun } from './proddeploy.js';
import { buildProgress, stepMedians, type RunProgress } from './runprogress.js';
import type { Task } from './repos/tasks.js';
import { machineProgress, openMachineRun } from './machinerun.js';
import type { Project } from './repos/projects.js';

// Which run a task's bar shows, and the history its estimate comes from.

const HISTORY_RUNS = 5;
const HISTORY_TTL_MS = 10 * 60_000;
const history = new Map<string, { at: number; medians: Map<string, number> }>();

async function mediansFor(repo: github.Repo, workflowPath: string): Promise<Map<string, number> | undefined> {
  const file = workflowPath.split('/').pop();
  if (!file) return undefined;
  const key = `${repo.owner}/${repo.name}/${file}`;
  const hit = history.get(key);
  if (hit && Date.now() - hit.at < HISTORY_TTL_MS) return hit.medians.size ? hit.medians : undefined;
  const ids = await github.successfulRuns(repo, file, HISTORY_RUNS).catch(() => []);
  const all = (await Promise.all(ids.map((id) => github.runJobs(repo, id).catch(() => null)))).filter((r): r is github.RunJobs => !!r);
  const medians = stepMedians(all.map((r) => r.jobs));
  history.set(key, { at: Date.now(), medians });
  return medians.size ? medians : undefined;
}

const kindOf = (r: github.RunInfo): RunProgress['kind'] => {
  const file = r.workflowPath.split('/').pop() ?? '';
  if (file === WORKFLOW_FILE || file === LEGACY_WORKFLOW_FILE) return 'coding';
  if (/^deploy/.test(file)) return r.event === 'push' || r.event === 'workflow_dispatch' ? 'prod' : 'preview';
  return 'checks';
};

// The progress of what is running for a task right now, or null when nothing is.
export async function taskProgress(task: Task, project: Project): Promise<RunProgress | null> {
  const repo = { owner: project.repoOwner, name: project.repoName };
  let run: github.RunInfo | null = null;
  if (task.state === 'working' || task.state === 'queued' || task.runActive) {
    // On one of the owner's machines (OP #528): its phases stand for the run's steps, the session's latest step on top.
    const m = await openMachineRun(task.id).catch(() => null);
    if (m) {
      const latest = await listEvents(task.id, { limit: 5 }).then((e) => (e.length ? sayStep(e[e.length - 1]!) : null)).catch(() => null);
      return { ...machineProgress(m, latest), machine: { name: m.machineName, jobId: m.jobId, status: m.status, startedAt: m.startedAt, logUrl: m.url } };
    }
    const found = await github.findRun(repo, WORKFLOW_FILE, task.id, task.pendingDispatch?.at);
    if (found && found.status !== 'completed') run = await github.getRunInfo(repo, found.id);
  } else if (task.state === 'merged' && (task.prodState === 'deploying' || task.prodState === 'checking') && task.deploySha) {
    // Only the production deploy on main; a staging sync run is never shown here.
    const prod = unfinishedProdRun(await github.prodRuns(repo, project.defaultBranch, task.deploySha, project.contract?.prodWorkflow ?? undefined), project.defaultBranch);
    if (prod) run = await github.getRunInfo(repo, prod.id);
  } else if (task.branch && !['merged', 'closed', 'failed', 'backlog', 'awaiting'].includes(task.state)) {
    const running = await github.unfinishedRuns(repo, task.branch);
    // The preview deploy is what a person waits for; checks next.
    run = running.sort((a, b) => Number(kindOf(a) !== 'preview') - Number(kindOf(b) !== 'preview'))[0] ?? null;
  }
  if (!run) return null;
  const data = await github.runJobs(repo, run.id);
  if (!data) return null;
  const kind = kindOf(run);
  const [medians, latest] = await Promise.all([
    kind === 'coding' ? Promise.resolve(undefined) : mediansFor(repo, run.workflowPath),
    kind === 'coding' ? listEvents(task.id, { limit: 5 }).then((e) => (e.length ? sayStep(e[e.length - 1]!) : null)).catch(() => null) : Promise.resolve(null),
  ]);
  return buildProgress({ kind, run: run.title || run.name, jobs: data.jobs, medians, latest, startedAt: data.startedAt });
}
