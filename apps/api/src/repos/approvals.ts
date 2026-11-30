// Approvals core database layer (OP #439). Rules live in approvals.ts; this reads members, policies and layered settings,
// resolves a task's approvers when it is created, and writes every decision to `approval_decisions`.
import { pool } from '../db.js';
import { redact } from '../redact.js';
import { resolve, canSet, type Layer, type LayerValues } from '../settingslayers.js';
import { getProject } from './projects.js';
import { effectiveRole, type ProjectRole, type OrgRole, type Role } from '../permissions.js';
import {
  resolveApprovers, mayApprove, eligibleCount, complete, agentMemberDefaults, checkMemberLimit, checkOverride, checkZeroHuman,
  approvedByTrailers, type Member, type PolicyLeg, type Environment, type ResolvedApprover, type Verdict,
} from '../approvals.js';

const KEYS = ['approval_four_eyes', 'approval_no_self', 'approval_staging_legs', 'approval_prod_legs'] as const;

export async function approvalLayers(orgId: number, projectId: number, taskId?: number): Promise<LayerValues> {
  const { rows } = await pool.query<{ scope: Layer; key: string; value: unknown; locked: boolean }>(
    `SELECT scope, key, value, locked FROM settings WHERE key = ANY($1) AND
       ((scope = 'org' AND scope_id = $2) OR (scope = 'project' AND scope_id = $3) OR (scope = 'task' AND scope_id = $4))`,
    [KEYS, orgId, projectId, taskId ?? null],
  );
  const out: LayerValues = {};
  for (const r of rows) (out[r.scope] ??= {})[r.key] = { value: r.value as number | boolean, locked: r.locked };
  return out;
}

export async function approvalRules(orgId: number, projectId: number, taskId?: number) {
  const layers = await approvalLayers(orgId, projectId, taskId);
  const v = (k: string) => resolve(k, layers).value;
  return { fourEyes: v('approval_four_eyes') as boolean, noSelf: v('approval_no_self') as boolean, staging: v('approval_staging_legs') as number, prod: v('approval_prod_legs') as number, layers };
}

/** Store a value in one layer; refused when a layer above is locked and the value would loosen it. Org writers may lock. */
export async function setApprovalSetting(a: { orgId: number; projectId?: number; taskId?: number; layer: Layer; key: string; value: number | boolean; locked?: boolean; by: number; actorRole: Role }): Promise<string | null> {
  if (!(KEYS as readonly string[]).includes(a.key)) return `Unknown approval setting: ${a.key}`;
  if (a.layer === 'org' && !['owner', 'admin'].includes(a.actorRole)) return 'Only owners and admins set org rules.';
  if (a.locked && a.layer !== 'org') return 'Only the org can lock a rule.';
  const layers = await approvalLayers(a.orgId, a.projectId ?? 0, a.taskId);
  const ok = canSet(a.key, a.layer, a.value, layers);
  if (!ok.ok) return ok.reason;
  const scopeId = a.layer === 'org' ? a.orgId : a.layer === 'project' ? a.projectId! : a.taskId!;
  await pool.query(
    `INSERT INTO settings (project_id, scope, scope_id, key, value, locked, changed_by)
     SELECT COALESCE($1, (SELECT id FROM projects WHERE org_id = $2 ORDER BY id LIMIT 1)), $3, $4, $5, $6::jsonb, $7, $8 WHERE EXISTS (SELECT 1 FROM projects WHERE org_id = $2) OR $1::bigint IS NOT NULL
     ON CONFLICT (scope, scope_id, key) DO UPDATE SET value = EXCLUDED.value, locked = EXCLUDED.locked, changed_by = EXCLUDED.changed_by, changed_at = now()`,
    [a.projectId ?? null, a.orgId, a.layer, scopeId, a.key, JSON.stringify(a.value), !!a.locked, String(a.by)],
  );
  return null;
}

