// Slots on a machine (OP #720, part 1 of plan #710). Pure: what a machine reports in, plain decisions out.
// A slot is a long-lived worktree of a project's mirror, `kind: task` (a coding run) or `kind: preview` (a dev server for a
// version, previewhost.ts). Both kinds share ONE disk budget and ONE eviction order here, so a machine never has two rules.
// The agent (apps/agent/openpocket-agent.mjs) does the work on disk; the numbers it uses come from the settings below.
// Nothing here touches the database or the network.

export type SlotKind = 'task' | 'preview';
export type WarmState = 'fresh' | 'stale' | 'cold';

// Owner's answer (Q11): 2 slots per project, 20 GB per machine, least recently used evicted after 7 days idle.
export const DEFAULT_SLOTS_PER_PROJECT = 2;
export const MAX_SLOTS_PER_PROJECT = 16;
export const DEFAULT_DISK_GB = 20;
export const MAX_DISK_GB = 2000;
export const DEFAULT_IDLE_DAYS = 7;
export const MAX_IDLE_DAYS = 90;
// A slot used this recently, with dependencies matching the lockfile, is fresh: a run starts without a clone or an install.
export const FRESH_MS = 24 * 3600_000;

export interface SlotSettings { perProject: number; diskGb: number; idleDays: number }
export const DEFAULT_SLOT_SETTINGS: SlotSettings = { perProject: DEFAULT_SLOTS_PER_PROJECT, diskGb: DEFAULT_DISK_GB, idleDays: DEFAULT_IDLE_DAYS };

const int = (v: unknown, min: number, max: number, dflt: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : dflt);
// A missing or invalid value falls back to the default, never an error: settings change how much, never what exists.
export function slotSettings(raw: { perProject?: unknown; diskGb?: unknown; idleDays?: unknown } | null | undefined): SlotSettings {
  return {
    perProject: int(raw?.perProject, 1, MAX_SLOTS_PER_PROJECT, DEFAULT_SLOTS_PER_PROJECT),
    diskGb: int(raw?.diskGb, 1, MAX_DISK_GB, DEFAULT_DISK_GB),
    idleDays: int(raw?.idleDays, 1, MAX_IDLE_DAYS, DEFAULT_IDLE_DAYS),
  };
}
// Validates an owner's edit from the Machines page: a plain message instead of a silent fallback.
export function checkSlotSettings(p: { perProject?: number; diskGb?: number; idleDays?: number }): string | null {
  if (p.perProject !== undefined && !(Number.isInteger(p.perProject) && p.perProject >= 1 && p.perProject <= MAX_SLOTS_PER_PROJECT)) return `A project keeps 1 to ${MAX_SLOTS_PER_PROJECT} slots on a machine.`;
  if (p.diskGb !== undefined && !(Number.isInteger(p.diskGb) && p.diskGb >= 1 && p.diskGb <= MAX_DISK_GB)) return `The slot disk budget is 1 to ${MAX_DISK_GB} GB.`;
  if (p.idleDays !== undefined && !(Number.isInteger(p.idleDays) && p.idleDays >= 1 && p.idleDays <= MAX_IDLE_DAYS)) return `Idle slots are removed after 1 to ${MAX_IDLE_DAYS} days.`;
  return null;
}

// What the agent says about one project in the heartbeat (`load.warm[<owner/name>]`).
export interface WarmReport {
  // Task slots kept for the project on this machine.
  slots: number;
  // Last time a slot of it was used (ms since epoch), null when none was.
  usedAt: number | null;
  // Does the newest slot's installed dependency hash match its lockfile?
  depsOk: boolean;
  bytes: number;
}

// Anything unexpected is dropped, never trusted (like parseSlotReport).
export function parseWarmReport(raw: unknown): Record<string, WarmReport> {
  const out: Record<string, WarmReport> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [repo, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
    out[repo] = { slots: Math.min(Math.floor(n(o.slots)), MAX_SLOTS_PER_PROJECT * 4), usedAt: n(o.usedAt) > 0 ? n(o.usedAt) : null, depsOk: o.depsOk === true, bytes: n(o.bytes) };
  }
  return out;
}

// fresh: a slot used within a day with current dependencies; stale: a slot exists but must fetch or install; cold: none.
export function warmState(r: WarmReport | null | undefined, now: number): WarmState {
  if (!r || r.slots < 1) return 'cold';
  return r.depsOk && r.usedAt !== null && now - r.usedAt <= FRESH_MS ? 'fresh' : 'stale';
}

// ---- the shared slot manager -----------------------------------------------------------------------------------------
export interface ManagedSlot {
  kind: SlotKind;
  project: string;
  id: string;
  // In use right now (a run is in it or its dev server is up): never evicted.
  busy: boolean;
  // The task that owned it ended (Live, closed): the code is on main, nothing is kept for it.
  ended?: boolean;
  usedAt: number;
  bytes: number;
}
export type SlotEvictWhy = 'ended' | 'idle' | 'over_project_limit' | 'disk';
export interface SlotEviction { kind: SlotKind; project: string; id: string; why: SlotEvictWhy }

