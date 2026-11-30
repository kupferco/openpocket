// Project approvals and invites (OP #498). Asked through scope().team; the org comes from the principal, never from a handler.
import { pool } from './db.js';
import { config } from './config.js';
import { principalFor, roleOnProject, type Principal } from './orgs.js';
import { can, type Role } from './permissions.js';
import { Refused } from './orgapi.js';
import { sendEmail } from './notify.js';
import { approvalRules, gateDeploy, loadPolicy, setApprovalSetting } from './repos/approvals.js';
import { checkSetup, pickerCandidates, stepsSentence, type Candidate, type LegSetup } from './approvalsetup.js';
import { ENVIRONMENTS, DEFAULT_LEG_LABELS, type Environment } from './approvals.js';
import { acceptRefusal, cleanEmail, cleanInviteRole, hashInviteToken, inviteEmail, inviteExpiry, inviteState, newInviteToken, type InviteState } from './invites.js';

export interface ProjectApprovals {
  environments: { environment: Environment; legs: LegSetup[]; summary: string }[];
  candidates: Candidate[];
  fourEyes: boolean;
  noSelf: boolean;
  templates: { name: string; legs: { label: string; userIds: number[] }[] }[];
  canEdit: boolean;
}
export interface InviteRow { id: number; email: string; projectRole: string; state: InviteState; invitedBy: string; expiresAt: string; createdAt: string }

async function me(userId: number, orgId?: number | null): Promise<Principal> {
  const p = await principalFor(userId, orgId);
  if (!p) throw new Refused('You are not a member of any organisation.');
  return p;
}
async function projectRole(p: Principal, projectId: number): Promise<Role> {
  const role = await roleOnProject(p, projectId);
  if (!role) throw new Refused(`There's no project with id ${projectId}.`);
  return role;
}

