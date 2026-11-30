// Invites by email and guests (OP #498, part 4 of plan #482). Pure rules; `teamapi.ts` reads and writes the rows.
//
// An invite names an email, a project and a project role. The person who accepts becomes a *guest* of the org (an
// `org_members` row with role `guest`, no org-wide reach) and a member of that one project. An org owner or admin
// promotes a guest to a full member later (`orgAdmin.setRole`). Only the SHA-256 of the token is stored.
import { createHash, randomBytes } from 'node:crypto';
import { PROJECT_ROLES, type ProjectRole } from './permissions.js';

export const INVITE_DAYS = 7;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export const newInviteToken = (): { token: string; hash: string } => {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: hashInviteToken(token) };
};
export const hashInviteToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function cleanEmail(v: unknown): string | null {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}
export function cleanInviteRole(v: unknown): ProjectRole | null {
  return (PROJECT_ROLES as readonly string[]).includes(v as string) ? (v as ProjectRole) : null;
}

export const inviteExpiry = (now: Date): Date => new Date(now.getTime() + INVITE_DAYS * 86_400_000);

export type InviteState = 'pending' | 'accepted' | 'revoked' | 'expired';
export function inviteState(i: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date }, now: Date): InviteState {
  if (i.acceptedAt) return 'accepted';
  if (i.revokedAt) return 'revoked';
  return i.expiresAt.getTime() <= now.getTime() ? 'expired' : 'pending';
}

/** Why a signed-in person cannot take this invite, or null. An existing full member keeps their role (never downgraded to guest). */
export function acceptRefusal(state: InviteState): string | null {
  if (state === 'accepted') return 'This invitation was already used.';
  if (state === 'revoked') return 'This invitation was cancelled. Ask for a new one.';
  if (state === 'expired') return 'This invitation has expired. Ask for a new one.';
  return null;
}

export function inviteEmail(a: { inviter: string; org: string; project: string; role: ProjectRole; link: string }): { subject: string; text: string } {
  const what = a.role === 'viewer' ? 'look at' : 'work on';
  return {
    subject: `${a.inviter} invited you to ${a.project}`,
    text: `${a.inviter} invited you to ${what} ${a.project} in ${a.org} on OpenPocket.\n\nOpen this link to join as a guest (it works for ${INVITE_DAYS} days):\n${a.link}\n\nIf you did not expect this, ignore it.`,
  };
}
