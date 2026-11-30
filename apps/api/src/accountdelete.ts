// Delete my account (OP T16, plan section 9 "deleting a user", plan 434 5.1 rule 4). Steps are idempotent and
// run in order inside the durable job `account.delete`, so a crash midway resumes cleanly: every step is safe
// to run again and the user row goes last. Not touched: the user's repos, Vercel projects and Neon databases
// (the confirmation lists them with links). Rows stay only as a tombstone (a hash of the GitHub id).
import { revokeAllTokens, type AccountStore, type ProviderRevoke } from './account.js';

export interface OrgMembership { orgId: number; name: string; role: string; otherMembers: number; otherOwners: number }

export interface DeleteStore {
  /** Marks the user `deleting` (sign-in refused from now on). Null when the user row is already gone (an earlier run finished). */
  begin(userId: number): Promise<{ githubId: number | null; login: string } | null>;
  tombstone(hash: string): Promise<void>;
  memberships(userId: number): Promise<OrgMembership[]>;
  /** Stops runs and pauses what is queued, so nothing starts again while rows go. */
  stopWork(userId: number): Promise<void>;
  /** Sends the final confirmation once (remembered on the user row). */
  confirmOnce(userId: number): Promise<void>;
  leaveOrg(userId: number, orgId: number): Promise<void>;
  /** Deletes an org with nobody else in it, with its installations and projects. */
  deleteOrg(orgId: number): Promise<void>;
  assets(userId: number): Promise<AssetRow[]>;
  /** Deletes every row owned by the user and the user itself, last. */
  deleteRows(userId: number): Promise<void>;
}

export interface DeleteDeps { del: DeleteStore; account: AccountStore; providerRevoke: ProviderRevoke; hash(githubId: number): string }

/** Orgs where the user is the only owner but other people remain: they must hand over ownership first. */
export async function deletionBlockers(del: DeleteStore, userId: number): Promise<string[]> {
  return (await del.memberships(userId)).filter((m) => m.role === 'owner' && m.otherOwners === 0 && m.otherMembers > 0).map((m) => m.name);
}

export const blockerText = (orgs: string[]): string =>
  `You are the only owner of ${orgs.join(', ')}, which still has other members. Transfer ownership or remove the members first, then delete your account.`;

export type StepName = 'begin' | 'revoke' | 'stop' | 'confirm' | 'orgs' | 'rows';
export const STEPS: StepName[] = ['begin', 'revoke', 'stop', 'confirm', 'orgs', 'rows'];

export async function runAccountDeletion(userId: number, d: DeleteDeps): Promise<{ done: boolean }> {
  const who = await d.del.begin(userId);
  if (!who) return { done: true }; // already finished
  if ((await deletionBlockers(d.del, userId)).length) throw new Error('blocked: the user is the last owner of an org with other members');
  if (who.githubId !== null) await d.del.tombstone(d.hash(who.githubId));
  await revokeAllTokens(d.account, userId, d.providerRevoke, 'system');
  await d.del.stopWork(userId);
  await d.del.confirmOnce(userId);
  for (const m of await d.del.memberships(userId)) {
    if (m.otherMembers === 0) await d.del.deleteOrg(m.orgId);
    else await d.del.leaveOrg(userId, m.orgId);
  }
  await d.del.deleteRows(userId);
  return { done: true };
}

// What stays behind, with links, for the confirmation page (these are never touched by the deletion).
export interface AssetRow { repoOwner: string; repoName: string; vercelProjectId: string | null; neonProjectId: string | null }
export interface AssetLink { kind: 'GitHub repo' | 'Vercel project' | 'Neon database'; label: string; url: string }

export function assetLinks(rows: AssetRow[]): AssetLink[] {
  const out: AssetLink[] = [];
  for (const r of rows) {
    out.push({ kind: 'GitHub repo', label: `${r.repoOwner}/${r.repoName}`, url: `https://github.com/${encodeURIComponent(r.repoOwner)}/${encodeURIComponent(r.repoName)}` });
    if (r.vercelProjectId) out.push({ kind: 'Vercel project', label: r.vercelProjectId, url: 'https://vercel.com/dashboard' });
    if (r.neonProjectId) out.push({ kind: 'Neon database', label: r.neonProjectId, url: `https://console.neon.tech/app/projects/${encodeURIComponent(r.neonProjectId)}` });
  }
  return out;
}
