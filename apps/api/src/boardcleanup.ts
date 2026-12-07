// One framework-level reconcile for the board (OP #734, after OP #733). Idempotent: a second run finds nothing to do.
//  1. Tasks parked in the old Backlog (`backlog_prev_state` set) go back to the stage they came from: no task is "in the Backlog" any more.
//  2. A task that never started keeps the state `backlog`, which now means "not started": it is NOT in Needs action (OP #775: it belongs to the Backlog and comes
//     back to Needs action only when started), and its FEATURE is
//     Backlog when every task in it has not started (`featureIsBacklog`). Such a task without a feature gets one (`featureFor`).
//  3. Open (and, OP #775, closed) features with no task at all (not even a closed one) are deleted. Features with any task, and live or going-out ones, stay.
import { pool } from './db.js';
import { claimParked } from './repos/tasks.js';
import { deleteRelease, featureTaskFacts, removeTaskFromRelease, withBackfillLock } from './repos/releases.js';
import { featureFor, type EngineDeps } from './releaseengine.js';
import { featureIsFinished, taskIsGone } from './releases.js';
import { featureHasWork, featureIsBacklog } from './taskrules.js';
import { countReleaseTasks } from './repos/releases.js';
import { addRound } from './repos/rounds.js';

export interface CleanupFeature { id: number; title: string; state: string; tasks: number }
export interface CleanupTask { id: number; title: string; state: string; backlogPrevState: string | null; releaseId: number | null }
export interface CleanupPlan { deleteFeatures: CleanupFeature[]; restoreParked: CleanupTask[]; needFeature: CleanupTask[] }

/** Pure: what the reconcile would do. `tasks` on a feature counts every task row, closed or archived included. */
export function planCleanup(features: CleanupFeature[], tasks: CleanupTask[]): CleanupPlan {
  const backlog = tasks.filter((t) => t.state === 'backlog');
  return {
    restoreParked: backlog.filter((t) => !!t.backlogPrevState),
    needFeature: backlog.filter((t) => !t.backlogPrevState && t.releaseId === null),
    deleteFeatures: features.filter((f) => (f.state === 'open' || f.state === 'closed') && f.tasks === 0),
  };
}

export interface CleanupReport { deletedFeatures: string[]; movedTasks: string[]; featuresMade: string[]; detachedTasks: string[] }

export interface BoardFeature { title: string; state: string; tasksTotal: number; notStarted: number }
/** Pure (OP #743): where each feature sits on the Features table. Live is Live; the rest is Backlog (nothing started) or Active (real work). */
export function bucketFeatures(fs: BoardFeature[]): { live: string[]; backlog: string[]; active: string[] } {
  const out = { live: [] as string[], backlog: [] as string[], active: [] as string[] };
  for (const f of fs) {
    if (f.state === 'closed') continue;
    if (f.state === 'live') out.live.push(f.title);
    else if (featureHasWork(f) && !featureIsBacklog(f)) out.active.push(f.title);
    else out.backlog.push(f.title);
  }
  return out;
}

/** The current buckets, read from the database with the same counts the Features table uses. */
export async function boardBuckets(): Promise<ReturnType<typeof bucketFeatures>> {
  const { rows } = await pool.query(`SELECT id, title, state FROM releases ORDER BY id`);
  const counts = await countReleaseTasks(rows.map((r) => Number(r.id)));
  return bucketFeatures(rows.map((r) => {
    const c = counts.get(Number(r.id));
    return { title: r.title as string, state: r.state as string, tasksTotal: c?.total ?? 0, notStarted: c?.notStarted ?? 0 };
  }));
}

