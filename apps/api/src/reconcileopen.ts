// OP #804: tasks and features follow GitHub when someone is looking. One entry for both: the task list, a task card and a feature
// page ask here for the items they show. Bounded wait, a minimum gap per item (GitHub rate limits), never the whole board.
import { config } from './config.js';
import { reconcileFeatures } from './reconcilefeatures.js';
import { reconcileChecks } from './service.js';
import { getTask } from './repos/tasks.js';

export const OPEN_MAX_ITEMS = 25;
export const OPEN_MIN_GAP_MS = 8_000;
export const OPEN_WAIT_MS = 8_000;

/** Which of the asked items are read now: not more than the cap, none read within the gap. Pure. */
export function dueItems(asked: string[], lastRead: Map<string, number>, now = Date.now(), gap = OPEN_MIN_GAP_MS, cap = OPEN_MAX_ITEMS): string[] {
  const out: string[] = [];
  for (const k of [...new Set(asked)]) {
    if (out.length >= cap) break;
    if (now - (lastRead.get(k) ?? 0) >= gap) out.push(k);
  }
  return out;
}

const lastRead = new Map<string, number>();

export interface OpenResult { read: number; changed: number; timedOut: boolean }

/** Reads the given tasks and features from GitHub and corrects their records. Waits at most OPEN_WAIT_MS; the rest finishes in the background. */
export async function reconcileOnOpen(items: { taskIds?: number[]; featureIds?: number[] }): Promise<OpenResult> {
  if (config.isPreview) return { read: 0, changed: 0, timedOut: false };
  const now = Date.now();
  const tasks = dueItems((items.taskIds ?? []).map((i) => `t${i}`), lastRead, now);
  const features = dueItems((items.featureIds ?? []).map((i) => `f${i}`), lastRead, now, OPEN_MIN_GAP_MS, 5);
  for (const k of [...tasks, ...features]) lastRead.set(k, now);
  let changed = 0;
  const work = (async () => {
    for (const k of tasks) {
      const id = Number(k.slice(1));
      try {
        const before = await getTask(id);
        await reconcileChecks(id);
        const after = await getTask(id);
        if (before && after && (before.checks !== after.checks || before.conflicts !== after.conflicts || before.state !== after.state)) changed++;
      } catch (err) { console.error(`reconcile on open: task ${id} failed`, err); }
    }
    if (features.length) changed += await reconcileFeatures(features.map((k) => Number(k.slice(1)))).catch(() => 0);
  })();
  let timedOut = false;
  await Promise.race([work, new Promise<void>((r) => setTimeout(() => { timedOut = true; r(); }, OPEN_WAIT_MS))]);
  return { read: tasks.length + features.length, changed, timedOut };
}
