// Where a coding run happens (OP #504, plan #480 part 1). Pure: machines + project policy + task options in,
// a machine or a plain wait reason out. dispatchRun asks here and nowhere else decides.

export type MachineKind = 'github_actions' | 'local_agent';
export type MachineStatus = 'online' | 'busy' | 'asleep' | 'offline' | 'disabled';
export type Preset = 'always_github' | 'cheapest_first' | 'fastest_finish';
export type AsleepChoice = 'wait' | 'fall_through' | 'wait_then_fall';

export const PRESETS: { id: Preset; label: string; text: string }[] = [
  { id: 'always_github', label: 'Always GitHub', text: 'Every run goes to GitHub Actions, as before.' },
  { id: 'cheapest_first', label: 'Cheapest first', text: 'Your own machines first, GitHub Actions when they are busy or away.' },
  { id: 'fastest_finish', label: 'Fastest finish', text: 'A machine that is awake with a free slot, otherwise GitHub Actions.' },
];
export const ASLEEP_CHOICES: { id: AsleepChoice; label: string }[] = [
  { id: 'wait_then_fall', label: 'Wait up to a minute for it to wake, then use the next machine' },
  { id: 'wait', label: 'Wait for it' },
  { id: 'fall_through', label: 'Use the next machine at once' },
];
export const WAKE_WAIT_MS = 60_000;
// No heartbeat for this long: the machine counts as asleep, and after OFFLINE_MS as offline.
export const ASLEEP_MS = 60_000;
export const OFFLINE_MS = 10 * 60_000;

export interface Machine {
  id: number;
  name: string;
  kind: MachineKind;
  disabled: boolean;
  capacity: number;
  allowedProjects: number[];
  lastSeenAt: number | null;
  // How a local machine runs Claude (Q9): decides which usage limit holds its runs.
  authMode?: 'subscription' | 'api_key';
  // The Claude model chosen for runs on it (OP #536); null follows the project, which is Sonnet unless it picked Opus.
  model?: 'sonnet' | 'opus' | null;
  // Runs in flight on it now.
  running: number;
  // OP #720: is a slot of THIS project warm on it (slots.ts warmState)? Unknown is the same as cold.
  warm?: 'fresh' | 'stale' | 'cold';
}

export function machineStatus(m: Pick<Machine, 'kind' | 'disabled' | 'capacity' | 'lastSeenAt' | 'running'>, now: number): MachineStatus {
  if (m.disabled) return 'disabled';
  if (m.kind === 'github_actions') return 'online';
  if (m.lastSeenAt === null) return 'offline';
  const age = now - m.lastSeenAt;
  if (age > OFFLINE_MS) return 'offline';
  if (age > ASLEEP_MS) return 'asleep';
  return m.running >= m.capacity ? 'busy' : 'online';
}

// The list a preset makes. The GitHub machine is last in both smart presets so a run always has somewhere to go.
export function presetList(preset: Preset, machines: Machine[], projectId: number, now: number): number[] {
  const github = machines.filter((m) => m.kind === 'github_actions' && !m.disabled).map((m) => m.id);
  if (preset === 'always_github') return github;
  const mine = machines.filter((m) => m.kind === 'local_agent' && !m.disabled && m.allowedProjects.includes(projectId));
  if (preset === 'cheapest_first') return [...mine.map((m) => m.id), ...github];
  // Fastest finish: awake machines with a free slot first, one with a fresh warm slot before the rest; GitHub goes before the ones that are busy or away.
  // A machine with a fresh slot goes before one that must clone or install (sort is stable: ties keep the list order).
  const free = mine.filter((m) => machineStatus(m, now) === 'online').sort((a, b) => Number(b.warm === 'fresh') - Number(a.warm === 'fresh')).map((m) => m.id);
  const rest = mine.filter((m) => machineStatus(m, now) !== 'online').map((m) => m.id);
  return [...free, ...github, ...rest];
}

export interface PlaceInput {
  machines: Machine[];
  projectId: number;
  preset: Preset;
  // The hand-edited list, if any; otherwise the preset's.
  list: number[] | null;
  asleep: AsleepChoice;
  // When the task began waiting for a machine, to time the one-minute wake wait.
  waitingSince: number | null;
  // Machines already tried for this run (a lost lease moves it to the next).
  exclude?: number[];
  now: number;
}

