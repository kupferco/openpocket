import { pool } from '../db.js';
import { open, rewrap, seal, sealVersion } from '../vault.js';

// provider_connections: the only place provider tokens are stored, and always
// through the vault. Only this file and vault.ts touch the *_enc columns.
// What leaves it for the API or MCP is a ConnectionSummary: never a token.

export type Provider = 'github' | 'vercel' | 'neon';

export interface ConnectionSummary {
  id: number;
  userId: number;
  provider: Provider;
  externalId: string | null;
  scopes: string | null;
  status: string;
  expiresAt: string | null;
  hasRefreshToken: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export interface ConnectionTokens {
  accessToken: string | null;
  refreshToken: string | null;
}

const ctx = (id: number | string, kind: 'access' | 'refresh') => `provider_connections:${id}:${kind}`;

const SUMMARY = `id, user_id, provider, external_id, scopes, status, expires_at, created_at, revoked_at,
  (refresh_token_enc IS NOT NULL) AS has_refresh`;

interface Row {
  id: string;
  user_id: string;
  provider: Provider;
  external_id: string | null;
  scopes: string | null;
  status: string;
  expires_at: Date | null;
  has_refresh: boolean;
  created_at: Date;
  revoked_at: Date | null;
}

export function toSummary(r: Row): ConnectionSummary {
  return {
    id: Number(r.id),
    userId: Number(r.user_id),
    provider: r.provider,
    externalId: r.external_id,
    scopes: r.scopes,
    status: r.status,
    expiresAt: r.expires_at?.toISOString() ?? null,
    hasRefreshToken: r.has_refresh,
    createdAt: r.created_at.toISOString(),
    revokedAt: r.revoked_at?.toISOString() ?? null,
  };
}

export async function saveConnection(
  userId: number,
  provider: Provider,
  t: { accessToken: string; refreshToken?: string | null; externalId?: string | null; scopes?: string | null; expiresAt?: Date | null },
): Promise<ConnectionSummary> {
  // The id is part of what the ciphertext is bound to, so insert first.
  const ins = await pool.query<Row>(
    `INSERT INTO provider_connections (user_id, provider, external_id, scopes, expires_at)
     VALUES ($1,$2,$3,$4,$5) RETURNING ${SUMMARY}`,
    [userId, provider, t.externalId ?? null, t.scopes ?? null, t.expiresAt ?? null],
  );
  const id = ins.rows[0]!.id;
  const res = await pool.query<Row>(
    `UPDATE provider_connections SET access_token_enc = $2, refresh_token_enc = $3 WHERE id = $1 RETURNING ${SUMMARY}`,
    [id, seal(t.accessToken, ctx(id, 'access')), t.refreshToken ? seal(t.refreshToken, ctx(id, 'refresh')) : null],
  );
  return toSummary(res.rows[0]!);
}

// One github connection per user: sign-in and refresh replace its tokens in place (reviving an
// errored or revoked one), so a refresh never leaves old rows behind.
export async function upsertConnection(
  userId: number,
  provider: Provider,
  t: { accessToken: string; refreshToken?: string | null; externalId?: string | null; scopes?: string | null; expiresAt?: Date | null },
): Promise<ConnectionSummary> {
  const cur = await pool.query<{ id: string }>(`SELECT id FROM provider_connections WHERE user_id = $1 AND provider = $2 ORDER BY id DESC LIMIT 1`, [userId, provider]);
  if (!cur.rows[0]) return saveConnection(userId, provider, t);
  const id = cur.rows[0].id;
  const res = await pool.query<Row>(
    `UPDATE provider_connections SET access_token_enc = $2, refresh_token_enc = $3, external_id = COALESCE($4, external_id),
       scopes = COALESCE($5, scopes), expires_at = $6, status = 'active', revoked_at = NULL WHERE id = $1 RETURNING ${SUMMARY}`,
    [id, seal(t.accessToken, ctx(id, 'access')), t.refreshToken ? seal(t.refreshToken, ctx(id, 'refresh')) : null, t.externalId ?? null, t.scopes ?? null, t.expiresAt ?? null],
  );
  return toSummary(res.rows[0]!);
}

export async function readLatestTokens(userId: number, provider: Provider): Promise<(ConnectionTokens & { expiresAt: Date | null }) | undefined> {
  const res = await pool.query<{ id: string; expires_at: Date | null }>(
    `SELECT id, expires_at FROM provider_connections WHERE user_id = $1 AND provider = $2 AND status = 'active' ORDER BY id DESC LIMIT 1`,
    [userId, provider],
  );
  const r = res.rows[0];
  if (!r) return undefined;
  const t = await readTokens(userId, Number(r.id));
  return t ? { ...t, expiresAt: r.expires_at } : undefined;
}

export async function markLatest(userId: number, provider: Provider, status: 'revoked' | 'error'): Promise<void> {
  await pool.query(
    `UPDATE provider_connections SET status = $3, revoked_at = CASE WHEN $3 = 'revoked' THEN now() ELSE revoked_at END,
       access_token_enc = NULL, refresh_token_enc = NULL WHERE user_id = $1 AND provider = $2 AND status = 'active'`,
    [userId, provider, status],
  );
}

export async function listConnections(userId: number): Promise<ConnectionSummary[]> {
  const res = await pool.query<Row>(`SELECT ${SUMMARY} FROM provider_connections WHERE user_id = $1 ORDER BY id`, [userId]);
  return res.rows.map(toSummary);
}

// For server-side use only (calls to the provider). Never pass the result to a
// route or tool reply.
export async function readTokens(userId: number, id: number): Promise<ConnectionTokens | undefined> {
  const res = await pool.query<{ access_token_enc: string | null; refresh_token_enc: string | null }>(
    `SELECT access_token_enc, refresh_token_enc FROM provider_connections WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [id, userId],
  );
  const r = res.rows[0];
  if (!r) return undefined;
  return {
    accessToken: r.access_token_enc ? open(r.access_token_enc, ctx(id, 'access')) : null,
    refreshToken: r.refresh_token_enc ? open(r.refresh_token_enc, ctx(id, 'refresh')) : null,
  };
}

// Revocation: the tokens are deleted, not just hidden.
export async function revokeConnection(userId: number, id: number): Promise<boolean> {
  const res = await pool.query(
    `UPDATE provider_connections SET status = 'revoked', revoked_at = now(), access_token_enc = NULL, refresh_token_enc = NULL
     WHERE id = $1 AND user_id = $2 AND status <> 'revoked'`,
    [id, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

// Key rotation, written as an idempotent job handler: re-wraps every record not
// yet on the current key version, in small batches. Safe to repeat or resume.
export async function rotateKeys(batch = 200): Promise<{ rewrapped: number }> {
  let rewrapped = 0;
  for (;;) {
    const res = await pool.query<{ id: string; access_token_enc: string | null; refresh_token_enc: string | null }>(
      `SELECT id, access_token_enc, refresh_token_enc FROM provider_connections
       WHERE access_token_enc IS NOT NULL OR refresh_token_enc IS NOT NULL ORDER BY id`,
    );
    const stale = res.rows.filter(
      (r) => [r.access_token_enc, r.refresh_token_enc].some((s) => s && sealVersion(s) !== currentVersion()),
    );
    if (stale.length === 0) return { rewrapped };
    for (const r of stale.slice(0, batch)) {
      await pool.query(`UPDATE provider_connections SET access_token_enc = $2, refresh_token_enc = $3 WHERE id = $1`, [
        r.id,
        r.access_token_enc ? rewrap(r.access_token_enc, ctx(r.id, 'access')) : null,
        r.refresh_token_enc ? rewrap(r.refresh_token_enc, ctx(r.id, 'refresh')) : null,
      ]);
      rewrapped++;
    }
  }
}

function currentVersion(): number {
  return Number(process.env.ENCRYPTION_KEY_VERSION || 1);
}

// The access token of an active connection, for server-side calls to the provider only.
export async function accessTokenFor(userId: number, id: number): Promise<string | undefined> {
  return (await readTokens(userId, id))?.accessToken ?? undefined;
}

// The access token of one active connection, for the provider's own revoke call only.
export async function accessTokenOf(userId: number, id: number): Promise<string | null> {
  return (await readTokens(userId, id))?.accessToken ?? null;
}
