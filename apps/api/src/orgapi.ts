// Org, members, workspaces and profile (OP #496, part 2 of the team UI, plan #482).
//
// Everything here is asked through scope().orgs (the current org comes from the principal), never from a
// handler. A guest is an org member with role 'guest': no org-level reach, only the projects they were added to.
import { pool } from './db.js';
import { config } from './config.js';
import { principalFor, type Principal } from './orgs.js';
import { can, PROJECT_ROLES, type ProjectRole } from './permissions.js';

export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Refused';
  }
}

export interface MyOrg { id: number; name: string; slug: string; role: string; current: boolean }
export interface OrgMember { userId: number; name: string; login: string; email: string | null; role: string; status: string; joinedAt: string }
export interface ProjectMember { userId: number; name: string; login: string; role: ProjectRole; orgRole: string }
export interface WorkspaceRow { id: number; name: string; isDefault: boolean; projects: { id: number; name: string }[] }
export interface Profile { id: number; name: string; login: string; email: string | null; avatarUrl: string | null }

export const slugify = (s: string): string => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const cleanName = (s: unknown, what: string): string => {
  const v = typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : '';
  if (!v) throw new Refused(`${what} needs a name.`);
  if (v.length > 80) throw new Refused(`${what} name is too long (80 characters at most).`);
  return v;
};

async function me(p: Principal | null): Promise<Principal> {
  if (!p) throw new Refused('You are not a member of any organisation.');
  return p;
}
const needOrgAction = (p: Principal, action: Parameters<typeof can>[1]): void => {
  if (!p.orgRole || !can(p.orgRole, action)) throw new Refused('Only an owner or admin of this organisation can do that.');
};

