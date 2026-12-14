// OP #763: where each task's preview lives, read from the owner's choice and the machine that serves the project, and the one
// switch (cloud / machine). The decision is `previewPlace`; the words are in taskrules. Nothing is created in the cloud for a local preview.
import { moveRoute } from './previewroutewire.js';
import { hostFor } from './previewslots.js';
import { previewPlace, cloudStep, type PreviewPlace } from './previewplace.js';
import { hostState } from './fastmodewire.js';
import { getTask, updateTask, type Task } from './repos/tasks.js';
import { addRound } from './repos/rounds.js';
import { missingTask } from './taskref.js';

type Picked = Pick<Task, 'id' | 'projectId' | 'previewPlaceChoice'>;

export async function placeOf(task: Picked): Promise<PreviewPlace> {
  const h = await hostState(task.projectId);
  return previewPlace({
    choice: task.previewPlaceChoice,
    machineKey: h.served ? 'machine:host' : 'github',
    machineLabel: h.name ?? 'GitHub',
    machineStatus: h.served ? (h.online ? 'online' : 'offline') : null,
  });
}

export async function previewPlaceView(tasks: Picked[]): Promise<Map<number, PreviewPlace>> {
  const out = new Map<number, PreviewPlace>();
  const hosts = new Map<number, Awaited<ReturnType<typeof hostState>>>();
  for (const t of tasks) {
    if (!hosts.has(t.projectId)) hosts.set(t.projectId, await hostState(t.projectId));
    const h = hosts.get(t.projectId)!;
    out.set(t.id, previewPlace({ choice: t.previewPlaceChoice, machineKey: h.served ? 'machine:host' : 'github', machineLabel: h.name ?? 'GitHub', machineStatus: h.served ? (h.online ? 'online' : 'offline') : null }));
  }
  return out;
}

/** Cloud: store the choice, then (only then) ask for the cloud preview. Machine: store it, then delete the cloud preview. */
export async function setTaskPreviewPlace(taskId: number, choice: unknown): Promise<string> {
  if (choice !== 'cloud' && choice !== 'machine') throw new Error('Pick the cloud or the machine.');
  const task = await getTask(taskId);
  if (!task) throw new Error(missingTask(taskId));
  const before = await placeOf(task);
  await updateTask(task.id, { previewPlaceChoice: choice });
  const after = await placeOf({ ...task, previewPlaceChoice: choice });
  const step = cloudStep(before, after);
  const service = await import('./service.js');
  if (step === 'create') {
    await addRound({ taskId: task.id, kind: 'machine', brief: 'Preview moved to the cloud, as you chose', outcome: 'done' });
    return service.requestGithubPreview(task.id);
  }
  if (step === 'delete') {
    // OP #799: the link stays; only the route goes back to the machine (a database write, no deploy).
    const host = await hostFor(task.projectId).catch(() => null);
    if (host) await moveRoute(task, 'machine', { runnerId: host.machineId }).catch((e: Error) => console.error(`route of task ${task.id}`, e.message));
    await addRound({ taskId: task.id, kind: 'machine', brief: 'Preview moved back to the machine; the cloud preview is deleted', outcome: 'done' });
    return service.dropGithubPreview(task.id);
  }
  return `${task.ref}: ${after.text}.`;
}