export async function loadMembers(projectId: number): Promise<{ members: Member[]; ownerId: number; orgId: number }> {
  const p = await pool.query<{ org_id: string }>('SELECT org_id FROM projects WHERE id = $1', [projectId]);
  const orgId = Number(p.rows[0]!.org_id);
  const { rows } = await pool.query<{ user_id: string; org_role: OrgRole | null; project_role: ProjectRole | null; risk_limit: string | null; change_kinds: string[] | null; legs: number[] | null; can_override: boolean | null }>(
    `SELECT u.user_id, om.role AS org_role, pm.role AS project_role, s.risk_limit, s.change_kinds, s.legs, s.can_override
       FROM (SELECT user_id FROM org_members WHERE org_id = $2 AND status = 'active' AND role IN ('owner','admin')
             UNION SELECT user_id FROM project_members WHERE project_id = $1) u
       LEFT JOIN org_members om ON om.org_id = $2 AND om.user_id = u.user_id AND om.status = 'active'
       LEFT JOIN project_members pm ON pm.project_id = $1 AND pm.user_id = u.user_id
       LEFT JOIN member_approval_settings s ON s.project_id = $1 AND s.user_id = u.user_id`,
    [projectId, orgId],
  );
  const members: Member[] = [];
  for (const r of rows) {
    const role = effectiveRole(r.org_role, r.project_role);
    if (role) members.push({ userId: Number(r.user_id), agent: false, role, riskLimit: r.risk_limit === null ? null : Number(r.risk_limit), kinds: r.change_kinds, legs: r.legs, canOverride: r.can_override });
  }
  const a = await pool.query<{ risk_limit: string | null; change_kinds: string[] | null; legs: number[] | null }>('SELECT risk_limit, change_kinds, legs FROM member_approval_settings WHERE project_id = $1 AND agent', [projectId]);
  if (a.rows[0]) members.push({ userId: null, agent: true, role: 'contributor', riskLimit: a.rows[0].risk_limit === null ? null : Number(a.rows[0].risk_limit), kinds: a.rows[0].change_kinds, legs: a.rows[0].legs, canOverride: false });
  const owner = await pool.query<{ user_id: string }>(`SELECT user_id FROM org_members WHERE org_id = $1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`, [orgId]);
  return { members, ownerId: Number(owner.rows[0]?.user_id ?? 1), orgId };
}

export async function loadPolicy(orgId: number, projectId: number, env: Environment): Promise<PolicyLeg[]> {
  const q = async (pid: number | null) => (await pool.query<{ leg: number; label: string; approver_role: string | null; approver_user_id: string | null }>(
    `SELECT leg, label, approver_role, approver_user_id FROM approval_policies WHERE org_id = $1 AND project_id IS NOT DISTINCT FROM $2 AND environment = $3 AND NOT is_template ORDER BY leg, id`, [orgId, pid, env])).rows;
  const rows = (await q(projectId)).length ? await q(projectId) : await q(null);
  return rows.map((r) => ({ leg: r.leg, label: r.label, role: r.approver_role, userId: r.approver_user_id ? Number(r.approver_user_id) : null }));
}

