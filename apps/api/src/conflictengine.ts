// The conflict engine (OP #756, part 1 of plan #752). ONE place that answers "do these tasks touch the same files, and
// may this one run now?". Pure rules: no database, no GitHub. The wire file (conflictenginewire.ts) loads the file sets.
//
// Scope: the engine works inside one project, never across projects or orgs. Every question carries a Scope and a
// FileSet of another scope is ignored (`sameScope`), so a verdict, a hold or a note never names another org's task.
// Inputs are declared, edited and PR files only (no guessing from the brief); a task that reported no files holds
// nothing ("files not reported", unknown means free). Every shared file counts the same in this slice.
import { idRef } from './taskref.js';

export interface Scope { orgId: number; projectId: number }
export const scopeKey = (s: Scope): string => `${s.orgId}:${s.projectId}`;
export const sameScope = (a: Scope, b: Scope): boolean => a.orgId === b.orgId && a.projectId === b.projectId;

export type FileSetSource = 'edited' | 'declared' | 'pr' | 'none';
export interface FileSet extends Scope {
  subject: { kind: 'task' | 'feature'; id: number };
  paths: string[];
  source: FileSetSource;
}

// Two paths touch the same place only when they are the same file. A folder entry ("dir/") never overlaps anything:
// it is a guess, not a file (OP #693 D). The only place this rule lives.
export function pathsOverlap(a: string, b: string): boolean {
  if (a.endsWith('/') || b.endsWith('/')) return false;
  return a === b;
}

export interface TrackedTask { id: number; files: string[] }
export interface Overlap { taskId: number; shared: string[] }

// Other tasks that share files with `mine`, lowest task number first. A path in `shared` is the one of `mine`.
export function overlapsOf(mine: string[], others: TrackedTask[]): Overlap[] {
  if (!mine.length) return [];
  const out: Overlap[] = [];
  for (const o of others) {
    const shared = mine.filter((m) => o.files.some((f) => pathsOverlap(m, f)));
    if (shared.length) out.push({ taskId: o.id, shared });
  }
  return out.sort((a, b) => a.taskId - b.taskId);
}

const fileList = (files: string[]): string => `${files.slice(0, 2).join(', ')}${files.length > 2 ? ` and ${files.length - 2} more` : ''}`;
const who = (ids: number[]): string => {
  const names = ids.map((i) => idRef(i));
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

// "Touches files that OP-5 is also changing (a.ts)." The heads-up on the card.
export function overlapText(hits: Overlap[]): string | null {
  if (!hits.length) return null;
  const ids = hits.map((h) => h.taskId);
  const all = [...new Set(hits.flatMap((h) => h.shared))];
  return `Touches files that ${ids.length === 1 ? `${who(ids)} is` : `${who(ids)} are`} also changing (${fileList(all)}).`;
}

export interface ConflictOther { id: number; files: string[]; state: string }

// "Conflicts with OP-9 (merged), in b.ts": after GitHub reports a conflict, the other tasks that changed the same
// files. Merged ones first, they are the likely cause. Null when none is known.
export function conflictsText(mine: string[], others: ConflictOther[]): string | null {
  const hits = others.map((o) => ({ ...o, shared: mine.filter((m) => o.files.some((f) => pathsOverlap(m, f))) })).filter((o) => o.shared.length > 0)
    .sort((a, b) => Number(b.state === 'merged') - Number(a.state === 'merged') || b.id - a.id).slice(0, 3);
  if (!hits.length) return null;
  const word = (s: string) => (s === 'merged' ? 'merged' : s === 'on_staging' ? 'on staging' : 'still open');
  return 'Conflicts with ' + hits.map((h) => `${idRef(h.id)} (${word(h.state)}), in ${fileList(h.shared)}`).join('; ') + '.';
}

// ---- the hold at task start ----

// A task of the project as the engine sees it. `files` are what the task reported or has on its PR; empty = not reported.
export interface TaskFiles extends Scope {
  id: number;
  featureId: number | null;
  files: string[];
  // Running or about to run (queued, working, or an awaiting task that is ready): see serial.ts `isActive`.
  active: boolean;
  // Planning and diagnosis tasks touch no code: they hold nothing and are never held.
  codeTask: boolean;
}

export const MAX_FILE_HOLDS = 3;

export type Verdict =
  | { kind: 'free'; notReported: number[] }
  | { kind: 'hold'; until: number[]; files: string[]; reason: string };

// May `me` start now? It is held while an EARLIER task (lower number, so there is never a loop) of the SAME feature is active
// and shares a file with it. Features themselves are never ordered here. Unknown (no files reported) never holds anything.
// The hold ends when the earlier task is approved into the feature (or closed, failed, paused): see checkAwaitingTask.
export function taskVerdict(me: TaskFiles, peers: TaskFiles[]): Verdict {
  const free: Verdict = { kind: 'free', notReported: [] };
  if (!me.codeTask || me.featureId == null) return free;
  const mates = peers.filter((p) => sameScope(p, me) && p.id !== me.id && p.codeTask && p.featureId === me.featureId && p.active);
  const notReported = mates.filter((p) => p.id < me.id && !p.files.length).map((p) => p.id).sort((a, b) => a - b);
  const earlier = mates.filter((p) => p.id < me.id && p.files.length);
  const hits = overlapsOf(me.files, earlier.map((p) => ({ id: p.id, files: p.files }))).slice(0, MAX_FILE_HOLDS);
  if (!hits.length) return { kind: 'free', notReported };
  const ids = hits.map((h) => h.taskId);
  const files = [...new Set(hits.flatMap((h) => h.shared))];
  return {
    kind: 'hold', until: ids, files,
    reason: `Held: ${who(ids)} ${ids.length === 1 ? 'is' : 'are'} changing the same ${files.length === 1 ? 'file' : 'files'} (${fileList(files)}). It starts when ${ids.length === 1 ? 'that task is' : 'those tasks are'} approved into the feature, so it builds on the finished work.`,
  };
}

// "OP-5 has not reported its files yet", shown when nothing could be compared. Null when there is nothing to say.
export function notReportedText(v: Verdict): string | null {
  if (v.kind !== 'free' || !v.notReported.length) return null;
  return `Files not reported by ${who(v.notReported)}, so nothing waits for ${v.notReported.length === 1 ? 'it' : 'them'}.`;
}
