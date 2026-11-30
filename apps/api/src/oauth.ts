// MCP OAuth 2.1 authorization server (OP T10, plan 4.4 and 9). The logic lives here, against a
// small store (oauthstore.ts is Postgres, MemoryOAuthStore is for tests). Everything secret is
// kept as a SHA-256 hash: authorization codes, access tokens and refresh tokens.
import { createHash, randomBytes } from 'node:crypto';
import { safeEqual } from './crypto.js';

export const ACCESS_TTL_MS = 3600_000;
export const REFRESH_TTL_MS = 30 * 24 * 3600_000;
export const CODE_TTL_MS = 5 * 60_000;

// Claude's connector callbacks (Claude connector docs list both hosts). Compared as exact strings.
// Add more with OAUTH_REDIRECT_URIS (comma separated) for another MCP client.
export const CLAUDE_REDIRECT_URIS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

export function allowedRedirectUris(extra = process.env.OAUTH_REDIRECT_URIS ?? ''): string[] {
  return [...CLAUDE_REDIRECT_URIS, ...extra.split(',').map((s) => s.trim()).filter(Boolean)];
}

export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
    this.name = 'OAuthError';
  }
}

export const sha256 = (v: string): string => createHash('sha256').update(v).digest('hex');
const random = (prefix: string): string => `${prefix}${randomBytes(32).toString('base64url')}`;
export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

export interface Client { clientId: string; clientName: string | null; redirectUris: string[] }
export interface CodeRow { clientId: string; userId: number; familyId: string; redirectUri: string; codeChallenge: string; expiresAt: number; usedAt: number | null }
export interface TokenRow { kind: 'access' | 'refresh'; familyId: string; clientId: string; userId: number; expiresAt: number; usedAt: number | null; revokedAt: number | null }

export interface OAuthStore {
  saveClient(c: Client): Promise<void>;
  getClient(clientId: string): Promise<Client | null>;
  saveCode(hash: string, row: CodeRow): Promise<void>;
  // Atomic: marks the code used and returns it, or null when it is unknown or was already used.
  claimCode(hash: string): Promise<CodeRow | null>;
  getCode(hash: string): Promise<CodeRow | null>;
  saveToken(hash: string, row: TokenRow): Promise<void>;
  getToken(hash: string): Promise<TokenRow | null>;
  // Atomic: marks an unused, unrevoked refresh token as used and returns it, else null.
  claimRefresh(hash: string): Promise<TokenRow | null>;
  revokeFamily(familyId: string): Promise<void>;
  revokeUser(userId: number): Promise<void>;
  // Whether the user may still sign in (not deleting or deleted).
  userActive(userId: number): Promise<boolean>;
}

export class MemoryOAuthStore implements OAuthStore {
  clients = new Map<string, Client>();
  codes = new Map<string, CodeRow>();
  tokens = new Map<string, TokenRow>();
  inactive = new Set<number>();
  async saveClient(c: Client) { this.clients.set(c.clientId, c); }
  async getClient(id: string) { return this.clients.get(id) ?? null; }
  async saveCode(h: string, r: CodeRow) { this.codes.set(h, r); }
  async getCode(h: string) { return this.codes.get(h) ?? null; }
  async claimCode(h: string) {
    const r = this.codes.get(h);
    if (!r || r.usedAt !== null) return null;
    r.usedAt = Date.now();
    return { ...r };
  }
  async saveToken(h: string, r: TokenRow) { this.tokens.set(h, r); }
  async getToken(h: string) { return this.tokens.get(h) ?? null; }
  async claimRefresh(h: string) {
    const r = this.tokens.get(h);
    if (!r || r.kind !== 'refresh' || r.usedAt !== null || r.revokedAt !== null) return null;
    r.usedAt = Date.now();
    return { ...r };
  }
  async revokeFamily(f: string) { for (const t of this.tokens.values()) if (t.familyId === f && t.revokedAt === null) t.revokedAt = Date.now(); }
  async revokeUser(u: number) { for (const t of this.tokens.values()) if (t.userId === u && t.revokedAt === null) t.revokedAt = Date.now(); }
  async userActive(u: number) { return !this.inactive.has(u); }
}

// ---- Dynamic client registration (RFC 7591) ---------------------------------------------------

