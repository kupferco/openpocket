import { idRef } from './taskref.js';
// Moving a project to another repository (OP #652, part 2 of plan #650). Pure rules; the wiring is in projectmovewire.ts.

export interface RepoRef { owner: string; name: string }

/** "owner/name" or a github.com URL, to a repo reference. Throws a plain sentence when it is neither. */
export function parseRepoRef(input: string): RepoRef {
  const s = String(input ?? '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const m = s.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/);
  if (!m) throw new Error('Name the new repository as owner/name, for example acme/shop.');
  return { owner: m[1]!, name: m[2]! };
}

export const repoKey = (r: RepoRef): string => `${r.owner}/${r.name}`;
export const sameRepo = (a: RepoRef, b: RepoRef): boolean => repoKey(a).toLowerCase() === repoKey(b).toLowerCase();

/** The old repo goes on the list once, newest last; the new one never stays on it. */
export function addPreviousRepo(list: string[], old: RepoRef, next: RepoRef): string[] {
  const keep = list.filter((k) => k.toLowerCase() !== repoKey(old).toLowerCase() && k.toLowerCase() !== repoKey(next).toLowerCase());
  return [...keep, repoKey(old)];
}

export interface MoveTask { id: number; ref?: string | null; number?: number | null; state: string; prodState?: string | null; runActive?: boolean }

// Only these tasks hold nothing running: waiting for the owner, finished, parked, or closed.
const IDLE = new Set(['backlog', 'pr_open', 'preview_ready', 'closed', 'failed', 'no_changes', 'stopped', 'prod_skipped']);

/** Why a task stops the move, or null when it does not. Running, queued, awaiting, prod_queued, merged but not Live. */
export function taskBlocker(t: MoveTask): string | null {
  if (t.state === 'merged') return t.prodState === 'live' ? null : 'is merged but not live yet';
  if (t.runActive) return 'has a run going';
  if (IDLE.has(t.state)) return null;
  if (t.state === 'awaiting' || t.state === 'awaiting_push') return 'is waiting for another task';
  if (t.state === 'queued') return 'is queued to run';
  if (t.state === 'working') return 'is running';
  if (t.state === 'prod_queued') return 'is queued for production';
  if (t.state === 'on_staging') return 'is on staging';
  return `is ${t.state}`;
}

/** One line per task in the way; empty when the project may move. */
export function moveBlockers(tasks: MoveTask[]): string[] {
  return tasks.flatMap((t) => {
    const why = taskBlocker(t);
    return why ? [`${t.ref ?? idRef(t.id)} ${why}`] : [];
  });
}

export function refusalText(lines: string[]): string {
  const shown = lines.slice(0, 8).join('; ');
  return `Not moved: ${lines.length} task${lines.length === 1 ? '' : 's'} still in flight (${shown}${lines.length > 8 ? '; and more' : ''}). Let them finish, stop or close them, then try again.`;
}

export function historyLine(who: string, from: RepoRef, to: RepoRef): string {
  return `${who} moved the project from ${repoKey(from)} to ${repoKey(to)}. Older pull request links still point at ${repoKey(from)}.`;
}
