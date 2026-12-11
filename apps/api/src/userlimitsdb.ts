// Database side of the per-user limits (OP T18): reads limits from instance_settings, counts usage,
// enforces at the entry points. Single mode never reaches a limit.
import { pool } from './db.js';
import { config } from './config.js';
import {
  INSTANCE_KEY, KILL_KEY, LimitError, killMessage, orgKey, parseKill, signupRateMessage, warmRoom, type KillSwitch, RateWindow, checkBrief, checkProdDeploy, checkProject, checkRun, checkStart, cleanOverride, mcpRateMessage,
  monthOf, monthlyHint, resolveLimits, userKey, type Counts, type UserLimits,
} from './userlimits.js';

const limited = () => config.mode === 'multi';

async function row(key: string): Promise<unknown> {
  const r = await pool.query(`SELECT value FROM instance_settings WHERE key = $1`, [key]);
  return r.rows[0]?.value;
}

async function orgOf(userId: number): Promise<number | null> {
  const r = await pool.query(
    `SELECT COALESCE(u.default_org_id, (SELECT m.org_id FROM org_members m WHERE m.user_id = u.id AND m.status = 'active' ORDER BY m.id LIMIT 1)) AS org_id FROM users u WHERE u.id = $1`, [userId]);
  return r.rows[0]?.org_id ? Number(r.rows[0].org_id) : null;
}

export async function getLimits(userId: number): Promise<UserLimits> {
  const org = await orgOf(userId);
  return resolveLimits(await row(INSTANCE_KEY), await row(userKey(userId)), org ? await row(orgKey(org)) : undefined);
}

// Admin: merge numbers into one org's override row. Returns the instance numbers with the org's on top.
export async function setOrgLimits(orgId: number, patch: unknown): Promise<UserLimits> {
  const key = orgKey(orgId);
  const next = { ...cleanOverride(await row(key)), ...cleanOverride(patch) };
  await pool.query(
    `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(next)],
  );
  return resolveLimits(await row(INSTANCE_KEY), undefined, next);
}

// The kill switch: the KILL_SWITCH environment value or the stored row. Read at most every 5 seconds per instance.
let killCache: { at: number; k: KillSwitch } | null = null;
export async function getKillSwitch(now = Date.now()): Promise<KillSwitch> {
  if (process.env.KILL_SWITCH === '1') return { on: true, reason: 'set in the environment', since: null };
  if (killCache && now - killCache.at < 5000) return killCache.k;
  const k = parseKill(await row(KILL_KEY));
  killCache = { at: now, k };
  return k;
}
export async function setKillSwitch(on: boolean, reason: string): Promise<KillSwitch> {
  const k: KillSwitch = { on, reason: on ? reason.slice(0, 300) : '', since: on ? new Date().toISOString() : null };
  await pool.query(
    `INSERT INTO instance_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [KILL_KEY, JSON.stringify(k)]);
  killCache = null;
  return k;
}
async function enforceKill(): Promise<void> {
  const k = await getKillSwitch();
  if (k.on) throw new LimitError('kill_switch', killMessage(k));
}

// Sign-up rate limit per address, per hour. In memory like the MCP window; multi mode only.
const signupWindow = new RateWindow(3_600_000);
export async function signupBlocked(ip: string): Promise<string | null> {
  if (!limited()) return null;
  const limit = (await getInstanceLimits()).signupsPerHour;
  const wait = signupWindow.take(ip, limit);
  return wait === null ? null : signupRateMessage(limit, wait);
}

// Warm preview versions the user's other projects hold (preview_slots), for the per-user cap.
export async function warmRoomFor(userId: number, projectId: number): Promise<number | null> {
  if (!limited()) return null;
  const used = Number((await pool.query(
    `SELECT count(*) AS n FROM preview_slots s JOIN projects p ON p.id = s.project_id
      WHERE p.user_id = $1 AND s.project_id <> $2 AND s.state IN ('warm','starting')`, [userId, projectId])).rows[0]?.n ?? 0);
  return warmRoom(await getLimits(userId), used);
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

/** OP #787: has this user set their own Claude API key on Profile? (Only its last four characters are kept here.) */
export async function hasOwnKey(userId: number): Promise<boolean> {
  return ((await pool.query(`SELECT api_key_last4 FROM user_settings WHERE user_id = $1`, [userId])).rows[0]?.api_key_last4 ?? null) !== null;
}

export async function enforceProject(userId: number): Promise<void> {
  await enforceKill();
  if (!limited()) return;
  const msg = checkProject(await countsFor(userId), await getLimits(userId));
  if (msg) throw new LimitError('projects', msg);
}

// Before a task is created. `backlog` tasks count against the backlog, not the daily/monthly start.
export async function enforceStart(userId: number, brief: string, backlog: boolean, now = new Date()): Promise<void> {
  await enforceKill();
  if (!limited()) return;
  const l = await getLimits(userId);
  const tooLong = checkBrief(brief, l);
  if (tooLong) throw new LimitError('brief_length', tooLong);
  const c = await countsFor(userId, now);
  const hit = checkStart(backlog ? { ...c, monthlyTasks: 0, tasksToday: 0 } : c, l, { backlog, ownKey: await hasOwnKey(userId) });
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
  const k = await getKillSwitch();
  if (k.on) return killMessage(k);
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
  if (await hasOwnKey(userId)) return { capped: false as const };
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