export function orgsFor(userId: number, currentOrgId?: number | null) {
  const principal = () => principalFor(userId, currentOrgId);
  return {
    // The orgs this user belongs to, and which one is current.
    mine: async (): Promise<MyOrg[]> => {
      const p = await me(await principal());
      const { rows } = await pool.query<{ id: string; name: string; slug: string; role: string }>(
        `SELECT o.id, o.name, o.slug, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id
         WHERE m.user_id = $1 AND m.status = 'active' AND o.status = 'active' ORDER BY o.name, o.id`,
        [userId],
      );
      return rows.map((r) => ({ id: Number(r.id), name: r.name, slug: r.slug, role: r.role, current: Number(r.id) === p.orgId }));
    },
    // Switching is a choice made by the web (a cookie); this checks the user belongs to the org and returns it.
    canSwitchTo: async (orgId: number): Promise<boolean> => {
      const { rows } = await pool.query(`SELECT 1 FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = $1 AND m.org_id = $2 AND m.status = 'active' AND o.status = 'active'`, [userId, orgId]);
      return rows.length > 0;
    },
    // Creating an organisation makes the creator its owner; the database gives it a default workspace named like it.
    create: async (name: unknown): Promise<MyOrg> => {
      if (config.mode === 'single') throw new Refused('This installation has one organisation. Creating more needs multi mode.');
      const n = cleanName(name, 'An organisation');
      const base = slugify(n) || 'org';
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let slug = base;
        for (let i = 2; (await client.query('SELECT 1 FROM orgs WHERE slug = $1', [slug])).rows.length > 0; i++) slug = `${base}-${i}`;
        const o = await client.query<{ id: string }>('INSERT INTO orgs (slug, name, created_by) VALUES ($1,$2,$3) RETURNING id', [slug, n, userId]);
        const id = Number(o.rows[0]!.id);
        await client.query(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,'owner')`, [id, userId]);
        await client.query('COMMIT');
        return { id, name: n, slug, role: 'owner', current: false };
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    rename: async (name: unknown): Promise<{ id: number; name: string }> => {
      const p = await me(await principal());
      needOrgAction(p, 'manage_org_settings');
      const n = cleanName(name, 'An organisation');
      await pool.query('UPDATE orgs SET name = $2 WHERE id = $1', [p.orgId, n]);
      return { id: p.orgId, name: n };
    },
    // Org members with their roles. Owners and admins see everyone; a guest or other member sees only themselves.
    members: async (): Promise<OrgMember[]> => {
      const p = await me(await principal());
      const { rows } = await pool.query<{ user_id: string; name: string | null; login: string; email: string | null; role: string; status: string; joined_at: Date }>(
        `SELECT m.user_id, u.name, u.login, u.email, m.role, m.status, m.joined_at FROM org_members m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = $1 AND m.status = 'active' AND ($2::boolean OR m.user_id = $3) ORDER BY m.joined_at, m.id`,
        [p.orgId, p.orgRole !== null, userId],
      );
      return rows.map((r) => ({ userId: Number(r.user_id), name: r.name ?? r.login, login: r.login, email: r.email, role: r.role, status: r.status, joinedAt: r.joined_at.toISOString() }));
    },
    // Project members; org owners and admins are listed too since they reach every project.
    projectMembers: async (projectId: number): Promise<ProjectMember[]> => {
      const p = await me(await principal());
      const pr = await pool.query<{ org_id: string }>('SELECT org_id FROM projects WHERE id = $1', [projectId]);
      if (!pr.rows[0] || Number(pr.rows[0].org_id) !== p.orgId) throw new Refused(`There's no project with id ${projectId}.`);
      const { rows } = await pool.query<{ user_id: string; name: string | null; login: string; role: ProjectRole | null; org_role: string }>(
        `SELECT m.user_id, u.name, u.login, pm.role, m.role AS org_role FROM org_members m JOIN users u ON u.id = m.user_id
         LEFT JOIN project_members pm ON pm.project_id = $2 AND pm.user_id = m.user_id
         WHERE m.org_id = $1 AND m.status = 'active' AND (pm.user_id IS NOT NULL OR m.role IN ('owner','admin')) ORDER BY u.login`,
        [p.orgId, projectId],
      );
      return rows.map((r) => ({ userId: Number(r.user_id), name: r.name ?? r.login, login: r.login, role: r.role ?? 'project_admin', orgRole: r.org_role }));
    },
    // Adding someone to a project (a guest only sees projects they are added to). Project admins and org managers may.
    setProjectMember: async (projectId: number, memberId: number, role: unknown): Promise<void> => {
      const p = await me(await principal());
      if (!(PROJECT_ROLES as readonly string[]).includes(role as string)) throw new Refused(`Role must be one of ${PROJECT_ROLES.join(', ')}.`);
      await guardProjectManager(p, projectId);
      const m = await pool.query('SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2 AND status = $3', [p.orgId, memberId, 'active']);
      if (!m.rows.length) throw new Refused('That person is not a member of this organisation.');
      await pool.query(
        `INSERT INTO project_members (project_id, user_id, role, added_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [projectId, memberId, role, userId],
      );
    },
    removeProjectMember: async (projectId: number, memberId: number): Promise<void> => {
      const p = await me(await principal());
      await guardProjectManager(p, projectId);
      await pool.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [projectId, memberId]);
    },
    // Workspaces of the current org. A guest sees only the workspaces holding a project they were added to.
    workspaces: async (): Promise<WorkspaceRow[]> => {
      const p = await me(await principal());
      const { rows } = await pool.query<{ id: string; name: string; is_default: boolean; pid: string | null; pname: string | null }>(
        `SELECT w.id, w.name, w.is_default, pr.id AS pid, pr.name AS pname FROM workspaces w
         LEFT JOIN projects pr ON pr.workspace_id = w.id AND pr.enabled
           AND ($2::boolean OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = pr.id AND pm.user_id = $3))
         WHERE w.org_id = $1 ORDER BY w.is_default DESC, w.name, pr.name`,
        [p.orgId, p.orgRole !== null, userId],
      );
      const out = new Map<number, WorkspaceRow>();
      for (const r of rows) {
        const id = Number(r.id);
        const w = out.get(id) ?? { id, name: r.name, isDefault: r.is_default, projects: [] };
        if (r.pid) w.projects.push({ id: Number(r.pid), name: r.pname! });
        out.set(id, w);
      }
      const all = [...out.values()];
      return p.orgRole !== null ? all : all.filter((w) => w.projects.length > 0);
    },
    createWorkspace: async (name: unknown): Promise<{ id: number; name: string }> => {
      const p = await me(await principal());
      needOrgAction(p, 'manage_org_settings');
      const n = cleanName(name, 'A workspace');
      const { rows } = await pool.query<{ id: string }>('INSERT INTO workspaces (org_id, name, created_by) VALUES ($1,$2,$3) RETURNING id', [p.orgId, n, userId]);
      return { id: Number(rows[0]!.id), name: n };
    },
    renameWorkspace: async (id: number, name: unknown): Promise<{ id: number; name: string }> => {
      const p = await me(await principal());
      needOrgAction(p, 'manage_org_settings');
      const n = cleanName(name, 'A workspace');
      const r = await pool.query('UPDATE workspaces SET name = $3 WHERE id = $1 AND org_id = $2', [id, p.orgId, n]);
      if (!r.rowCount) throw new Refused(`There's no workspace with id ${id}.`);
      return { id, name: n };
    },
    // The signed-in person's own profile.
    profile: async (): Promise<Profile> => {
      const { rows } = await pool.query<{ id: string; name: string | null; login: string; email: string | null; avatar_url: string | null }>('SELECT id, name, login, email, avatar_url FROM users WHERE id = $1', [userId]);
      const r = rows[0];
      if (!r) throw new Refused('No such user.');
      return { id: Number(r.id), name: r.name ?? r.login, login: r.login, email: r.email, avatarUrl: r.avatar_url };
    },
    setProfileName: async (name: unknown): Promise<{ name: string }> => {
      const n = cleanName(name, 'A profile');
      await pool.query('UPDATE users SET name = $2 WHERE id = $1', [userId, n]);
      return { name: n };
    },
  };

  async function guardProjectManager(p: Principal, projectId: number): Promise<void> {
    const { rows } = await pool.query<{ org_id: string; role: ProjectRole | null }>(
      'SELECT pr.org_id, pm.role FROM projects pr LEFT JOIN project_members pm ON pm.project_id = pr.id AND pm.user_id = $2 WHERE pr.id = $1',
      [projectId, p.userId],
    );
    const r = rows[0];
    if (!r || Number(r.org_id) !== p.orgId) throw new Refused(`There's no project with id ${projectId}.`);
    const role = p.orgRole ?? r.role;
    if (!role || !can(role, 'manage_project_members')) throw new Refused('Only a project admin, or an owner or admin of the organisation, can change project members.');
  }
}
