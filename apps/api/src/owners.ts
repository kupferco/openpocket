// Owners of features and tasks (OP #750). One pure rule file shared by the API and the web.
//
// The choice: the owner of a task or feature is the user who created it (`tasks.created_by_user_id`,
// `releases.created_by_user_id`). A task made without picking a feature gets a feature made by the same user, so
// they match. A colleague who adds a task to someone else's feature owns that task, the feature stays with its
// creator. Rows from before owners existed belong to the project's user (user 1 on a converted instance).
import type { Role } from './permissions.js';

export interface Owner { id: number; name: string; login: string; avatarUrl: string | null }

/** All, Mine, or one person by user id. */
export type OwnerFilter = 'all' | 'mine' | number;

/** The name shown: the profile name, else the login. */
export const ownerName = (o: { name?: string | null; login: string }): string => (o.name?.trim() || o.login);

/** Owners are shown only when more than one person owns something; a one-person instance looks as before. */
export const showOwners = (owners: readonly (number | null | undefined)[]): boolean => new Set(owners.filter((x): x is number => typeof x === 'number')).size > 1;

/** Org owners, admins and project admins act on anything; others only on what they own. A row without an owner (old data) is anyone's. */
const ANY_OWNER: readonly Role[] = ['owner', 'admin', 'project_admin'];
export function mayActOnOwned(role: Role, userId: number, ownerId: number | null | undefined): boolean {
  if (ANY_OWNER.includes(role)) return true;
  if (role !== 'contributor') return false;
  return ownerId == null || ownerId === userId;
}

export const OWNER_DENIED = 'Only the owner of this, or the project owner, can do that. You can comment.';

export function ownerMatches(filter: OwnerFilter, ownerId: number | null | undefined, meId: number | null): boolean {
  if (filter === 'all') return true;
  if (filter === 'mine') return ownerId == null || ownerId === meId;
  return ownerId === filter;
}

/** Mine for people who are not the project owner (and only when several people own things), else All. */
export function defaultOwnerFilter(multiOwner: boolean, isProjectOwner: boolean): OwnerFilter {
  return multiOwner && !isProjectOwner ? 'mine' : 'all';
}

export const ownerFilterKey = (user: string | null | undefined) => `openpocket_owner_filter:${user || 'me'}`;

/** The saved choice if it is still valid (a person who still owns something), else null so the default applies. */
export function readOwnerFilter(raw: string | null, ownerIds: readonly number[]): OwnerFilter | null {
  if (raw === 'all' || raw === 'mine') return raw;
  const n = Number(raw);
  return raw && Number.isInteger(n) && ownerIds.includes(n) ? n : null;
}

/** Owners of the given rows, each once, in first-seen order, for the filter's person list. */
export function ownersIn<T extends { owner?: Owner | null }>(rows: readonly T[]): Owner[] {
  const seen = new Map<number, Owner>();
  for (const r of rows) if (r.owner && !seen.has(r.owner.id)) seen.set(r.owner.id, r.owner);
  return [...seen.values()];
}
