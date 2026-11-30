import { refOrId } from './taskref.js';
// The merge step of a prod batch, in request order. Pure: GitHub is passed in.

export interface BatchTask {
  id: number;
  title: string;
  prNumber: number;
  force: boolean;
}

// `pending`: checks still running when the wait ran out. Not a failure: the task stays approved and queued.
// `changed`: the branch got a new commit while it waited, so the approval no longer applies.
export type ChecksVerdict = { ok: true } | { ok: false; reason: string; kind?: 'pending' | 'changed' };

export interface BatchDeps {
  // Brings the task's branch up to date with main. 'conflict' = cannot.
  updateBranch: (t: BatchTask) => Promise<{ result: 'updated' | 'current' | 'conflict' | 'error'; message?: string }>;
  // Checks on the branch's current commit. After an update they must be waited for.
  checks: (t: BatchTask, afterUpdate: boolean) => Promise<ChecksVerdict>;
  merge: (t: BatchTask) => Promise<{ ok: boolean; message: string; sha?: string; alreadyMerged?: boolean }>;
}

export interface BatchResult {
  merged: { task: BatchTask; sha: string | undefined }[];
  skipped: { task: BatchTask; reason: string; kind?: 'changed' }[];
  // Checks still running: stays queued, merged later when they pass.
  deferred: { task: BatchTask; reason: string }[];
}

export const MERGE_RETRIES = 2;

// OP #628: right after OpenPocket's own update of the branch GitHub has not listed the new head's check run yet,
// so "no runs, nothing pending" looks like a pass and the PR merged at once: the run started for the new head was
// cancelled when the PR closed, and the prod push then ran the full check again from nothing. After an update an
// empty list is waited out for a short while (a project with no checks at all only pays that wait once).
export const RUN_APPEARS_MS = 90_000;
export const waitForRunToAppear = (afterUpdate: boolean, totalRuns: number, waitedMs: number): boolean =>
  afterUpdate && totalRuns === 0 && waitedMs < RUN_APPEARS_MS;

export async function processBatch(tasks: BatchTask[], deps: BatchDeps): Promise<BatchResult> {
  const out: BatchResult = { merged: [], skipped: [], deferred: [] };
  for (const task of tasks) {
    const skip = (reason: string) => out.skipped.push({ task, reason });
    const prev = out.merged.at(-1)?.task;
    const up = await deps.updateBranch(task);
    if (up.result === 'conflict') {
      skip(prev ? `Conflicted with ${refOrId(prev)} in the same batch` : 'Has merge conflicts with main');
      continue;
    }
    if (up.result === 'error') { skip(`Couldn't update the branch: ${up.message ?? 'GitHub refused'}`); continue; }
    const verdict = await deps.checks(task, up.result === 'updated');
    if (!verdict.ok && verdict.kind === 'pending') { out.deferred.push({ task, reason: verdict.reason }); continue; }
    if (!verdict.ok && verdict.kind === 'changed') { out.skipped.push({ task, reason: verdict.reason, kind: 'changed' }); continue; }
    if (!verdict.ok) {
      skip(up.result === 'updated' ? `Checks failed after updating with main: ${verdict.reason}` : verdict.reason);
      continue;
    }
    let m = await deps.merge(task);
    // A refusal where "update from main" finds nothing to update is GitHub catching up (it recomputes
    // mergeability a moment after a push): the merge is tried again, up to MERGE_RETRIES times.
    for (let n = 0; !m.ok && n < MERGE_RETRIES; n++) {
      const again = await deps.updateBranch(task);
      if (again.result !== 'current') break;
      m = await deps.merge(task);
    }
    if (!m.ok) { skip(`GitHub refused the merge: ${m.message}`); continue; }
    out.merged.push({ task, sha: m.sha });
  }
  return out;
}

// Which tasks a prod deploy report covers: the ones deployed for exactly that
// commit, or whose merge commit is contained in it. Only a real report counts.
export async function tasksCoveredBy<T extends { deploySha: string | null; prodMergeSha: string | null }>(
  waiting: T[],
  sha: string,
  contains: (merge: string, head: string) => Promise<boolean>,
): Promise<T[]> {
  const out: T[] = [];
  for (const t of waiting) {
    if (t.deploySha === sha) out.push(t);
    else if (t.prodMergeSha && (await contains(t.prodMergeSha, sha).catch(() => false))) out.push(t);
  }
  return out;
}

// "#14 Title: db/migrations/003.sql" for each task in a batch whose files change the database.
// One database-change approval covers all of them; this is what it lists.
export function migrationLines(tasks: { id: number; title: string; files: string[] }[]): string[] {
  const out: string[] = [];
  for (const t of tasks) {
    const db = t.files.filter((f) => /(^|\/)(migrations?|schema)\b|\.sql$/i.test(f));
    if (db.length) out.push(`${refOrId(t)} ${t.title}: ${db.join(', ')}`);
  }
  return out;
}

// Orders a batch to minimise conflicts: the task whose files overlap most with the others goes first
// (it lands on a clean main; the rest update against it one by one). Ties keep request order, so a
// batch with no overlap, or one task, stays exactly as requested. Only reorders what is already approved.
export function orderBatch<T extends { id: number }>(tasks: T[], files: Map<number, string[]>): T[] {
  if (tasks.length < 2) return tasks;
  const score = (t: T) => {
    const mine = new Set(files.get(t.id) ?? []);
    let n = 0;
    for (const o of tasks) {
      if (o.id === t.id) continue;
      for (const f of files.get(o.id) ?? []) if (mine.has(f)) n++;
    }
    return n;
  };
  return tasks
    .map((t, i) => ({ t, i, s: score(t) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.t);
}
