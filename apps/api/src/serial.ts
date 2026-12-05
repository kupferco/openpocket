import { idRef } from './taskref.js';
// One-at-a-time task kinds (plan-conflict-strategy part 5). Pure, so the service,
// the card note and the tests agree.
//  - database and workflow tasks run one at a time per project: a new one waits until
//    the previous one of those kinds is Live (after_live).
//  - an "exclusive" task (big rename, move or reformat) runs alone: it waits for every
//    other open task, and every task started meanwhile waits for it. One tap overrides.
//  - preview, review and planning tasks run in parallel; no file-level locking.
import type { Kind } from './kind.js';
import { GATES, isHeavy, heavyWord, isOpenState, isActiveState } from './gates.js';
import type { Dep } from './deps.js';

export const EXCLUSIVE_FILE_LIMIT = GATES.exclusive.fileLimit;

const EXCLUSIVE_WORDS = GATES.exclusive.words;

// Does the brief ask for a rename, move or reformat across the project?
export const briefSaysExclusive = (brief: string): boolean => EXCLUSIVE_WORDS.test(brief);

export const tooManyFiles = (n: number): boolean => n > EXCLUSIVE_FILE_LIMIT;

export interface Peer {
  id: number;
  state: string;
  prodState?: string | null;
  kind: Kind | null;
  kindAlso: Kind[];
  exclusive: boolean;
  taskType?: string;
  archived?: boolean;
  // Awaiting only: every dependency is met, so it is about to start.
  ready?: boolean;
}

// Still on its way: not Live, closed, failed for good, empty or archived. Backlog tasks have not started. (The lifecycle table says which.)
export function isOpen(p: Peer): boolean {
  return !p.archived && isOpenState(p.state, p.prodState);
}

// Actually running or about to run: agent work (queued, working), a deploy in progress, or an Awaiting task
// that is itself ready to start (`ready`). Never backlog, never-started, Needs-action or plan-only tasks.
export function isActive(p: Peer): boolean {
  if (!isOpen(p)) return false;
  if (isActiveState(p.state)) return true;
  return p.state === 'awaiting' && p.ready === true;
}

// More automatic waits than this add none: the owner is told instead.
export const MAX_AUTO_WAITS = GATES.exclusive.maxAutoWaits;

export interface Subject { id: number | null; kind: Kind | null; kindAlso: Kind[]; exclusive: boolean }


export interface AutoWait { deps: Dep[]; reason: string | null; notice?: string | null }

const list = (ids: number[]): string => ids.map((i) => `${idRef(i)}`).join(', ');
const auto = (ids: number[]): Dep[] => ids.map((taskId) => ({ taskId, criterion: 'after_live' as const, auto: true }));

// What a task about to start has to wait for. Empty when it may run in parallel.
export function autoWait(me: Subject, peers: Peer[]): AutoWait {
  const active = peers.filter((p) => p.id !== me.id && isActive(p));
  // A running exclusive task holds everything back (one line, the first one running).
  const lock = active.filter((p) => p.exclusive).sort((a, b) => a.id - b.id)[0];
  if (lock) return { deps: auto([lock.id]), reason: `Waits for ${idRef(lock.id)} because it is a big rename or move running alone.` };
  if (me.exclusive) {
    const ids = active.filter((p) => p.kind !== 'planning' && p.taskType !== 'planning').map((p) => p.id).sort((a, b) => a - b);
    if (ids.length > MAX_AUTO_WAITS) return { deps: [], reason: null, notice: `This is a big rename or move, but ${ids.length} tasks are running (${list(ids.slice(0, 5))}${ids.length > 5 ? ', ...' : ''}), so no waits were added and it starts now. Use "Run after…" if it should wait.` };
    if (ids.length) return { deps: auto(ids), reason: `Waits for ${list(ids)} because this is a big rename or move running alone.` };
    return { deps: [], reason: null };
  }
  if (me.kind && isHeavy({ kind: me.kind, kindAlso: me.kindAlso })) {
    // Only the one database/workflow task in progress, not every open one.
    const cur = active.filter((p) => p.kind && isHeavy({ kind: p.kind, kindAlso: p.kindAlso })).sort((a, b) => a.id - b.id)[0];
    if (cur) return { deps: auto([cur.id]), reason: `Waits for ${idRef(cur.id)} because ${heavyWord(me.kind, me.kindAlso)} changes run one at a time.` };
  }
  return { deps: [], reason: null };
}

// Merges what the owner chose with what the rule adds. The owner's own dependencies stay.
export function mergeDeps(own: Dep[], auto: Dep[]): Dep[] {
  const seen = new Set(own.map((d) => d.taskId));
  return [...own, ...auto.filter((d) => !seen.has(d.taskId))];
}

// Plain reason for the card and task_status while a task waits.
export function waitingReason(deps: Dep[], autoReason: string | null): string | null {
  if (!deps.length) return null;
  if (autoReason && deps.every((d) => d.auto)) return autoReason;
  return null;
}
