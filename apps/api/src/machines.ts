// Runner machines (OP #504, plan #480 part 1): registry, pairing, credentials, placement for a run, job leases.
// The pure rules are in placement.ts; this file is the database side. Only an org owner/admin (or the machine's
// own user, for their own machine) changes a machine; the agent endpoints are in routes/runner.ts.
import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { pool } from './db.js';
import { ensureOrg, orgRole } from './repos/orgs.js';
import { can, type Role } from './permissions.js';
import { livePreview, NO_LIVE, tunnelOf, type LivePreview, type TunnelReport } from './livepreview.js';
import { currentRunsByMachine, type CurrentRun } from './machinerun.js';
import { ASLEEP_CHOICES, PRESETS, defaultToPlacement, machineStatus, place, projectDefault, type ProjectDefault, type AsleepChoice, type Machine, type MachineKind, type MachineStatus, type Placement, type Preset } from './placement.js';
import { SILENT_MS, START_SLACK_MS, judgeBeat, orphanedAtStop, type ReleaseWhy } from './machinerelease.js';
import { isRunModel, type RunModel } from './models.js';
import { assignmentFor, isHeld, recordOpens, recordSlots, retrySlot, slotsOf, stopSlot, type PreviewAssignment } from './previewslots.js';
import { fixedHost, projectLabel } from './previewaddress.js';
import { clampHostSlots } from './previewhost.js';
import { checkSlotSettings, parseWarmReport, slotSettings, warmState, type SlotSettings, type WarmReport } from './slots.js';
export { retryable } from './machinerelease.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
export const ENROLL_MS = 15 * 60_000;
// A lease the agent stops renewing runs out after a minute (it renews every 20 s), like a machine that stops beating (SILENT_MS).
export const LEASE_MS = 60_000;
export const GITHUB_NAME = 'GitHub Actions';

export interface MachineView {
  id: number;
  name: string;
  kind: MachineKind;
  status: MachineStatus;
  disabled: boolean;
  capacity: number;
  running: number;
  authMode: 'subscription' | 'api_key';
  allowApp: boolean;
  allowSimulator: boolean;
  allowBrowser: boolean;
  // Keep the machine awake (screen may sleep) so it can always pick up jobs (OP #513).
  keepAvailable: boolean;
  // macOS: start up again after a power failure (pmset autorestart), set by the agent when it can (OP #513).
  autoRestart: boolean;
  // Claude model for its runs (OP #536): null follows the project's choice (Sonnet unless the project picked Opus).
  model: RunModel | null;
  allowedProjects: number[];
  // Preview host (OP #551, plan #475): serves previews for these projects, keeps at most this many versions running, and what runs now.
  servesPreviews: boolean;
  previewProjects: number[];
  previewMaxSlots: number;
  // Warm slots (OP #720): the limits it keeps (code defaults when never set) and what it holds per project, as it reported.
  slots: SlotSettings;
  warm: Record<string, WarmReport>;
  previewSlots: { taskId: number; projectId: number; state: string; reason: string | null; sha: string | null; number: number; title: string; projectName: string; lastRequestAt: number | null; stopped: boolean }[];
  // The fixed address of each served project (null without the preview domain), for the Machines page.
  previewAddresses: { projectId: number; url: string }[];
  ownerUserId: number | null;
  ownerName: string | null;
  paired: boolean;
  lastSeenAt: string | null;
  agentVersion: string | null;
  load: Record<string, unknown> | null;
  // The Cloudflare Tunnel the agent reports for live previews (OP #513).
  tunnel: TunnelReport | null;
  awake: { state: 'on' | 'off' | 'unsupported'; reason: string | null; warning: string | null; onBattery: boolean | null; lidClosed: boolean | null } | null;
  power: { state: string; reason: string | null } | null;
  // When the machine and the agent last started, and how the agent starts (launchd, launchdaemon, systemd or by hand).
  lastRestart: { bootAt: string | null; agentStartedAt: string | null; service: string | null } | null;
  // What runs on it now, with links to the tasks and their live logs (OP #528).
  currentRuns: CurrentRun[];
  /** OP #774: the projects that use this machine as their default. */
  defaultFor: { id: number; name: string }[];
}

interface Row {
  id: string; name: string; kind: MachineKind; disabled: boolean; capacity: number; auth_mode: 'subscription' | 'api_key'; allow_app: boolean;
  allow_simulator: boolean; allow_browser: boolean; keep_available: boolean; auto_restart: boolean; model: string | null; allowed_projects: string[]; serves_previews: boolean; preview_projects: string[]; preview_max_slots: number | null; slots_per_project: number | null; slot_disk_gb: number | null; slot_idle_days: number | null; owner_user_id: string | null; owner_name: string | null;
  credential_hash: string | null; last_seen_at: Date | null; agent_version: string | null; load: Record<string, unknown> | null; running: string;
}

const SELECT = `SELECT r.*, u.login AS owner_name,
    (SELECT count(*) FROM runner_jobs j WHERE j.runner_id = r.id AND j.status IN ('queued','leased')) AS running
  FROM runners r LEFT JOIN users u ON u.id = r.owner_user_id`;

function powerOf(load: Record<string, unknown> | null): MachineView['power'] {
  const a = load?.power as { state?: unknown; reason?: unknown } | undefined;
  return a && typeof a.state === 'string' ? { state: a.state.slice(0, 30), reason: typeof a.reason === 'string' ? a.reason.slice(0, 200) : null } : null;
}
function restartOf(load: Record<string, unknown> | null): MachineView['lastRestart'] {
  if (!load || (load.bootAt === undefined && load.startedAt === undefined)) return null;
  const s = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);
  return { bootAt: s(load.bootAt), agentStartedAt: s(load.startedAt), service: typeof load.service === 'string' ? load.service.slice(0, 20) : null };
}
function awakeOf(load: Record<string, unknown> | null): MachineView['awake'] {
  const a = load?.awake as { state?: unknown; reason?: unknown; warning?: unknown; onBattery?: unknown; lidClosed?: unknown } | undefined;
  if (!a || (a.state !== 'on' && a.state !== 'off' && a.state !== 'unsupported')) return null;
  const b = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
  return { state: a.state, reason: typeof a.reason === 'string' ? a.reason.slice(0, 200) : null, warning: typeof a.warning === 'string' ? a.warning.slice(0, 200) : null, onBattery: b(a.onBattery), lidClosed: b(a.lidClosed) };
}

