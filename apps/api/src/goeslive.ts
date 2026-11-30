import { idRef } from './taskref.js';
import { refOrId } from './taskref.js';
// "Goes live with": a merged task whose production deploy failed waits for the task that fixes it.
// When the fix is Live the original is Live too (the fix builds on main, so it contains the original's
// merge); when the fix fails, is closed or archived the link is dropped and the original needs the owner again.
import { checkAfter, type BlockerView } from './deployafter.js';

export type GoesLiveResult = { kind: 'live' } | { kind: 'waiting' } | { kind: 'dropped'; why: string };

export const goesLiveLine = (fixId: number): string => `Goes live with ${idRef(fixId)}`;

// Why a task can't be linked to a fixing task, or null.
export function cannotGoLiveWith(t: { id: number; state: string; prodState: string | null; projectId: number }, fix: { id: number; projectId: number } | null, fixId: number): string | null {
  if (!fix) return `There's no task ${idRef(fixId)}.`;
  if (fix.id === t.id) return `${refOrId(t)} can't go live with itself.`;
  if (fix.projectId !== t.projectId) return `${idRef(fixId)} is in another project.`;
  if (t.state !== 'merged' || t.prodState !== 'failed') return `${refOrId(t)} is not a merged task whose production deploy failed.`;
  return null;
}

// A fix that is still being worked on, or is on its way to prod, is waiting; checkAfter decides the ends.
export function checkGoesLive(fixId: number, fix: BlockerView | null): GoesLiveResult {
  const r = checkAfter(fixId, fix);
  if (r.kind === 'met') return { kind: 'live' };
  if (r.kind === 'blocked') return { kind: 'dropped', why: r.why };
  return { kind: 'waiting' };
}

export const goesLiveDroppedNote = (why: string): string => `The fix did not go live: ${why}. The production deploy of this task is still failed.`;
