// GitHub App client (OP T11, plan 3.1 steps 3-6 and 4.1). Plain HTTP against GitHub with an
// injectable fetch, so the whole flow runs against a mock in tests. Tokens are returned to the
// caller and never logged: errors here carry GitHub's error code only, never a response body.
import { createHash, createSign, randomBytes } from 'node:crypto';
import { safeEqual, sign } from './crypto.js';

export interface GithubAppConfig {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class GithubAppError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'GithubAppError';
  }
}

export interface UserTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

export interface GithubUser { id: number; login: string; name: string | null; avatarUrl: string | null; email: string | null }
export interface Installation { installationId: number; accountLogin: string; repositorySelection: string | null; suspended: boolean }
export interface GeneratedRepo { id: number; fullName: string; owner: string; name: string; defaultBranch: string; private: boolean }
export interface RepoInfo { fullName: string; owner: string; name: string; defaultBranch: string; private: boolean }

const WEB = 'https://github.com';
const API = 'https://api.github.com';

const b64u = (v: Buffer | string): string => Buffer.from(v).toString('base64url');

export class GithubApp {
  constructor(public cfg: GithubAppConfig, public http: Fetch = (u, i) => fetch(u, { signal: AbortSignal.timeout(20_000), ...i })) {}

  // ---- Sign in (user-to-server token) ----

  authorizeUrl(o: { redirectUri: string; state: string; codeChallenge: string }): string {
    const u = new URL(`${WEB}/login/oauth/authorize`);
    u.searchParams.set('client_id', this.cfg.clientId);
    u.searchParams.set('redirect_uri', o.redirectUri);
    u.searchParams.set('state', o.state);
    u.searchParams.set('code_challenge', o.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  installUrl(): string {
    return `${WEB}/apps/${encodeURIComponent(this.cfg.slug)}/installations/new`;
  }

  private async tokenCall(params: Record<string, string>): Promise<UserTokens> {
    const res = await this.http(`${WEB}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'openpocket' },
      body: JSON.stringify({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...params }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof body.access_token !== 'string') {
      throw new GithubAppError(typeof body.error === 'string' ? body.error : `http_${res.status}`, 'GitHub did not accept the sign-in');
    }
    const secs = typeof body.expires_in === 'number' ? body.expires_in : null;
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
      expiresAt: secs === null ? null : new Date(Date.now() + secs * 1000),
    };
  }

  exchangeCode(code: string, redirectUri: string, codeVerifier?: string): Promise<UserTokens> {
    return this.tokenCall({ code, redirect_uri: redirectUri, ...(codeVerifier ? { code_verifier: codeVerifier } : {}) });
  }

  // The refresh token rotates: the answer carries the next one, which must be stored.
  refresh(refreshToken: string): Promise<UserTokens> {
    return this.tokenCall({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  // ---- Calls as the user ----

  private async asUser<T>(token: string, path: string): Promise<T> {
    const res = await this.http(`${API}${path}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket' },
    });
    if (res.status === 401) throw new GithubAppError('bad_credentials', 'GitHub no longer accepts this sign-in');
    if (!res.ok) throw new GithubAppError(`http_${res.status}`, 'GitHub could not answer');
    return (await res.json()) as T;
  }

  async getUser(token: string): Promise<GithubUser> {
    const u = await this.asUser<{ id: number; login: string; name?: string | null; avatar_url?: string | null; email?: string | null }>(token, '/user');
    return { id: u.id, login: u.login, name: u.name ?? null, avatarUrl: u.avatar_url ?? null, email: u.email ?? null };
  }

  async listInstallations(token: string): Promise<Installation[]> {
    const r = await this.asUser<{ installations: { id: number; account: { login: string }; repository_selection?: string; suspended_at?: string | null }[] }>(token, '/user/installations?per_page=100');
    return r.installations.map((i) => ({ installationId: i.id, accountLogin: i.account.login, repositorySelection: i.repository_selection ?? null, suspended: !!i.suspended_at }));
  }

  async listRepos(token: string, installationId: number): Promise<RepoInfo[]> {
    const r = await this.asUser<{ repositories: { full_name: string; name: string; owner: { login: string }; default_branch: string; private: boolean }[] }>(token, `/user/installations/${installationId}/repositories?per_page=100`);
    return r.repositories.map((x) => ({ fullName: x.full_name, owner: x.owner.login, name: x.name, defaultBranch: x.default_branch, private: x.private }));
  }

  // Revokes one user-to-server token at GitHub (DELETE /applications/{client_id}/token, app credentials). 204 = revoked,
  // 404 = it was already gone. Nothing of the answer is kept.
  async revokeUserToken(accessToken: string): Promise<void> {
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64');
    const res = await this.http(`${API}/applications/${encodeURIComponent(this.cfg.clientId)}/token`, {
      method: 'DELETE',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Basic ${basic}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket', 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken }),
    });
    if (res.status !== 204 && res.status !== 404 && res.status !== 422) throw new GithubAppError(`http_${res.status}`, 'GitHub did not confirm the revoke');
  }

  // Creates a repo from a template repo as the user (T14). 201 = created. GitHub answers 404/403 when the
  // token may not create there (or the template is not marked as a template) and 422 when the name is taken.
  async generateFromTemplate(token: string, template: string, o: { owner: string; name: string; private: boolean }): Promise<GeneratedRepo> {
    const res = await this.http(`${API}/repos/${template}/generate`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket', 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner: o.owner, name: o.name, private: o.private, include_all_branches: false }),
    });
    if (res.status === 422) throw new GithubAppError('name_taken', 'A repo with that name already exists');
    if (res.status === 401) throw new GithubAppError('bad_credentials', 'GitHub no longer accepts this sign-in');
    if (res.status === 403 || res.status === 404) throw new GithubAppError('not_allowed', 'GitHub did not allow creating the repo');
    const r = (await res.json().catch(() => ({}))) as { id?: number; full_name?: string; name?: string; owner?: { login: string }; default_branch?: string; private?: boolean };
    if (res.status !== 201 || !r.id || !r.full_name) throw new GithubAppError(`http_${res.status}`, 'GitHub could not create the repo');
    return { id: r.id, fullName: r.full_name, owner: r.owner?.login ?? o.owner, name: r.name ?? o.name, defaultBranch: r.default_branch ?? 'main', private: r.private ?? o.private };
  }