export type Placement = { kind: 'machine'; machine: Machine } | { kind: 'wait'; machine: Machine | null; reason: string; wake: boolean } | { kind: 'none'; reason: string };

export function place(i: PlaceInput): Placement {
  const list = i.list ?? presetList(i.preset, i.machines, i.projectId, i.now);
  const byId = new Map(i.machines.map((m) => [m.id, m]));
  let held: Placement | null = null;
  for (const id of list) {
    const m = byId.get(id);
    if (!m || m.disabled || i.exclude?.includes(id)) continue;
    // A local machine only sees projects it is allowed; an empty list is none, never all.
    if (m.kind === 'local_agent' && !m.allowedProjects.includes(i.projectId)) continue;
    const st = machineStatus(m, i.now);
    if (st === 'online') return { kind: 'machine', machine: m };
    if (st === 'busy') continue;
    // asleep or offline
    const waited = i.waitingSince === null ? 0 : i.now - i.waitingSince;
    if (i.asleep === 'wait') return { kind: 'wait', machine: m, reason: `Waiting for ${m.name}`, wake: true };
    if (i.asleep === 'wait_then_fall' && waited < WAKE_WAIT_MS && !held) {
      held = { kind: 'wait', machine: m, reason: `Waiting for ${m.name} to wake up`, wake: true };
      // Keep looking: a machine below it that is awake does not need the wait, but the wait is the higher choice.
      return held;
    }
  }
  const github = i.machines.find((m) => m.kind === 'github_actions' && !m.disabled);
  // GitHub is only the last resort when the list was a preset or it is on the list.
  if (github && list.includes(github.id) && !i.exclude?.includes(github.id)) return { kind: 'machine', machine: github };
  const names = list.map((id) => byId.get(id)?.name).filter(Boolean);
  return { kind: 'none', reason: names.length ? `Every machine on the list (${names.join(', ')}) is busy or not available` : 'No machine is set up for this project' };
}

// ---- the project's default machine (OP #774) -------------------------------------------------------------------
// One simple choice per project, mapped onto the existing placement: the first own machine the project's list (or its preset) would try,
// else GitHub. "Fall back to GitHub" is whether GitHub stays on that list. Nothing new is stored.
export interface ProjectDefault { machineId: number | null; key: string; fallback: boolean }

export function projectDefault(i: { preset: Preset; list: number[] | null; machines: Machine[]; projectId: number; now: number }): ProjectDefault {
  const list = i.list ?? presetList(i.preset, i.machines, i.projectId, i.now);
  const byId = new Map(i.machines.map((m) => [m.id, m]));
  const first = list.map((id) => byId.get(id)).find((m) => m && m.kind === 'local_agent' && !m.disabled && m.allowedProjects.includes(i.projectId));
  const fallback = list.some((id) => byId.get(id)?.kind === 'github_actions');
  return first ? { machineId: first.id, key: `machine:${first.id}`, fallback } : { machineId: null, key: 'github', fallback: true };
}

/** What choosing a default machine writes: a preset for GitHub, else a hand list (the machine, then GitHub when it may fall back). */
export function defaultToPlacement(machineId: number | null, fallback: boolean, githubId: number | null): { preset?: Preset; list?: number[] } {
  if (machineId === null) return { preset: 'always_github' };
  const list = fallback && githubId !== null ? [machineId, githubId] : [machineId];
  return { preset: 'cheapest_first', list };
}

/** The machine a feature really runs with: its own choice, else the project default. `inherited` says which. */
export function effectiveMachine(own: string | null | undefined, def: { key: string }): { key: string; inherited: boolean } {
  return own ? { key: own, inherited: false } : { key: def.key, inherited: true };
}

/** The status line of a task whose run is on a machine that cannot work now; null when the machine is fine. */
export function machineWaitText(name: string, status: MachineStatus): string | null {
  return status === 'offline' || status === 'asleep' || status === 'disabled' ? `Waiting: ${name} ${status === 'asleep' ? 'asleep' : status === 'disabled' ? 'disabled' : 'offline'}` : null;
}
