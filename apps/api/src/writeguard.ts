// The upstream write guard. Every GitHub write goes through `gh()` in
// github.ts, which calls `assertWriteAllowed` first, so no call path skips it.
// A write is refused unless its repo owner is the token's user or listed in
// ALLOWED_OWNERS, and it is always refused for the upstream public repo unless
// ALLOW_UPSTREAM=true. Pure: the caller supplies the facts.

export interface WritePolicy {
  /** The user the GitHub token belongs to, when known. */
  tokenUser: string | null;
  /** Extra owners (users or orgs) that may be written to. */
  allowedOwners: string[];
  /** The upstream public repo, "owner/name". Empty = none configured. */
  upstreamRepo: string;
  allowUpstream: boolean;
}

export function parseOwners(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function isWrite(method: string | undefined): boolean {
  return !!method && method.toUpperCase() !== 'GET' && method.toUpperCase() !== 'HEAD';
}

/** "owner/name" from an API path like /repos/owner/name/..., or null. */
export function repoOfPath(path: string): { owner: string; name: string } | null {
  const m = /^\/repos\/([^/?#]+)\/([^/?#]+)/.exec(path);
  return m ? { owner: decodeURIComponent(m[1]!), name: decodeURIComponent(m[2]!) } : null;
}

// Throws a plain-words error when the write must not happen.
export function assertWriteAllowed(method: string | undefined, path: string, policy: WritePolicy): void {
  if (!isWrite(method)) return;
  const repo = repoOfPath(path);
  if (!repo) throw new Error(`Refusing a GitHub write outside a repository (${method} ${path.split('?')[0]}). Only writes to an allowed repository are permitted.`);
  const owner = repo.owner.toLowerCase();
  const full = `${owner}/${repo.name.toLowerCase()}`;
  if (policy.upstreamRepo && full === policy.upstreamRepo.toLowerCase() && !policy.allowUpstream) {
    throw new Error(`Refusing to write to ${repo.owner}/${repo.name}: it is the upstream project. This instance never changes upstream by itself. Send contributions by hand, or set ALLOW_UPSTREAM=true if you really mean to.`);
  }
  const allowed = new Set(policy.allowedOwners.map((o) => o.toLowerCase()));
  if (policy.tokenUser) allowed.add(policy.tokenUser.toLowerCase());
  if (!allowed.has(owner)) {
    throw new Error(`Refusing to write to ${repo.owner}/${repo.name}: "${repo.owner}" is not the GitHub token's user and is not in ALLOWED_OWNERS. Add it to ALLOWED_OWNERS if this instance should change it.`);
  }
}