export async function reconcileBoard(deps: Pick<EngineDeps, 'git'> | null = null): Promise<CleanupReport> {
  const done = await withBackfillLock(async () => {
    const report: CleanupReport = { deletedFeatures: [], movedTasks: [], featuresMade: [], detachedTasks: [] };
    const taskRows = async (): Promise<CleanupTask[]> => (await pool.query(
      `SELECT id, title, state, backlog_prev_state, release_id FROM tasks WHERE state = 'backlog'`)).rows
      .map((r) => ({ id: Number(r.id), title: r.title as string, state: r.state as string, backlogPrevState: (r.backlog_prev_state as string | null) ?? null, releaseId: r.release_id === null ? null : Number(r.release_id) }));
    const first = planCleanup([], await taskRows());
    for (const t of first.restoreParked) {
      try {
        const prev = await claimParked(t.id);
        if (!prev) continue;
        await addRound({ taskId: t.id, kind: 'backlog', brief: 'Taken out of the backlog by the board cleanup', outcome: 'done', detail: `Back to ${prev}` });
        report.movedTasks.push(`${t.title} (back to ${prev})`);
      } catch (err) { console.error(`board cleanup: restoring task ${t.id} failed`, err); }
    }
    for (const t of first.needFeature) {
      try { await featureFor(t.id, null, null, deps); report.featuresMade.push(t.title); } catch (err) { console.error(`board cleanup: feature for task ${t.id} failed`, err); }
    }
    // OP #743: closed or archived tasks that never merged leave their feature first, so a feature they emptied is deleted in the same pass.
    await reopenWronglyClosedFeatures();
    report.detachedTasks = await detachStaleTasks();
    const { rows } = await pool.query(
      `SELECT r.id, r.title, r.state,
              (SELECT count(*) FROM release_tasks rt WHERE rt.release_id = r.id) + (SELECT count(*) FROM tasks t WHERE t.release_id = r.id) AS tasks
         FROM releases r`);
    const plan = planCleanup(rows.map((r) => ({ id: Number(r.id), title: r.title as string, state: r.state as string, tasks: Number(r.tasks) })), []);
    for (const f of plan.deleteFeatures) {
      try { if (await deleteRelease(f.id)) report.deletedFeatures.push(f.title); } catch (err) { console.error(`board cleanup: deleting feature ${f.id} failed`, err); }
    }
    return report;
  });
  return done ?? { deletedFeatures: [], movedTasks: [], featuresMade: [], detachedTasks: [] };
}

/**
 * OP #742: closed or archived tasks that never merged leave their feature (`taskIsGone`, releases.ts): they show as Stale and the
 * feature is truly empty. Idempotent. Returns the task titles detached.
 */
export async function detachStaleTasks(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT t.id, t.title, t.state, t.archive_override, rt.state AS place
       FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id`);
  const out: string[] = [];
  for (const r of rows) {
    if (!taskIsGone({ state: r.state as string, archiveOverride: r.archive_override as string | null }, r.place)) continue;
    try {
      await removeTaskFromRelease(Number(r.id));
      out.push(r.title as string);
    } catch (err) { console.error(`board cleanup: detaching task ${r.id} failed`, err); }
  }
  return out;
}

/** OP #764: closing a task takes it out of its feature in the same write (the sweep step stays as a safety net). Merged work stays. */
export async function detachClosedTask(taskId: number): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT t.state, t.archive_override, rt.state AS place FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id WHERE t.id = $1`, [taskId]);
  const r = rows[0];
  if (!r || !taskIsGone({ state: r.state as string, archiveOverride: r.archive_override as string | null }, r.place)) return false;
  await closeFinishedFeatures(); // a feature whose tasks are now all closed goes to the Archive as Closed, before the task leaves it
  await removeTaskFromRelease(taskId);
  return true;
}

/**
 * OP #764: an open feature whose task rows are all closed (or put away) and none merged is finished without shipping: it becomes
 * `closed`, which the Features Archive shows as Closed. Runs before the tasks are detached, so the feature still knows its tasks.
 */
