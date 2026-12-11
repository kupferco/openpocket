import { refOrId } from './taskref.js';
import type { Handlers } from './eventintake.js';

// The dispatcher's handlers, one small one per event type. Each calls today's state-update code
// (injected as `EventActions`, wired in eventwire.ts). THE SEAM for the rules table / XState: this
// object is the only thing that gets replaced. Handlers return a short string for task_event_log.result.

export interface TaskLite { id: number; state: string; prodState: string | null; runActive: boolean }

export interface EventActions {
  task(id: number): Promise<TaskLite | null>;
  /** Merged tasks of the repo's project whose prod deploy is not live yet. */
  awaitingProd(repo: { owner: string; name: string }): Promise<TaskLite[]>;
  runFinished(taskId: number, report: Record<string, unknown>): Promise<void>;
  /** Clears "run active" from a finished run GitHub reports; true when it changed anything. */
  reconcileRun(taskId: number, run: unknown): Promise<boolean>;
  markMerged(taskId: number, prNumber: number, mergeSha: string | null, mergedAt?: string | null): Promise<void>;
  refresh(taskId: number): Promise<unknown>;
  /** GitHub may not list the new sha's run yet: look once more after a short wait (fire and forget). */
  retryChecksLater?(taskId: number, sha: string): void;
  reconcileProd(taskId: number): Promise<string | void>;
  previewReady(taskId: number, url: string, sha?: string | null): Promise<void>;
  /** The chain manager (chains.ts) for a task that went Live: starts what waits on it. Idempotent; returns what happened. */
  chainTaskLive(taskId: number): Promise<string>;
  deployReported(repo: { owner: string; name: string }, report: Record<string, unknown>): Promise<void>;
}

export const handlers: Handlers<EventActions> = {
  // Workflow callback, last step (runs with if: always(): success, failure and cancel all report).
  'agent.finished': async (ev, id, a) => {
    if (id == null) return 'no task';
    await a.runFinished(id, ev.report);
    return 'run finished';
  },
  // GitHub says the run ended. If its callback never came (cancelled, timed out, runner died), the card leaves In progress now.
  'agent.run_ended': async (ev, id, a) => {
    if (id == null) return 'no task';
    const t = await a.task(id);
    const cleared = !!t?.runActive && (await a.reconcileRun(id, ev.run));
    await a.refresh(id);
    return cleared ? 'run cleared' : 'refreshed';
  },
  // A merge, by the train, the web button or by hand on GitHub: Deploying now; Live on the deploy for that sha or a descendant.
  'pr.merged': async (ev, id, a) => {
    if (id == null) return 'no task';
    const t = await a.task(id);
    if (!t) return 'no task';
    const was = t.state;
    if (was !== 'merged') await a.markMerged(id, ev.prNumber, ev.mergeSha, ev.at);
    await a.reconcileProd(id);
    return was !== 'merged' ? 'merged' : 'already merged';
  },
  'pr.changed': async (_ev, id, a) => {
    if (id == null) return 'no task';
    await a.refresh(id);
    return 'refreshed';
  },
  // Re-runs and new attempts: checks are read by sha and workflow at refresh, never from a stored run id.
  'checks.changed': async (ev, id, a) => {
    if (id == null) return 'no task';
    await a.refresh(id);
    if (ev.sha) a.retryChecksLater?.(id, ev.sha);
    return 'refreshed';
  },
  'preview.ready': async (ev, id, a) => {
    if (id == null) return 'no task';
    await a.previewReady(id, ev.url, ev.sha ?? null);
    return 'preview ready';
  },
  'deploy.reported': async (ev, _id, a) => {
    await a.deployReported(ev.repo, ev.report);
    return 'deploy reported';
  },
  // Default-branch activity: every merged task of the project not yet live is judged by its sha (skipped, docs-only and re-runs included).
  'deploy.observed': async (ev, _id, a) => {
    const ts = await a.awaitingProd(ev.repo);
    const why: string[] = [];
    for (const t of ts) {
      const r = await a.reconcileProd(t.id);
      if (r) why.push(`${refOrId(t)}: ${r}`);
    }
    return `reconciled ${ts.length}${why.length ? ` (${why.join('; ')})` : ''}`;
  },
  // Live, by any path: the chain manager releases every Awaiting task and approved deploy that waits on it. Safe to run twice.
  'task.live': async (_ev, id, a) => {
    if (id == null) return 'no task';
    return a.chainTaskLive(id);
  },
};
