import { pool } from '../db.js';
import { legacyValues, getDef, parseSetting, resolveSettings, defaultSettings, type Settings, type SettingValue } from '../settings.js';
import { switchBlock } from '../directdeploy.js';
import { getProject, updateProject } from './projects.js';
import { syncAgentMember } from './approvals.js';
import { mergeAutopilot } from '../autopilot.js';
import { canSet, resolve, resolveAll, type Layer, type LayerValues, type Resolved, type Source } from '../settingslayers.js';

// One org per instance for now; the id is what org rows hang on.
export const DEFAULT_ORG_ID = 1;

export async function storedSettings(projectId: number): Promise<Record<string, unknown>> {
  const { rows } = await pool.query<{ key: string; value: unknown }>("SELECT key, value FROM settings WHERE scope = 'project' AND scope_id = $1", [projectId]);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// Effective settings of a project: code defaults, then the legacy columns, then the settings table.
export async function getSettings(projectId: number): Promise<Settings | null> {
  const p = await getProject(projectId);
  if (!p) return null;
  const stored = await storedSettings(projectId);
  const tableOnly = Object.fromEntries(Object.entries(stored).filter(([k]) => !getDef(k)?.legacy));
  // The owner's defaults for sizing and review style sit under the project's own values (the project overrides them).
  return resolveSettings({ ...legacyValues(p), ...(await userDefaults()), ...tableOnly });
}

// Sizing and review style as the owner's default for every project (org layer rows); a project's own value wins.
export async function userDefaults(): Promise<Record<string, SettingValue>> {
  const { rows } = await pool.query<{ key: string; value: SettingValue }>("SELECT key, value FROM settings WHERE scope = 'org' AND scope_id = $1", [DEFAULT_ORG_ID]);
  return Object.fromEntries(rows.filter((r) => getDef(r.key)?.group === 'Sizing').map((r) => [r.key, r.value]));
}

export async function setUserDefaults(patch: Record<string, SettingValue>, by: string): Promise<Record<string, SettingValue>> {
  for (const [k, v] of Object.entries(patch)) {
    if (getDef(k)?.group !== 'Sizing') throw new Error(`${k} cannot be a default for every project`);
    await pool.query(
      `INSERT INTO settings (project_id, scope, scope_id, key, value, changed_by) VALUES (NULL, 'org', $1, $2, $3::jsonb, $4)
       ON CONFLICT (scope, scope_id, key) DO UPDATE SET value = EXCLUDED.value, changed_by = EXCLUDED.changed_by, changed_at = now()`,
      [DEFAULT_ORG_ID, k, JSON.stringify(v), by]);
  }
  return userDefaults();
}

// Validate a patch; the whole patch is refused when a key is unknown or a value is invalid.
export function checkPatch(patch: unknown): Record<string, SettingValue> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Send an object of settings');
  const out: Record<string, SettingValue> = {};
  for (const [k, raw] of Object.entries(patch)) {
    if (!getDef(k)) throw new Error(`Unknown setting: ${k}`);
    const v = parseSetting(k, raw);
    if (v === undefined) throw new Error(`Invalid value for ${k}`);
    out[k] = v;
  }
  return out;
}

export async function setSettings(projectId: number, patch: Record<string, SettingValue>, by: string): Promise<Settings | null> {
  const p = await getProject(projectId);
  if (!p) return null;
  // OP #648: the prod train switch is refused while a batch is in flight or has tasks on board.
  if ('train_enabled' in patch) {
    const cur = ((await getSettings(projectId)) ?? defaultSettings()).train_enabled === true;
    if (cur !== (patch.train_enabled === true)) {
      const { rows } = await pool.query<{ id: string; status: string; members: string }>(
        `SELECT b.id, b.status, (SELECT count(*) FROM prod_batch_members m WHERE m.batch_id = b.id AND m.state IN ('boarding','waiting_checks','ready','merged')) AS members
           FROM prod_batches b WHERE b.project_id = $1 AND b.status IN ('open','departing','merging','deploying','stalled')`, [projectId]);
      const why = switchBlock(rows.map((r) => ({ id: Number(r.id), status: r.status, members: Number(r.members) })));
      if (why) throw new Error(why);
    }
  }
  const ap: Record<string, unknown> = { categories: {} };
  let apChanged = false;
  for (const [k, v] of Object.entries(patch)) {
    if (!getDef(k)?.legacy) {
      await pool.query(
        `INSERT INTO settings (project_id, scope, scope_id, key, value, changed_by) VALUES ($1, 'project', $1, $2, $3::jsonb, $4)
         ON CONFLICT (scope, scope_id, key) DO UPDATE SET value = EXCLUDED.value, changed_by = EXCLUDED.changed_by, changed_at = now()`,
        [projectId, k, JSON.stringify(v), by],
      );
    } else if (k === 'github_prod_approval') await (await import('../projects.js')).setProdApproval(projectId, v ? 'github_approval' : 'voice_confirm', by);
    else {
      apChanged = true;
      if (k === 'risk_limit') ap.riskThreshold = v;
      else if (k === 'autopilot_enabled') ap.enabled = v;
      else if (k === 'autopilot_go_live') ap.goLive = v;
      else (ap.categories as Record<string, unknown>)[k.slice('autopilot_'.length)] = v;
    }
  }
  if (apChanged) {
    const next = mergeAutopilot(p.autopilot, ap);
    await updateProject(projectId, { autopilot: next });
    // Autopilot on = the agent is a project member the approval rules can name (limit never above the project's risk limit).
    await syncAgentMember(projectId, next.enabled, next.riskThreshold);
  }
  return getSettings(projectId);
}

