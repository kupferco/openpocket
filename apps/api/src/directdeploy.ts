import { idRef } from './taskref.js';
// Direct deploy, train off (OP #648, part 2 of plan #645). Pure rules, no I/O.
//
// With the project setting `train_enabled` off (the default) an approved task merges straight to prod through the same merge
// step the train uses, as a batch of one. Rules from the owner's answers:
//  - Several approved at once deploy in turn, one deploy each (a feature is the way to ship tasks together).
//  - Latest merge wins: a new task merging while a CODE deploy runs stops that deploy; the new one ships everything on main.
//  - A database or workflow deploy is never stopped midway: it finishes first and the next one starts after it.
//    (Database changes ride the same workflow run as the code in Cloud Run apps, so "heavy" is decided by task kind
//    (database/workflow), the same gate `heavyDeployBlockers` already uses. On Vercel apps Neon is applied by `promote`.)
//  - Switching the train on or off is refused while any batch is in flight or has people on board.

export type BatchPhase = 'open' | 'departing' | 'merging' | 'deploying' | 'stalled';

export interface InFlightBatch {
  id: number;
  phase: BatchPhase;
  /** Tasks on board (live members) or merged and not yet live. */
  tasks: { id: number; heavy: boolean }[];
}

export type DirectPlan =
  | { action: 'go' }
  // Wait in turn: the task is held with "deploy after" these tasks.
  | { action: 'wait'; ids: number[]; why: string }
  // Stop these code deploys (their batches are released, their tasks go Live with the newer deploy from main), then go.
  | { action: 'supersede'; batchIds: number[]; ids: number[] };

const ids = (b: InFlightBatch[]): number[] => [...new Set(b.flatMap((x) => x.tasks.map((t) => t.id)))].sort((a, c) => a - c);

export function directPlan(me: { id: number; heavy: boolean }, inflight: InFlightBatch[]): DirectPlan {
  const others = inflight.map((b) => ({ ...b, tasks: b.tasks.filter((t) => t.id !== me.id) })).filter((b) => b.tasks.length > 0);
  if (others.length === 0) return { action: 'go' };
  // Not yet merged (still on board, leaving or merging): in turn.
  const notMerged = others.filter((b) => b.phase !== 'deploying' && b.phase !== 'stalled');
  if (notMerged.length) return { action: 'wait', ids: ids(notMerged), why: 'Another task is going to prod right now; deploys go one at a time.' };
  // Merged and deploying. A database or workflow deploy finishes first; so does anything when this one is heavy.
  const heavyOut = others.some((b) => b.tasks.some((t) => t.heavy));
  if (heavyOut) return { action: 'wait', ids: ids(others), why: 'A database or workflow deploy is running and is never stopped midway.' };
  if (me.heavy) return { action: 'wait', ids: ids(others), why: 'A database or workflow deploy waits for the code deploy in progress to finish.' };
  return { action: 'supersede', batchIds: others.map((b) => b.id), ids: ids(others) };
}

/** Why the switch can not be flipped now, or null. */
export function switchBlock(batches: { id: number; status: string; members: number }[]): string | null {
  const busy = batches.find((b) => ['departing', 'merging', 'deploying', 'stalled'].includes(b.status));
  if (busy) return `A prod deploy is in flight (batch ${busy.id}, ${busy.status}). Switch the train after it is live, or release it first.`;
  const open = batches.find((b) => b.status === 'open' && b.members > 0);
  if (open) return `Tasks are waiting on the prod train (batch ${open.id}). Switch the train after they are live.`;
  return null;
}

export const SUPERSEDED_NOTE = (byTask: number): string => `A newer deploy (task #${byTask}) replaced this one; it goes live with it.`;
export const WAITING_TURN_NOTE = (ids: number[]): string => `Waiting for ${ids.map((i) => `${idRef(i)}`).join(', ')} to go live; deploys go one at a time.`;
