// The preview host's rules (OP #551, plan #475 phase 1). Pure: tasks, slots and limits in, plain decisions out.
// A preview host is a machine (capability "serves previews", a project list) that keeps a few versions of a project warm:
// one version = one task branch. Which versions are listed, how many stay warm, what is evicted first and what the link
// is live here and nowhere else, like placement.ts does for coding runs. Nothing here touches the database or the network.

export type SlotState = 'cold' | 'starting' | 'warm' | 'failed' | 'evicted';
export const SLOT_STATES: SlotState[] = ['cold', 'starting', 'warm', 'failed', 'evicted'];

// OP #557: a feature's version has a number above this in the host's list (see featureversions.ts), so it never clashes with a task's.
export const FEATURE_NUMBER_BASE = 100_000_000;
export const DEFAULT_WARM_SLOTS = 3;
export const MAX_WARM_SLOTS = 10;
export const DEFAULT_HOST_SLOTS = 4;
export const MAX_HOST_SLOTS = 64;
// A version nobody asked for in this long is idle (the rule #513 has for dev servers).
export const IDLE_MS = 2 * 3600_000;
// A version opened this recently is never evicted.
export const RECENT_MS = 10 * 60_000;
// An evicted version keeps its worktree this long after its last use (disk is cheap, 7 days); a task that ended loses it at once.
export const WORKTREE_KEEP_MS = 7 * 24 * 3600_000;

// What the host needs to know about a task of a served project.
export interface VersionTask {
  taskId: number;
  // The real OpenPocket task number (tasks.id), the one on the board: label, ?task= and the version's address.
  number: number;
  // The old per-project counter (tasks.project_number) that dropdowns used to show; old ?task= links still resolve through it.
  legacyNumber?: number;
  // The per-project ref people see and say (OP-625): the dropdown label and page title. The number above stays in URLs and folders (OP #665).
  ref?: string;
  title: string;
  branch: string;
  headSha: string | null;
  // Does it need a preview at all (tasks.needs_preview, previewrule.ts)? Backend-only tasks are never listed.
  needsPreview: boolean;
  // Where the owner's attention is: ready and needs_action are warmed first, then in_progress ones with a branch.
  stage: 'ready' | 'needs_action' | 'in_progress' | 'other';
  // Live, closed, archived or merged: the code is on main or gone, so nothing is kept for it.
  ended: boolean;
  // Has the branch been pushed? A task that is still on its first run has none to serve.
  hasBranch: boolean;
  // A planning task has no preview (task-types.md).
  planning?: boolean;
  // OP #557: this version is a feature branch (featureversions.ts), not a task. Listed first in the dropdown.
  feature?: boolean;
  // Listed and openable, but not warmed ahead of time (a feature with one task merged: its task's own version shows the same code).
  noPrewarm?: boolean;
}

export interface Slot {
  taskId: number;
  state: SlotState;
  // Last request the host's proxy saw for this version, and when it was last opened in the switcher.
  lastRequestAt: number | null;
  openedAt: number | null;
  // The commit the worktree is on.
  sha: string | null;
}

export const isServed = (m: { servesPreviews: boolean; previewProjects: number[]; disabled?: boolean }, projectId: number): boolean =>
  m.servesPreviews && !m.disabled && m.previewProjects.includes(projectId);

// A version is listed in the dropdown when it is an open task that needs a preview (Q7). Newest first; feature versions first of all (#557).
export function listedVersions(tasks: VersionTask[]): VersionTask[] {
  return tasks.filter((t) => t.needsPreview && !t.planning && !t.ended && t.hasBranch).sort((a, b) => Number(!!b.feature) - Number(!!a.feature) || b.taskId - a.taskId);
}