async function layerRows(scope: Layer, scopeId: number): Promise<Record<string, { value: SettingValue; locked: boolean }>> {
  const { rows } = await pool.query<{ key: string; value: SettingValue; locked: boolean }>('SELECT key, value, locked FROM settings WHERE scope = $1 AND scope_id = $2', [scope, scopeId]);
  return Object.fromEntries(rows.map((r) => [r.key, { value: r.value, locked: r.locked }]));
}

// The three layers for a project (and a task): org rows, the project's effective values (legacy columns included), task rows.
export async function loadLayers(projectId: number, taskId?: number): Promise<LayerValues | null> {
  const p = await getProject(projectId);
  if (!p) return null;
  const stored = await layerRows('project', projectId);
  const project: Record<string, { value: SettingValue; locked?: boolean }> = {};
  for (const [k, v] of Object.entries(legacyValues(p))) if (v !== undefined && v !== null) project[k] = { value: v as SettingValue };
  for (const [k, e] of Object.entries(stored)) if (!getDef(k)?.legacy) project[k] = e;
  return { org: await layerRows('org', DEFAULT_ORG_ID), project, task: taskId ? await layerRows('task', taskId) : {} };
}

// resolve over every layer: the values and which layer each came from (what a transition records).
export async function getLayeredSettings(projectId: number, taskId?: number): Promise<{ settings: Settings; layers: Record<string, Source> } | null> {
  const l = await loadLayers(projectId, taskId);
  return l ? resolveAll(l) : null;
}

// Store one value in a layer; refused when an org lock above would be loosened. Org and task rows can set `locked` only on org.
export async function setLayerValue(scope: Layer, scopeId: number, projectId: number | null, key: string, value: SettingValue, by: string, locked = false): Promise<void> {
  if (locked && scope !== 'org') throw new Error('Only the org can lock a setting');
  const layers = projectId ? await loadLayers(projectId, scope === 'task' ? scopeId : undefined) : { org: await layerRows('org', DEFAULT_ORG_ID) };
  const ok = layers ? canSet(key, scope, value, layers) : ({ ok: false, reason: 'Unknown project' } as const);
  if (!ok.ok) throw new Error(ok.reason);
  await pool.query(
    `INSERT INTO settings (project_id, scope, scope_id, key, value, locked, changed_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (scope, scope_id, key) DO UPDATE SET value = EXCLUDED.value, locked = EXCLUDED.locked, changed_by = EXCLUDED.changed_by, changed_at = now()`,
    [scope === 'org' ? null : projectId, scope, scopeId, key, JSON.stringify(value), locked, by],
  );
}

// One key across the layers of a task: its value and the layer that decided it (for the transition log).
export async function resolveKey(projectId: number, taskId: number, key: string): Promise<Resolved> {
  const { rows } = await pool.query<{ scope: Layer; key: string; value: SettingValue; locked: boolean }>(
    `SELECT scope, key, value, locked FROM settings WHERE key = $1 AND ((scope = 'org' AND scope_id = $2) OR (scope = 'project' AND scope_id = $3) OR (scope = 'task' AND scope_id = $4))`,
    [key, DEFAULT_ORG_ID, projectId, taskId]);
  const layers: LayerValues = {};
  for (const r of rows) (layers[r.scope] ??= {})[r.key] = { value: r.value, locked: r.locked };
  return resolve(key, layers);
}
