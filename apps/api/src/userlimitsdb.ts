// Database side of the per-user limits (OP T18): reads limits from instance_settings, counts usage,
// enforces at the entry points. Single mode never reaches a limit.
import { pool } from './db.js';
import { config } from './config.js';
import {
  INSTANCE_KEY, LimitError, RateWindow, checkBrief, checkProdDeploy, checkProject, checkRun, checkStart, cleanOverride, mcpRateMessage,
  monthOf, monthlyHint, resolveLimits, userKey, type Counts, type UserLimits,
} from './userlimits.js';

const limited = () => config.mode === 'multi';

async function row(key: string): Promise<unknown> {
  const r = await pool.query(`SELECT value FROM instance_settings WHERE key = $1`, [key]);
  return r.rows[0]?.value;
}

export async function getLimits(userId: number): Promise<UserLimits> {
  return resolveLimits(await row(INSTANCE_KEY), await row(userKey(userId)));
}

export async function getInstanceLimits(): Promise<UserLimits> {
  return resolveLimits(await row(INSTANCE_KEY));
}

// Admin: merge new numbers into the instance row (userId null) or one user's override. Returns the result.
export async function setLimits(userId: number | null, patch: unknown): Promise<UserLimits> {
  const key = userId === null ? INSTANCE_KEY : userKey(userId);
  const next = { ...cleanOverride(await row(key)), ...cleanOverride(patch) };
  await pool.query(
    `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(next)],
  );
  return userId === null ? resolveLimits(next) : getLimits(userId);
}


export async function countsFor(userId: number, now = new Date()): Promise<Counts> {
  const q = async (sql: string, v: unknown[] = [userId]) => Number((await pool.query(sql, v)).rows[0]?.n ?? 0);
  return {
    projects: await q(`SELECT count(*) AS n FROM projects WHERE user_id = $1`),
    runningRuns: await q(`SELECT count(*) AS n FROM tasks WHERE user_id = $1 AND run_active = TRUE`),
    tasksToday: await q(`SELECT count(*) AS n FROM tasks WHERE user_id = $1 AND state <> 'backlog' AND created_at > $2`, [userId, new Date(now.getTime() - 86_400_000)]),
    backlog: await q(`SELECT count(*) AS n FROM tasks WHERE user_id = $1 AND state = 'backlog'`),
    openTasks: await q(`SELECT count(*) AS n FROM tasks WHERE user_id = $1 AND state NOT IN ('merged','closed','no_changes','stopped','backlog') AND archive_override IS DISTINCT FROM 'archived'`),
    prodDeploysLastHour: await q(`SELECT count(*) AS n FROM task_rounds WHERE user_id = $1 AND kind = 'prod' AND started_at > $2`, [userId, new Date(now.getTime() - 3_600_000)]),
    monthlyTasks: await q(`SELECT COALESCE(sum(tasks_started), 0) AS n FROM usage WHERE user_id = $1 AND month = $2`, [userId, monthOf(now)]),
  };
}

export async function enforceProject(userId: number): Promise<void> {
  if (!limited()) return;
  const msg = checkProject(await countsFor(userId), await getLimits(userId));
  if (msg) throw new LimitError('projects', msg);
}

// Before a task is created. `backlog` tasks count against the backlog, not the daily/monthly start.
export async function enforceStart(userId: number, brief: string, backlog: boolean, now = new Date()): Promise<void> {
  if (!limited()) return;
  const l = await getLimits(userId);
  const tooLong = checkBrief(brief, l);
  if (tooLong) throw new LimitError('brief_length', tooLong);
  const c = await countsFor(userId, now);
  const hit = checkStart(backlog ? { ...c, monthlyTasks: 0, tasksToday: 0 } : c, l, { backlog });
  if (hit) throw new LimitError(hit.name, hit.message);
}

// Counts a task as started this month (once per task start; backlog tasks count when they really start).
export async function recordStarted(userId: number, now = new Date()): Promise<void> {
  await pool.query(
    `INSERT INTO usage (user_id, month, tasks_started) VALUES ($1, $2, 1)
     ON CONFLICT (user_id, month) DO UPDATE SET tasks_started = usage.tasks_started + 1`,
    [userId, monthOf(now)],
  );
}

// The run limit: null means a run may start now.
export async function runBlocked(userId: number): Promise<string | null> {
  if (!limited()) return null;
  return checkRun(await countsFor(userId), await getLimits(userId));
}

export async function enforceProdDeploy(userId: number): Promise<void> {
  if (!limited()) return;
  const msg = checkProdDeploy(await countsFor(userId), await getLimits(userId));
  if (msg) throw new LimitError('prod_deploys', msg);
}

// For the owner: where they are against the monthly cap, with the 80% hint. Single mode: no cap.
export async function monthlyStatus(userId: number, now = new Date()) {
  if (!limited()) return { capped: false as const };
  const l = await getLimits(userId);
  const used = (await countsFor(userId, now)).monthlyTasks;
  return { capped: true as const, used, limit: l.monthlyTasks, hint: monthlyHint(used, l) };
}

const mcpWindow = new RateWindow();
export async function mcpBlocked(userId: number): Promise<string | null> {
  if (!limited()) return null;
  const l = await getLimits(userId);
  const wait = mcpWindow.take(userId, l.mcpPerMinute);
  return wait === null ? null : mcpRateMessage(l.mcpPerMinute, wait);
}