export interface Version { kind: 'main' | 'task' | 'feature'; taskId: number | null; number: number | null; label: string }
// The dropdown's entries: "main (live code)" at the top, then the listed tasks.
export function dropdown(tasks: VersionTask[]): Version[] {
  return [{ kind: 'main', taskId: null, number: null, label: 'main (live code)' }, ...listedVersions(tasks).map((t): Version => ({ kind: t.feature ? 'feature' : 'task', taskId: t.taskId, number: t.number, label: t.feature ? `Whole feature #${t.number - FEATURE_NUMBER_BASE} ${t.title}` : `${t.ref ?? `#${t.number}`} ${t.title}` }))];
}

export const clampWarm = (n: number | undefined): number => (Number.isInteger(n) && n! >= 0 && n! <= MAX_WARM_SLOTS ? n! : DEFAULT_WARM_SLOTS);
export const clampHostSlots = (n: number | null | undefined): number => (Number.isInteger(n) && n! >= 1 && n! <= MAX_HOST_SLOTS ? n! : DEFAULT_HOST_SLOTS);

// How many versions of one project may be warm: the project's own limit and what is left of the host's cap after
// the versions of other projects. Both apply (plan "How many versions are kept warm").
export function warmCount(projectWarm: number, hostMax: number, usedByOtherProjects: number): number {
  return Math.max(0, Math.min(clampWarm(projectWarm), clampHostSlots(hostMax) - Math.max(0, usedByOtherProjects)));
}

const STAGE_RANK: Record<VersionTask['stage'], number> = { ready: 0, needs_action: 0, in_progress: 1, other: 2 };

// The versions to have warm, in order: ready and needs-action tasks first, then in-progress ones with a branch, newest first.
export function wantedWarm(tasks: VersionTask[], count: number): VersionTask[] {
  return listedVersions(tasks)
    .filter((t) => t.stage !== 'other' && !t.noPrewarm)
    .sort((a, b) => STAGE_RANK[a.stage] - STAGE_RANK[b.stage] || b.taskId - a.taskId)
    .slice(0, Math.max(0, count));
}

export type EvictWhy = 'ended' | 'idle' | 'room';
export interface Eviction { taskId: number; why: EvictWhy }

// What to stop, in order. Least recently used first, by the last request the proxy saw.
//  1. At once: versions whose task ended (their code is on main) or is no longer listed.
//  2. Then idle ones: no request for 2 hours.
//  3. Then, only for a version someone asked for (`forAsked`), the least recently opened until `need` places are free.
// A version opened in the last 10 minutes is never evicted. A pre-warm never evicts a live version, only an ended or idle one.
export function chooseEvictions(slots: Slot[], tasks: VersionTask[], opts: { need: number; forAsked: boolean; now: number }): Eviction[] {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const used = (s: Slot): number => Math.max(s.lastRequestAt ?? 0, s.openedAt ?? 0);
  const running = slots.filter((s) => s.state === 'warm' || s.state === 'starting');
  const recent = (s: Slot): boolean => opts.now - Math.max(s.openedAt ?? 0, 0) < RECENT_MS && s.openedAt !== null;
  const listed = new Set(listedVersions(tasks).map((t) => t.taskId));
  const out: Eviction[] = [];
  const done = new Set<number>();
  const take = (s: Slot, why: EvictWhy): void => { out.push({ taskId: s.taskId, why }); done.add(s.taskId); };
  // 1 ended (or gone from the list altogether: closed, no longer needs a preview)
  for (const s of running.filter((x) => byId.get(x.taskId)?.ended || !byId.has(x.taskId) || !listed.has(x.taskId)).sort((a, b) => used(a) - used(b))) take(s, 'ended');
  // 2 idle
  for (const s of running.filter((x) => !done.has(x.taskId) && !recent(x) && opts.now - used(x) > IDLE_MS).sort((a, b) => used(a) - used(b))) take(s, 'idle');
  // 3 room, only for a version someone asked for
  if (opts.forAsked) {
    const free = opts.need - out.length;
    for (const s of running.filter((x) => !done.has(x.taskId) && !recent(x)).sort((a, b) => used(a) - used(b)).slice(0, Math.max(0, free))) take(s, 'room');
  }
  return out;
}

export interface Plan {
  // Versions to start now, in order.
  start: VersionTask[];
  // Versions to stop, with why.
  stop: Eviction[];
  // Warm or starting versions whose branch moved: fetch and reset, no rebuild.
  follow: { taskId: number; sha: string }[];
  // Worktrees to delete (task ended, or an evicted version unused for 7 days).
  remove: number[];
}

// One pass of the host: what to start, stop, follow and delete. `asked` are versions someone opened that are not warm.
export function planHost(i: { tasks: VersionTask[]; slots: Slot[]; projectWarm: number; hostMax: number; usedByOtherProjects: number; asked: number[]; now: number }): Plan {
  const count = warmCount(i.projectWarm, i.hostMax, i.usedByOtherProjects);
  const listed = listedVersions(i.tasks);
  const askedTasks = listed.filter((t) => i.asked.includes(t.taskId));
  const running = (id: number): boolean => i.slots.some((s) => s.taskId === id && (s.state === 'warm' || s.state === 'starting'));
  const want = [...askedTasks, ...wantedWarm(i.tasks, count).filter((t) => !i.asked.includes(t.taskId))];
  const toStart = want.filter((t) => !running(t.taskId));
  const alive = i.slots.filter((s) => s.state === 'warm' || s.state === 'starting').length;
  // Places needed beyond the count: asked versions may push others out; pre-warmed ones only fill empty places.
  const room = Math.max(0, alive + askedTasks.filter((t) => !running(t.taskId)).length - count);
  const stop = chooseEvictions(i.slots, i.tasks, { need: room, forAsked: askedTasks.some((t) => !running(t.taskId)), now: i.now });
  const freed = new Set(stop.map((e) => e.taskId));
  let places = count - (alive - freed.size);
  const start: VersionTask[] = [];
  for (const t of toStart) {
    if (places <= 0) continue;
    start.push(t);
    places -= 1;
  }
  const bySha = new Map(i.tasks.map((t) => [t.taskId, t]));
  const follow = i.slots
    .filter((s) => (s.state === 'warm' || s.state === 'starting') && !freed.has(s.taskId))
    .flatMap((s) => { const t = bySha.get(s.taskId); return t?.headSha && s.sha && t.headSha !== s.sha ? [{ taskId: s.taskId, sha: t.headSha }] : []; });
  const remove = i.slots
    .filter((s) => bySha.get(s.taskId)?.ended || !bySha.has(s.taskId) || (s.state === 'evicted' && i.now - Math.max(s.lastRequestAt ?? 0, s.openedAt ?? 0) > WORKTREE_KEEP_MS))
    .map((s) => s.taskId);
  return { start, stop, follow, remove };
}

// ---- addresses ------------------------------------------------------------------------------------------------------------
// The plan wants a fixed address per project and a hostname per version; Q3 answered "no domain yet", so the host's current
// address (a free temporary one) is what OpenPocket tracks. The version's name is `t<task>` and the link carries the
// task and path in the query, never `v` (the cache-buster in deeplink.ts).
export const versionName = (taskNumber: number): string => `t${taskNumber}`;

export function previewLink(i: { host: string; taskNumber?: number | null; path?: string | null }): string {
  const u = new URL(`https://${i.host.replace(/^https?:\/\//, '').replace(/\/+$/, '')}/`);
  if (i.taskNumber) u.searchParams.set('task', String(i.taskNumber));
  // Same-site paths only, as in deeplink.ts.
  if (i.path && /^\/(?!\/)[^\s]*$/.test(i.path)) u.searchParams.set('path', i.path);
  return u.toString();
}

// Is a slot's state one a person can open now?
export const isWarm = (s: Pick<Slot, 'state'>): boolean => s.state === 'warm';

// Parses what the agent reports in the heartbeat (`load.slots`): anything unexpected is dropped, never trusted.
export function parseSlotReport(raw: unknown): (Slot & { reason: string | null; port: number | null })[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out: (Slot & { reason: string | null; port: number | null })[] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const taskId = Number(k);
    if (!Number.isInteger(taskId) || taskId <= 0 || !v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    if (!SLOT_STATES.includes(o.state as SlotState)) continue;
    const t = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null);
    out.push({
      taskId, state: o.state as SlotState, lastRequestAt: t(o.lastRequestAt), openedAt: t(o.openedAt),
      sha: typeof o.sha === 'string' && /^[0-9a-f]{7,40}$/.test(o.sha) ? o.sha : null,
      reason: typeof o.reason === 'string' ? o.reason.slice(0, 1200) : null, port: t(o.port),
    });
  }
  return out;
}