// What to remove, in order. One order for both kinds, same shape as previewhost.chooseEvictions: least recently used first.
//  1. A slot whose task ended.
//  2. A slot idle for `idleDays` (a slot someone is using is never touched).
//  3. More slots of a project than its limit, least recently used first.
//  4. Still over the machine's disk budget: least recently used of the rest.
export function chooseSlotEvictions(slots: ManagedSlot[], s: SlotSettings, now: number): SlotEviction[] {
  const out: SlotEviction[] = [];
  const gone = new Set<ManagedSlot>();
  const key = (x: ManagedSlot): string => `${x.kind}:${x.project}:${x.id}`;
  const take = (x: ManagedSlot, why: SlotEvictWhy): void => { out.push({ kind: x.kind, project: x.project, id: x.id, why }); gone.add(x); };
  const lru = (a: ManagedSlot, b: ManagedSlot): number => a.usedAt - b.usedAt || key(a).localeCompare(key(b));
  const free = (): ManagedSlot[] => slots.filter((x) => !x.busy && !gone.has(x));
  for (const x of free().filter((y) => y.ended).sort(lru)) take(x, 'ended');
  for (const x of free().filter((y) => now - y.usedAt > s.idleDays * 86_400_000).sort(lru)) take(x, 'idle');
  const projects = new Set(slots.map((x) => x.project));
  for (const p of projects) {
    const mine = (): ManagedSlot[] => slots.filter((x) => x.project === p && x.kind === 'task' && !gone.has(x));
    const over = mine().length - s.perProject;
    if (over > 0) for (const x of mine().filter((y) => !y.busy).sort(lru).slice(0, over)) take(x, 'over_project_limit');
  }
  let total = slots.filter((x) => !gone.has(x)).reduce((n, x) => n + x.bytes, 0);
  const budget = s.diskGb * 1024 ** 3;
  for (const x of free().sort(lru)) {
    if (total <= budget) break;
    take(x, 'disk');
    total -= x.bytes;
  }
  return out;
}

// Which task slot does a run take? The one its task used last, else a free one (least recently used), else a new one.
// All busy and the project at its limit: a new one anyway (a run never waits for a slot), removed again at hand-back.
export interface TaskSlot { n: number; taskId: number | null; busy: boolean; usedAt: number }
export function pickTaskSlot(slots: TaskSlot[], taskId: number): { n: number; reuse: boolean } {
  const mine = slots.find((x) => x.taskId === taskId && !x.busy);
  if (mine) return { n: mine.n, reuse: true };
  const free = slots.filter((x) => !x.busy).sort((a, b) => a.usedAt - b.usedAt || a.n - b.n)[0];
  if (free) return { n: free.n, reuse: true };
  return { n: slots.reduce((m, x) => Math.max(m, x.n), 0) + 1, reuse: false };
}

// ---- dependencies: automatic for npm, pnpm and yarn, anything else only when declared (Q10) ---------------------------
export interface WarmDeclaration {
  // The command that installs dependencies (run with `sh -c` in the slot). Absent: the automatic npm/pnpm/yarn choice.
  install: string | null;
  // Files whose content decides whether to install again. Default: the lockfiles.
  keyFiles: string[];
  // Paths `git clean` keeps (a virtualenv, a module cache): the installed dependencies live there.
  keepPaths: string[];
}
export const AUTO_LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];

const safePath = (p: unknown): string | null => {
  if (typeof p !== 'string') return null;
  const t = p.trim().replace(/^\.\//, '').replace(/\/+$/, '');
  // Relative, inside the slot, no pattern characters: it goes into git clean -e and a file read.
  return t && t.length <= 200 && !t.startsWith('/') && !t.split('/').includes('..') && !/[\0\r\n*?[\]\\!]/.test(t) ? t : null;
};
// `.openpocket/project.json` `warm`: `{ install?: string, keyFiles?: string[], keepPaths?: string[] }`. Invalid parts are ignored.
export function parseWarmDeclaration(projectJson: unknown): WarmDeclaration {
  const w = projectJson && typeof projectJson === 'object' ? (projectJson as Record<string, unknown>).warm : null;
  const o = w && typeof w === 'object' && !Array.isArray(w) ? (w as Record<string, unknown>) : {};
  const list = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map(safePath).filter((x): x is string => !!x))].slice(0, 20) : []);
  const install = typeof o.install === 'string' && o.install.trim() && o.install.length <= 400 && !/[\0\r\n]/.test(o.install) ? o.install.trim() : null;
  return { install, keyFiles: list(o.keyFiles), keepPaths: list(o.keepPaths) };
}
// The install to run: the declaration's own, else by lockfile. Null: nothing to install (no lockfile, nothing declared).
export function installCommandFor(d: WarmDeclaration, lockfile: string | null): string | null {
  if (d.install) return d.install;
  if (!lockfile) return null;
  if (lockfile.endsWith('package-lock.json')) return 'npm ci --no-audit --no-fund';
  if (lockfile.endsWith('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile';
  if (lockfile.endsWith('yarn.lock')) return 'yarn install --frozen-lockfile';
  return null;
}
// Install again only when the key files' hash differs from the one the slot's dependencies were installed for.
export const needsInstall = (installedFor: string | null, nowHash: string | null): boolean => nowHash !== null && installedFor !== nowHash;
