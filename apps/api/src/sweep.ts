import type { Task } from './repos/tasks.js';

// The stored stage only moves when service.refresh() reads GitHub, and that
// used to run only from task_status. This sweep calls it for active tasks on
// a timer, so lists and the UI stay right without anyone asking.

export const SWEEP_EVERY_MS = 60_000;
const FAST_MS = 60_000; // something is running or about to change
const SLOW_MS = 10 * 60_000; // waiting on a person: only a safety net

const TERMINAL = new Set(['merged', 'closed', 'failed', 'no_changes']);

// Merged is only finished once production has deployed it.
export const isSweepable = (t: Pick<Task, 'state'> & { prodState?: Task['prodState'] }): boolean =>
  !TERMINAL.has(t.state) || (t.state === 'merged' && t.prodState !== 'live');

// Cheap on GitHub's limits: tasks in motion are read every minute, tasks
// waiting for the owner every ten.
export function isDue(
  t: Pick<Task, 'state' | 'runActive' | 'checks' | 'previewDeploy'> & { prodState?: Task['prodState'] },
  lastAt: number | undefined,
  now: number,
): boolean {
  if (!isSweepable(t)) return false;
  if (lastAt === undefined) return true;
  const moving =
    t.runActive || t.state === 'merged' || t.state === 'queued' || t.state === 'working' || t.state === 'pr_open' ||
    t.checks === 'running' || t.previewDeploy === 'pending' || t.previewDeploy === 'running';
  return now - lastAt >= (moving ? FAST_MS : SLOW_MS) - 1000;
}

export async function sweepOnce(deps: {
  list: () => Promise<Task[]>;
  refresh: (id: number) => Promise<unknown>;
  last: Map<number, number>;
  now?: number;
  onError?: (id: number, err: unknown) => void;
}): Promise<number[]> {
  const now = deps.now ?? Date.now();
  const done: number[] = [];
  for (const t of await deps.list()) {
    if (!isDue(t, deps.last.get(t.id), now)) continue;
    deps.last.set(t.id, now);
    try {
      await deps.refresh(t.id);
      done.push(t.id);
    } catch (err) {
      deps.onError?.(t.id, err);
    }
  }
  return done;
}

// Each sweep step on its own: one that throws or hangs must not skip the ones after it
// (the prod queue watchdog and Deploy after used to sit behind steps that could throw).
export async function runSteps(
  steps: [string, () => Promise<unknown>][],
  onError: (name: string, err: unknown) => void = () => undefined,
  stepTimeoutMs = 5 * 60_000,
): Promise<string[]> {
  const failed: string[] = [];
  for (const [name, f] of steps) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        f(),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${name} took longer than ${stepTimeoutMs} ms`)), stepTimeoutMs); }),
      ]);
    } catch (err) {
      failed.push(name);
      onError(name, err);
    } finally {
      clearTimeout(timer);
    }
  }
  return failed;
}

// Tasks whose stored stage may lag GitHub: merged and not yet live, or queued for prod (its PR may
// have merged already). Lists read these through refresh, the same source task_status uses.
export const needsProdSettle = (t: Pick<Task, 'state'> & { prodState?: Task['prodState'] }): boolean =>
  (t.state === 'merged' && t.prodState !== 'live') || t.state === 'prod_queued';

// Refreshes those tasks (at most once per `minGapMs` each) and says whether any was read, so the
// caller re-lists. One that throws is skipped.
export async function settleProd(
  tasks: (Pick<Task, 'id' | 'state'> & { prodState?: Task['prodState'] })[],
  refresh: (id: number) => Promise<unknown>,
  last: Map<number, number>,
  now = Date.now(),
  minGapMs = 20_000,
): Promise<boolean> {
  let any = false;
  for (const t of tasks.filter(needsProdSettle)) {
    const at = last.get(t.id);
    if (at !== undefined && now - at < minGapMs) continue;
    last.set(t.id, now);
    try { await refresh(t.id); any = true; } catch { /* the sweep tries again */ }
  }
  return any;
}
