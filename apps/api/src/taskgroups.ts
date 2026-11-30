// The board's groups for list_tasks. Mirrors apps/web/src/tasks.ts (archived, viewOf) so the assistant and the
// board agree on what is in each group.
import { isArchived } from './status.js';

export type TaskGroup = 'needs_action' | 'in_progress' | 'deploying' | 'awaiting' | 'backlog' | 'paused' | 'live';
export const TASK_GROUPS: TaskGroup[] = ['needs_action', 'in_progress', 'deploying', 'awaiting', 'backlog', 'paused', 'live'];
export const GROUP_LABEL: Record<TaskGroup, string> = {
  needs_action: 'Needs action', in_progress: 'In progress', deploying: 'Going live', awaiting: 'Awaiting', backlog: 'Backlog', paused: 'Paused', live: 'Live',
};

export interface GroupInput {
  status: Parameters<typeof isArchived>[0];
  updatedAt: string;
  archiveOverride?: string | null;
}

export function isArchivedTask(t: GroupInput, now = Date.now()): boolean {
  if (t.archiveOverride === 'archived') return true;
  if (t.archiveOverride === 'active') return false;
  return isArchived(t.status, t.updatedAt, now);
}

// The group a non-archived task sits in; null for archived, closed and done tasks (off the board).
export function groupOf(t: GroupInput, now = Date.now()): TaskGroup | null {
  if (isArchivedTask(t, now)) return null;
  const waiting = t.status.waiting !== null;
  switch (t.status.key) {
    case 'closed': case 'done': return null;
    case 'awaiting': return 'awaiting';
    case 'backlog': return 'backlog';
    case 'working': return waiting ? 'needs_action' : 'in_progress';
    case 'paused': return 'paused';
    case 'live': case 'staging': return waiting ? 'needs_action' : 'live';
    case 'queued_prod': case 'deploying': return waiting ? 'needs_action' : 'deploying';
    default: return 'needs_action';
  }
}

// "Needs action: 19, In progress: 4, ..." (zero groups left out; "No open tasks" when all are empty).
export function groupCounts(tasks: GroupInput[], now = Date.now()): string {
  const n = new Map<TaskGroup, number>();
  for (const t of tasks) { const g = groupOf(t, now); if (g) n.set(g, (n.get(g) ?? 0) + 1); }
  const parts = TASK_GROUPS.filter((g) => n.get(g)).map((g) => `${GROUP_LABEL[g]}: ${n.get(g)}`);
  return parts.length ? parts.join(', ') : 'No open tasks';
}

export const PAGE_SIZE = 50;
export const UNFILTERED_LIMIT = 20;
