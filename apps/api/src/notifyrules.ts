// Which events push a phone notification, read from the lifecycle table (milestone R-D of task #420, plan #366 decision 7).
//  - quiet states never push: working, queued, awaiting, backlog, going live (a machine owns the stage, no ask);
//    only a failure or a manual step in such a state does, because that is the owner's turn again.
//  - going live and live push only when the person asked: the per-user setting `notify_live` (default off).
//  - budget events (money limit, Actions budget) always push, and say what is paused, what is spent and what to do.
// Pure. `Strict` ("show autopilot steps") still sends everything, as before.
import { STATE_INFO, infoFor, type LifecycleState } from './lifecycle.js';

/** A stage the owner has nothing to do in: the table says a machine owns it and asks nothing (or it is parked / waiting on tasks). */
export function isQuietState(state: string | null | undefined): boolean {
  if (!state) return false;
  const i = infoFor(state);
  if (!i) return false; // an unknown state needs the owner, never quiet
  return i.ask === null && (i.owner === 'machine' || state === 'awaiting' || state === 'backlog');
}

export interface PushInput {
  /** What the call site asked for (before the table). */
  wanted: boolean;
  strict: boolean;
  kind: string;
  /** The task's state when the push goes out; null for events with no task (budget). */
  state: string | null;
  prodState?: string | null;
  notifyLive: boolean;
  budget?: boolean;
  quietByDefault?: boolean;
  /** The push the older class settings (notifyprefs.ts) would send. */
  legacy: boolean;
}

export type PushWhy = 'budget' | 'strict' | 'not wanted' | 'quiet by default' | 'live: asked for' | 'live: not asked for' | 'quiet state' | 'owner turn' | 'class';

const OWNER_TURN_KINDS = new Set(['failed', 'manual']);

export function decidePush(i: PushInput): { push: boolean; why: PushWhy } {
  if (i.budget) return { push: true, why: 'budget' };
  if (i.strict) return { push: true, why: 'strict' };
  if (!i.wanted) return { push: false, why: 'not wanted' };
  if (i.quietByDefault) return { push: false, why: 'quiet by default' };
  const live = i.kind === 'live' || (i.state === 'merged' && i.prodState === 'live');
  if (live) return i.notifyLive ? { push: true, why: 'live: asked for' } : { push: false, why: 'live: not asked for' };
  if (OWNER_TURN_KINDS.has(i.kind)) return { push: true, why: 'owner turn' };
  if (isQuietState(i.state)) return { push: false, why: 'quiet state' };
  return { push: i.legacy, why: 'class' };
}

export const QUIET_STATES: LifecycleState[] = (Object.keys(STATE_INFO) as LifecycleState[]).filter(isQuietState);

// ---- Budget events ------------------------------------------------------------------------------------------------------

export interface BudgetNote { status: string; summary: string; action: string }

/** A budget push must say what is paused, how much is spent and what to do. Used by the tests over every alert the code can make. */
export function budgetNoteIssues(n: BudgetNote): string[] {
  const out: string[] = [];
  if (!/\$|%|runs out/i.test(n.summary)) out.push('does not say how much is spent');
  if (!n.action.trim()) out.push('has no next step');
  if (!n.status.trim()) out.push('has no status');
  return out;
}
