import { useEffect, useRef, useState } from 'react';
import type { Task } from './api';

export const POLL_MS = 30_000;
// While something is running the page asks every few seconds: the push only reaches the instance that served it
// (Cloud Run may run several), so the poll is what makes a start or an end show without pressing refresh.
export const POLL_BUSY_MS = 5_000;

// Running work: a run flag, a task waiting for or in a run, or checks still going (status key `checking`).
type Busy = Pick<Task, 'state' | 'runActive'> & { status?: { key?: string } };
export function isBusy(t: Busy): boolean {
  return t.runActive || t.state === 'queued' || t.state === 'working' || t.status?.key === 'checking';
}

export function pollInterval(tasks: Busy[] | null): number {
  return tasks && tasks.some(isBusy) ? POLL_BUSY_MS : POLL_MS;
}

export interface LiveHandlers {
  task?: (task: Task) => void;
  activity?: (m: { projectId: number; taskId: number | null }) => void;
  // Fired on every (re)connect, so anything missed while away is re-read.
  open?: () => void;
}

// Server-sent events from /api/stream. The browser reconnects by itself after
// a dropped connection; when it gives up (CLOSED, e.g. after a deploy) we open
// a fresh one with a growing pause.
export function useLive(handlers: LiveHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = 1000;
    let stopped = false;
    const connect = () => {
      source = new EventSource('/api/stream');
      source.onopen = () => {
        wait = 1000;
        ref.current.open?.();
      };
      source.addEventListener('task', (e) => {
        const m = JSON.parse((e as MessageEvent<string>).data) as { task: Task };
        ref.current.task?.(m.task);
      });
      source.addEventListener('activity', (e) => {
        ref.current.activity?.(JSON.parse((e as MessageEvent<string>).data));
      });
      source.onerror = () => {
        if (stopped || source?.readyState !== EventSource.CLOSED) return;
        source.close();
        timer = setTimeout(connect, wait);
        wait = Math.min(wait * 2, 30_000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      source?.close();
    };
  }, []);
}

// Backup for what the push misses (GitHub check results, merges done on
// GitHub). Runs only while the tab is visible and refreshes at once when it
// becomes visible again.
export function useVisiblePoll(load: () => void, every = POLL_MS): void {
  const ref = useRef(load);
  ref.current = load;
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      stop();
      timer = setInterval(() => ref.current(), every);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        ref.current();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [every]);
}

// Re-renders every few seconds so "Updated Xs ago" stays true.
export function useTick(ms = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function updatedAgo(at: number | null, now: number): string {
  if (at === null) return 'Not updated yet';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return 'Updated just now';
  if (s < 60) return `Updated ${s}s ago`;
  return `Updated ${Math.floor(s / 60)} min ago`;
}

// Ids whose visible status changed between two lists. New tasks count too,
// except on the first load (prev is null).
export function changedTasks(prev: Task[] | null, next: Task[]): number[] {
  if (!prev) return [];
  const old = new Map(prev.map((t) => [t.id, t]));
  return next
    .filter((t) => {
      const o = old.get(t.id);
      return !o || o.status.key !== t.status.key || o.status.waiting !== t.status.waiting || o.status.next !== t.status.next || o.status.reason !== t.status.reason
        || o.prUrl !== t.prUrl || o.previewUrl !== t.previewUrl || o.runUrl !== t.runUrl;
    })
    .map((t) => t.id);
}

// A pushed task replaces its row, or joins the list. Fields the push does not carry (where it runs, sketch,
// fast-mode view) stay from the row already shown, so a push never flips "Demo Mac" to "GitHub".
export function upsertTask(list: Task[], task: Task): Task[] {
  return list.some((t) => t.id === task.id) ? list.map((t) => (t.id === task.id ? { ...t, ...task } : t)) : [task, ...list];
}