export async function registerClient(store: OAuthStore, body: unknown, allowed = allowedRedirectUris()): Promise<Record<string, unknown>> {
  const b = (body ?? {}) as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === 'string')) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be a list of URLs');
  }
  for (const u of uris as string[]) {
    if (!allowed.includes(u)) throw new OAuthError('invalid_redirect_uri', 'That redirect URI is not allowed');
  }
  const method = b.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients (token_endpoint_auth_method none) are supported');
  const name = typeof b.client_name === 'string' ? b.client_name.slice(0, 100) : null;
  const clientId = random('opc_');
  await store.saveClient({ clientId, clientName: name, redirectUris: uris as string[] });
  return {
    client_id: clientId,
    client_name: name ?? undefined,
    redirect_uris: uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

// ---- Authorization request --------------------------------------------------------------------

export interface AuthorizeParams { clientId: string; redirectUri: string; state: string | null; codeChallenge: string; scope: string | null }

// Validates /authorize query values. Errors here must be shown to the person, never redirected,
// because the redirect URI is not trusted until it matched the client's registered list.
export async function checkAuthorize(store: OAuthStore, q: Record<string, unknown>): Promise<AuthorizeParams> {
  const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : '');
  const client = await store.getClient(str('client_id'));
  if (!client) throw new OAuthError('invalid_client', 'Unknown client');
  const redirectUri = str('redirect_uri');
  if (!client.redirectUris.includes(redirectUri) || !allowedRedirectUris().includes(redirectUri)) {
    throw new OAuthError('invalid_request', 'The redirect URI does not match the client registration');
  }
  if (str('response_type') !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be code');
  const challenge = str('code_challenge');
  if (str('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    throw new OAuthError('invalid_request', 'PKCE with code_challenge_method S256 is required');
  }
  return { clientId: client.clientId, redirectUri, state: str('state') || null, codeChallenge: challenge, scope: str('scope') || null };
}

// The user signed in: mint a single-use authorization code and return the redirect.
export async function issueCode(store: OAuthStore, p: AuthorizeParams, userId: number): Promise<string> {
  const code = random('opac_');
  await store.saveCode(sha256(code), {
    clientId: p.clientId, userId, familyId: random('fam_'), redirectUri: p.redirectUri,
    codeChallenge: p.codeChallenge, expiresAt: Date.now() + CODE_TTL_MS, usedAt: null,
  });
  const url = new URL(p.redirectUri);
  url.searchParams.set('code', code);
  if (p.state) url.searchParams.set('state', p.state);
  return url.toString();
}

// ---- Token endpoint ---------------------------------------------------------------------------

export interface TokenResponse { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string }

async function mint(store: OAuthStore, familyId: string, clientId: string, userId: number): Promise<TokenResponse> {
  const access = random('opat_');
  const refresh = random('oprt_');
  const now = Date.now();
  await store.saveToken(sha256(access), { kind: 'access', familyId, clientId, userId, expiresAt: now + ACCESS_TTL_MS, usedAt: null, revokedAt: null });
  await store.saveToken(sha256(refresh), { kind: 'refresh', familyId, clientId, userId, expiresAt: now + REFRESH_TTL_MS, usedAt: null, revokedAt: null });
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh };
}

export async function exchange(store: OAuthStore, body: Record<string, unknown>): Promise<TokenResponse> {
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
  const grant = str('grant_type');
  if (grant === 'authorization_code') return fromCode(store, str);
  if (grant === 'refresh_token') return fromRefresh(store, str);
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

async function fromCode(store: OAuthStore, str: (k: string) => string): Promise<TokenResponse> {
  const hash = sha256(str('code'));
  const row = await store.claimCode(hash);
  if (!row) {
    // Presented twice: what the first use issued is no longer safe.
    const prior = await store.getCode(hash);
    if (prior) await store.revokeFamily(prior.familyId);
    throw new OAuthError('invalid_grant', 'The code is invalid or was already used');
  }
  if (row.expiresAt < Date.now()) throw new OAuthError('invalid_grant', 'The code expired');
  if (row.clientId !== str('client_id')) throw new OAuthError('invalid_grant', 'The code was issued to another client');
  if (row.redirectUri !== str('redirect_uri')) throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request');
  const verifier = str('code_verifier');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !safeEqual(pkceChallenge(verifier), row.codeChallenge)) {
    throw new OAuthError('invalid_grant', 'PKCE verification failed');
  }
  if (!(await store.userActive(row.userId))) throw new OAuthError('invalid_grant', 'This account cannot sign in');
  return mint(store, row.familyId, row.clientId, row.userId);
}

async function fromRefresh(store: OAuthStore, str: (k: string) => string): Promise<TokenResponse> {
  const hash = sha256(str('refresh_token'));
  const row = await store.claimRefresh(hash);
  if (!row) {
    // An already-rotated (or revoked) refresh token coming back means it leaked: revoke the family.
    const prior = await store.getToken(hash);
    if (prior && prior.kind === 'refresh') await store.revokeFamily(prior.familyId);
    throw new OAuthError('invalid_grant', 'The refresh token is invalid or was already used');
  }
  if (row.expiresAt < Date.now()) throw new OAuthError('invalid_grant', 'The refresh token expired');
  if (row.clientId !== str('client_id')) throw new OAuthError('invalid_grant', 'The refresh token belongs to another client');
  if (!(await store.userActive(row.userId))) {
    await store.revokeFamily(row.familyId);
    throw new OAuthError('invalid_grant', 'This account cannot sign in');
  }
  return mint(store, row.familyId, row.clientId, row.userId);
}

// ---- Bearer tokens on the MCP endpoint --------------------------------------------------------

export async function authenticateBearer(store: OAuthStore, token: string): Promise<{ userId: number } | null> {
  if (!token.startsWith('opat_')) return null;
  const row = await store.getToken(sha256(token));
  if (!row || row.kind !== 'access' || row.revokedAt !== null || row.expiresAt < Date.now()) return null;
  if (!(await store.userActive(row.userId))) return null;
  return { userId: row.userId };
}

export async function revokeToken(store: OAuthStore, token: string): Promise<void> {
  const row = await store.getToken(sha256(token));
  if (row) await store.revokeFamily(row.familyId);
}

// ---- Identity providers -----------------------------------------------------------------------

// What /authorize signs people in with. T11 adds GitHub (a redirect provider); until then
// the single-mode admin password, and a stub the tests register.
export interface IdentityProvider {
  id: string;
  label: string;
  // Credentials from the form -> the OpenPocket user id, or null when they do not check out.
  authenticate(input: Record<string, string>): Promise<number | null>;
  // Form fields to ask for.
  fields: { name: string; label: string; type: 'password' | 'text' }[];
  // Redirect providers (GitHub): instead of authenticate(), park the request and send the person
  // to the provider. The provider's callback finishes with issueCode().
  start?(params: AuthorizeParams): Promise<{ url: string; cookies: string[] }>;
}

const providers = new Map<string, IdentityProvider>();
export const registerProvider = (p: IdentityProvider): void => void providers.set(p.id, p);
export const unregisterProvider = (id: string): void => void providers.delete(id);
export const listProviders = (): IdentityProvider[] => [...providers.values()];
export const getProvider = (id: string): IdentityProvider | undefined => providers.get(id);
