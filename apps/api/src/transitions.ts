// Task transitions (plan #366 part E2, task #399): every write of a task's stage is logged as one row in
// `task_transitions`: task, which field (state or prod_state), from, to, cause, actor, time.
// Logging only. No behaviour changes: the same states are written in the same places; a write that
// changes nothing logs nothing. The writes themselves are in repos/tasks.ts (`logTransitions`).

export type TransitionField = 'state' | 'prod_state';

export interface TransitionWhy {
  /** What caused it: an event id (events.ts) or the name of the operation ("claim.awaiting", "update"). */
  cause?: string;
  /** Who: 'openpocket' (default), 'owner', 'sweep', 'github', 'workflow' ... */
  actor?: string;
  /** The member who caused it; none for the sweep, GitHub and run drivers. */
  actorUserId?: number | null;
  /** The settings layer that decided it (org, project, task, default), when a setting did (a deadline). */
  layer?: string;
}

export interface Stage { state: string | null; prod_state: string | null }
export interface TransitionRow { field: TransitionField; from: string | null; to: string | null }

/** The transitions a write makes: one per field whose value really changes (undefined = not written). */
export function transitionsFor(before: Stage | null, to: { state?: string | null; prod_state?: string | null }): TransitionRow[] {
  const out: TransitionRow[] = [];
  for (const field of ['state', 'prod_state'] as const) {
    const next = to[field];
    if (next === undefined) continue;
    const prev = before ? before[field] : null;
    if (prev === next) continue;
    out.push({ field, from: prev, to: next });
  }
  return out;
}

export const DEFAULT_CAUSE = 'update';
export const DEFAULT_ACTOR = 'openpocket';
