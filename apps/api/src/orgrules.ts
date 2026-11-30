// Pure rules for the settings, users and project pages (OP #497). No database here.
import { mayChangeRole, type OrgRole } from './permissions.js';

// Org policies: each is either enforced org-wide (on or off, a locked org setting) or left to project admins.
export const ORG_POLICIES = [
  { key: 'approval_four_eyes', label: 'Four eyes', help: 'Someone other than the person who started a change must approve it.' },
  { key: 'allow_guests', label: 'Guests', help: 'People added to single projects without being members of the organisation.' },
] as const;
export type PolicyKey = (typeof ORG_POLICIES)[number]['key'];
export type PolicyChoice = 'project' | 'on' | 'off';
export const isPolicyKey = (k: unknown): k is PolicyKey => ORG_POLICIES.some((p) => p.key === k);
export const isPolicyChoice = (c: unknown): c is PolicyChoice => c === 'project' || c === 'on' || c === 'off';

// Four eyes needs a second person. In an organisation of one it cannot be turned on.
export function policyRefusal(key: PolicyKey, choice: PolicyChoice, activeMembers: number): string | null {
  if (key === 'approval_four_eyes' && choice === 'on' && activeMembers < 2) return 'Four eyes needs at least two people in the organisation, so it cannot be turned on yet.';
  return null;
}

// Org roles a person can be given on the Users page. There is no approver role: approvers come from the approval rules.
export const USER_ROLES = ['owner', 'admin', 'contributor', 'viewer', 'guest'] as const;
export type UserRole = (typeof USER_ROLES)[number];
export const isUserRole = (r: unknown): r is UserRole => typeof r === 'string' && (USER_ROLES as readonly string[]).includes(r);
const orgRoleOf = (r: string): OrgRole | null => (r === 'owner' || r === 'admin' ? r : null);

export function roleChangeRefusal(actor: OrgRole, target: string, next: UserRole, activeOwners: number): string | null {
  return mayChangeRole(actor, orgRoleOf(target), orgRoleOf(next), activeOwners);
}
export function removalRefusal(actor: OrgRole, target: string, activeOwners: number): string | null {
  if (target === 'owner' && actor !== 'owner') return 'Only an owner can remove an owner.';
  if (target === 'owner' && activeOwners <= 1) return 'An organisation needs at least one owner.';
  return null;
}

// Project codes: 2 to 8 capitals or digits, starting with a letter (BFA, VIB2).
export function cleanProjectCode(v: unknown): string {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  if (!/^[A-Z][A-Z0-9]{1,7}$/.test(c)) throw new Error('A project code is 2 to 8 letters or digits and starts with a letter, like BFA.');
  return c;
}

// The one message for a task code another project of the org already has (settings, Create project, first run, add_project).
export const codeClashMessage = (code: string): string => `The task code ${code} is already used by another project in this organisation. Pick another one.`;

// "BFA-12" (any case) into its code and number, or null.
export function parseRef(ref: string): { code: string; number: number } | null {
  const m = /^([A-Za-z][A-Za-z0-9]{1,7})-(\d+)$/.exec(ref.trim());
  return m ? { code: m[1]!.toUpperCase(), number: Number(m[2]) } : null;
}
