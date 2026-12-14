import { runChains, resumeChains, type ChainDeps, type ChainEvent, type ChainEventKind, type StepName, type StepFn, type StepRow, STEP_WAITER } from './chains.js';
import { pgChainStore, purgeChainSteps } from './repos/chainsteps.js';
import { releaseWaiters } from './service.js';
import { getTask } from './repos/tasks.js';
import { announce } from './activity.js';

// Production wiring of the chain manager (chains.ts): the Postgres store, the steps (today's release code in service.ts) and the owner notice.

const release = (name: StepName): StepFn => async (ev) => {
  const n = await releaseWaiters(ev.subjectId, STEP_WAITER[name]);
  return { result: 'done', note: `released ${n}` };
};

export const STEPS: Record<StepName, StepFn> = {
  release_dependents: release('release_dependents'),
  release_deploy_after: release('release_deploy_after'),
  release_send_after: release('release_send_after'),
};

// A step that stopped for a real failure (or sat too long): the owner of the task hears it once, in plain words.
async function tell(row: StepRow, reason: string): Promise<void> {
  if (row.subjectType !== 'task' || row.subjectId == null || row.projectId == null) return;
  const task = await getTask(row.subjectId);
  if (!task) return;
  await announce({
    projectId: row.projectId, taskId: task.id, kind: 'failed', status: 'Needs attention', title: task.title,
    summary: `What should follow ${task.ref} could not go ahead: ${reason}.`, action: 'Open it in OpenPocket to see what is waiting.',
  }, true);
}

export const chainDeps: ChainDeps = { store: pgChainStore, steps: STEPS, tell };

/** Raises a task event and runs its chain. */
export function emitChain(kind: ChainEventKind, taskId: number, projectId: number, dedupe?: string) {
  const ev: ChainEvent = { kind, subjectType: 'task', subjectId: taskId, projectId, ...(dedupe ? { dedupe } : {}) };
  return runChains(ev, chainDeps);
}

/** The sweep: every waiter looks again, waiting steps get their retry, steps that sat too long are stopped. */
export async function sweepChains(): Promise<void> {
  await resumeChains(chainDeps);
  await runChains({ kind: 'chains.sweep', subjectType: 'sweep', subjectId: null, projectId: null }, chainDeps);
  await purgeChainSteps().catch(() => 0);
}
