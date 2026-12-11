// Per-user limits and the monthly free cap (OP T18). Pure rules here; the database side is in
// userlimitsdb.ts. Every number is config: the defaults below, overridden for the whole instance in
// `instance_settings` (key `user_limits`) and per user (key `user_limits:<id>`, the admin override).
// Single mode has no limits at all. Every refusal is plain words and nothing is dropped silently.

export interface UserLimits {
  projects: number;
  concurrentRuns: number;
  tasksPerDay: number;
  backlog: number;
  prodDeploysPerHour: number;
  mcpPerMinute: number;
  openTasks: number;
  briefChars: number;
  progressPerTask: number;
  progressKeepDays: number;
  monthlyTasks: number;
  /** Preview versions one user keeps running on preview hosts, across all their projects. */
  warmSlots: number;
  /** Sign-up attempts one address may make per hour. */
  signupsPerHour: number;
}

export const DEFAULT_LIMITS: UserLimits = {
  projects: 5,
  concurrentRuns: 2,
  tasksPerDay: 20,
  backlog: 50,
  prodDeploysPerHour: 6,
  mcpPerMinute: 60,
  openTasks: 20,
  briefChars: 20000,
  progressPerTask: 500,
  progressKeepDays: 14,
  monthlyTasks: 100,
  warmSlots: 2,
  signupsPerHour: 10,
};

export const LIMIT_KEYS = Object.keys(DEFAULT_LIMITS) as (keyof UserLimits)[];
export const INSTANCE_KEY = 'user_limits';
export const userKey = (userId: number) => `user_limits:${userId}`;
export const orgKey = (orgId: number) => `user_limits:org:${orgId}`;
export const KILL_KEY = 'kill_switch';

// Keeps only known keys with whole numbers of at least 1 (0 would silently block everything).
export function cleanOverride(raw: unknown): Partial<UserLimits> {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out: Partial<UserLimits> = {};
  for (const k of LIMIT_KEYS) {
    const v = o[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1_000_000) out[k] = v;
  }
  return out;
}

// Defaults, then the instance row, then the org's row, then the user's own row (the most specific wins).
export function resolveLimits(instance?: unknown, user?: unknown, org?: unknown): UserLimits {
  return { ...DEFAULT_LIMITS, ...cleanOverride(instance), ...cleanOverride(org), ...cleanOverride(user) };
}

// The global kill switch: new work is refused while it is on, nothing already running is stopped.
export interface KillSwitch { on: boolean; reason: string; since: string | null }
export function parseKill(raw: unknown): KillSwitch {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return { on: o.on === true, reason: typeof o.reason === 'string' ? o.reason.slice(0, 300) : '', since: typeof o.since === 'string' ? o.since : null };
}
export const killMessage = (k: KillSwitch) =>
  `New work is paused on this instance${k.reason ? `: ${k.reason}` : ''}. Nothing was started. Try again later.`;

// Warm preview versions a user may still add on top of the ones their other projects already hold.
export function warmRoom(l: UserLimits, usedElsewhere: number): number {
  return Math.max(0, l.warmSlots - Math.max(0, usedElsewhere));
}

export const signupRateMessage = (limit: number, wait: number) =>
  `Too many sign-up attempts from this address: the limit is ${limit} an hour. Try again in ${Math.ceil(wait / 60)} minutes.`;

export const monthOf = (now: Date) => now.toISOString().slice(0, 7);

export interface Counts {
  projects: number;
  runningRuns: number;
  tasksToday: number;
  backlog: number;
  openTasks: number;
  prodDeploysLastHour: number;
  monthlyTasks: number;
}

export type LimitName = 'kill_switch' | 'projects' | 'concurrent_runs' | 'tasks_per_day' | 'backlog' | 'prod_deploys' | 'open_tasks' | 'brief_length' | 'monthly_cap' | 'mcp_rate';

export class LimitError extends Error {
  constructor(public limit: LimitName, message: string) {
    super(message);
    this.name = 'LimitError';
  }
}