export async function closeFinishedFeatures(): Promise<string[]> {
  // OP #778: judged on every task of the feature, through `release_tasks` and `tasks.release_id` alike (`featureTaskFacts`).
  const open = (await pool.query(`SELECT id FROM releases WHERE state = 'open'`)).rows.map((r) => Number(r.id));
  const facts = await featureTaskFacts(open);
  const out: string[] = [];
  for (const id of open) {
    if (!featureIsFinished(facts.get(id) ?? [])) continue;
    // The state is checked again in the write, and a task that joined since is checked once more, so nothing open is ever closed over.
    const { rows } = await pool.query(`UPDATE releases SET state = 'closed', updated_at = now() WHERE id = $1 AND state = 'open' RETURNING title`, [id]);
    if (rows[0]) {
      if (featureIsFinished((await featureTaskFacts([id])).get(id) ?? [])) out.push(rows[0].title as string);
      else await pool.query(`UPDATE releases SET state = 'open', updated_at = now() WHERE id = $1 AND state = 'closed'`, [id]);
    }
  }
  return out;
}

/** OP #778, one-off at start, idempotent: a feature that was closed while it still has a task that is not gone is open again. */
export async function reopenWronglyClosedFeatures(): Promise<string[]> {
  const closed = (await pool.query(`SELECT id, title FROM releases WHERE state = 'closed'`)).rows;
  const facts = await featureTaskFacts(closed.map((r) => Number(r.id)));
  const out: string[] = [];
  for (const r of closed) {
    const tasks = facts.get(Number(r.id)) ?? [];
    if (!tasks.some((t) => !taskIsGone(t, t.place ?? undefined))) continue;
    const { rowCount } = await pool.query(`UPDATE releases SET state = 'open', updated_at = now() WHERE id = $1 AND state = 'closed'`, [r.id]);
    if (rowCount) out.push(r.title as string);
  }
  return out;
}

/** SQL: a feature has a task by either link (release_tasks row or tasks.release_id). The one "tasks of a feature" test (OP #730, OP #775). */
const HAS_TASK_LINK = `(EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.release_id = r.id) OR EXISTS (SELECT 1 FROM tasks t WHERE t.release_id = r.id))`;

/**
 * An open or closed feature with no task by either link is deleted (as at start, now on every sweep). OP #775: closed ones too: the
 * old rule only looked at `open`, so a feature closed when its tasks left was kept forever, "Closed · No tasks yet" in the Archive.
 */
export async function deleteEmptyFeatures(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT r.id, r.title FROM releases r WHERE r.state IN ('open', 'closed') AND NOT ${HAS_TASK_LINK}`);
  const out: string[] = [];
  for (const r of rows) {
    try { if (await deleteRelease(Number(r.id))) out.push(r.title as string); } catch (err) { console.error(`board cleanup: deleting feature ${r.id} failed`, err); }
  }
  return out;
}

/**
 * OP #775: one truth for feature state. A `closed` feature that still has a task that is not gone (not started, running, waiting,
 * or merged into it) was closed wrongly: it opens again, so the Archive never labels live work Closed.
 */
export async function reopenWronglyClosedFeatures(): Promise<string[]> {
  const { rows } = await pool.query(
    `UPDATE releases r SET state = 'open', updated_at = now()
      WHERE r.state = 'closed'
        AND (EXISTS (SELECT 1 FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id
                      WHERE rt.release_id = r.id
                        AND NOT ((t.state = 'closed' OR t.archive_override = 'archived') AND t.state <> 'merged' AND rt.state <> 'in_feature'))
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.release_id = r.id
                      AND NOT EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.task_id = t.id)
                      AND NOT ((t.state = 'closed' OR t.archive_override = 'archived') AND t.state <> 'merged')))
      RETURNING r.title`);
  return rows.map((r) => r.title as string);
}

/** The sweep step: features with only closed tasks close, closed tasks leave, features left with nothing are deleted. */
export async function sweepStaleAndEmpty(): Promise<string[]> {
  const reopened = await reopenWronglyClosedFeatures();
  const closed = await closeFinishedFeatures();
  const detached = await detachStaleTasks();
  return [...reopened, ...closed, ...detached, ...(await deleteEmptyFeatures())];
}
