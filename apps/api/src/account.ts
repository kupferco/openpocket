// The Account page logic (OP T15, plan 3.1 step 15, section 9 revocation, section 8 audit_log), over an
// injected store so tests run without Postgres. Account = me (plan 434 5.3): profile, connected accounts,
// engine and API-key status, disconnect, delete (T16). Nothing here returns or logs a token: the provider
// revoke gets the token as an argument and the audit lines say what happened, never the value.

export interface ProviderInfo { id: 'github' | 'vercel' | 'neon'; label: string; /** Whether OpenPocket can revoke the token at the provider. */ providerRevoke: boolean }

// Driven by data: T25/T27 only add rows here. Vercel and Neon tokens are pasted ones with no revoke call yet.
export const PROVIDERS: ProviderInfo[] = [
  { id: 'github', label: 'GitHub', providerRevoke: true },
  { id: 'vercel', label: 'Vercel', providerRevoke: false },
  { id: 'neon', label: 'Neon', providerRevoke: false },
];

export interface ConnectionRow { id: number; provider: string; status: string; createdAt: string; revokedAt: string | null }

export interface AccountStore {
  profile(userId: number): Promise<{ login: string; name: string | null; email: string | null; engineDefault: string | null } | null>;
  connections(userId: number): Promise<ConnectionRow[]>;
  apiKey(userId: number): Promise<{ last4: string | null }>;
  /** Server-side only: the token to hand to the provider's revoke call. */
  accessToken(userId: number, connectionId: number): Promise<string | null>;
  /** Deletes the stored tokens and marks the connection revoked. False when it is not this user's or already revoked. */
  revoke(userId: number, connectionId: number): Promise<boolean>;
  activeConnectionIds(userId: number): Promise<number[]>;
  /** Pauses the user's running and queued tasks that need the provider; returns how many. */
  hold(userId: number, provider: string): Promise<number>;
  /** Resumes tasks held for the provider; returns how many. */
  resume(userId: number, provider: string): Promise<number>;
  revokeClientTokens(userId: number): Promise<void>;
  audit(userId: number, actor: string, action: string, detail: string): Promise<void>;
  recentAudit(userId: number, limit: number): Promise<{ action: string; detail: string; at: string }[]>;
}

export type ProviderRevoke = (provider: string, token: string) => Promise<void>;

export interface AccountView {
  profile: { login: string; name: string | null; email: string | null };
  engine: { default: string | null; apiKey: { set: boolean; last4: string | null } };
  connections: { provider: string; label: string; status: 'connected' | 'revoked' | 'error' | 'not_connected'; connectionId: number | null; since: string | null; canDisconnect: boolean }[];
  audit: { action: string; detail: string; at: string }[];
}

export async function accountView(store: AccountStore, userId: number): Promise<AccountView | null> {
  const profile = await store.profile(userId);
  if (!profile) return null;
  const rows = await store.connections(userId);
  const key = await store.apiKey(userId);
  return {
    profile: { login: profile.login, name: profile.name, email: profile.email },
    // Only the last four characters of an API key ever show; the value is never stored.
    engine: { default: profile.engineDefault, apiKey: { set: key.last4 !== null, last4: key.last4 } },
    connections: PROVIDERS.map((p) => {
      const mine = rows.filter((r) => r.provider === p.id);
      const cur = mine.find((r) => r.status === 'active') ?? mine[mine.length - 1];
      const status = !cur ? 'not_connected' : cur.status === 'active' ? 'connected' : cur.status === 'revoked' ? 'revoked' : 'error';
      return { provider: p.id, label: p.label, status, connectionId: cur ? cur.id : null, since: cur?.createdAt ?? null, canDisconnect: cur?.status === 'active' };
    }),
    audit: await store.recentAudit(userId, 20),
  };
}

// Disconnect: revoke at the provider where there is a call for it (a failure is noted but never blocks
// the local revoke), delete the stored tokens, mark revoked, pause the tasks that need it.
export async function disconnect(store: AccountStore, userId: number, connectionId: number, providerRevoke: ProviderRevoke, actor = 'user'): Promise<{ ok: boolean; paused: number; providerRevoked: boolean }> {
  const row = (await store.connections(userId)).find((c) => c.id === connectionId && c.status === 'active');
  if (!row) return { ok: false, paused: 0, providerRevoked: false };
  let providerRevoked = false;
  if (PROVIDERS.find((p) => p.id === row.provider)?.providerRevoke) {
    const token = await store.accessToken(userId, connectionId);
    if (token) {
      try { await providerRevoke(row.provider, token); providerRevoked = true; } catch { /* kept going: the local tokens are deleted either way */ }
    }
  }
  if (!(await store.revoke(userId, connectionId))) return { ok: false, paused: 0, providerRevoked };
  const paused = await store.hold(userId, row.provider);
  await store.audit(userId, actor, 'disconnect', `${row.provider}${providerRevoked ? ' (revoked at provider)' : ''}${paused ? `, ${paused} task(s) paused` : ''}`);
  return { ok: true, paused, providerRevoked };
}

// Admin kill switch: every connection and every Claude connector token of one user.
export async function revokeAllTokens(store: AccountStore, userId: number, providerRevoke: ProviderRevoke, actor = 'admin'): Promise<{ connections: number; paused: number }> {
  let connections = 0;
  let paused = 0;
  for (const id of await store.activeConnectionIds(userId)) {
    const r = await disconnect(store, userId, id, providerRevoke, actor);
    if (r.ok) { connections += 1; paused += r.paused; }
  }
  await store.revokeClientTokens(userId);
  await store.audit(userId, actor, 'revoke_all', `${connections} connection(s) and all connector tokens`);
  return { connections, paused };
}

// A reconnect (sign-in again) resumes what the revoke held.
export async function reconnected(store: AccountStore, userId: number, provider: string): Promise<number> {
  const n = await store.resume(userId, provider);
  if (n) await store.audit(userId, 'system', 'connect', `${provider} reconnected, ${n} task(s) resumed`);
  return n;
}