  // Gives an installation that only covers selected repos access to one more (user token, 204).
  async addRepoToInstallation(token: string, installationId: number, repoId: number): Promise<void> {
    const res = await this.http(`${API}/user/installations/${installationId}/repositories/${repoId}`, {
      method: 'PUT',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket' },
    });
    if (res.status !== 204 && res.status !== 200) throw new GithubAppError(`http_${res.status}`, 'Could not add the repo to the installation');
  }

  // ---- Calls as the App ----

  appJwt(now = Date.now()): string {
    const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const iat = Math.floor(now / 1000) - 30;
    const body = b64u(JSON.stringify({ iat, exp: iat + 9 * 60, iss: this.cfg.appId }));
    const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(this.cfg.privateKey.replace(/\\n/g, '\n'));
    return `${head}.${body}.${b64u(sig)}`;
  }

  async installationToken(installationId: number): Promise<string> {
    const res = await this.http(`${API}/app/installations/${installationId}/access_tokens`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.appJwt()}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket' },
    });
    const body = (await res.json().catch(() => ({}))) as { token?: string };
    if (!res.ok || !body.token) throw new GithubAppError(`http_${res.status}`, 'GitHub did not give the app access to that installation');
    return body.token;
  }
}

// ---- State and PKCE for the parked authorize request ------------------------------------------
// The state is stateless: the parked MCP authorize parameters, a nonce (also in a cookie, so
// only this browser can finish) and an expiry, HMAC-signed. It carries no secret.

export const STATE_TTL_MS = 10 * 60_000;

export interface ParkedState { n: string; exp: number; p: Record<string, string> }

export function makeVerifier(): string { return randomBytes(48).toString('base64url'); }
export const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

export function packState(p: Record<string, string>, nonce: string, now = Date.now()): string {
  const body = b64u(JSON.stringify({ n: nonce, exp: now + STATE_TTL_MS, p } satisfies ParkedState));
  return `${body}.${sign(`ghstate:${body}`)}`;
}

export function unpackState(state: string, nonce: string | undefined, now = Date.now()): ParkedState | null {
  const [body, mac] = state.split('.');
  if (!body || !mac || !safeEqual(mac, sign(`ghstate:${body}`))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ParkedState;
    if (!nonce || s.n !== nonce || typeof s.exp !== 'number' || s.exp < now) return null;
    return s;
  } catch {
    return null;
  }
}

// The short session that lets the person finish the install and pick a project. A signed
// cookie value (user id, expiry); the cookie is HttpOnly, Secure, SameSite=Lax.
export const SESSION_TTL_MS = 60 * 60_000;
export function packSession(userId: number, now = Date.now()): string {
  const body = `${userId}.${now + SESSION_TTL_MS}`;
  return `${body}.${sign(`ghsession:${body}`)}`;
}
export function unpackSession(v: string | undefined, now = Date.now()): number | null {
  const [id, exp, mac] = (v ?? '').split('.');
  if (!id || !exp || !mac || !safeEqual(mac, sign(`ghsession:${id}.${exp}`)) || Number(exp) < now) return null;
  return Number(id);
}