export async function setPolicyLeg(a: { orgId: number; projectId: number | null; environment: Environment; leg: number; label: string; role?: string; userId?: number; actorRole: Role }): Promise<string | null> {
  if (!['owner', 'admin'].includes(a.actorRole) && a.projectId === null) return 'Only owners and admins set org rules.';
  if (a.leg < 1 || a.leg > 3) return 'There are up to three approval steps.';
  await pool.query(`DELETE FROM approval_policies WHERE org_id = $1 AND project_id IS NOT DISTINCT FROM $2 AND environment = $3 AND leg = $4 AND NOT is_template`, [a.orgId, a.projectId, a.environment, a.leg]);
  await pool.query(`INSERT INTO approval_policies (org_id, project_id, environment, leg, label, approver_role, approver_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [a.orgId, a.projectId, a.environment, a.leg, a.label.slice(0, 40), a.role ?? null, a.userId ?? null]);
  return null;
}

// Every task knows its approvers as soon as it is created. Never throws into task creation.
export async function resolveTaskApprovers(taskId: number): Promise<void> {
  try {
    const t = await pool.query<{ project_id: string; org_id: string }>('SELECT project_id, org_id FROM tasks WHERE id = $1', [taskId]);
    if (!t.rows[0]) return;
    const projectId = Number(t.rows[0].project_id);
    const { members, ownerId, orgId } = await loadMembers(projectId);
    const rules = await approvalRules(orgId, projectId, taskId);
    await pool.query('DELETE FROM task_approvals WHERE task_id = $1 AND status = $2', [taskId, 'pending']);
    for (const env of ['staging', 'prod'] as const) {
      const approvers = resolveApprovers(await loadPolicy(orgId, projectId, env), members, env === 'prod' ? rules.prod : rules.staging, ownerId);
      for (const a of approvers) {
        await pool.query(`INSERT INTO task_approvals (task_id, org_id, environment, leg, label, approver_user_id, approver_agent, fallback) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [taskId, orgId, env, a.leg, a.label, a.userId, a.agent, a.fallback]);
      }
    }
  } catch (err) {
    console.error('resolveTaskApprovers failed', (err as Error).message);
  }
}

export async function taskApprovers(taskId: number, env: Environment): Promise<(ResolvedApprover & { status: string })[]> {
  const { rows } = await pool.query<{ leg: number; label: string; approver_user_id: string | null; approver_agent: boolean; fallback: boolean; status: string }>(
    'SELECT leg, label, approver_user_id, approver_agent, fallback, status FROM task_approvals WHERE task_id = $1 AND environment = $2 ORDER BY leg, id', [taskId, env]);
  return rows.map((r) => ({ leg: r.leg, label: r.label, userId: r.approver_user_id ? Number(r.approver_user_id) : null, agent: r.approver_agent, fallback: r.fallback, status: r.status }));
}

