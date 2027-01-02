// The database side of preview hosts (OP #551, plan #475 phases 1 and 5): who serves what, slot rows, what the agent is
// told in each heartbeat, preview secrets. The rules are in previewhost.ts; nothing here decides policy.
import { routedOpenLink } from './previewroutewire.js';
import { pool } from './db.js';
import { testPassword } from './testuser.js';
import { clampHostSlots, dropdown, isServed, listedVersions, parseSlotReport, planHost, previewLink, type Plan, type Slot, type VersionTask } from './previewhost.js';
import { config } from './config.js';
import { formatRef } from './taskref.js';
import { previewSigningKey } from './previewroute.js';
import { PREVIEW_TOKEN_MS, previewGateKey, projectLabel, signPreviewToken, switcherUrl } from './previewaddress.js';
import { needsOwnDatabase } from './sharedpreview.js';
import { previewDbUrl, queuePreviewDatabase, databaseSourceFor } from './sharedpreviewwire.js';
import { holdForDatabase } from './sharedpreview.js';
import { getSettings } from './repos/settings.js';
import { warmRoomFor } from './userlimitsdb.js';
import { decrypt, encrypt, sign } from './crypto.js';
import { checkPreviewSecretName, sealTo, type Sealed } from './previewsecrets.js';
import { tunnelOf } from './livepreview.js';
import { featureRef } from './taskrules.js';
import { featureSlotId, featureVersions, featureNumberOf, isFeatureSlotId, releaseIdOfSlot, type FeatureForHost } from './featureversions.js';

export interface HostProject { id: number; repo: string; code: string | null }

// Machines that serve previews of a project (empty unless the owner opted in on the Machines page).
export async function hostFor(projectId: number): Promise<{ machineId: number; name: string; max: number; load: Record<string, unknown> | null } | null> {
  const { rows } = await pool.query<{ id: string; name: string; preview_max_slots: number | null; load: Record<string, unknown> | null }>(
    `SELECT id, name, preview_max_slots, load FROM runners WHERE kind = 'local_agent' AND serves_previews AND NOT disabled AND credential_hash IS NOT NULL AND $1 = ANY(preview_projects) ORDER BY id LIMIT 1`, [projectId]);
  const r = rows[0];
  return r ? { machineId: Number(r.id), name: r.name, max: clampHostSlots(r.preview_max_slots), load: r.load } : null;
}

// The tasks of a project as the rules see them.
export async function versionTasks(projectId: number): Promise<VersionTask[]> {
  const tasks = await taskVersions(projectId);
  // OP #557: each open feature with tasks merged in is one more version (the whole feature), listed first. Always on (OP #669).
  return [...featureVersions(await featuresForHost(projectId)), ...tasks];
}

// The project's open features as the host rules see them: how many tasks are merged in, whether any of them is visual.
export async function featuresForHost(projectId: number): Promise<FeatureForHost[]> {
  const { rows } = await pool.query<{ id: string; number: number; title: string; branch: string; head_sha: string | null; state: FeatureForHost['state']; pr_number: number | null; merged: string; visual: boolean }>(
    `SELECT r.id, r.number, r.title, r.branch, r.head_sha, r.state, r.pr_number,
            (SELECT count(*) FROM release_tasks rt WHERE rt.release_id = r.id AND rt.state = 'in_feature') AS merged,
            COALESCE((SELECT bool_or(t.needs_preview IS TRUE) FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id WHERE rt.release_id = r.id AND rt.state = 'in_feature'), FALSE) AS visual
       FROM releases r WHERE r.project_id = $1 AND r.state IN ('open','going_out') ORDER BY r.number DESC LIMIT 50`, [projectId]);
  return rows.map((r) => ({ id: Number(r.id), number: r.number, title: r.title, branch: r.branch, headSha: r.head_sha, state: r.state, mergedTasks: Number(r.merged), needsPreview: r.visual, hasBranch: r.head_sha !== null || r.pr_number !== null }));
}

