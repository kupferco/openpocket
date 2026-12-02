// Live file tracking (OP #634, foundation of plan #614). Pure rules only: no database, no GitHub.
// A coding session declares the files it plans to touch (POST /hooks/files) and an edit hook reports
// each file it really edits (repo-relative paths, never contents). Overlaps between open tasks are
// recorded and shown, nothing more: no ordering, no pausing, no reaction. See
// docs/plans/614-live-file-tracking-for-parallel-tasks/plan.md.
import { neverAutoReason } from './neverauto.js';

export type FileSource = 'declared' | 'edit' | 'pr';
export type FileMode = 'set' | 'add';

export const MAX_FILES_PER_TASK = 200;
const MAX_PATH_LENGTH = 400;

// Lockfiles and generated files are never tracked: they conflict all the time and say nothing about intent
// (the same ones the mechanical resolver in resolver-script.ts handles itself).
const IGNORED = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum)$/,
  /^docs\/screenshots\//,
];

export interface CleanedPaths {
  paths: string[];
  rejected: string[];   // not a repo-relative path (absolute, "..", empty, too long)
  ignored: string[];    // lockfiles and generated files
  truncated: boolean;   // more than the cap
}

// One path: repo-relative, forward slashes, no "..", no absolute. "dir/" stays a directory (a prefix).
// Returns null for anything that is not a usable path; `ignored` for lockfiles and generated files.
export function cleanPath(raw: unknown): { path: string } | { ignored: string } | null {
  if (typeof raw !== 'string') return null;
  let p = raw.trim();
  if (!p || p.length > MAX_PATH_LENGTH || p.includes('\0') || p.includes('\\')) return null;
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return null;
  const dir = p.endsWith('/');
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  if (!parts.length || parts.includes('..')) return null;
  p = parts.join('/') + (dir ? '/' : '');
  // OP #693 D: a whole folder ("apps/") says nothing about intent and made every task overlap every other. Only files count.
  if (dir) return { ignored: p };
  if (IGNORED.some((re) => re.test(p))) return { ignored: p };
  return { path: p };
}

export function cleanPaths(raw: unknown[], cap = MAX_FILES_PER_TASK): CleanedPaths {
  const out: CleanedPaths = { paths: [], rejected: [], ignored: [], truncated: false };
  const seen = new Set<string>();
  for (const r of raw) {
    const c = cleanPath(r);
    if (!c) { out.rejected.push(String(r).slice(0, 100)); continue; }
    if ('ignored' in c) { out.ignored.push(c.ignored); continue; }
    if (seen.has(c.path)) continue;
    if (out.paths.length >= cap) { out.truncated = true; continue; }
    seen.add(c.path);
    out.paths.push(c.path);
  }
  return out;
}

// The edit hook sends the absolute path of the file; the repo-relative form is what is kept.
// `root` is the checkout folder. A path outside it gives null.
export function relativeTo(root: string, file: string): string | null {
  const r = root.replace(/\/+$/, '');
  if (!file.startsWith('/')) return file;
  return file.startsWith(r + '/') ? file.slice(r.length + 1) : null;
}

// Two paths touch the same place only when they are the same file. A folder entry (old rows, "dir/") never overlaps
// anything: it is a guess, not a file (OP #693 D).
export function pathsOverlap(a: string, b: string): boolean {
  if (a.endsWith('/') || b.endsWith('/')) return false;
  return a === b;
}

// The never-mechanical list (schema, migrations, auth, secrets, deploy config) stays fixed in code for now: the same
// list the resolver uses (neverauto.ts). Later it moves into the business rules table or the project contract.
export function neverMechanical(path: string): string | null {
  return neverAutoReason(path);
}

export function neverMechanicalIn(paths: string[]): { path: string; why: string }[] {
  const out: { path: string; why: string }[] = [];
  for (const p of paths) {
    const why = neverMechanical(p);
    if (why) out.push({ path: p, why });
  }
  return out;
}

// Which tasks hold their files: everything open, until the task is Live, Closed or Paused (Q7). That includes
// Ready tasks and merged-but-not-live ones with no run going. Not started (backlog, awaiting), failed and
// finished-without-changes tasks hold nothing, as the heads-up has always done.
const HOLDING = new Set(['awaiting_push', 'queued', 'working', 'pr_open', 'preview_ready', 'on_staging', 'prod_queued', 'prod_skipped']);
export function holdsFiles(t: { state: string; prodState?: string | null }): boolean {
  if (t.state === 'merged') return t.prodState !== 'live';
  return HOLDING.has(t.state);
}

export interface FileRow { path: string; source: FileSource; releasedAt?: string | null }

// What a task is working on: the files it declared and edited. Without any of those (nothing reported), the
// pull request's changed files, exactly as before. `from` says which, for the card ("from the PR (not reported)").
// OP #693 D: when the PR's diff is known its files are added to what was reported, so the list follows the PR as it
// changes; folder entries from older rows are dropped.
export function effectiveFiles(rows: FileRow[], prFiles: string[] | null | undefined): { paths: string[]; from: 'reported' | 'pr' | 'none' } {
  const live = rows.filter((r) => !r.releasedAt && r.source !== 'pr' && !r.path.endsWith('/'));
  const pr = cleanPaths(prFiles ?? []).paths;
  if (live.length) return { paths: [...new Set([...live.map((r) => r.path), ...pr])], from: 'reported' };
  return pr.length ? { paths: pr, from: 'pr' } : { paths: [], from: 'none' };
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

// The "Working on" line for later display work: first five files and "and N more".
export function workingOn(paths: string[], max = 5): string {
  if (!paths.length) return '';
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown;
}

// What a report does to the stored list. `set` replaces the declared files (edited ones stay: they are the truth),
// `add` only adds. A path both declared and edited counts as edited. Never more than the cap per task.
export interface StoredFile { path: string; source: FileSource }
export function applyReport(current: StoredFile[], incoming: string[], mode: FileMode, source: Exclude<FileSource, 'pr'>, cap = MAX_FILES_PER_TASK): { files: StoredFile[]; added: string[]; truncated: boolean } {
  const byPath = new Map(current.map((f) => [f.path, f.source] as const));
  if (mode === 'set' && source === 'declared') for (const [p, s] of [...byPath]) if (s === 'declared') byPath.delete(p);
  const added: string[] = [];
  let truncated = false;
  for (const p of incoming) {
    const had = byPath.get(p);
    if (had === undefined) {
      if (byPath.size >= cap) { truncated = true; continue; }
      byPath.set(p, source);
      added.push(p);
    } else if (source === 'edit') byPath.set(p, 'edit');
  }
  return { files: [...byPath].map(([path, s]) => ({ path, source: s })), added, truncated };
}