export async function writeDecision(a: { taskId: number; env: Environment; leg?: number; userId?: number | null; agent?: boolean; decision: string; reason?: string; risk?: number | null }): Promise<void> {
  const o = await pool.query<{ org_id: string }>('SELECT org_id FROM tasks WHERE id = $1', [a.taskId]);
  await pool.query(
    `INSERT INTO approval_decisions (task_id, org_id, environment, leg, actor_user_id, actor_agent, decision, reason, risk) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [a.taskId, o.rows[0]?.org_id ?? null, a.env, a.leg ?? null, a.userId ?? null, !!a.agent, a.decision, redact(a.reason ?? '').slice(0, 500), a.risk ?? null],
  );
}

/** One approval, human or agent. Refusals are audited too; an agent above its limit hands over instead. */
export async function approveTask(a: { taskId: number; env: Environment; leg: number; userId: number | null; agent?: boolean; risk: number; kind: string | null; files: string[] }): Promise<Verdict & { complete?: boolean }> {
  const t = await pool.query<{ project_id: string; created_by_user_id: string | null }>('SELECT project_id, created_by_user_id FROM tasks WHERE id = $1', [a.taskId]);
  if (!t.rows[0]) return { ok: false, reason: 'No such task.', handOver: false };
  const projectId = Number(t.rows[0].project_id);
  const { members, orgId } = await loadMembers(projectId);
  const member = members.find((m) => (a.agent ? m.agent : m.userId === a.userId));
  if (!member) { await writeDecision({ taskId: a.taskId, env: a.env, leg: a.leg, userId: a.userId, agent: a.agent, decision: 'refused', reason: 'Not a member of this project.', risk: a.risk }); return { ok: false, reason: 'Not a member of this project.', handOver: false }; }
  const approvers = await taskApprovers(a.taskId, a.env);
  const rules = await approvalRules(orgId, projectId, a.taskId);
  const project = await getProject(projectId);
  const org = await pool.query<{ zero_human_approval: boolean }>('SELECT zero_human_approval FROM orgs WHERE id = $1', [orgId]);
  const given = approvers.filter((x) => x.status === 'approved').map((x) => ({ leg: x.leg, userId: x.userId, agent: x.agent }));
  const v = mayApprove({
    member, leg: a.leg, approvers, risk: a.risk, kind: a.kind, files: a.files, creatorId: t.rows[0].created_by_user_id ? Number(t.rows[0].created_by_user_id) : null,
    rules: { fourEyes: rules.fourEyes, noSelf: rules.noSelf, eligibleApprovers: eligibleCount(approvers) }, given,
    zeroHuman: org.rows[0]?.zero_human_approval, projectRiskLimit: project?.autopilot.riskThreshold ?? 1,
  });
  if (!v.ok) {
    await writeDecision({ taskId: a.taskId, env: a.env, leg: a.leg, userId: a.userId, agent: a.agent, decision: v.handOver && a.agent ? 'handed_over' : 'refused', reason: v.reason, risk: a.risk });
    return v;
  }
  await pool.query(`UPDATE task_approvals SET status = 'approved', decided_at = now() WHERE task_id = $1 AND environment = $2 AND leg = $3`, [a.taskId, a.env, a.leg]);
  await writeDecision({ taskId: a.taskId, env: a.env, leg: a.leg, userId: a.userId, agent: a.agent, decision: 'approved', risk: a.risk });
  const after = (await taskApprovers(a.taskId, a.env));
  return { ok: true, complete: complete(after, after.filter((x) => x.status === 'approved')) };
}

/** Names for the GitHub trail: who approved this task (humans by name, the agent as OpenPocket agent). */
export async function approverNames(taskId: number, env: Environment): Promise<{ names: string[]; agent: boolean }> {
  const { rows } = await pool.query<{ name: string | null; actor_agent: boolean }>(
    `SELECT COALESCE(u.name, u.login) AS name, d.actor_agent FROM approval_decisions d LEFT JOIN users u ON u.id = d.actor_user_id
      WHERE d.task_id = $1 AND d.environment = $2 AND d.decision = 'approved' ORDER BY d.id`, [taskId, env]);
  return { names: rows.map((r) => (r.actor_agent ? 'OpenPocket agent' : r.name ?? '')).filter(Boolean), agent: rows.some((r) => r.actor_agent) };
}
export async function mergeTrailers(taskId: number, env: Environment): Promise<string | undefined> {
  try { return approvedByTrailers((await approverNames(taskId, env)).names) || undefined; } catch { return undefined; }
}

export async function setMemberSettings(a: { projectId: number; userId: number | null; agent?: boolean; riskLimit: number | null; kinds?: string[] | null; legs?: number[] | null; canOverride?: boolean | null; actorRole: Role; by: number }): Promise<string | null> {
  const project = await getProject(a.projectId);
  if (!project) return 'No such project.';
  const err = checkMemberLimit({ actorRole: a.actorRole, riskLimit: a.riskLimit, projectRiskLimit: project.autopilot.riskThreshold, agent: !!a.agent });
  if (err) return err;
  if (a.canOverride !== undefined && a.canOverride !== null && a.agent) return 'The agent never overrides approval rules.';
  const cols = [a.projectId, a.userId, !!a.agent, a.riskLimit, a.kinds ?? null, a.legs ?? null, a.canOverride ?? null, a.by] as const;
  const upd = await pool.query(
    `UPDATE member_approval_settings SET risk_limit = $4, change_kinds = $5, legs = $6, can_override = $7, updated_by = $8, updated_at = now()
      WHERE project_id = $1 AND ((agent AND $3) OR (user_id = $2 AND NOT $3))`, [...cols]);
  if (!upd.rowCount) await pool.query(`INSERT INTO member_approval_settings (project_id, user_id, agent, risk_limit, change_kinds, legs, can_override, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [...cols]);
  return null;
}

/** Turning on autopilot adds the agent as a project member the rules can name; turning it off removes it. */
export async function syncAgentMember(projectId: number, autopilotOn: boolean, riskLimit: number): Promise<void> {
  if (!autopilotOn) { await pool.query('DELETE FROM member_approval_settings WHERE project_id = $1 AND agent', [projectId]); return; }
  const d = agentMemberDefaults(riskLimit);
  await pool.query(
    `INSERT INTO member_approval_settings (project_id, agent, risk_limit, can_override) VALUES ($1, TRUE, $2, FALSE)
     ON CONFLICT (project_id) WHERE agent DO UPDATE SET risk_limit = LEAST(member_approval_settings.risk_limit, EXCLUDED.risk_limit)`, [projectId, Math.min(riskLimit, d.riskLimit ?? riskLimit)]);
}

export async function setZeroHuman(orgId: number, userId: number, role: Role, on: boolean): Promise<string | null> {
  const err = checkZeroHuman(role);
  if (err) return err;
  await pool.query('UPDATE orgs SET zero_human_approval = $2, zero_human_by = $3, zero_human_at = now(), zero_human_summary_at = CASE WHEN $2 THEN now() ELSE zero_human_summary_at END WHERE id = $1', [orgId, on, userId]);
  return null;
}


/**
 * The deploy gate (OP #498). Before a web deploy to prod or staging, the person tapping gives their approval on every step they are named
 * for (the four-eyes and no-self rules apply, refusals are audited); the deploy goes ahead only when every step has one. Projects that
 * never set up approvals (one step, nobody named) are not gated, so today's one-tap flow for the owner stays as it is.
 * Returns a plain sentence when the deploy must wait, else null. Never throws into a deploy: an error here lets it through.
 */
export async function gateDeploy(taskId: number, env: Environment, userId: number): Promise<string | null> {
  try {
    const t = await pool.query<{ project_id: string; org_id: string; risk_score: string | null; kind: string | null; files: { path: string }[] | null }>(
      'SELECT project_id, org_id, risk_score, kind, files FROM tasks WHERE id = $1', [taskId]);
    const row = t.rows[0];
    if (!row) return null;
    const projectId = Number(row.project_id);
    const orgId = Number(row.org_id);
    const rules = await approvalRules(orgId, projectId, taskId);
    const policy = await loadPolicy(orgId, projectId, env);
    if (!policy.length && (env === 'prod' ? rules.prod : rules.staging) <= 1) return null;
    let list = await taskApprovers(taskId, env);
    if (!list.length) { await resolveTaskApprovers(taskId); list = await taskApprovers(taskId, env); }
    for (const leg of new Set(list.filter((a) => a.status !== 'approved' && a.userId === userId).map((a) => a.leg))) {
      const v = await approveTask({ taskId, env, leg, userId, risk: row.risk_score === null ? 0 : Number(row.risk_score), kind: row.kind, files: (row.files ?? []).map((f) => f.path) });
      if (!v.ok && list.filter((a) => a.leg === leg && a.userId === userId).length) return v.reason;
    }
    list = await taskApprovers(taskId, env);
    const open = [...new Set(list.filter((a) => a.status !== 'approved').map((a) => a.leg))].filter((l) => !list.some((a) => a.leg === l && a.status === 'approved'));
    if (!open.length) return null;
    const names = open.map((l) => list.find((a) => a.leg === l)!.label.toLowerCase());
    return `Waiting for the ${names.join(' and ')} approval before it can go ${env === 'prod' ? 'live' : 'to staging'}. Someone named for that step has to approve it.`;
  } catch (err) {
    console.error('gateDeploy failed', (err as Error).message);
    return null;
  }
}
