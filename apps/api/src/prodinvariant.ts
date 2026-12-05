import { idRef } from './taskref.js';
// Invariant check for the prod train (plan #368): `diffTrain` compares the owner-facing state (tasks in prod_queued)
// with the live member rows. The sweep logs the differences; the watchdog repairs them.

export interface TrainSnapshot {
  queuedTasks: { id: number; projectId: number }[];        // tasks in state prod_queued
  rows: { taskId: number; batchId: number }[];             // live member rows
}

// Differences between the owner-facing state and the rows. Empty means they agree.
export function diffTrain(s: TrainSnapshot): string[] {
  const out: string[] = [];
  const rows = new Map<number, number[]>();
  for (const r of s.rows) rows.set(r.taskId, [...(rows.get(r.taskId) ?? []), r.batchId]);
  const queued = new Set(s.queuedTasks.map((t) => t.id));
  for (const t of s.queuedTasks) {
    const n = rows.get(t.id)?.length ?? 0;
    if (n === 0) out.push(`task ${idRef(t.id)} is prod_queued but has no live member row`);
    if (n > 1) out.push(`task ${idRef(t.id)} has ${n} live member rows`);
  }
  for (const id of rows.keys()) if (!queued.has(id)) out.push(`member row for task ${idRef(id)} but the task is not prod_queued`);
  return out;
}

