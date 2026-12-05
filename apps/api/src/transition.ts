import { idRef } from './taskref.js';
// transition(): the one place a task's stage is judged before it is written (milestone R-B of task #420).
// The judgement is pure (`judge`), the table is lifecycle.ts. A move the table does not list is a BUG in the code that asked
// for it: it is logged (console and `lifecycle_bugs`) with the task, the states and the cause. The setting
// `transitions_enforce` (per project, default off = log mode) decides whether the unlisted move is then also refused.
import type { TaskType } from './plan.js';
import { checkMove } from './lifecycle.js';

export class TransitionRejected extends Error {
  constructor(public readonly taskId: number, public readonly from: string | null, public readonly to: string, public readonly reason: string) {
    super(`Task ${idRef(taskId)}: ${reason}`);
    this.name = 'TransitionRejected';
  }
}

export interface Judgement { allowed: boolean; reason?: string; /** In log mode an unlisted move is still written. */ write: boolean }

export function judge(type: TaskType, from: string | null, to: string, cause: string | undefined, enforce: boolean): Judgement {
  const v = checkMove(type, from, to, cause);
  if (v.ok) return { allowed: true, write: true };
  return { allowed: false, reason: v.reason, write: !enforce };
}