export function teamFor(userId: number, currentOrgId?: number | null) {
  const candidates = async (p: Principal, projectId: number): Promise<Candidate[]> => {
    const { rows } = await pool.query<{ user_id: string; name: string | null; login: string; org_role: string; project_role: string | null }>(
      `SELECT m.user_id, u.name, u.login, m.role AS org_role, pm.role AS project_role FROM org_members m JOIN users u ON u.id = m.user_id
       LEFT JOIN project_members pm ON pm.project_id = $2 AND pm.user_id = m.user_id
       WHERE m.org_id = $1 AND m.status = 'active' AND (pm.user_id IS NOT NULL OR m.role IN ('owner','admin'))`, [p.orgId, projectId]);
    return pickerCandidates(rows.map((r) => ({ userId: Number(r.user_id), name: r.name ?? r.login, login: r.login, orgRole: r.org_role, projectRole: r.project_role })));
  };
  const environments = async (p: Principal, projectId: number) => {
    const out = [];
    for (const environment of ENVIRONMENTS) {
      const policy = await loadPolicy(p.orgId, projectId, environment);
      const rules = await approvalRules(p.orgId, projectId);
      const n = Math.max(environment === 'prod' ? rules.prod : rules.staging, 1);
      const legs: LegSetup[] = [];
      for (let leg = 1; leg <= n; leg++) {
        const rows = policy.filter((x) => x.leg === leg);
        legs.push({ leg, label: rows[0]?.label ?? DEFAULT_LEG_LABELS[leg - 1] ?? `Step ${leg}`, userIds: rows.map((r) => r.userId).filter((x): x is number => x != null) });
      }
      out.push({ environment, legs, summary: stepsSentence(legs) });
    }
    return out;
  };
  return {
    // The deploy gate: the tapping user approves the steps they are named for; returns a sentence when the deploy must wait.
    gateDeploy: (taskId: number, env: Environment): Promise<string | null> => gateDeploy(taskId, env, userId),
    approvals: {
      get: async (projectId: number): Promise<ProjectApprovals> => {
        const p = await me(userId, currentOrgId);
        const role = await projectRole(p, projectId);
        const rules = await approvalRules(p.orgId, projectId);
        const t = await pool.query<{ template_name: string; leg: number; label: string; approver_user_id: string | null }>(
          `SELECT template_name, leg, label, approver_user_id FROM approval_policies WHERE org_id = $1 AND is_template AND environment = 'prod' ORDER BY template_name, leg, id`, [p.orgId]);
        const byName = new Map<string, Map<number, { label: string; userIds: number[] }>>();
        for (const r of t.rows) {
          const legs = byName.get(r.template_name) ?? new Map();
          const l = legs.get(r.leg) ?? { label: r.label, userIds: [] as number[] };
          if (r.approver_user_id) l.userIds.push(Number(r.approver_user_id));
          legs.set(r.leg, l); byName.set(r.template_name, legs);
        }
        return {
          environments: await environments(p, projectId), candidates: await candidates(p, projectId), fourEyes: rules.fourEyes, noSelf: rules.noSelf,
          templates: [...byName].map(([name, legs]) => ({ name, legs: [...legs.keys()].sort().map((k) => legs.get(k)!) })),
          canEdit: can(role, 'change_project_settings'),
        };
      },
      // Replaces the legs of one environment: how many are required and who each leg's approvers are.
      set: async (projectId: number, body: { environment?: unknown; legs?: unknown; fourEyes?: unknown }): Promise<void> => {
        const p = await me(userId, currentOrgId);
        const role = await projectRole(p, projectId);
        if (!can(role, 'change_project_settings')) throw new Refused('Only a project admin, owner or admin changes the approval rules.');
        const env = body.environment as Environment;
        if (!ENVIRONMENTS.includes(env)) throw new Refused('Environment must be staging or prod.');
        const ok = checkSetup(body.legs, new Set((await candidates(p, projectId)).map((c) => c.userId)));
        if (!ok.ok) throw new Refused(ok.reason);
        const why = await setApprovalSetting({ orgId: p.orgId, projectId, layer: 'project', key: env === 'prod' ? 'approval_prod_legs' : 'approval_staging_legs', value: ok.legs.length, by: userId, actorRole: role });
        if (why) throw new Refused(why);
        if (typeof body.fourEyes === 'boolean') {
          const w = await setApprovalSetting({ orgId: p.orgId, projectId, layer: 'project', key: 'approval_four_eyes', value: body.fourEyes, by: userId, actorRole: role });
          if (w) throw new Refused(w);
        }
        await pool.query(`DELETE FROM approval_policies WHERE org_id = $1 AND project_id = $2 AND environment = $3 AND NOT is_template`, [p.orgId, projectId, env]);
        for (const l of ok.legs) {
          for (const uid of l.userIds) {
            await pool.query(`INSERT INTO approval_policies (org_id, project_id, environment, leg, label, approver_user_id) VALUES ($1,$2,$3,$4,$5,$6)`, [p.orgId, projectId, env, l.leg, l.label, uid]);
          }
          if (!l.userIds.length) await pool.query(`INSERT INTO approval_policies (org_id, project_id, environment, leg, label) VALUES ($1,$2,$3,$4,$5)`, [p.orgId, projectId, env, l.leg, l.label]);
        }
      },
      // Templates are org wide named setups (prod legs, by label only so they carry to any project); applying one keeps the labels and fills leg count.
      saveTemplate: async (projectId: number, name: unknown): Promise<void> => {
        const p = await me(userId, currentOrgId);
        const role = await projectRole(p, projectId);
        if (!can(role, 'change_project_settings')) throw new Refused('Only a project admin, owner or admin saves templates.');
        const n = typeof name === 'string' ? name.trim().slice(0, 40) : '';
        if (!n) throw new Refused('A template needs a name.');
        const legs = (await environments(p, projectId)).find((e) => e.environment === 'prod')!.legs;
        await pool.query(`DELETE FROM approval_policies WHERE org_id = $1 AND is_template AND template_name = $2`, [p.orgId, n]);
        for (const l of legs) {
          await pool.query(`INSERT INTO approval_policies (org_id, project_id, environment, leg, label, approver_user_id, is_template, template_name) VALUES ($1,NULL,'prod',$2,$3,NULL,TRUE,$4)`, [p.orgId, l.leg, l.label, n]);
        }
      },
    },
    invites: {
      list: async (projectId: number): Promise<InviteRow[]> => {
        const p = await me(userId, currentOrgId);
        const role = await projectRole(p, projectId);
        if (!can(role, 'manage_project_members')) throw new Refused('Only a project admin, owner or admin sees invitations.');
        const { rows } = await pool.query(
          `SELECT i.id, i.email, i.project_role, i.expires_at, i.accepted_at, i.revoked_at, i.created_at, COALESCE(u.name, u.login) AS by
           FROM org_invites i LEFT JOIN users u ON u.id = i.invited_by WHERE i.org_id = $1 AND i.project_id = $2 ORDER BY i.id DESC LIMIT 100`, [p.orgId, projectId]);
        const now = new Date();
        return rows.map((r) => ({ id: Number(r.id), email: r.email, projectRole: r.project_role, state: inviteState({ acceptedAt: r.accepted_at, revokedAt: r.revoked_at, expiresAt: r.expires_at }, now), invitedBy: r.by ?? '', expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString() }));
      },
      create: async (projectId: number, body: { email?: unknown; role?: unknown }): Promise<{ id: number; emailed: boolean; link: string }> => {
        const p = await me(userId, currentOrgId);
        const role = await projectRole(p, projectId);
        if (!can(role, 'manage_project_members')) throw new Refused('Only a project admin, owner or admin invites people.');
        const email = cleanEmail(body.email);
        if (!email) throw new Refused('That does not look like an email address.');
        const projectRoleName = cleanInviteRole(body.role ?? 'contributor');
        if (!projectRoleName) throw new Refused('Role must be project_admin, contributor or viewer.');
        const dup = await pool.query(`SELECT 1 FROM org_members m JOIN users u ON u.id = m.user_id JOIN project_members pm ON pm.user_id = m.user_id AND pm.project_id = $2 WHERE m.org_id = $1 AND m.status = 'active' AND lower(u.email) = $3`, [p.orgId, projectId, email]);
        if (dup.rows.length) throw new Refused('That person is already on this project.');
        await pool.query(`UPDATE org_invites SET revoked_at = now() WHERE org_id = $1 AND project_id = $2 AND email = $3 AND accepted_at IS NULL AND revoked_at IS NULL`, [p.orgId, projectId, email]);
        const { token, hash } = newInviteToken();
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO org_invites (org_id, email, role, project_id, project_role, token_hash, invited_by, expires_at) VALUES ($1,$2,'guest',$3,$4,$5,$6,$7) RETURNING id`,
          [p.orgId, email, projectId, projectRoleName, hash, userId, inviteExpiry(new Date())]);
        const info = await pool.query<{ org: string; project: string; inviter: string }>(
          `SELECT o.name AS org, pr.name AS project, COALESCE(u.name, u.login) AS inviter FROM orgs o, projects pr, users u WHERE o.id = $1 AND pr.id = $2 AND u.id = $3`, [p.orgId, projectId, userId]);
        const link = `${config.publicUrl}/invite/${token}`;
        const mail = inviteEmail({ inviter: info.rows[0]?.inviter ?? 'Someone', org: info.rows[0]?.org ?? 'an organisation', project: info.rows[0]?.project ?? 'a project', role: projectRoleName, link });
        const emailed = await sendEmail(email, mail.subject, mail.text);
        // When email is not set up the link is returned once, to the inviter, so it can be shared by hand.
        return { id: Number(ins.rows[0]!.id), emailed, link: emailed ? '' : link };
      },
      revoke: async (inviteId: number): Promise<void> => {
        const p = await me(userId, currentOrgId);
        const r = await pool.query<{ project_id: string }>('SELECT project_id FROM org_invites WHERE id = $1 AND org_id = $2', [inviteId, p.orgId]);
        if (!r.rows[0]) throw new Refused('No such invitation.');
        const role = await projectRole(p, Number(r.rows[0].project_id));
        if (!can(role, 'manage_project_members')) throw new Refused('Only a project admin, owner or admin cancels invitations.');
        await pool.query('UPDATE org_invites SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL', [inviteId]);
      },
      // The signed-in person takes an invite: a guest of the org (an existing member keeps their role) and a member of the project.
      accept: async (token: string): Promise<{ projectId: number; guest: boolean }> => {
        const { rows } = await pool.query(`SELECT * FROM org_invites WHERE token_hash = $1`, [hashInviteToken(token)]);
        const i = rows[0];
        if (!i) throw new Refused('This invitation is not valid.');
        const why = acceptRefusal(inviteState({ acceptedAt: i.accepted_at, revokedAt: i.revoked_at, expiresAt: i.expires_at }, new Date()));
        if (why) throw new Refused(why);
        const claimed = await pool.query(`UPDATE org_invites SET accepted_by = $2, accepted_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [i.id, userId]);
        if (!claimed.rows.length) throw new Refused('This invitation was already used.');
        const have = await pool.query<{ role: string }>(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2 AND status = 'active'`, [i.org_id, userId]);
        if (!have.rows[0]) {
          await pool.query(`INSERT INTO org_members (org_id, user_id, role, status) VALUES ($1,$2,'guest','active')
            ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'guest', status = 'active', removed_at = NULL`, [i.org_id, userId]);
        }
        await pool.query(`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES ($1,$2,$3,$4) ON CONFLICT (project_id, user_id) DO NOTHING`, [i.project_id, userId, i.project_role ?? 'contributor', i.invited_by]);
        return { projectId: Number(i.project_id), guest: !have.rows[0] || have.rows[0].role === 'guest' };
      },
    },
  };
}
