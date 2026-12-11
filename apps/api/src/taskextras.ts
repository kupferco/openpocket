// Fields the board needs that are not stored on the task: where its run is (OP #528), fast-mode view and the sketch.
// One place, so `GET /tasks` and the live push (`publishTask`) send the same shape.
import { fastView, startFailureView } from './fastmodewire.js';
import { previewPlaceView } from './previewplacewire.js';
import type { PreviewPlace } from './previewplace.js';
import { offlineRunMachines, openRunMachines } from './machinerun.js';
import { taskSketch } from './sketchboard.js';
import { pool } from './db.js';
import type { Task } from './repos/tasks.js';
import { featureInfoFor } from './taskfeaturewire.js';
import type { TaskFeatureInfo } from './taskrules.js';

type Fast = Awaited<ReturnType<typeof fastView>> extends Map<number, infer V> ? V : never;
export type TaskExtras = Partial<Fast> & { startFailure: Awaited<ReturnType<typeof startFailureView>> extends Map<number, infer V> ? V | null : never; runsOn: string | null; runsOnWaiting: string | null; previewPlace: PreviewPlace | null; sketch: Awaited<ReturnType<typeof taskSketch>> | null; feature: TaskFeatureInfo | null; inFeature: { id: number; number: number; title: string; owes: boolean } | null; /** OP #750: who created the task. */ owner: Owner | null };

// The feature owes the owner something when its prod deploy waits for an approval (GitHub environment or database change).
const FEATURE_OWES = ['approval', 'schema'];

import { loadOwners, taskOwnerIds } from './repos/owners.js';
import type { Owner } from './owners.js';

export async function taskExtras(tasks: Pick<Task, 'id' | 'sketchId'>[], full: Task[] = tasks as Task[]): Promise<Map<number, TaskExtras>> {
  const onMachine = await openRunMachines(tasks.map((t) => t.id)).catch(() => new Map<number, string>());
  const offline = await offlineRunMachines(tasks.map((t) => t.id)).catch(() => new Map<number, string>());
  const fast = await fastView(full).catch(() => new Map<number, Fast>());
  const places = await previewPlaceView(full.filter((t) => t.projectId != null)).catch(() => new Map<number, PreviewPlace>());
  const failed = await startFailureView(full).catch(() => new Map());
  const inFeature = new Map<number, NonNullable<TaskExtras['inFeature']>>();
  if (tasks.length) {
    const { rows } = await pool.query(
      `SELECT rt.task_id, r.id, r.number, r.title, r.prod_state FROM release_tasks rt JOIN releases r ON r.id = rt.release_id
        WHERE rt.task_id = ANY($1) AND rt.state = 'in_feature' AND r.state IN ('open', 'going_out')`, [tasks.map((t) => t.id)]).catch(() => ({ rows: [] as any[] }));
    for (const r of rows) inFeature.set(Number(r.task_id), { id: Number(r.id), number: r.number, title: r.title, owes: FEATURE_OWES.includes(r.prod_state ?? '') });
  }
  const cache = new Map<string, Awaited<ReturnType<typeof taskSketch>>>();
  const feats = await featureInfoFor(tasks.map((t) => t.id)).catch(() => new Map<number, TaskFeatureInfo>());
  const ownerIds = await taskOwnerIds(tasks.map((t) => t.id));
  const owners = await loadOwners([...ownerIds.values()]);
  const out = new Map<number, TaskExtras>();
  for (const t of tasks) {
    if (t.sketchId && !cache.has(t.sketchId)) cache.set(t.sketchId, await taskSketch(t.sketchId));
    out.set(t.id, { ...(fast.get(t.id) ?? {}), startFailure: failed.get(t.id) ?? null, runsOn: onMachine.get(t.id) ?? null, runsOnWaiting: offline.get(t.id) ?? null, previewPlace: places.get(t.id) ?? null, sketch: t.sketchId ? cache.get(t.sketchId) ?? null : null, feature: feats.get(t.id) ?? null, inFeature: inFeature.get(t.id) ?? null, owner: owners.get(ownerIds.get(t.id) ?? -1) ?? null });
  }
  return out;
}
