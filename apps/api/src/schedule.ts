import { idRef } from './taskref.js';
import { refOrId } from './taskref.js';
// Scheduling an existing task after others: it waits (state 'awaiting', like a new
// task with dependencies) and, when they are met, gets a follow-up on its own branch.
// Pure, so the service, the MCP tool and the tests agree.
import type { Criterion, Dep } from './deps.js';
import { CRITERION_WORD, DEFAULT_CRITERION } from './deps.js';

// States a task can be scheduled from: nothing is running on it and it has a branch.
// (Needs action, Ready, Failed, merge conflict, Paused.)
export const SCHEDULABLE_STATES = ['pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped', 'no_changes'] as const;

export interface SchedulableView { id: number; state: string; runActive: boolean; followups: number; prodState?: string | null }

// null = fine, else the reason it can't be scheduled.
export function cannotSchedule(t: SchedulableView): string | null {
  if (t.state === 'awaiting') return `${refOrId(t)} is already waiting. Use start_awaiting_task to change what it waits for.`;
  if (t.state === 'backlog') return `${refOrId(t)} is in the backlog: edit its dependencies there, then start it.`;
  if (t.state === 'merged' || t.state === 'closed') return `${refOrId(t)} is already ${t.state === 'merged' ? 'merged' : 'closed'}, so there is nothing to run after anything.`;
  if (t.runActive || t.followups > 0 || t.state === 'working' || t.state === 'queued' || t.state === 'prod_queued') return `${refOrId(t)} is running or queued right now. Schedule it once it has finished or been paused.`;
  if (!(SCHEDULABLE_STATES as readonly string[]).includes(t.state)) return `${refOrId(t)} can't be scheduled from its current stage.`;
  return null;
}

export const DEFAULT_FOLLOWUP =
  'Merge the latest default branch into this branch. Resolve any merge conflicts keeping both sides ' +
  '(what main changed and what this task changed). Then run the repo checks (typecheck, tests, build), fix what they find, and commit.';

// The follow-up sent when the dependencies are met: the owner's own instruction, else the default.
export const scheduledFollowup = (instruction: string | null | undefined): string => instruction?.trim() || DEFAULT_FOLLOWUP;

// R2 (plan #366 part D): the default "update from main" follow-up does nothing when the branch already contains the
// default branch, so no run is dispatched (no runner minutes, no push, the PR is left alone). Only the default text
// qualifies: an owner's own instruction may ask for more than a merge. Fails closed: anything unknown dispatches.
export const isDefaultFollowup = (instruction: string | null | undefined): boolean => scheduledFollowup(instruction) === DEFAULT_FOLLOWUP;
export function canSkipScheduledRun(instruction: string | null | undefined, branchContainsDefault: boolean | null | undefined): boolean {
  return isDefaultFollowup(instruction) && branchContainsDefault === true;
}

// "Chain in this order": each task waits on the one before it. The first one waits on nothing.
export function chainDeps(ids: number[], criterion: Criterion = DEFAULT_CRITERION): { taskId: number; deps: Dep[] }[] {
  const seen = new Set<number>();
  const order = ids.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
  return order.map((taskId, i) => ({ taskId, deps: i === 0 ? [] : [{ taskId: order[i - 1]!, criterion }] }));
}

// "after #124 is live", "after #124 is live and #125 is ready"
export function chainText(deps: Dep[]): string {
  const parts = deps.map((d) => `${idRef(d.taskId)} is ${CRITERION_WORD[d.criterion]}`);
  return 'after ' + (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '');
}

// Moving an existing task to the Backlog: same states as scheduling (nothing running, it has work to keep).
export function cannotParkInBacklog(t: SchedulableView): string | null {
  if (t.state === 'backlog') return `${refOrId(t)} is already in the backlog.`;
  if (t.state === 'awaiting') return `${refOrId(t)} is waiting on other tasks. Cancel that first (or close it), then move it.`;
  if (t.state === 'merged' || t.state === 'closed') return `${refOrId(t)} is already ${t.state === 'merged' ? 'merged' : 'closed'}; archive it instead.`;
  if (t.runActive || t.followups > 0 || t.state === 'working' || t.state === 'queued' || t.state === 'prod_queued') return `${refOrId(t)} is running or queued right now, so it can't be moved to the backlog yet. Stop it first, or wait for it to finish.`;
  if (!(SCHEDULABLE_STATES as readonly string[]).includes(t.state)) return `${refOrId(t)} can't be moved to the backlog from its current stage.`;
  return null;
}