const toMachine = (r: Row, warm?: Machine['warm']): Machine => ({
  ...(warm ? { warm } : {}),
  id: Number(r.id), name: r.name, kind: r.kind, disabled: r.disabled, capacity: r.capacity, allowedProjects: (r.allowed_projects ?? []).map(Number),
  lastSeenAt: r.last_seen_at ? r.last_seen_at.getTime() : null, running: Number(r.running), authMode: r.auth_mode,
  model: isRunModel(r.model) ? r.model : null,
});
const toView = (r: Row, now: number, runs: CurrentRun[] = [], slots: MachineView['previewSlots'] = [], addresses: MachineView['previewAddresses'] = []): MachineView => ({
  ...{ id: Number(r.id), name: r.name, kind: r.kind, disabled: r.disabled, capacity: r.capacity, running: Number(r.running) },
  status: machineStatus(toMachine(r), now), authMode: r.auth_mode, allowApp: r.allow_app, allowSimulator: r.allow_simulator, allowBrowser: r.allow_browser, keepAvailable: !!r.keep_available, autoRestart: !!r.auto_restart,
  model: isRunModel(r.model) ? r.model : null,
  allowedProjects: (r.allowed_projects ?? []).map(Number), servesPreviews: !!r.serves_previews, previewProjects: (r.preview_projects ?? []).map(Number), previewMaxSlots: clampHostSlots(r.preview_max_slots), slots: slotSettings({ perProject: r.slots_per_project ?? undefined, diskGb: r.slot_disk_gb ?? undefined, idleDays: r.slot_idle_days ?? undefined }), warm: parseWarmReport(r.load?.warm), previewSlots: slots, previewAddresses: addresses, ownerUserId: r.owner_user_id ? Number(r.owner_user_id) : null, ownerName: r.owner_name,
  paired: r.kind === 'github_actions' || !!r.credential_hash, lastSeenAt: r.last_seen_at?.toISOString() ?? null, agentVersion: r.agent_version, load: r.load, tunnel: tunnelOf(r.load), awake: awakeOf(r.load), power: powerOf(r.load), lastRestart: restartOf(r.load),
  currentRuns: runs, defaultFor: [],
});

// The org's GitHub machine always exists: made here on first look.
export async function ensureGithubMachine(orgId: number): Promise<void> {
  const { rowCount } = await pool.query(`SELECT 1 FROM runners WHERE org_id = $1 AND kind = 'github_actions'`, [orgId]);
  if (!rowCount) await pool.query(`INSERT INTO runners (org_id, name, kind, capacity) VALUES ($1, $2, 'github_actions', 1000)`, [orgId, GITHUB_NAME]);
}

export async function orgMachines(orgId: number): Promise<Row[]> {
  await ensureGithubMachine(orgId);
  return (await pool.query<Row>(`${SELECT} WHERE r.org_id = $1 ORDER BY (r.kind = 'github_actions'), r.id`, [orgId])).rows;
}

async function actor(userId: number): Promise<{ orgId: number; role: Role | null }> {
  const orgId = await ensureOrg(userId);
  return { orgId, role: (await orgRole(orgId, userId)) as Role | null };
}
async function requireManage(userId: number): Promise<number> {
  const a = await actor(userId);
  if (!a.role || !can(a.role, 'machine.manage')) throw new Error('Only an organisation owner or admin can change machines.');
  return a.orgId;
}

export async function listMachines(userId: number, now = Date.now()): Promise<MachineView[]> {
  const { orgId } = await actor(userId);
  const runs = await currentRunsByMachine(orgId);
  const defaults = await defaultsByMachine(orgId, now);
  return Promise.all((await orgMachines(orgId)).map(async (r) => {
    const slots = r.serves_previews ? await slotView(Number(r.id)) : [];
    return { ...toView(r, now, runs.get(Number(r.id)) ?? [], slots, r.serves_previews ? await addressesOf((r.preview_projects ?? []).map(Number)) : []), defaultFor: defaults.get(Number(r.id)) ?? [] };
  }));
}

// Which projects have each own machine as their default (OP #774).
async function defaultsByMachine(orgId: number, now: number): Promise<Map<number, { id: number; name: string }[]>> {
  const out = new Map<number, { id: number; name: string }[]>();
  const { rows } = await pool.query<{ id: string; name: string; placement_preset: Preset; placement_list: string[] | null }>('SELECT id, name, placement_preset, placement_list FROM projects WHERE org_id = $1 ORDER BY id', [orgId]);
  const machines = (await orgMachines(orgId)).map((r) => toMachine(r));
  for (const p of rows) {
    const d = projectDefault({ preset: p.placement_preset, list: p.placement_list ? p.placement_list.map(Number) : null, machines, projectId: Number(p.id), now });
    if (d.machineId !== null) out.set(d.machineId, [...(out.get(d.machineId) ?? []), { id: Number(p.id), name: p.name }]);
  }
  return out;
}

async function slotView(machineId: number): Promise<MachineView['previewSlots']> {
  const slots = await slotsOf(machineId);
  if (!slots.length) return [];
  const { rows } = await pool.query<{ id: string; n: string; title: string; project_name: string }>(
    'SELECT t.id, COALESCE(t.project_number, t.id) AS n, t.title, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ANY($1::bigint[])', [slots.map((s) => s.taskId)]);
  const by = new Map(rows.map((r) => [Number(r.id), r]));
  return slots.flatMap((s) => { const t = by.get(s.taskId); return t ? [{ taskId: s.taskId, projectId: s.projectId, state: s.state, reason: s.reason, sha: s.sha, number: Number(t.n), title: t.title, projectName: t.project_name, lastRequestAt: s.lastRequestAt, stopped: isHeld(s) }] : []; });
}
async function addressesOf(projectIds: number[]): Promise<MachineView['previewAddresses']> {
  if (!config.cloudflare.domain || !projectIds.length) return [];
  const { rows } = await pool.query<{ id: string; code: string | null }>('SELECT id, code FROM projects WHERE id = ANY($1::bigint[])', [projectIds]);
  return rows.map((r) => ({ projectId: Number(r.id), url: `https://${fixedHost(projectLabel(r.code, Number(r.id)), config.cloudflare.domain!)}/` }));
}
// Stop a running version on this machine. It stays stopped until someone opens it again (Machines page, "Stop").
export async function stopPreviewSlot(userId: number, machineId: number, taskId: number): Promise<void> {
  const orgId = await requireManage(userId);
  const m = (await pool.query('SELECT 1 FROM runners WHERE id = $1 AND org_id = $2 AND serves_previews', [machineId, orgId])).rowCount;
  if (!m) throw new Error(`There is no preview host ${machineId}.`);
  if (!(await stopSlot(machineId, taskId))) throw new Error('That version is not on this machine.');
  await audit(orgId, userId, `Stopped preview of task ${taskId} on machine ${machineId}`);
}

