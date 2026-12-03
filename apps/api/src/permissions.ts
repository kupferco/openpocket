// Roles and permissions (OP #438, plan #434 section 2.3 as changed by the owner's answers).
//
// Five roles at two levels. Org level: `owner` (the org account: billing, deleting the org, final
// say, cannot be removed by admins) and `admin` (people and settings across the org). Project level:
// `project_admin`, `contributor` (creates and steers tasks, answers plans, comments, looks at
// previews) and `viewer` (looks and comments only). There is no approver role: approvers are named
// in the approval rules (later steps), and any project member except a viewer can be named. No
// custom roles until a later phase. This one table is the single answer for the web, MCP and scope.
export const ORG_ROLES = ['owner', 'admin'] as const;
// `qa` (OP #556, plan #554 part 2): looks, comments, approves or sends back a feature on staging. It creates, edits and deploys nothing.
export const PROJECT_ROLES = ['project_admin', 'contributor', 'qa', 'viewer'] as const;
export const ROLES = [...ORG_ROLES, ...PROJECT_ROLES] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export type Role = (typeof ROLES)[number];

export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

// Who may do what. Every action lists the roles that can; the isolation test is generated from it,
// so an action without a row fails. Viewers see everything, code included, and may comment.
const ALL: readonly Role[] = ROLES;
const NOT_VIEWER: readonly Role[] = ['owner', 'admin', 'project_admin', 'contributor'];
const QA_ROLES: readonly Role[] = ['owner', 'admin', 'project_admin', 'qa'];
const PROJECT_MANAGERS: readonly Role[] = ['owner', 'admin', 'project_admin'];
const ORG_MANAGERS: readonly Role[] = ['owner', 'admin'];

export const PERMISSIONS = {
  // Everyone in the project, viewers included, sees the board, tasks, history, previews and the code.
  'see': ALL,
  'comment': ALL,
  // Features (OP #555, plan #554): anyone on the project may comment on one; deciding what goes into it is for people who may be named approvers.
  'feature.comment': ALL,
  'feature.manage': NOT_VIEWER,
  'feature.approve': NOT_VIEWER,
  // OP #648: whoever can approve on the project may free its prod lock (it reads GitHub first and refuses while a run is active).
  // QA on staging: approve a feature for production or send it back (both take an optional reason).
  'feature.qa_approve': QA_ROLES,
  'start_task': NOT_VIEWER,
  'steer_task': NOT_VIEWER,
  'stop_task': NOT_VIEWER,
  'close_task': NOT_VIEWER,
  // OP #702: change the title of a task or feature (never its ref, branch or PR).
  'rename': PROJECT_MANAGERS,
  'answer_plan': NOT_VIEWER,
  // Approving is decided by the approval rules; the role only says who may be named at all.
  'be_named_approver': [...NOT_VIEWER, 'qa'],
  // OP #647: free a stuck prod lock. Whoever may be named an approver on the project (the project decides, not only owners and admins).
  'release_prod_lock': NOT_VIEWER,
  'change_project_settings': PROJECT_MANAGERS,
  'manage_project_members': PROJECT_MANAGERS,
  'override_approval_rules': PROJECT_MANAGERS,
  'add_remove_projects': ORG_MANAGERS,
  // OP #652: point a project at another repository.
  'move_project': ORG_MANAGERS,
  'manage_connections': ORG_MANAGERS,
  'manage_org_settings': ORG_MANAGERS,
  'lock_org_rules': ORG_MANAGERS,
  'set_member_limits': ORG_MANAGERS,
  'invite_members': ORG_MANAGERS,
  'change_roles': ORG_MANAGERS,
  'turn_off_enhanced_security': ['owner'],
  'allow_zero_human_approval': ['owner'],
  'machine.manage': ORG_MANAGERS,
  'manage_billing': ['owner'],
  'change_usage_limit': ['owner'],
  'delete_org': ['owner'],
  'remove_owner': ['owner'],
} as const satisfies Record<string, readonly Role[]>;

export type Action = keyof typeof PERMISSIONS;
export const ACTIONS = Object.keys(PERMISSIONS) as Action[];

export function can(role: Role, action: Action): boolean {
  return (PERMISSIONS[action] as readonly Role[]).includes(role);
}

// Approving is never a role on its own: it takes the rules to name the member and the role not to be a viewer.
export const canApprove = (role: Role, named: boolean): boolean => named && can(role, 'be_named_approver');

// The strongest role wins when a member has an org role and a project role.
const ORDER: readonly Role[] = ['owner', 'admin', 'project_admin', 'contributor', 'qa', 'viewer'];
export function effectiveRole(orgRole: OrgRole | null, projectRole: ProjectRole | null): Role | null {
  const have = [orgRole, projectRole].filter((r): r is Role => r !== null);
  return ORDER.find((r) => have.includes(r)) ?? null;
}

// Org owners and admins reach every project of the org; other members only the projects they were added to.
// The last owner of an org can neither leave nor be demoted.
export function mayChangeRole(actor: OrgRole, target: OrgRole | null, next: OrgRole | null, activeOwners: number): string | null {
  if (target === 'owner' && actor !== 'owner') return 'Only an owner can change an owner.';
  if (next === 'owner' && actor !== 'owner') return 'Only an owner can make someone an owner.';
  if (target === 'owner' && next !== 'owner' && activeOwners <= 1) return 'An organisation needs at least one owner.';
  return null;
}