async function taskVersions(projectId: number): Promise<VersionTask[]> {
  const { rows } = await pool.query<{ id: string; project_number: string | null; code: string | null; title: string; branch: string; head_sha: string | null; needs_preview: boolean | null; state: string; prod_state: string | null; archived: boolean; task_type: string | null; pr_number: string | null }>(
    `SELECT t.id, t.project_number, p.code, t.title, t.branch, t.head_sha, t.needs_preview, t.state, t.prod_state, (t.archive_override = 'archived') AS archived, t.task_type, t.pr_number
       FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.project_id = $1 AND t.state NOT IN ('closed') ORDER BY t.id DESC LIMIT 200`, [projectId]);
  return rows.map((t) => {
    const ended = t.archived || t.prod_state === 'live' || t.state === 'merged' || t.state === 'closed';
    const stage = ['pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'stopped'].includes(t.state) ? 'ready' : ['queued', 'working', 'awaiting_push', 'prod_queued'].includes(t.state) ? 'in_progress' : 'other';
    return { taskId: Number(t.id), number: Number(t.project_number ?? t.id), ref: formatRef(t.code, t.project_number ?? t.id), legacyNumber: t.project_number !== null && Number(t.project_number) !== Number(t.id) ? Number(t.id) : undefined, title: t.title, branch: t.branch, headSha: t.head_sha, needsPreview: t.needs_preview === true, stage, ended, hasBranch: t.pr_number !== null || t.head_sha !== null, planning: t.task_type === 'planning' };
  });
}

export async function slotsOf(runnerId: number, projectId?: number): Promise<(Slot & { projectId: number; reason: string | null; port: number | null; stopRequestedAt: number | null; retryRequestedAt: number | null })[]> {
  const { rows } = await pool.query<{ task_id: string | null; release_id: string | null; project_id: string; state: Slot['state']; reason: string | null; port: number | null; sha: string | null; last_request_at: Date | null; opened_at: Date | null; stop_requested_at: Date | null; retry_requested_at: Date | null }>(
    `SELECT task_id, release_id, project_id, state, error AS reason, port, head_sha AS sha, last_request_at, last_opened_at AS opened_at, stop_requested_at, retry_requested_at FROM preview_slots WHERE runner_id = $1 ${projectId ? 'AND project_id = $2' : ''}`, projectId ? [runnerId, projectId] : [runnerId]);
  return rows.map((r) => ({ taskId: r.release_id ? featureSlotId(Number(r.release_id)) : Number(r.task_id), projectId: Number(r.project_id), state: r.state, reason: r.reason, port: r.port, sha: r.sha, lastRequestAt: r.last_request_at?.getTime() ?? null, openedAt: r.opened_at?.getTime() ?? null, stopRequestedAt: r.stop_requested_at?.getTime() ?? null, retryRequestedAt: r.retry_requested_at?.getTime() ?? null }));
}

// What the agent reports in `load.slots` becomes rows; a slot of a task this machine does not serve is ignored.
export async function recordSlots(runnerId: number, load: Record<string, unknown> | undefined, servedProjects: number[]): Promise<void> {
  const report = parseSlotReport(load?.slots);
  if (load?.slots === undefined || !servedProjects.length) return;
  const taskSlots = report.filter((s) => !isFeatureSlotId(s.taskId));
  const featureSlots = report.filter((s) => isFeatureSlotId(s.taskId));
  const { rows } = await pool.query<{ id: string; project_id: string }>('SELECT id, project_id FROM tasks WHERE id = ANY($1::bigint[]) AND project_id = ANY($2::bigint[])', [taskSlots.map((s) => s.taskId), servedProjects]);
  const project = new Map(rows.map((r) => [Number(r.id), Number(r.project_id)]));
  // OP #557: a feature version is a slot with release_id set and no task.
  const features = await pool.query<{ id: string; project_id: string }>('SELECT id, project_id FROM releases WHERE id = ANY($1::bigint[]) AND project_id = ANY($2::bigint[])', [featureSlots.map((s) => releaseIdOfSlot(s.taskId)), servedProjects]);
  const featureProject = new Map(features.rows.map((r) => [Number(r.id), Number(r.project_id)]));
  for (const s of report) {
    const releaseId = releaseIdOfSlot(s.taskId);
    const pid = releaseId !== null ? featureProject.get(releaseId) : project.get(s.taskId);
    if (!pid) continue;
    await pool.query(
      `INSERT INTO preview_slots (runner_id, project_id, task_id, release_id, state, error, port, head_sha, last_request_at, last_opened_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, to_timestamp($9::double precision / 1000), to_timestamp($10::double precision / 1000), now())
       ON CONFLICT (runner_id, project_id, COALESCE(task_id, 0), COALESCE(release_id, 0)) DO UPDATE SET state = EXCLUDED.state, error = EXCLUDED.error, port = EXCLUDED.port, head_sha = EXCLUDED.head_sha,
         last_request_at = EXCLUDED.last_request_at, last_opened_at = EXCLUDED.last_opened_at, updated_at = now(),
         retry_requested_at = CASE WHEN EXCLUDED.state = 'failed' THEN preview_slots.retry_requested_at ELSE NULL END`,
      [runnerId, pid, releaseId === null ? s.taskId : null, releaseId, s.state, s.reason, s.port, s.sha, s.lastRequestAt, s.openedAt]);
  }
  // A version the agent no longer lists has gone: drop the row.
  await pool.query('DELETE FROM preview_slots WHERE runner_id = $1 AND task_id IS NOT NULL AND NOT (task_id = ANY($2::bigint[]))', [runnerId, taskSlots.map((s) => s.taskId)]);
  await pool.query('DELETE FROM preview_slots WHERE runner_id = $1 AND release_id IS NOT NULL AND NOT (release_id = ANY($2::bigint[]))', [runnerId, featureSlots.map((s) => releaseIdOfSlot(s.taskId))]);
}

// The open log (plan #475 "Audit"): one row per open of a version. Only projects this machine serves; capped per beat.
export async function recordOpens(runnerId: number, opens: { at: number; user: number | null; projectId: number; task: number | null }[] | undefined, served: number[]): Promise<void> {
  for (const o of (opens ?? []).slice(0, 200)) {
    if (!served.includes(o.projectId)) continue;
    await pool.query('INSERT INTO preview_opens (project_id, runner_id, task_id, user_id, opened_at) VALUES ($1,$2,$3,$4, to_timestamp($5::double precision / 1000))', [o.projectId, runnerId, o.task, o.user, o.at]);
  }
  await pool.query(`DELETE FROM preview_opens WHERE opened_at < now() - interval '90 days'`);
}
export async function recentOpens(projectId: number, limit = 50): Promise<{ at: string; taskId: number | null; userId: number | null }[]> {
  return (await pool.query<{ opened_at: Date; task_id: string | null; user_id: string | null }>('SELECT opened_at, task_id, user_id FROM preview_opens WHERE project_id = $1 ORDER BY opened_at DESC LIMIT $2', [projectId, limit]))
    .rows.map((r) => ({ at: r.opened_at.toISOString(), taskId: r.task_id ? Number(r.task_id) : null, userId: r.user_id ? Number(r.user_id) : null }));
}

export interface SlotOrder {
  projectId: number; repo: string; branch: string; taskId: number; number: number; sha: string | null;
}
export interface PreviewAssignment {
  // Versions to have running now: worktree from the project mirror, own port, secrets in the environment.
  start: SlotOrder[];
  // OP #598: failed versions someone pressed Try again on: the agent starts them now, not after its two-minute wait.
  retry?: number[];
  stop: { taskId: number; why: string }[];
  // Fetch and reset: the branch moved. No rebuild; the agent reinstalls only if the lockfile changed.
  follow: { taskId: number; sha: string }[];
  remove: number[];
  // The shared secrets bundle, sealed to the machine's key. Absent without a key or without secrets.
  secrets?: Record<string, { digest: string; sealed: Sealed }>;
  // Digest of every project's bundle, so the agent can drop secrets of a project that no longer has any.
  secretDigests?: Record<string, string>;
  // OP #552: the fixed addresses. Absent without the Cloudflare preview domain; the agent then serves no switcher.
  routes?: PreviewRoutes;
  // OP #552: the database url of each version, sealed to the machine. `digest` says changed or not; the agent reports the digest
  // it runs with (`load.slots[id].db`) and the sealed value is sent only when that differs.
  slotDb?: Record<string, { digest: string; sealed?: Sealed }>;
}
export interface PreviewRoutes {
  domain: string;
  // Where the agent sends a browser without a cookie: OpenPocket signs the user in and comes back with a link.
  opener: string | null;
  // OP #820: checks the Worker's signed `x-op-gate` header; the only gate check on the machine.
  gateKey?: string;
  projects: { projectId: number; label: string; repo: string; versions: { taskId: number; number: number; legacy?: number; title: string; feature?: boolean }[] }[];
}

// Stopped by hand and not opened since.
export const isHeld = (s: { stopRequestedAt?: number | null; openedAt: number | null }): boolean => !!s.stopRequestedAt && (s.openedAt === null || s.openedAt < s.stopRequestedAt);
export async function stopSlot(machineId: number, taskId: number): Promise<boolean> {
  const releaseId = releaseIdOfSlot(taskId);
  const q = releaseId !== null
    ? await pool.query('UPDATE preview_slots SET stop_requested_at = now() WHERE runner_id = $1 AND release_id = $2', [machineId, releaseId])
    : await pool.query('UPDATE preview_slots SET stop_requested_at = now() WHERE runner_id = $1 AND task_id = $2', [machineId, taskId]);
  return (q.rowCount ?? 0) > 0;
}

// Try again on a failed version (Machines page): the next heartbeat tells the agent to start it now.
export async function retrySlot(machineId: number, taskId: number): Promise<boolean> {
  const releaseId = releaseIdOfSlot(taskId);
  const q = releaseId !== null
    ? await pool.query(`UPDATE preview_slots SET retry_requested_at = now() WHERE runner_id = $1 AND release_id = $2 AND state = 'failed'`, [machineId, releaseId])
    : await pool.query(`UPDATE preview_slots SET retry_requested_at = now() WHERE runner_id = $1 AND task_id = $2 AND state = 'failed'`, [machineId, taskId]);
  return (q.rowCount ?? 0) > 0;
}
export const RETRY_WINDOW_MS = 5 * 60_000;

// What a preview host is told in a heartbeat. Empty (and cheap) for a machine that serves nothing.
export async function assignmentFor(machineId: number, now = Date.now(), have: Record<string, string> = {}): Promise<PreviewAssignment | null> {
  const m = (await pool.query<{ serves_previews: boolean; preview_projects: string[]; preview_max_slots: number | null; preview_key: string | null; disabled: boolean }>(
    'SELECT serves_previews, preview_projects, preview_max_slots, preview_key, disabled FROM runners WHERE id = $1', [machineId])).rows[0];
  if (!m || !m.serves_previews || m.disabled) return null;
  const projects = m.preview_projects.map(Number);
  const out: PreviewAssignment = { start: [], stop: [], follow: [], remove: [] };
  const allSlots = await slotsOf(machineId);
  const haveDb = dbDigestsReported((await pool.query<{ load: Record<string, unknown> | null }>('SELECT load FROM runners WHERE id = $1', [machineId])).rows[0]?.load ?? null);
  const alive = (s: Slot): boolean => s.state === 'warm' || s.state === 'starting';
  for (const pid of projects) {
    const p = (await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [pid])).rows[0];
    const settings = await getSettings(pid);
    if (!p || !settings) continue;
    const tasks = await versionTasks(pid);
    const mine = allSlots.filter((s) => s.projectId === pid);
    // Per-user cap (OP #727): this project's warm versions plus the user's others stay within the user's limit.
    const room = await warmRoomFor(Number((await pool.query('SELECT user_id FROM projects WHERE id = $1', [pid])).rows[0]?.user_id), pid);
    const projectWarm = room === null ? (settings.preview_warm_slots as number) : Math.min(settings.preview_warm_slots as number, room);
    const plan: Plan = planHost({
      tasks, slots: mine, projectWarm, hostMax: m.preview_max_slots ?? 0,
      usedByOtherProjects: allSlots.filter((s) => s.projectId !== pid && alive(s)).length,
      asked: mine.filter((s) => s.state !== 'warm' && s.state !== 'starting' && s.openedAt !== null && now - s.openedAt < 60_000).map((s) => s.taskId), now,
    });
    // OP #553: a version stopped by hand (Machines page) stays stopped until someone opens it again.
    const held = new Set(mine.filter((s) => isHeld(s)).map((s) => s.taskId));
    plan.start = plan.start.filter((t) => !held.has(t.taskId));
    plan.stop.push(...mine.filter((s) => held.has(s.taskId) && alive(s) && !plan.stop.some((e) => e.taskId === s.taskId)).map((s) => ({ taskId: s.taskId, why: 'room' as const })));
    const repo = `${p.repo_owner}/${p.repo_name}`;
    if (config.cloudflare.domain) {
      const codes = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE lower(code) = lower((SELECT code FROM projects WHERE id = $1))', [pid])).rows.map((r) => r.code);
      const code = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE id = $1', [pid])).rows[0]?.code ?? null;
      (out.routes ??= { domain: config.cloudflare.domain, opener: config.publicUrl || null, gateKey: previewGateKey(previewSigningKey(config.encryptionKey)), projects: [] }).projects.push({
        projectId: pid, repo, label: projectLabel(code, pid, codes),
        versions: dropdown(tasks).filter((v) => v.kind !== 'main').map((v) => ({ taskId: v.taskId!, number: v.number!, ...(tasks.find((t) => t.taskId === v.taskId)?.legacyNumber ? { legacy: tasks.find((t) => t.taskId === v.taskId)!.legacyNumber } : {}), title: v.label.replace(/^Whole feature #\d+ /, '').replace(/^[A-Za-z][A-Za-z0-9]{1,7}-\d+ /, '').replace(/^#\d+ /, ''), ...(tasks.find((t) => t.taskId === v.taskId)?.ref && v.kind !== 'feature' ? { ref: tasks.find((t) => t.taskId === v.taskId)!.ref } : {}), ...(v.kind === 'feature' ? { feature: true, ref: featureRef(code, featureNumberOf(v.number!) ?? v.number!) } : {}) })),
      });
    }
    if (m.preview_key) {
      // OP #679: one rule says where the database comes from. Neon and server urls are made first (the version waits for them);
      // a local one is made by the machine right before the version starts, and none needs nothing.
      const source = await databaseSourceFor(pid);
      const withUrl = source === 'neon' || source === 'server' ? await collectDb(out, pid, tasks, plan, mine, m.preview_key, haveDb) : new Set<number>();
      plan.start = holdForDatabase(plan.start, withUrl, source);
    }
    out.retry = [...(out.retry ?? []), ...mine.filter((s) => s.state === 'failed' && s.retryRequestedAt !== null && now - s.retryRequestedAt < RETRY_WINDOW_MS && plan.start.some((t) => t.taskId === s.taskId)).map((s) => s.taskId)];
    for (const t of plan.start) out.start.push({ projectId: pid, repo, branch: t.branch, taskId: t.taskId, number: t.number, sha: t.headSha });
    out.stop.push(...plan.stop.map((e) => ({ taskId: e.taskId, why: e.why })));
    out.follow.push(...plan.follow);
    out.remove.push(...plan.remove);
  }
  if (m.preview_key && projects.length) {
    const bundle: Record<string, { digest: string; sealed: Sealed }> = {};
    const digests: Record<string, string> = {};
    for (const pid of projects) {
      const env = await previewEnvFor(pid);
      if (!Object.keys(env).length) continue;
      const digest = bundleDigest(env);
      digests[String(pid)] = digest;
      // Sealed once per change: a bundle the agent already holds is not sent again.
      if (have?.[String(pid)] !== digest) bundle[String(pid)] = { digest, sealed: sealTo(m.preview_key, env) };
    }
    if (Object.keys(bundle).length) out.secrets = bundle;
    out.secretDigests = digests;
  }
  return out;
}

// ---- preview secrets (plan #475 Q11) ----
// A keyed digest, not a plain hash of the values: it says only "changed or not".
export const bundleDigest = (env: Record<string, string>): string => sign(`preview-bundle:${JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)))}`);
export async function setPreviewSecrets(projectId: number, values: Record<string, string>): Promise<string[]> {
  for (const [name, v] of Object.entries(values)) {
    const bad = checkPreviewSecretName(name);
    if (bad) throw new Error(bad);
    if (typeof v !== 'string' || v.length === 0 || v.length > 20_000) throw new Error(`${name} needs a value of 1 to 20,000 characters.`);
  }
  for (const [name, v] of Object.entries(values)) {
    await pool.query(
      `INSERT INTO preview_secrets (project_id, name, value_enc) VALUES ($1,$2,$3) ON CONFLICT (project_id, name) DO UPDATE SET value_enc = EXCLUDED.value_enc, updated_at = now()`,
      [projectId, name, encrypt(v)]);
  }
  return previewSecretNames(projectId);
}
export async function previewSecretNames(projectId: number): Promise<string[]> {
  return (await pool.query<{ name: string }>('SELECT name FROM preview_secrets WHERE project_id = $1 ORDER BY name', [projectId])).rows.map((r) => r.name);
}
export async function removePreviewSecret(projectId: number, name: string): Promise<void> {
  await pool.query('DELETE FROM preview_secrets WHERE project_id = $1 AND name = $2', [projectId, name]);
}
// The values, plus the one-tap test login password (fake data only, derived per repo). Only ever sealed to a machine.
async function previewEnvFor(projectId: number): Promise<Record<string, string>> {
  const rows = (await pool.query<{ name: string; value_enc: string }>('SELECT name, value_enc FROM preview_secrets WHERE project_id = $1', [projectId])).rows;
  const env: Record<string, string> = {};
  for (const r of rows) { try { env[r.name] = decrypt(r.value_enc); } catch { console.error(`preview secret ${r.name} of project ${projectId} could not be read`); } }
  const p = (await pool.query<{ repo_owner: string; repo_name: string }>('SELECT repo_owner, repo_name FROM projects WHERE id = $1', [projectId])).rows[0];
  if (p) env.PREVIEW_TEST_PASSWORD = testPassword({ owner: p.repo_owner, name: p.repo_name });
  return env;
}

// ---- views ----
export async function previewHostView(machineId: number): Promise<{ slots: Awaited<ReturnType<typeof slotsOf>>; address: string | null }> {
  const slots = await slotsOf(machineId);
  const r = (await pool.query<{ load: Record<string, unknown> | null }>('SELECT load FROM runners WHERE id = $1', [machineId])).rows[0];
  const t = tunnelOf(r?.load ?? null);
  return { slots, address: t?.state === 'up' && t.hostname ? previewLink({ host: t.hostname }) : null };
}
export { isServed };

// ---- databases of versions (OP #552) ----
const dbDigest = (url: string): string => sign(`preview-db:${url}`);
// The digest each running version reports (`load.slots[id].db`).
export function dbDigestsReported(load: Record<string, unknown> | null): Record<string, string> {
  const slots = load?.slots;
  if (!slots || typeof slots !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(slots as Record<string, unknown>)) { const d = (v as { db?: unknown })?.db; if (typeof d === 'string') out[id] = d; }
  return out;
}

// Every version that runs or is about to gets its database url: its own branch for a database task, else the shared copy.
// A copy that does not exist yet is queued (Neon, or `<app>_preview`) and the version starts without a url until it does.
async function collectDb(out: PreviewAssignment, projectId: number, tasks: VersionTask[], plan: Plan, mine: Slot[], key: string, have: Record<string, string>): Promise<Set<number>> {
  const withUrl = new Set<number>();
  const ids = new Set<number>([...plan.start.map((t) => t.taskId), ...mine.filter((s) => s.state === 'warm' || s.state === 'starting').map((s) => s.taskId)]);
  if (!ids.size) return withUrl;
  const meta = (await pool.query<{ id: string; kind: string | null; change_type: string | null }>('SELECT id, kind, change_type FROM tasks WHERE id = ANY($1::bigint[])', [[...ids].filter((i) => !isFeatureSlotId(i))])).rows;
  const listed = new Set(listedVersions(tasks).map((t) => t.taskId));
  let sharedMissing = false;
  // OP #557: a feature version runs on the shared copy (a database task's own branch belongs to that task's version).
  for (const id of ids) {
    if (!isFeatureSlotId(id) || !listed.has(id)) continue;
    const url = await previewDbUrl(projectId, null);
    if (!url) { sharedMissing = true; continue; }
    const digest = dbDigest(url);
    withUrl.add(id);
    (out.slotDb ??= {})[String(id)] = have[String(id)] === digest ? { digest } : { digest, sealed: sealTo(key, { DATABASE_URL: url }) };
  }
  for (const m of meta) {
    const id = Number(m.id);
    if (!listed.has(id)) continue;
    const own = needsOwnDatabase({ kind: m.kind, changeType: m.change_type });
    const url = (own ? await previewDbUrl(projectId, id) : null) ?? await previewDbUrl(projectId, null);
    if (!url) { if (own) await queuePreviewDatabase({ projectId, taskId: id }).catch(() => undefined); else sharedMissing = true; continue; }
    const digest = dbDigest(url);
    withUrl.add(id);
    (out.slotDb ??= {})[String(id)] = have[String(id)] === digest ? { digest } : { digest, sealed: sealTo(key, { DATABASE_URL: url }) };
  }
  if (sharedMissing) await queuePreviewDatabase({ projectId, taskId: null }).catch(() => undefined);
  return withUrl;
}

// The signed link that opens the project's fixed address for one signed-in user (plan #475 "Sign-in"). Null: the project has no
// preview host, no preview domain, or the host's tunnel is not up. The agent swaps the token for an 8-hour cookie.
export async function previewOpenLink(projectId: number, userId: number, i: { task?: number | string | null; path?: string | null } = {}, now = Date.now()): Promise<{ url: string } | { error: string }> {
  if (!config.cloudflare.domain) return { error: 'Fixed preview addresses need the preview domain (TUNNEL_DOMAIN and the Cloudflare settings).' };
  // A project with routes goes through the preview Worker, whatever runs behind it (OP #798).
  const routed = await routedOpenLink(projectId, userId, i, now);
  if (routed) return routed;
  const host = await hostFor(projectId);
  if (!host) return { error: 'No machine serves previews of this project.' };
  const m = (await pool.query<{ credential_hash: string | null }>('SELECT credential_hash FROM runners WHERE id = $1', [host.machineId])).rows[0];
  const t = tunnelOf(host.load);
  if (!m?.credential_hash) return { error: 'The preview host has no credential.' };
  if (t?.state !== 'up') return { error: 'The preview host is not online right now.' };
  const row = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE id = $1', [projectId])).rows[0];
  if (!row) return { error: 'Not found' };
  const codes = (await pool.query<{ code: string | null }>('SELECT code FROM projects WHERE lower(code) = lower($1)', [row.code])).rows.map((r) => r.code);
  const token = signPreviewToken(m.credential_hash, { k: 'pv', m: host.machineId, p: projectId, u: userId, exp: now + PREVIEW_TOKEN_MS });
  return { url: switcherUrl({ label: projectLabel(row.code, projectId, codes), domain: config.cloudflare.domain, taskNumber: i.task ?? null, path: i.path ?? null, token }) };
}
