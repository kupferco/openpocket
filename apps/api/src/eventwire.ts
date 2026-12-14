import { findTaskByBranch, findTaskByDeploySha, getTask, tasksAwaitingProd } from './repos/tasks.js';
import { findProjectByRepo, getProject } from './repos/projects.js';
import { pgEventStore } from './repos/taskevents.js';
import { deployReported, markMergedByEvent, previewReady, reconcileProd, reconcileRun, refresh, retryChecksIfNoRun, runFinished, type DeployReport, type RunReport } from './service.js';
import { emitChain } from './chainswire.js';
import { recordEvent, type IntakeDeps, type Recorded } from './eventintake.js';
import { handlers, type EventActions, type TaskLite } from './eventhandlers.js';
import type { TaskEvent } from './events.js';

// Production wiring of the intake (layer 1 of plan #366): Postgres store, today's service code as actions.
const lite = (t: { id: number; state: string; prodState: string | null; runActive: boolean }): TaskLite => ({ id: t.id, state: t.state, prodState: t.prodState, runActive: t.runActive });

const actions: EventActions = {
  task: async (id) => {
    const t = await getTask(id);
    return t ? lite(t) : null;
  },
  awaitingProd: async (r) => {
    const p = await findProjectByRepo(r.owner, r.name);
    return p ? (await tasksAwaitingProd(p.id)).map(lite) : [];
  },
  runFinished: async (id, report) => {
    const t = await getTask(id);
    if (t) await runFinished(t, report as unknown as RunReport);
  },
  reconcileRun: (id, run) => reconcileRun(id, run as Parameters<typeof reconcileRun>[1]),
  markMerged: markMergedByEvent,
  refresh: (id) => refresh(id),
  retryChecksLater: (id, sha) => retryChecksIfNoRun(id, sha),
  reconcileProd: async (id) => {
    const t = await getTask(id);
    const p = t ? await getProject(t.projectId) : null;
    if (t && p && t.state === 'merged') return reconcileProd(t, p);
  },
  previewReady: async (id, url, sha) => {
    const t = await getTask(id);
    if (t) await previewReady(t, url, sha);
  },
  chainTaskLive: async (id) => {
    const t = await getTask(id);
    if (!t) return 'no task';
    const r = await emitChain('task.live', id, t.projectId);
    return `chain: ${r.done} of ${r.steps} steps done${r.stopped ? `, ${r.stopped} stopped` : ''}`;
  },
  deployReported: async (r, report) => {
    const p = await findProjectByRepo(r.owner, r.name);
    if (p) await deployReported(p, report as unknown as DeployReport);
  },
};

async function resolveTask(ev: TaskEvent): Promise<number | null> {
  if (ev.branch) {
    const t = await findTaskByBranch(ev.repo.owner, ev.repo.name, ev.branch);
    if (t) return t.id;
  }
  if (ev.sha && (ev.type === 'deploy.observed' || ev.type === 'pr.merged')) {
    const p = await findProjectByRepo(ev.repo.owner, ev.repo.name);
    const t = p ? await findTaskByDeploySha(p.id, ev.sha) : null;
    if (t) return t.id;
  }
  return null;
}

const deps: IntakeDeps<EventActions> = { store: pgEventStore, resolveTask, handlers, actions };

/** The one function every event goes through. */
export const record = (ev: TaskEvent): Promise<Recorded> => recordEvent(ev, deps);
