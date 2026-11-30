// Organisations (OP #438): the owning unit. Every user always has one; a solo user is an org of one.
import { pool } from './db.js';
import { config } from './config.js';
import { effectiveRole, type OrgRole, type ProjectRole, type Role } from './permissions.js';

export interface Principal {
  userId: number;
  orgId: number;
  /** The org-level role (owner, admin), or null when the member only has project roles. */
  orgRole: OrgRole | null;
  /** The raw org membership role: owner, admin, guest (sees only the projects they are added to) or older values. */
  memberRole: string;
}

// Resolved once per request from the user; single mode is always user 1, the owner of the one org.
// `currentOrgId` is the org the person picked in the profile menu; it only counts when they are an active member,
// otherwise (or when none was picked) their default org is used.
export async function principalFor(userId: number, currentOrgId?: number | null): Promise<Principal | null> {
  const { rows } = await pool.query<{ org_id: string; role: string }>(
    `SELECT m.org_id, m.role FROM org_members m JOIN users u ON u.id = m.user_id JOIN orgs o ON o.id = m.org_id AND o.status = 'active'
     WHERE m.user_id = $1 AND m.status = 'active'
     ORDER BY (m.org_id = $2::bigint) DESC, (m.org_id = u.default_org_id) DESC, m.id LIMIT 1`,
    [userId, currentOrgId ?? null],
  );
  const r = rows[0];
  if (!r) return null;
  // A guest (or any other non-manager member) has no org-level reach: only the projects they were added to.
  return { userId, orgId: Number(r.org_id), orgRole: r.role === 'owner' || r.role === 'admin' ? r.role : null, memberRole: r.role };
}

// The role this member has on one project: org owners and admins everywhere, others by their project row.
export async function roleOnProject(p: Principal, projectId: number): Promise<Role | null> {
  const { rows } = await pool.query<{ org_id: string; role: ProjectRole | null }>(
    `SELECT pr.org_id, pm.role FROM projects pr LEFT JOIN project_members pm ON pm.project_id = pr.id AND pm.user_id = $2 WHERE pr.id = $1`,
    [projectId, p.userId],
  );
  const r = rows[0];
  if (!r || Number(r.org_id) !== p.orgId) return null;
  return effectiveRole(p.orgRole, r.role);
}

export async function activeOrgCount(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM orgs WHERE status = 'active'");
  return Number(rows[0]!.n);
}

// Single tenant (self-host) mode is exactly one org with several members allowed. More than one active
// org there means a wrong database, so the start-up check refuses (as it refuses a hosted environment).
export function singleModeOrgError(count: number, mode: string = config.mode): string | null {
  if (mode !== 'single' || count <= 1) return null;
  return `Single tenant mode allows one organisation, but this database has ${count}. Use a database made for this deployment, or switch to multi mode.`;
}

export async function checkSingleModeOrg(): Promise<void> {
  if (config.environment === 'preview') return; // fresh test users each get their own org
  const err = singleModeOrgError(await activeOrgCount());
  if (err) throw new Error(err);
}
