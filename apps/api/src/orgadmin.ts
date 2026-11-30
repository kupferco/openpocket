// Org settings, users, project code and archive, analytics and the org history feed (OP #497, part 3 of plan #482).
// Asked through scope().orgAdmin; the org comes from the principal, never from a handler.
import { pool } from './db.js';
import { principalFor, type Principal } from './orgs.js';
import { can } from './permissions.js';
import { webhookNotes, type HealthNote } from './webhookhealth.js';
import { Refused } from './orgapi.js';
import { writeAudit } from './repos/audit.js';
import { ORG_POLICIES, cleanProjectCode, isPolicyChoice, isPolicyKey, isUserRole, policyRefusal, removalRefusal, roleChangeRefusal, type PolicyChoice, type PolicyKey } from './orgrules.js';

export interface PolicyState { key: PolicyKey; label: string; help: string; choice: PolicyChoice; locked: boolean; blocked: string | null }
export interface HistoryItem { at: string; kind: 'transition' | 'comment' | 'audit'; text: string; actor: string; taskRef: string | null }
export interface WeekCount { week: string; created: number; live: number }

async function manager(userId: number, orgId?: number | null): Promise<Principal> {
  const p = await principalFor(userId, orgId);
  if (!p) throw new Refused('You are not a member of any organisation.');
  return p;
}
const needManager = (p: Principal, action: Parameters<typeof can>[1] = 'manage_org_settings'): void => {
  if (!p.orgRole || !can(p.orgRole, action)) throw new Refused('Only an owner or admin of this organisation can do that.');
};
const activeCount = async (orgId: number, role?: string): Promise<number> => {
  const { rows } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM org_members WHERE org_id = $1 AND status = 'active' AND ($2::text IS NULL OR role = $2)`, [orgId, role ?? null]);
  return Number(rows[0]!.n);
};

export function orgAdminFor(userId: number, currentOrgId?: number | null) {
  return {
    // Each policy: enforced on or off for every project (a locked org row), or left to project admins.
    policies: async (): Promise<PolicyState[]> => {
      const p = await manager(userId, currentOrgId);
      const members = await activeCount(p.orgId);
      const { rows } = await pool.query<{ key: string; value: unknown; locked: boolean }>(
        `SELECT key, value, locked FROM settings WHERE scope = 'org' AND scope_id = $1 AND key = ANY($2)`, [p.orgId, ORG_POLICIES.map((x) => x.key)]);
      return ORG_POLICIES.map((d) => {
        const r = rows.find((x) => x.key === d.key);
        const choice: PolicyChoice = r?.locked ? (r.value === true ? 'on' : 'off') : 'project';
        return { key: d.key, label: d.label, help: d.help, choice, locked: choice !== 'project', blocked: policyRefusal(d.key, 'on', members) };
      });
    },
    setPolicy: async (key: unknown, choice: unknown): Promise<void> => {
      const p = await manager(userId, currentOrgId);
      needManager(p, 'lock_org_rules');
      if (!isPolicyKey(key)) throw new Refused('Unknown policy.');
      if (!isPolicyChoice(choice)) throw new Refused('Choose on, off or project.');
      const refusal = policyRefusal(key, choice, await activeCount(p.orgId));
      if (refusal) throw new Refused(refusal);
      if (choice === 'project') await pool.query(`DELETE FROM settings WHERE scope = 'org' AND scope_id = $1 AND key = $2`, [p.orgId, key]);
      else await pool.query(
        `INSERT INTO settings (project_id, scope, scope_id, key, value, locked, changed_by) VALUES (NULL, 'org', $1, $2, $3::jsonb, TRUE, $4)
         ON CONFLICT (scope, scope_id, key) DO UPDATE SET value = EXCLUDED.value, locked = TRUE, changed_by = EXCLUDED.changed_by, changed_at = now()`,
        [p.orgId, key, JSON.stringify(choice === 'on'), String(userId)]);
      await writeAudit(userId, String(userId), 'delete', `org policy ${key}: ${choice}`);
    },
    setRole: async (memberId: number, role: unknown): Promise<void> => {
      const p = await manager(userId, currentOrgId);
      needManager(p, 'change_roles');
      if (!isUserRole(role)) throw new Refused('Role must be owner, admin, contributor, viewer or guest. There is no approver role.');
      const cur = await pool.query<{ role: string }>(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [p.orgId, memberId]);
      if (!cur.rows[0]) throw new Refused('That person is not a member of this organisation.');
      const why = roleChangeRefusal(p.orgRole!, cur.rows[0].role, role, await activeCount(p.orgId, 'owner'));
      if (why) throw new Refused(why);
      await pool.query(`UPDATE org_members SET role = $3 WHERE org_id = $1 AND user_id = $2`, [p.orgId, memberId, role]);
    },
    removeMember: async (memberId: number): Promise<void> => {
      const p = await manager(userId, currentOrgId);
      needManager(p, 'change_roles');
      const cur = await pool.query<{ role: string }>(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [p.orgId, memberId]);
      if (!cur.rows[0]) throw new Refused('That person is not a member of this organisation.');
      const why = removalRefusal(p.orgRole!, cur.rows[0].role, await activeCount(p.orgId, 'owner'));
      if (why) throw new Refused(why);
      await pool.query(`UPDATE org_members SET status = 'removed', removed_at = now() WHERE org_id = $1 AND user_id = $2`, [p.orgId, memberId]);
      await pool.query(`DELETE FROM project_members WHERE user_id = $2 AND project_id IN (SELECT id FROM projects WHERE org_id = $1)`, [p.orgId, memberId]);
    },
    // Rename a project code. Every ref is built from the code, so the batch rename is this one update; the old code stays as an alias.
    renameProjectCode: async (projectId: number, code: unknown): Promise<{ code: string; previous: string }> => {
      const p = await manager(userId, currentOrgId);
      needManager(p);
      let next: string;
      try { next = cleanProjectCode(code); } catch (e) { throw new Refused((e as Error).message); }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const cur = await client.query<{ code: string }>('SELECT code FROM projects WHERE id = $1 AND org_id = $2 FOR UPDATE', [projectId, p.orgId]);
        if (!cur.rows[0]) throw new Refused(`There's no project with id ${projectId}.`);
        const previous = cur.rows[0].code;
        if (previous === next) { await client.query('ROLLBACK'); return { code: next, previous }; }
        const clash = await client.query(
          `SELECT 1 FROM projects WHERE org_id = $1 AND code = $2 AND id <> $3 UNION ALL SELECT 1 FROM project_code_aliases WHERE org_id = $1 AND code = $2 AND project_id <> $3`, [p.orgId, next, projectId]);
        if (clash.rows.length) throw new Refused(`The code ${next} is already used in this organisation.`);
        await client.query('DELETE FROM project_code_aliases WHERE org_id = $1 AND code = $2', [p.orgId, next]);
        await client.query('INSERT INTO project_code_aliases (org_id, code, project_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [p.orgId, previous, projectId]);
        await client.query('UPDATE projects SET code = $2 WHERE id = $1', [projectId, next]);
        await client.query('COMMIT');
        return { code: next, previous };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally { client.release(); }
    },
    // A ref like BFA-12, current or old code, to the task it names (same org only).
    resolveRef: async (ref: string): Promise<{ taskId: number; projectId: number; currentRef: string } | null> => {
      const p = await manager(userId, currentOrgId);
      const m = /^([A-Za-z][A-Za-z0-9]{1,7})-(\d+)$/.exec(ref.trim());
      if (!m) return null;
      const { rows } = await pool.query<{ id: string; project_id: string; code: string; n: string }>(
        `SELECT t.id, t.project_id, pr.code, t.project_number AS n FROM tasks t JOIN projects pr ON pr.id = t.project_id
         WHERE pr.org_id = $1 AND t.project_number = $3 AND (pr.code = $2 OR EXISTS (SELECT 1 FROM project_code_aliases a WHERE a.project_id = pr.id AND a.code = $2)) LIMIT 1`,
        [p.orgId, m[1]!.toUpperCase(), Number(m[2])]);
      const r = rows[0];
      return r ? { taskId: Number(r.id), projectId: Number(r.project_id), currentRef: `${r.code}-${r.n}` } : null;
    },
    setProjectArchived: async (projectId: number, archived: boolean): Promise<void> => {
      const p = await manager(userId, currentOrgId);
      needManager(p, 'add_remove_projects');
      const r = await pool.query('UPDATE projects SET archived_at = CASE WHEN $3 THEN COALESCE(archived_at, now()) ELSE NULL END, enabled = NOT $3 WHERE id = $1 AND org_id = $2', [projectId, p.orgId, archived]);
      if (!r.rowCount) throw new Refused(`There's no project with id ${projectId}.`);
    },
    // Weekly task counts for the last `weeks` weeks (owners and admins).
    weekly: async (weeks = 12): Promise<WeekCount[]> => {
      const p = await manager(userId, currentOrgId);
      needManager(p);
      const n = Math.min(Math.max(Math.floor(weeks), 1), 52);
      const { rows } = await pool.query<{ week: Date; created: string; live: string }>(
        `WITH w AS (SELECT generate_series(date_trunc('week', now()) - ($2::int - 1) * interval '1 week', date_trunc('week', now()), interval '1 week') AS week)
         SELECT w.week,
           (SELECT count(*) FROM tasks t JOIN projects pr ON pr.id = t.project_id WHERE pr.org_id = $1 AND date_trunc('week', t.created_at) = w.week) AS created,
           (SELECT count(DISTINCT tr.task_id) FROM task_transitions tr JOIN tasks t ON t.id = tr.task_id JOIN projects pr ON pr.id = t.project_id
             WHERE pr.org_id = $1 AND tr.to_state = 'live' AND date_trunc('week', tr.at) = w.week) AS live
         FROM w ORDER BY w.week`, [p.orgId, n]);
      return rows.map((r) => ({ week: r.week.toISOString().slice(0, 10), created: Number(r.created), live: Number(r.live) }));
    },
    // Projects with merged tasks that are not live and no GitHub delivery recorded for 10 minutes (#616).
    webhookHealth: async (): Promise<HealthNote[]> => {
      const p = await manager(userId, currentOrgId);
      needManager(p);
      const { rows } = await pool.query<{ id: string; name: string; repo: string; n: string; oldest: Date | null; last: Date | null }>(
        `SELECT pr.id, pr.name, pr.repo_owner || '/' || pr.repo_name AS repo, count(t.id) AS n, min(COALESCE(t.prod_state_at, t.updated_at)) AS oldest,
           GREATEST((SELECT max(e.received_at) FROM task_event_log e WHERE e.repo = pr.repo_owner || '/' || pr.repo_name), (SELECT max(w.received_at) FROM webhook_log w WHERE lower(w.repo) = lower(pr.repo_owner || '/' || pr.repo_name))) AS last
         FROM projects pr JOIN tasks t ON t.project_id = pr.id AND t.state = 'merged' AND COALESCE(t.prod_state, '') NOT IN ('live', 'failed') AND t.archive_override IS DISTINCT FROM 'archived'
         WHERE pr.org_id = $1 GROUP BY pr.id`, [p.orgId]);
      return webhookNotes(rows.map((r) => ({ projectId: Number(r.id), project: r.name, repo: r.repo, openMerged: Number(r.n), oldestMergedAt: r.oldest?.toISOString() ?? null, lastEventAt: r.last?.toISOString() ?? null })), Date.now());
    },
    // The org history feed from transitions, comments and the audit log. Owners and admins see all of it;
    // anyone else sees only the projects they belong to (and no audit rows).
    history: async (limit = 100): Promise<HistoryItem[]> => {
      const p = await manager(userId, currentOrgId);
      const all = p.orgRole !== null;
      const lim = Math.min(Math.max(Math.floor(limit), 1), 300);
      const visible = `($2::boolean OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = pr.id AND pm.user_id = $3))`;
      const { rows } = await pool.query<{ at: Date; kind: HistoryItem['kind']; text: string; actor: string; ref: string | null }>(
        `SELECT * FROM (
           SELECT tr.at, 'transition' AS kind, COALESCE(tr.from_state || ' → ', '') || COALESCE(tr.to_state, '') AS text, tr.actor, pr.code || '-' || t.project_number AS ref
             FROM task_transitions tr JOIN tasks t ON t.id = tr.task_id JOIN projects pr ON pr.id = t.project_id WHERE pr.org_id = $1 AND ${visible}
           UNION ALL
           SELECT c.created_at, 'comment', c.text, c.author, pr.code || '-' || t.project_number
             FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN projects pr ON pr.id = t.project_id WHERE pr.org_id = $1 AND ${visible}
           UNION ALL
           SELECT a.at, 'audit', a.action || CASE WHEN a.detail = '' THEN '' ELSE ': ' || a.detail END, a.actor, NULL
             FROM audit_log a WHERE $2::boolean AND (a.org_id = $1 OR a.org_id IS NULL)
         ) x ORDER BY at DESC LIMIT $4`, [p.orgId, all, userId, lim]);
      return rows.map((r) => ({ at: r.at.toISOString(), kind: r.kind, text: r.text.slice(0, 300), actor: r.actor, taskRef: r.ref }));
    },
  };
}