// Try again on a failed version. It is started at the next heartbeat, whatever the agent's own two-minute wait says.
export async function retryPreviewSlot(userId: number, machineId: number, taskId: number): Promise<void> {
  const orgId = await requireManage(userId);
  const m = (await pool.query('SELECT 1 FROM runners WHERE id = $1 AND org_id = $2 AND serves_previews', [machineId, orgId])).rowCount;
  if (!m) throw new Error(`There is no preview host ${machineId}.`);
  if (!(await retrySlot(machineId, taskId))) throw new Error('That version is not failed on this machine.');
  await audit(orgId, userId, `Retried preview of task ${taskId} on machine ${machineId}`);
}

async function audit(orgId: number, userId: number, text: string): Promise<void> {
  console.log(`machine audit: org ${orgId} user ${userId}: ${text}`);
  await pool.query(`INSERT INTO activity (project_id, kind, title, user_id) SELECT id, 'machine', $2, $3 FROM projects WHERE org_id = $1 ORDER BY id LIMIT 1`, [orgId, text, userId]).catch(() => null);
}

export interface Pairing { machine: MachineView; code: string; expiresAt: string; command: string }

async function newCode(runnerId: number): Promise<{ code: string; expiresAt: Date }> {
  const code = randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})(.{5})/, '$1-$2');
  const expiresAt = new Date(Date.now() + ENROLL_MS);
  await pool.query(`UPDATE runner_enrollments SET used_at = now() WHERE runner_id = $1 AND used_at IS NULL`, [runnerId]);
  await pool.query('INSERT INTO runner_enrollments (runner_id, code_hash, expires_at) VALUES ($1,$2,$3)', [runnerId, sha(code), expiresAt]);
  return { code, expiresAt };
}
// Installs from this OpenPocket, never from the npm registry (OP #524): the agent is built with the app and served at /agent.tgz.
export const installCommandFor = (url: string, code: string): string => `npx -y ${url}/agent.tgz pair --url ${url} --code ${code}`;
export const installCommand = (code: string): string => installCommandFor((config.publicUrl || '<your OpenPocket URL>').replace(/\/$/, ''), code);

export async function addMachine(userId: number, name: string): Promise<Pairing> {
  const orgId = await requireManage(userId);
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new Error('Give the machine a name.');
  const { rows } = await pool.query<{ id: string }>(`INSERT INTO runners (org_id, owner_user_id, name, kind) VALUES ($1,$2,$3,'local_agent') RETURNING id`, [orgId, userId, clean]);
  const id = Number(rows[0]!.id);
  const { code, expiresAt } = await newCode(id);
  await audit(orgId, userId, `Machine "${clean}" added`);
  return { machine: toView((await pool.query<Row>(`${SELECT} WHERE r.id = $1`, [id])).rows[0]!, Date.now()), code, expiresAt: expiresAt.toISOString(), command: installCommand(code) };
}

// A fresh pairing code for a machine that lost its credential (also rotates: the old credential stops working).
export async function repairMachine(userId: number, id: number): Promise<Pairing> {
  const orgId = await requireManage(userId);
  const r = await pool.query(`UPDATE runners SET credential_hash = NULL WHERE id = $1 AND org_id = $2 AND kind = 'local_agent' RETURNING id`, [id, orgId]);
  if (!r.rowCount) throw new Error(`There is no machine ${id}.`);
  const { code, expiresAt } = await newCode(id);
  await audit(orgId, userId, `Machine ${id} credential rotated`);
  return { machine: toView((await pool.query<Row>(`${SELECT} WHERE r.id = $1`, [id])).rows[0]!, Date.now()), code, expiresAt: expiresAt.toISOString(), command: installCommand(code) };
}

export interface MachinePatch {
  name?: string; disabled?: boolean; capacity?: number; authMode?: 'subscription' | 'api_key'; allowApp?: boolean; allowSimulator?: boolean; allowBrowser?: boolean; keepAvailable?: boolean; autoRestart?: boolean;
  // null = follow the project (OP #536).
  model?: RunModel | null;
  allowedProjects?: number[];
  // Preview host (OP #551): serve previews, for which projects (a subset of allowedProjects, same confirmation), at most this many versions.
  servesPreviews?: boolean;
  previewProjects?: number[];
  previewMaxSlots?: number;
  // Warm slots (OP #720): per project, disk in GB for all slots, days idle before the least recently used is removed.
  slotsPerProject?: number;
  slotDiskGb?: number;
  slotIdleDays?: number;
  // Required when allowedProjects gains a project: "this machine will see this code" (plan Q7).
  confirmSeesCode?: boolean;
}

