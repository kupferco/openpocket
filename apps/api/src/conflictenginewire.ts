// Connects the conflict engine (conflictengine.ts) to the tasks. Every read takes a Scope (org and project of the task's
// own row), never "all projects".
import { listTasks, type Task } from './repos/tasks.js';
import { projectTaskFeatures, scopeOfTask, trackedFiles } from './repos/taskfiles.js';
import { taskVerdict, type Scope, type TaskFiles, type Verdict } from './conflictengine.js';
import { isActive } from './serial.js';

// What the engine says about a task that is about to start: held by an earlier task of its feature, or free.
// Planning and diagnosis tasks, and tasks that reported nothing, are free.
export async function startVerdict(task: Task, readyIds: Set<number>): Promise<{ verdict: Verdict; scope: Scope } | null> {
  const scope = await scopeOfTask(task.id);
  if (!scope) return null;
  const features = await projectTaskFeatures(scope);
  const featureId = features.get(task.id) ?? null;
  if (featureId == null) return { verdict: { kind: 'free', notReported: [] }, scope };
  const mates = (await listTasks({ projectId: scope.projectId, limit: 500 })).filter((t) => features.get(t.id) === featureId);
  const files = await trackedFiles(mates.map((t) => t.id));
  const view = (t: Task): TaskFiles => ({
    ...scope, id: t.id, featureId, files: files.get(t.id) ?? [],
    active: isActive({ id: t.id, state: t.state, prodState: t.prodState, kind: t.kind, kindAlso: t.kindAlso, exclusive: t.exclusive, archived: t.archiveOverride === 'archived', ready: readyIds.has(t.id) }),
    codeTask: t.taskType === 'change' || t.taskType == null,
  });
  const me = mates.find((t) => t.id === task.id) ?? task;
  return { verdict: taskVerdict(view(me), mates.map(view)), scope };
}
