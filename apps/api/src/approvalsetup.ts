// Project approvals setup (OP #498): which legs a project requires, who can be picked for each, and templates.
// Each required leg needs one approval from any of its approvers: Tech only = one approval, Tech and Design = two.
import { MAX_LEGS, DEFAULT_LEG_LABELS, type Environment } from './approvals.js';
import { can, type Role } from './permissions.js';

export interface Candidate { userId: number; name: string; login: string; kind: 'member' | 'owner' }
export interface LegSetup { leg: number; label: string; userIds: number[] }
export interface ApprovalSetup { environment: Environment; legs: LegSetup[] }

/** The approver picker offers the project's members plus the org owners; viewers can't be named, so they are left out. */
export function pickerCandidates(rows: { userId: number; name: string; login: string; orgRole: string | null; projectRole: string | null }[]): Candidate[] {
  const out = new Map<number, Candidate>();
  for (const r of rows) {
    const role = (r.orgRole === 'owner' || r.orgRole === 'admin' ? r.orgRole : r.projectRole) as Role | null;
    if (!role || !can(role, 'be_named_approver')) continue;
    if (r.orgRole === 'owner') out.set(r.userId, { userId: r.userId, name: r.name, login: r.login, kind: 'owner' });
    else if (r.projectRole && !out.has(r.userId)) out.set(r.userId, { userId: r.userId, name: r.name, login: r.login, kind: 'member' });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** A setup is valid when it has 1 to 3 legs in order, each with a label and only people from the picker; a leg with nobody falls to the owner. */
export function checkSetup(legs: unknown, allowed: Set<number>, labels: readonly string[] = DEFAULT_LEG_LABELS): { ok: true; legs: LegSetup[] } | { ok: false; reason: string } {
  if (!Array.isArray(legs) || legs.length < 1 || legs.length > MAX_LEGS) return { ok: false, reason: `Choose between 1 and ${MAX_LEGS} approval steps.` };
  const out: LegSetup[] = [];
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i] as { label?: unknown; userIds?: unknown };
    const label = typeof l?.label === 'string' && l.label.trim() ? l.label.trim().slice(0, 40) : (labels[i] ?? `Step ${i + 1}`);
    const ids = Array.isArray(l?.userIds) ? [...new Set(l.userIds.map(Number))] : [];
    if (ids.some((id) => !Number.isInteger(id) || !allowed.has(id))) return { ok: false, reason: `${label}: approvers must be project members or organisation owners.` };
    out.push({ leg: i + 1, label, userIds: ids });
  }
  return { ok: true, legs: out };
}

export const stepsSentence = (legs: LegSetup[]): string => {
  const names = legs.map((l) => l.label);
  const n = names.length;
  return `${n === 1 ? 'One approval' : `${n} approvals`} needed: ${names.join(' and ')}${n > 1 ? ', one from each step' : ''}.`;
};