export async function updateMachine(userId: number, id: number, p: MachinePatch): Promise<MachineView> {
  const orgId = await requireManage(userId);
  const cur = (await pool.query<Row>(`${SELECT} WHERE r.id = $1 AND r.org_id = $2`, [id, orgId])).rows[0];
  if (!cur) throw new Error(`There is no machine ${id}.`);
  if (p.model !== undefined && p.model !== null && !isRunModel(p.model)) throw new Error('The model is sonnet, opus or follow the project.');
  if (cur.kind === 'github_actions' && (p.name !== undefined || p.capacity !== undefined || p.allowedProjects !== undefined || p.servesPreviews || p.previewProjects !== undefined || p.previewMaxSlots !== undefined || p.slotsPerProject !== undefined || p.slotDiskGb !== undefined || p.slotIdleDays !== undefined)) throw new Error('The GitHub Actions machine is built in; only disabling it is allowed.');
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown): void => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (p.name !== undefined) { const n = p.name.trim().slice(0, 60); if (!n) throw new Error('Give the machine a name.'); set('name', n); }
  if (p.disabled !== undefined) set('disabled', p.disabled);
  if (p.capacity !== undefined) { if (!Number.isInteger(p.capacity) || p.capacity < 1 || p.capacity > 16) throw new Error('Capacity is 1 to 16 runs at a time.'); set('capacity', p.capacity); }
  if (p.authMode !== undefined) { if (p.authMode !== 'subscription' && p.authMode !== 'api_key') throw new Error('Login is subscription or api_key.'); set('auth_mode', p.authMode); }
  if (p.allowApp !== undefined) set('allow_app', p.allowApp);
  if (p.allowSimulator !== undefined) set('allow_simulator', p.allowSimulator);
  if (p.allowBrowser !== undefined) set('allow_browser', p.allowBrowser);
  if (p.keepAvailable !== undefined) set('keep_available', p.keepAvailable);
  if (p.autoRestart !== undefined) set('auto_restart', p.autoRestart);
  if (p.model !== undefined) {
    set('model', p.model);
    await audit(orgId, userId, `Machine "${cur.name}" model: ${p.model ?? 'follow the project'}`);
  }
  if (p.slotsPerProject !== undefined || p.slotDiskGb !== undefined || p.slotIdleDays !== undefined) {
    if (cur.kind !== 'local_agent') throw new Error('Only your own machines keep slots.');
    const bad = checkSlotSettings({ perProject: p.slotsPerProject, diskGb: p.slotDiskGb, idleDays: p.slotIdleDays });
    if (bad) throw new Error(bad);
    if (p.slotsPerProject !== undefined) set('slots_per_project', p.slotsPerProject);
    if (p.slotDiskGb !== undefined) set('slot_disk_gb', p.slotDiskGb);
    if (p.slotIdleDays !== undefined) set('slot_idle_days', p.slotIdleDays);
    await audit(orgId, userId, `Machine "${cur.name}" slots: ${[p.slotsPerProject !== undefined && `${p.slotsPerProject} per project`, p.slotDiskGb !== undefined && `${p.slotDiskGb} GB`, p.slotIdleDays !== undefined && `${p.slotIdleDays} days idle`].filter(Boolean).join(', ')}`);
  }
  if (p.servesPreviews !== undefined || p.previewProjects !== undefined || p.previewMaxSlots !== undefined) {
    if (cur.kind !== 'local_agent') throw new Error('Only your own machines can serve previews.');
    if (p.previewMaxSlots !== undefined) {
      if (!Number.isInteger(p.previewMaxSlots) || p.previewMaxSlots < 1 || p.previewMaxSlots > 64) throw new Error('A preview host keeps 1 to 64 versions running.');
      set('preview_max_slots', p.previewMaxSlots);
    }
    if (p.previewProjects !== undefined) {
      const want = [...new Set(p.previewProjects.map(Number))].filter(Number.isInteger);
      // Same rule as running code: the machine must already be allowed to see the project (and that took the confirmation).
      const allowed = (p.allowedProjects ?? cur.allowed_projects ?? []).map(Number);
      if (want.some((x) => !allowed.includes(x))) throw new Error('A machine can only serve previews for projects it is allowed to see. Add the project to the machine first.');
      set('preview_projects', want);
      await audit(orgId, userId, `Machine "${cur.name}" serves previews for: ${want.join(', ') || 'none'}`);
    }
    if (p.servesPreviews !== undefined) {
      set('serves_previews', p.servesPreviews);
      await audit(orgId, userId, `Machine "${cur.name}" ${p.servesPreviews ? 'serves' : 'no longer serves'} previews`);
    }
  }
  if (p.allowedProjects !== undefined) {
    const want = [...new Set(p.allowedProjects.map(Number))].filter(Number.isInteger);
    const have = (cur.allowed_projects ?? []).map(Number);
    const added = want.filter((x) => !have.includes(x));
    if (added.length && !p.confirmSeesCode) throw new Error('Adding a project needs your confirmation that this machine will see its code and briefs (confirmSeesCode).');
    if (added.length) {
      const ok = await pool.query<{ id: string }>('SELECT id FROM projects WHERE org_id = $1 AND id = ANY($2::bigint[])', [orgId, added]);
      if (ok.rowCount !== added.length) throw new Error('One of those projects is not in this organisation.');
    }
    set('allowed_projects', want);
    if (p.previewProjects === undefined) set('preview_projects', (cur.preview_projects ?? []).map(Number).filter((x) => want.includes(x)));
    await audit(orgId, userId, `Machine "${cur.name}" allowed projects: ${want.join(', ') || 'none'}`);
  }
  if (sets.length) {
    vals.push(id);
    await pool.query(`UPDATE runners SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
    if (p.disabled !== undefined) {
      await audit(orgId, userId, `Machine "${cur.name}" ${p.disabled ? 'disabled' : 'enabled'}`);
      // A disabled machine stops: its queued work goes back through placement, its credential no longer places anything.
      if (p.disabled) await pool.query(`UPDATE runner_jobs SET cancel = TRUE WHERE runner_id = $1 AND status IN ('queued','leased')`, [id]);
    }
  }
  return toView((await pool.query<Row>(`${SELECT} WHERE r.id = $1`, [id])).rows[0]!, Date.now());
}

export async function removeMachine(userId: number, id: number): Promise<void> {
  const orgId = await requireManage(userId);
  const r = await pool.query(`DELETE FROM runners WHERE id = $1 AND org_id = $2 AND kind = 'local_agent'`, [id, orgId]);
  if (!r.rowCount) throw new Error(`There is no machine ${id}.`);
  await audit(orgId, userId, `Machine ${id} removed`);
}

// ---- project placement settings -------------------------------------------------------------------------------

export interface ProjectPlacement { preset: Preset; list: number[] | null; asleep: AsleepChoice; presets: typeof PRESETS; asleepChoices: typeof ASLEEP_CHOICES; /** OP #774: the project's default machine and whether GitHub is the fallback. */ default: ProjectDefault & { label: string } }

export async function getProjectPlacement(projectId: number): Promise<ProjectPlacement> {
  const { rows } = await pool.query<{ placement_preset: Preset; placement_list: string[] | null; asleep_choice: AsleepChoice }>('SELECT placement_preset, placement_list, asleep_choice FROM projects WHERE id = $1', [projectId]);
  const r = rows[0];
  const preset = r?.placement_preset ?? 'always_github';
  const list = r?.placement_list ? r.placement_list.map(Number) : null;
  const machines = await loadMachines(projectId).catch(() => [] as Machine[]);
  const def = projectDefault({ preset, list, machines, projectId, now: Date.now() });
  const label = machines.find((m) => m.id === def.machineId)?.name ?? 'GitHub';
  return { preset, list, asleep: r?.asleep_choice ?? 'wait_then_fall', presets: PRESETS, asleepChoices: ASLEEP_CHOICES, default: { ...def, label } };
}

/** OP #774: pick the project's default machine (null = GitHub) and whether GitHub is the fallback; written as the existing preset and list. */
export async function setProjectDefaultMachine(userId: number, projectId: number, machineId: number | null, fallback: boolean): Promise<ProjectPlacement> {
  await requireManage(userId);
  const machines = await loadMachines(projectId);
  if (machineId !== null) {
    const m = machines.find((x) => x.id === machineId);
    if (!m || m.kind !== 'local_agent' || m.disabled || !m.allowedProjects.includes(projectId)) throw new Error('That machine may not run this project. Allow it on the Machines page first.');
  }
  const github = machines.find((m) => m.kind === 'github_actions' && !m.disabled)?.id ?? null;
  return setProjectPlacement(userId, projectId, defaultToPlacement(machineId, fallback, github));
}

export async function setProjectPlacement(userId: number, projectId: number, p: { preset?: Preset; list?: number[] | null; asleep?: AsleepChoice }): Promise<ProjectPlacement> {
  const orgId = await requireManage(userId);
  const own = await pool.query('SELECT 1 FROM projects WHERE id = $1 AND org_id = $2', [projectId, orgId]);
  if (!own.rowCount) throw new Error(`There is no project ${projectId}.`);
  if (p.preset !== undefined && !PRESETS.some((x) => x.id === p.preset)) throw new Error('Unknown preset.');
  if (p.asleep !== undefined && !ASLEEP_CHOICES.some((x) => x.id === p.asleep)) throw new Error('Unknown asleep choice.');
  if (p.list) {
    const ok = await pool.query('SELECT id FROM runners WHERE org_id = $1 AND id = ANY($2::bigint[])', [orgId, p.list]);
    if (ok.rowCount !== new Set(p.list).size) throw new Error('The list has a machine that is not in this organisation.');
  }
  // Picking a preset clears a hand-edited list; the list is edited after the preset.
  const preset = p.preset ?? null;
  await pool.query(
    `UPDATE projects SET placement_preset = COALESCE($2, placement_preset),
       placement_list = CASE WHEN $3::boolean THEN $4::bigint[] WHEN $2::text IS NOT NULL THEN NULL ELSE placement_list END,
       asleep_choice = COALESCE($5, asleep_choice) WHERE id = $1`,
    [projectId, preset, p.list !== undefined, p.list ?? null, p.asleep ?? null],
  );
  await audit(orgId, userId, `Project ${projectId} placement: ${preset ?? 'list'}`);
  return getProjectPlacement(projectId);
}

// ---- placing a run ---------------------------------------------------------------------------------------------

export async function loadMachines(projectId: number): Promise<Machine[]> {
  const org = await pool.query<{ org_id: string; repo: string }>(`SELECT org_id, repo_owner || '/' || repo_name AS repo FROM projects WHERE id = $1`, [projectId]);
  if (!org.rows[0]) return [];
  // Placement wants to know which machine has a fresh slot of this project (OP #720).
  const now = Date.now();
  return (await orgMachines(Number(org.rows[0].org_id))).map((r) => toMachine(r, warmState(parseWarmReport(r.load?.warm)[org.rows[0]!.repo], now)));
}

// Where does this run go? Real instances only: preview and staging copies never reach real machines.
// The built-in GitHub machine of a project's org, for a run that must go there whatever the list says (OP #771).
export async function githubMachine(projectId: number): Promise<Machine | null> {
  return (await loadMachines(projectId)).find((m) => m.kind === 'github_actions' && !m.disabled) ?? null;
}

export async function placeRun(projectId: number, taskId: number, exclude: number[] = [], now = Date.now()): Promise<Placement> {
  const pp = await getProjectPlacement(projectId);
  const t = await pool.query<{ asleep_choice: AsleepChoice | null; machine_wait_since: Date | null }>('SELECT asleep_choice, machine_wait_since FROM tasks WHERE id = $1', [taskId]);
  const machines = config.environment === 'production' ? await loadMachines(projectId) : (await loadMachines(projectId)).filter((m) => m.kind === 'github_actions');
  return place({ machines, projectId, preset: pp.preset, list: pp.list, asleep: t.rows[0]?.asleep_choice ?? pp.asleep, waitingSince: t.rows[0]?.machine_wait_since?.getTime() ?? null, exclude, now });
}

// The task's per-run override of the asleep choice (start/continue option).
export async function setTaskAsleep(taskId: number, choice: AsleepChoice | null): Promise<void> {
  if (choice !== null && !ASLEEP_CHOICES.some((x) => x.id === choice)) throw new Error('Unknown asleep choice.');
  await pool.query('UPDATE tasks SET asleep_choice = $2 WHERE id = $1', [taskId, choice]);
}

// Where the latest work round ran, shown as "Ran on" in History.
export async function recordMachine(taskId: number, machineId: number, machineName: string): Promise<void> {
  await pool.query('UPDATE tasks SET machine_id = $2, machine_wait_since = NULL WHERE id = $1', [taskId, machineId]);
  await pool.query(
    `UPDATE task_rounds SET machine_id = $2, machine_name = $3
     WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind IN ('start','followup','steer') ORDER BY n DESC LIMIT 1)`,
    [taskId, machineId, machineName],
  );
}
export async function markWaiting(taskId: number): Promise<void> {
  await pool.query('UPDATE tasks SET machine_wait_since = COALESCE(machine_wait_since, now()) WHERE id = $1', [taskId]);
}

export async function queueJob(runnerId: number, taskId: number, op: 'start' | 'continue', payload: Record<string, unknown>, attempt = 1): Promise<number> {
  const { rows } = await pool.query<{ id: string }>('INSERT INTO runner_jobs (runner_id, task_id, op, payload, attempt) VALUES ($1,$2,$3,$4,$5) RETURNING id', [runnerId, taskId, op, JSON.stringify(payload), attempt]);
  return Number(rows[0]!.id);
}

// ---- the agent side ---------------------------------------------------------------------------------------------

// Pairing code -> long-lived credential. Single use, 15 minutes.
export async function redeemPairing(code: string): Promise<{ credential: string; machineId: number; name: string } | null> {
  const h = sha(code.trim().toUpperCase());
  const { rows } = await pool.query<{ id: string; runner_id: string }>(
    `UPDATE runner_enrollments SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING id, runner_id`, [h]);
  if (!rows[0]) return null;
  const credential = `opm_${randomBytes(32).toString('base64url')}`;
  const r = await pool.query<{ name: string }>('UPDATE runners SET credential_hash = $2 WHERE id = $1 RETURNING name', [rows[0].runner_id, sha(credential)]);
  return { credential, machineId: Number(rows[0].runner_id), name: r.rows[0]!.name };
}

export interface AgentIdentity { machineId: number; orgId: number; name: string; disabled: boolean; capacity: number; allowedProjects: number[] }
export async function authAgent(bearer: string): Promise<AgentIdentity | null> {
  if (!bearer.startsWith('opm_')) return null;
  const { rows } = await pool.query<{ id: string; org_id: string; name: string; disabled: boolean; capacity: number; allowed_projects: string[] }>(
    `SELECT id, org_id, name, disabled, capacity, allowed_projects FROM runners WHERE credential_hash = $1 AND kind = 'local_agent'`, [sha(bearer)]);
  const r = rows[0];
  return r ? { machineId: Number(r.id), orgId: Number(r.org_id), name: r.name, disabled: r.disabled, capacity: r.capacity, allowedProjects: r.allowed_projects.map(Number) } : null;
}

export interface BeatInfo {
  version?: string; load?: Record<string, unknown>; authMode?: string;
  // OP #532: the jobs the agent runs now, a fresh id per agent start, and how long the agent has been up (seconds).
  jobs?: number[]; bootId?: string; uptime?: number;
  // OP #551: the agent's public key for preview secrets, and the digest of each project's bundle it already holds (so they are sent once).
  previewKey?: string; previewDigests?: Record<string, string>;
  // OP #552: who opened which version through the proxy since the last heartbeat (at in ms, user id from the signed link).
  previewOpens?: { at: number; user: number | null; projectId: number; task: number | null }[];
}
export interface BeatResult { slots: SlotSettings; previews: PreviewAssignment | null; stop: number[]; capacity: number; settings: { allowApp: boolean; allowSimulator: boolean; allowBrowser: boolean; keepAvailable: boolean; autoRestart: boolean; authMode: string }; released: LostJob[] }

export async function heartbeat(machineId: number, info: BeatInfo, now = Date.now()): Promise<BeatResult> {
  const r = await pool.query<{ capacity: number; allow_app: boolean; allow_simulator: boolean; allow_browser: boolean; keep_available: boolean; auto_restart: boolean; auth_mode: string; slots_per_project: number | null; slot_disk_gb: number | null; slot_idle_days: number | null }>(
    `UPDATE runners SET last_seen_at = now(), agent_version = COALESCE($2, agent_version), load = COALESCE($3::jsonb, load),
       reported_jobs = CASE WHEN $4::boolean THEN $5::bigint[] ELSE reported_jobs END, reported_at = CASE WHEN $4::boolean THEN now() ELSE reported_at END,
       agent_boot_id = COALESCE($6, agent_boot_id)
     WHERE id = $1 RETURNING capacity, allow_app, allow_simulator, allow_browser, keep_available, auto_restart, auth_mode, slots_per_project, slot_disk_gb, slot_idle_days`,
    [machineId, info.version?.slice(0, 40) ?? null, info.load ? JSON.stringify(info.load) : null, Array.isArray(info.jobs), info.jobs ?? null, info.bootId?.slice(0, 80) ?? null]);
  // The agent reports whether it runs on a subscription or a key (Q9); a mismatch with the setting is kept as reported.
  if (info.authMode === 'subscription' || info.authMode === 'api_key') await pool.query('UPDATE runners SET auth_mode = $2 WHERE id = $1', [machineId, info.authMode]);
  const s = r.rows[0]!;
  const released = await reconcileBeat(machineId, info, now);
  // Preview host (OP #551): remember the agent's key and slot report, answer with what to start, stop and follow.
  const previews = await previewBeat(machineId, info, now);
  const stop = await pool.query<{ id: string }>(`SELECT id FROM runner_jobs WHERE runner_id = $1 AND cancel AND status IN ('queued','leased')`, [machineId]);
  return { slots: slotSettings({ perProject: s.slots_per_project ?? undefined, diskGb: s.slot_disk_gb ?? undefined, idleDays: s.slot_idle_days ?? undefined }), previews, stop: stop.rows.map((x) => Number(x.id)), capacity: s.capacity, settings: { allowApp: s.allow_app, allowSimulator: s.allow_simulator, allowBrowser: s.allow_browser, keepAvailable: s.keep_available, autoRestart: s.auto_restart, authMode: info.authMode ?? s.auth_mode }, released };
}

async function previewBeat(machineId: number, info: BeatInfo, now: number): Promise<PreviewAssignment | null> {
  try {
    const m = (await pool.query<{ serves_previews: boolean; preview_projects: string[] }>('SELECT serves_previews, preview_projects FROM runners WHERE id = $1', [machineId])).rows[0];
    if (!m?.serves_previews) return null;
    if (typeof info.previewKey === 'string' && info.previewKey.length > 20 && info.previewKey.length < 200) await pool.query('UPDATE runners SET preview_key = $2 WHERE id = $1 AND preview_key IS DISTINCT FROM $2', [machineId, info.previewKey]);
    await recordSlots(machineId, info.load, m.preview_projects.map(Number));
    await recordOpens(machineId, info.previewOpens, m.preview_projects.map(Number));
    return await assignmentFor(machineId, now, info.previewDigests);
  } catch (err) { console.error(`preview host ${machineId}`, (err as Error).message); return null; }
}

// OP #532: the jobs leased to this machine against what the agent says it runs (machinerelease.ts judgeBeat).
// The agent's start is taken as now - its uptime, on this server's clock, so a clock that is off on the machine changes nothing.
async function reconcileBeat(machineId: number, info: BeatInfo, now: number): Promise<LostJob[]> {
  if (!Array.isArray(info.jobs)) return [];
  const leased = await pool.query<{ id: string; started_at: Date | null; missed_beats: number }>(
    `SELECT id, started_at, missed_beats FROM runner_jobs WHERE runner_id = $1 AND status = 'leased'`, [machineId]);
  if (!leased.rowCount) return [];
  // A few seconds of slack for the heartbeat's time on the wire: a job leased right around the start falls to the 2-heartbeat rule.
  const agentStartedAt = typeof info.uptime === 'number' && Number.isFinite(info.uptime) && info.uptime >= 0 ? now - info.uptime * 1000 - START_SLACK_MS : null;
  const v = judgeBeat(leased.rows.map((j) => ({ id: Number(j.id), leasedAt: j.started_at?.getTime() ?? 0, missed: j.missed_beats })), { reported: info.jobs, agentStartedAt });
  if (v.seen.length) await pool.query(`UPDATE runner_jobs SET missed_beats = 0 WHERE id = ANY($1::bigint[]) AND missed_beats <> 0`, [v.seen]);
  for (const m of v.missed) await pool.query(`UPDATE runner_jobs SET missed_beats = $2 WHERE id = $1 AND status = 'leased'`, [m.id, m.n]);
  const out: LostJob[] = [];
  for (const why of ['restart', 'missing'] as const) {
    const ids = v.release.filter((x) => x.why === why).map((x) => x.id);
    if (ids.length) out.push(...(await releaseJobs(ids, why)));
  }
  return out;
}

export interface LeasedJob { id: number; taskId: number; op: string; payload: Record<string, unknown>; attempt: number; leaseSeconds: number }

// One queued job, if the machine has a free slot and still has the project allowed. Claimed in one statement.
export async function leaseJob(agent: AgentIdentity): Promise<LeasedJob | null> {
  if (agent.disabled) return null;
  const { rows } = await pool.query<{ id: string; task_id: string; op: string; payload: Record<string, unknown>; attempt: number }>(
    `UPDATE runner_jobs SET status = 'leased', lease_until = now() + ($2 || ' milliseconds')::interval, started_at = COALESCE(started_at, now()), phase = COALESCE(phase, 'prepare'), missed_beats = 0
     WHERE id = (
       SELECT j.id FROM runner_jobs j JOIN tasks t ON t.id = j.task_id
       WHERE j.runner_id = $1 AND j.status = 'queued' AND t.project_id = ANY($3::bigint[])
         AND (SELECT count(*) FROM runner_jobs x WHERE x.runner_id = $1 AND x.status = 'leased') < $4
       ORDER BY j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED)
     RETURNING id, task_id, op, payload, attempt`,
    [agent.machineId, String(LEASE_MS), agent.allowedProjects, agent.capacity]);
  const j = rows[0];
  return j ? { id: Number(j.id), taskId: Number(j.task_id), op: j.op, payload: j.payload, attempt: j.attempt, leaseSeconds: LEASE_MS / 1000 } : null;
}

export interface JobInfo { id: number; taskId: number; status: string; cancel: boolean; repo: string; branch: string }
// A job of this machine only: the agent can never touch another machine's work.
export async function ownJob(machineId: number, jobId: number): Promise<JobInfo | null> {
  const { rows } = await pool.query<{ id: string; task_id: string; status: string; cancel: boolean; repo_owner: string; repo_name: string; branch: string }>(
    `SELECT j.id, j.task_id, j.status, j.cancel, p.repo_owner, p.repo_name, t.branch FROM runner_jobs j JOIN tasks t ON t.id = j.task_id JOIN projects p ON p.id = t.project_id
     WHERE j.id = $1 AND j.runner_id = $2`, [jobId, machineId]);
  const r = rows[0];
  return r ? { id: Number(r.id), taskId: Number(r.task_id), status: r.status, cancel: r.cancel, repo: `${r.repo_owner}/${r.repo_name}`, branch: r.branch } : null;
}

export async function renewLease(machineId: number, jobId: number, pushed: boolean): Promise<{ ok: boolean; cancel: boolean }> {
  const { rows } = await pool.query<{ cancel: boolean }>(
    `UPDATE runner_jobs SET lease_until = now() + ($3 || ' milliseconds')::interval, pushed = pushed OR $4 WHERE id = $1 AND runner_id = $2 AND status = 'leased' RETURNING cancel`,
    [jobId, machineId, String(LEASE_MS), pushed]);
  return { ok: !!rows[0], cancel: rows[0]?.cancel ?? false };
}

export async function finishJob(jobId: number, status: 'done' | 'cancelled'): Promise<void> {
  await pool.query(`UPDATE runner_jobs SET status = $2, finished_at = now(), lease_until = NULL WHERE id = $1 AND status IN ('queued','leased')`, [jobId, status]);
}

// A stop: tell the machine on its next heartbeat. Returns whether a local job was running for the task.
export async function cancelTaskJobs(taskId: number): Promise<boolean> {
  const r = await pool.query(`UPDATE runner_jobs SET cancel = TRUE WHERE task_id = $1 AND status IN ('queued','leased')`, [taskId]);
  return !!r.rowCount;
}

export interface LostJob {
  id: number; taskId: number; runnerId: number; machineName: string; pushed: boolean; attempt: number; op: 'start' | 'continue'; payload: Record<string, unknown>;
  // Why it was released (machinerelease.ts) and whether a stop was waiting for it.
  why: ReleaseWhy; cancel: boolean;
}
type LostRow = { id: string; task_id: string; runner_id: string; name: string; pushed: boolean; attempt: number; op: 'start' | 'continue'; payload: Record<string, unknown>; lost_reason: string | null; cancel: boolean };
const toLost = (r: LostRow): LostJob => ({
  id: Number(r.id), taskId: Number(r.task_id), runnerId: Number(r.runner_id), machineName: r.name, pushed: r.pushed, attempt: r.attempt, op: r.op, payload: r.payload,
  why: (['restart', 'missing', 'silent', 'lease'] as const).find((w) => w === r.lost_reason) ?? 'lease', cancel: r.cancel,
});
const LOST_RETURNING = `RETURNING j.id, j.task_id, j.runner_id, (SELECT name FROM runners WHERE id = j.runner_id) AS name, j.pushed, j.attempt, j.op, j.payload, j.lost_reason, j.cancel`;

// These leased jobs are no longer on their machine: lost, with the reason. Claimed in one statement, so each is handled once.
export async function releaseJobs(ids: number[], why: ReleaseWhy): Promise<LostJob[]> {
  if (!ids.length) return [];
  const { rows } = await pool.query<LostRow>(
    `UPDATE runner_jobs j SET status = 'lost', finished_at = now(), lease_until = NULL, lost_reason = $2 WHERE j.id = ANY($1::bigint[]) AND j.status = 'leased' ${LOST_RETURNING}`, [ids, why]);
  return rows.map(toLost);
}

// Leases that ran out, and the jobs of machines that went silent (no heartbeat for SILENT_MS: asleep, off, offline).
// Q11: the caller retries once on the next machine when nothing was pushed, otherwise asks (Stuck).
export async function takeLostJobs(): Promise<LostJob[]> {
  const { rows } = await pool.query<LostRow>(
    `UPDATE runner_jobs j SET status = 'lost', finished_at = now(), lease_until = NULL,
       lost_reason = CASE WHEN r.last_seen_at IS NULL OR r.last_seen_at < now() - ($1 || ' milliseconds')::interval THEN 'silent' ELSE 'lease' END
     FROM runners r WHERE r.id = j.runner_id AND j.status = 'leased'
       AND (j.lease_until < now() OR r.last_seen_at IS NULL OR r.last_seen_at < now() - ($1 || ' milliseconds')::interval)
     ${LOST_RETURNING}`, [String(SILENT_MS)]);
  return rows.map(toLost);
}

// Stopping a task (OP #532): a job still queued is cancelled at once; a leased one the machine no longer runs (it restarted,
// left it out of its heartbeat or went quiet) is released at once. What is left really runs and stops through the heartbeat.
export async function releaseForStop(taskId: number, now = Date.now()): Promise<{ cancelledQueued: number; lost: LostJob[]; running: number }> {
  const q = await pool.query(`UPDATE runner_jobs SET status = 'cancelled', cancel = TRUE, finished_at = now() WHERE task_id = $1 AND status = 'queued'`, [taskId]);
  const { rows } = await pool.query<{ id: string; started_at: Date | null; missed_beats: number; last_seen_at: Date | null; reported_jobs: string[] | null; reported_at: Date | null }>(
    `SELECT j.id, j.started_at, j.missed_beats, r.last_seen_at, r.reported_jobs, r.reported_at FROM runner_jobs j JOIN runners r ON r.id = j.runner_id
     WHERE j.task_id = $1 AND j.status = 'leased'`, [taskId]);
  const lost: LostJob[] = [];
  let running = 0;
  for (const j of rows) {
    const why = orphanedAtStop({ jobId: Number(j.id), leasedAt: j.started_at?.getTime() ?? 0, missed: j.missed_beats, lastSeenAt: j.last_seen_at?.getTime() ?? null, reported: j.reported_jobs ? j.reported_jobs.map(Number) : null, reportedAt: j.reported_at?.getTime() ?? null }, now);
    if (why) lost.push(...(await releaseJobs([Number(j.id)], why)));
    else running++;
  }
  return { cancelledQueued: q.rowCount ?? 0, lost, running };
}

// The task's newest released job: what "Run again" starts again.
export async function latestLostJob(taskId: number): Promise<LostJob | null> {
  const { rows } = await pool.query<LostRow>(
    `SELECT j.id, j.task_id, j.runner_id, r.name, j.pushed, j.attempt, j.op, j.payload, j.lost_reason, j.cancel FROM runner_jobs j JOIN runners r ON r.id = j.runner_id
     WHERE j.task_id = $1 AND j.status = 'lost' ORDER BY j.id DESC LIMIT 1`, [taskId]);
  return rows[0] ? toLost(rows[0]) : null;
}

// Which machines already took (and lost) this task's current run, so the retry goes to the next one.
export async function triedMachines(taskId: number): Promise<number[]> {
  const { rows } = await pool.query<{ runner_id: string }>(`SELECT DISTINCT runner_id FROM runner_jobs WHERE task_id = $1 AND status = 'lost'`, [taskId]);
  return rows.map((r) => Number(r.runner_id));
}


export async function hasOpenJob(taskId: number): Promise<boolean> {
  const { rowCount } = await pool.query(`SELECT 1 FROM runner_jobs WHERE task_id = $1 AND status IN ('queued','leased') LIMIT 1`, [taskId]);
  return !!rowCount;
}
export async function queuedJobs(): Promise<{ id: number; taskId: number; runnerId: number; op: 'start' | 'continue'; payload: Record<string, unknown> }[]> {
  const { rows } = await pool.query<{ id: string; task_id: string; runner_id: string; op: 'start' | 'continue'; payload: Record<string, unknown> }>(`SELECT id, task_id, runner_id, op, payload FROM runner_jobs WHERE status = 'queued' ORDER BY id`);
  return rows.map((r) => ({ id: Number(r.id), taskId: Number(r.task_id), runnerId: Number(r.runner_id), op: r.op, payload: r.payload }));
}
// A queued job leaves its machine (the caller places the run again).
export async function moveJob(jobId: number): Promise<void> {
  await pool.query(`UPDATE runner_jobs SET status = 'cancelled', finished_at = now() WHERE id = $1 AND status = 'queued'`, [jobId]);
}

// ---- live preview (OP #513) -----------------------------------------------------------------------------------

// The "Live preview" button of a task: only for a task whose latest run was on one of the owner's machines.
export async function taskLivePreview(taskId: number, now = Date.now()): Promise<LivePreview> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE r.id = (SELECT machine_id FROM tasks WHERE id = $1) AND r.kind = 'local_agent'`, [taskId]);
  const r = rows[0];
  if (!r) return NO_LIVE;
  return livePreview({ taskId, machineId: Number(r.id), allowApp: r.allow_app, status: toView(r, now).status, load: r.load, key: r.credential_hash, now });
}