const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;

// null when allowed, else the plain sentence saying what was hit and what to do.
export function checkProject(c: Counts, l: UserLimits): string | null {
  return c.projects >= l.projects ? `You have reached the limit of ${n(l.projects, 'project', 'projects')}. Remove one you no longer use, or ask the admin to raise the limit.` : null;
}

export function checkBrief(text: string, l: UserLimits): string | null {
  return text.length > l.briefChars
    ? `That brief is ${text.length.toLocaleString('en')} characters and the limit is ${l.briefChars.toLocaleString('en')}. Shorten it, or split it into two tasks. Nothing was started.`
    : null;
}

/** `ownKey`: the user pays for their own coding runs with their own Claude API key, so the free monthly cap does not apply to them (OP #787). Every other limit stays. */
export function checkStart(c: Counts, l: UserLimits, opts: { backlog: boolean; ownKey?: boolean }): { name: LimitName; message: string } | null {
  if (!opts.ownKey && c.monthlyTasks >= l.monthlyTasks)
    return { name: 'monthly_cap', message: `You have started ${l.monthlyTasks} tasks this month, which is the free limit. The count starts again on the 1st. Add your own Claude API key to carry on, or ask the admin to raise it. Nothing was started.` };
  if (c.tasksToday >= l.tasksPerDay)
    return { name: 'tasks_per_day', message: `You have started ${n(l.tasksPerDay, 'task', 'tasks')} in the last 24 hours, which is the daily limit. Try again later. Nothing was started.` };
  if (!opts.backlog && checkRun(c, l)) return { name: 'concurrent_runs', message: `${checkRun(c, l)!.replace(' It starts when one finishes.', '')} Wait for one to finish, then start it again. Nothing was started.` };
  if (opts.backlog && c.backlog >= l.backlog)
    return { name: 'backlog', message: `Your backlog already has ${n(l.backlog, 'task', 'tasks')}, which is the limit. Start or close some first. Nothing was added.` };
  if (c.openTasks >= l.openTasks)
    return { name: 'open_tasks', message: `You already have ${n(c.openTasks, 'open task', 'open tasks')}, and the limit is ${l.openTasks}. Finish, deploy or close some first. Nothing was started.` };
  return null;
}

// A new coding run: refused (and the task kept, waiting) when this many are already running.
export function checkRun(c: Counts, l: UserLimits): string | null {
  return c.runningRuns >= l.concurrentRuns
    ? `${n(c.runningRuns, 'run is', 'runs are')} already going and the limit is ${l.concurrentRuns} at a time. It starts when one finishes.`
    : null;
}

export function checkProdDeploy(c: Counts, l: UserLimits): string | null {
  return c.prodDeploysLastHour >= l.prodDeploysPerHour
    ? `You have sent ${n(l.prodDeploysPerHour, 'deploy', 'deploys')} to production in the last hour, which is the limit. Try again in a while. Nothing was deployed.`
    : null;
}

// At 80% of the monthly cap: an optional hint, never a block.
export function monthlyHint(used: number, l: UserLimits): string | null {
  if (used < Math.ceil(l.monthlyTasks * 0.8) || used >= l.monthlyTasks) return null;
  return `You have used ${used} of ${l.monthlyTasks} free tasks this month. You can add your own Claude API key (optional) to go past the limit.`;
}

// A sliding one-minute window per user for MCP requests. In memory: each instance counts its own.
export class RateWindow {
  private hits = new Map<number | string, number[]>();
  constructor(private windowMs = 60_000) {}
  // Returns seconds to wait when over the limit (and does not count the refused call), else null.
  take(userId: number | string, limit: number, now = Date.now()): number | null {
    const recent = (this.hits.get(userId) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= limit) {
      this.hits.set(userId, recent);
      return Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(userId, recent);
    return null;
  }
}

export const mcpRateMessage = (limit: number, wait: number) => `Too many requests: the limit is ${limit} a minute. Wait ${wait} seconds and try again.`;
