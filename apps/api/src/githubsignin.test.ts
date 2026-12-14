import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { GithubApp, challengeOf, packSession, packState, unpackSession, unpackState, type Fetch, type GithubUser, type Installation, type RepoInfo, type UserTokens } from './githubapp.js';
import { chooseProject, completeSignIn, userToken, type AppStore, type StoredConnection } from './githubsignin.js';
import { MemoryOAuthStore, pkceChallenge, registerProvider, unregisterProvider } from './oauth.js';
import { oauthRoutes, resetAttempts } from './routes/oauth.js';
import { githubAuthRoutes, githubProvider } from './routes/githubauth.js';
import { RateWindow, signupRateMessage } from './userlimits.js';
import { stackBlock } from './stackrules.js';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(64);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

// Distinctive token values, to prove none of them reaches a log or a page.
const SECRET_PREFIX = 'ghu_SECRETTOKEN';
let tokenSeq = 0;

class MemoryStore implements AppStore {
  users = new Map<number, { userId: number; active: boolean }>();
  conns = new Map<number, StoredConnection & { status: string }>();
  installs: Installation[] = [];
  projects: { userId: number; fullName: string; installationId: number }[] = [];
  audits: string[] = [];
  async userExists(u: GithubUser) { return this.users.has(u.id); }
  async upsertUser(u: GithubUser) {
    const cur = this.users.get(u.id) ?? { userId: 100 + this.users.size, active: true };
    this.users.set(u.id, cur);
    return cur;
  }
  async saveConnection(userId: number, t: UserTokens) { this.conns.set(userId, { ...t, status: 'active' }); }
  async loadConnection(userId: number) { const c = this.conns.get(userId); return c && c.status === 'active' ? c : null; }
  async markConnection(userId: number, status: 'revoked' | 'error') { const c = this.conns.get(userId); if (c) { c.status = status; c.accessToken = ''; } }
  async saveInstallation(_u: number, i: Installation) { this.installs = [...this.installs.filter((x) => x.installationId !== i.installationId), i]; }
  async projectCount(userId: number) { return this.projects.filter((p) => p.userId === userId).length; }
  async createProject(userId: number, repo: RepoInfo, installationId: number) {
    const ex = this.projects.findIndex((p) => p.userId === userId && p.fullName === repo.fullName);
    if (ex >= 0) return { id: ex + 1, created: false };
    this.projects.push({ userId, fullName: repo.fullName, installationId });
    return { id: this.projects.length, created: true };
  }
  async orgRole() { return 'owner'; }
  async audit(_u: number, action: string, detail: string) { this.audits.push(`${action}:${detail}`); }
}

// A tiny GitHub: OAuth token endpoint, user, installations, repos, installation tokens, contents, refs, pulls.
function mockGithub() {
  const calls: { url: string; method: string; auth?: string; body?: any }[] = [];
  const files = new Map<string, string>(); // repo files on the default branch, "path" -> text
  const branchFiles = new Map<string, string>();
  const state = { refreshFails: false, expiresIn: 28800, repos: ['acme/shop'], prs: [] as any[], branchExists: false };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const http: Fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, auth, body });
    if (u.host === 'github.com' && u.pathname === '/login/oauth/access_token') {
      if (body.grant_type === 'refresh_token') {
        if (state.refreshFails) return json(200, { error: 'bad_refresh_token' });
        return json(200, { access_token: `${SECRET_PREFIX}${++tokenSeq}`, refresh_token: `ghr_SECRETREFRESH${++tokenSeq}`, expires_in: state.expiresIn, refresh_token_expires_in: 15811200 });
      }
      if (body.code === 'good') return json(200, { access_token: `${SECRET_PREFIX}${++tokenSeq}`, refresh_token: `ghr_SECRETREFRESH${++tokenSeq}`, expires_in: state.expiresIn });
      return json(200, { error: 'bad_verification_code' });
    }
    if (u.host !== 'api.github.com') return json(404, {});
    const p = u.pathname;
    if (p === '/user') return auth?.includes(SECRET_PREFIX) ? json(200, { id: 4242, login: 'octo', name: 'Octo', avatar_url: 'https://x/a.png' }) : json(401, {});
    if (p === '/user/installations') return json(200, { installations: [{ id: 77, account: { login: 'octo' }, repository_selection: 'selected' }] });
    if (p === '/user/installations/77/repositories') {
      return json(200, { repositories: state.repos.map((f) => ({ full_name: f, name: f.split('/')[1], owner: { login: f.split('/')[0] }, default_branch: 'main', private: true })) });
    }
    if (p === '/app/installations/77/access_tokens') {
      const [h, b, s] = auth!.replace('Bearer ', '').split('.');
      const ok = createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s!, 'base64url'));
      return ok ? json(201, { token: 'ghs_INSTALLTOKEN' }) : json(401, {});
    }
    const m = /^\/repos\/acme\/shop\/(.*)$/.exec(p);
    if (m) {
      const rest = m[1]!;
      if (rest.startsWith('contents/')) {
        const path = rest.slice('contents/'.length);
        if (method === 'PUT') { branchFiles.set(path, Buffer.from(body.content, 'base64').toString()); return json(201, {}); }
        const ref = u.searchParams.get('ref');
        const text = (ref === 'main' ? files : new Map([...files, ...branchFiles])).get(path);
        return text === undefined ? json(404, {}) : json(200, { content: Buffer.from(text).toString('base64'), sha: 'sha1' });
      }
      if (rest.startsWith('git/ref/heads/')) return json(200, { object: { sha: 'abc' } });
      if (rest === 'git/refs') { const had = state.branchExists; state.branchExists = true; return json(had ? 422 : 201, {}); }
      if (rest === 'pulls' && method === 'POST') { state.prs.push(body); return json(201, { html_url: 'https://github.com/acme/shop/pull/1' }); }
    }
    return json(404, {});
  };
  return { http, calls, files, branchFiles, state };
}

const cfg = { appId: '123', slug: 'openpocket-test', clientId: 'Iv1.client', clientSecret: 'client-secret-value', privateKey: PEM };

test('state and session values: signed, expiring, browser-bound', () => {
  const s = packState({ a: 'b' }, 'nonce1');
  assert.deepEqual(unpackState(s, 'nonce1')?.p, { a: 'b' });
  assert.equal(unpackState(s, 'other'), null, 'other browser');
  assert.equal(unpackState(s, undefined), null, 'no cookie');
  assert.equal(unpackState(s, 'nonce1', Date.now() + 11 * 60_000), null, 'expired');
  assert.equal(unpackState(`${s.slice(0, -2)}xx`, 'nonce1'), null, 'tampered');
  assert.equal(unpackSession(packSession(5)), 5);
  assert.equal(unpackSession(packSession(5), Date.now() + 2 * 3600_000), null);
  assert.equal(unpackSession('5.99999999999999.bad'), null);
});

test('token refresh: used while fresh, rotated on expiry, shared between concurrent calls', async () => {
  const gh = mockGithub();
  const app = new GithubApp(cfg, gh.http);
  const store = new MemoryStore();
  store.conns.set(1, { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: new Date(Date.now() + 3600_000), status: 'active' });
  assert.equal(await userToken(app, store, 1), 'old-access');
  assert.equal(gh.calls.length, 0);

  store.conns.set(1, { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: new Date(Date.now() - 1000), status: 'active' });
  const [a, b] = await Promise.all([userToken(app, store, 1), userToken(app, store, 1)]);
  assert.equal(a, b);
  assert.notEqual(a, 'old-access');
  assert.equal(gh.calls.filter((c) => c.url.endsWith('/access_token')).length, 1, 'one refresh, so one rotating token burned');
  const stored = store.conns.get(1)!;
  assert.equal(stored.accessToken, a);
  assert.notEqual(stored.refreshToken, 'old-refresh', 'the rotated refresh token is stored');
  assert.ok(stored.expiresAt!.getTime() > Date.now() + 7 * 3600_000);
});

test('a refresh GitHub refuses marks the connection errored and asks to sign in again', async () => {
  const gh = mockGithub();
  gh.state.refreshFails = true;
  const store = new MemoryStore();
  store.conns.set(1, { accessToken: 'x', refreshToken: 'r', expiresAt: new Date(Date.now() - 1000), status: 'active' });
  await assert.rejects(userToken(new GithubApp(cfg, gh.http), store, 1), /Sign in with GitHub again/);
  assert.equal(store.conns.get(1)!.status, 'error');
});

test('completeSignIn creates the user, stores the connection and installations; inactive users are refused', async () => {
  const gh = mockGithub();
  const app = new GithubApp(cfg, gh.http);
  const store = new MemoryStore();
  const out = await completeSignIn(app, store, 'good', 'https://op/auth/github/callback', 'ver');
  assert.equal(out.userId, 100);
  assert.deepEqual(out.installations.map((i) => i.installationId), [77]);
  assert.equal(store.installs.length, 1);
  assert.ok(store.conns.get(100)!.accessToken.startsWith(SECRET_PREFIX));
  assert.ok(store.audits.includes('connect:github'));
  const exchange = gh.calls.find((c) => c.url.endsWith('/access_token'))!;
  assert.equal(exchange.body.code_verifier, 'ver');
  assert.equal(exchange.body.client_secret, 'client-secret-value');

  await assert.rejects(completeSignIn(app, store, 'wrong', 'https://op/x'), /did not accept/);
  store.users.get(4242)!.active = false;
  await assert.rejects(completeSignIn(app, store, 'good', 'https://op/x'), /cannot sign in/);
});

test('chooseProject: only repos the installation lists; writes marker and rules by pull request', async () => {
  const gh = mockGithub();
  gh.files.set('CLAUDE.md', '# Mine\n\nKeep me.\n');
  const app = new GithubApp(cfg, gh.http);
  const store = new MemoryStore();
  const { userId } = await completeSignIn(app, store, 'good', 'https://op/cb');

  await assert.rejects(chooseProject(app, store, userId, 77, 'evil/other'), /not one of the repos/);
  await assert.rejects(chooseProject(app, store, userId, 99, 'acme/shop'), /not one of the repos/);
  assert.equal(store.projects.length, 0);

  const out = await chooseProject(app, store, userId, 77, 'acme/shop');
  assert.equal(out.created, true);
  assert.equal(out.prUrl, 'https://github.com/acme/shop/pull/1');
  assert.equal(store.projects[0]!.installationId, 77);
  assert.deepEqual([...gh.branchFiles.keys()].sort(), ['.github/copilot-instructions.md', '.openpocket/project.json', 'AGENTS.md', 'CLAUDE.md']);
  assert.ok(gh.branchFiles.get('CLAUDE.md')!.startsWith('# Mine\n\nKeep me.'), 'existing text is kept');
  assert.ok(gh.branchFiles.get('AGENTS.md')!.includes(stackBlock()));
  assert.equal(JSON.parse(gh.branchFiles.get('.openpocket/project.json')!).repo, 'acme/shop');
  // A pull request, never a push to the default branch; written with the installation token.
  assert.ok(!gh.calls.some((c) => c.method === 'PUT' && c.body?.branch === 'main'));
  assert.ok(gh.calls.filter((c) => c.method === 'PUT').every((c) => c.auth === 'Bearer ghs_INSTALLTOKEN' && c.body.branch === 'openpocket/setup'));
  assert.equal(gh.state.prs[0].base, 'main');

  // Again: the project exists, nothing else is written.
  const n = gh.calls.length;
  const again = await chooseProject(app, store, userId, 77, 'acme/shop');
  assert.equal(again.created, false);
  assert.ok(!gh.calls.slice(n).some((c) => c.method !== 'GET'));
});

// ---- The whole flow over HTTP ------------------------------------------------------------------

async function boot() {
  const gh = mockGithub();
  const app = new GithubApp(cfg, gh.http);
  const store = new MemoryStore();
  const oauth = new MemoryOAuthStore();
  registerProvider(githubProvider(app, () => base));
  const web = express();
  web.use(express.json());
  web.use(oauthRoutes(oauth));
  web.use(githubAuthRoutes({ app, store, oauth, base: () => base }));
  const server: Server = createServer(web);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { gh, store, oauth, base, close: () => { server.close(); unregisterProvider('github'); } };
}

const cookiesOf = (res: Response): string => res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c!.endsWith('=')).join('; ');
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

async function startAuthorize(env: Awaited<ReturnType<typeof boot>>) {
  const reg = await (await fetch(`${env.base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) })).json() as any;
  const params = { client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', state: 'claude-state', code_challenge: pkceChallenge(VERIFIER), code_challenge_method: 'S256' };
  const page = await fetch(`${env.base}/authorize?${new URLSearchParams(params)}`);
  const html = await page.text();
  assert.match(html, /Sign in with GitHub/);
  assert.match(html, /We use GitHub only to find your repos/);
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)![1]!;
  const post = await fetch(`${env.base}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookiesOf(page) }, body: form({ ...params, csrf, provider: 'github' }) });
  return { reg, params, post };
}

test('end to end: Claude authorize -> GitHub -> callback -> choose project -> code -> MCP token for that user', async () => {
  const logs: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  const env = await boot();
  resetAttempts();
  try {
    const { reg, params, post } = await startAuthorize(env);
    assert.equal(post.status, 303);
    const to = new URL(post.headers.get('location')!);
    assert.equal(to.origin + to.pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(to.searchParams.get('client_id'), 'Iv1.client');
    assert.equal(to.searchParams.get('redirect_uri'), `${env.base}/auth/github/callback`);
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
    assert.match(to.searchParams.get('state')!, /\./);
    const stateCookie = cookiesOf(post);
    const verifier = decodeURIComponent(stateCookie.split('=')[1]!).split('.')[1]!;
    assert.equal(to.searchParams.get('code_challenge'), challengeOf(verifier), 'PKCE challenge matches the stored verifier');

    // GitHub sends the person back.
    const cb = await fetch(`${env.base}/auth/github/callback?code=good&state=${encodeURIComponent(to.searchParams.get('state')!)}`, { redirect: 'manual', headers: { cookie: stateCookie } });
    assert.equal(cb.status, 303);
    assert.equal(cb.headers.get('location'), '/github/installed', 'no project yet: choose one first');
    const session = cookiesOf(cb);
    assert.match(session, /openpocket_gh_session=/);
    assert.match(session, /openpocket_gh_resume=/);
    assert.equal(env.gh.calls.find((c) => c.url.endsWith('/access_token'))!.body.code_verifier, verifier);

    const chooser = await (await fetch(`${env.base}/github/installed?installation_id=77&setup_action=install`, { headers: { cookie: session } })).text();
    assert.match(chooser, /acme\/shop/);
    assert.ok(!chooser.includes(SECRET_PREFIX));
    const csrf = /name="csrf" value="([^"]+)"/.exec(chooser)![1]!;

    // No CSRF token, no project.
    const bad = await fetch(`${env.base}/github/projects`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: session }, body: form({ installation: '77', repo: 'acme/shop', csrf: 'nope' }) });
    assert.equal(bad.status, 403);
    assert.equal(env.store.projects.length, 0);

    const made = await fetch(`${env.base}/github/projects`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: session }, body: form({ installation: '77', repo: 'acme/shop', csrf }) });
    const madeHtml = await made.text();
    assert.equal(made.status, 200);
    assert.match(madeHtml, /pull\/1/);
    assert.match(madeHtml, /Continue to Claude/);
    assert.equal(env.store.projects.length, 1);

    const cont = await fetch(`${env.base}/github/continue`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: session }, body: form({ csrf }) });
    assert.equal(cont.status, 303);
    const back = new URL(cont.headers.get('location')!);
    assert.equal(back.origin + back.pathname, REDIRECT);
    assert.equal(back.searchParams.get('state'), 'claude-state');

    const tok = await (await fetch(`${env.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER }) })).json() as any;
    assert.ok(tok.access_token.startsWith('opat_'));
    const row = await env.oauth.getToken((await import('./oauth.js')).sha256(tok.access_token));
    assert.equal(row!.userId, 100, 'the token is bound to the GitHub user created at sign-in');
    assert.equal(params.state, 'claude-state');

    // A second connect: the person has a project, so it goes straight back to Claude.
    const second = await startAuthorize(env);
    const to2 = new URL(second.post.headers.get('location')!);
    const cb2 = await fetch(`${env.base}/auth/github/callback?code=good&state=${encodeURIComponent(to2.searchParams.get('state')!)}`, { redirect: 'manual', headers: { cookie: cookiesOf(second.post) } });
    assert.equal(new URL(cb2.headers.get('location')!).origin, 'https://claude.ai');
  } finally {
    env.close();
    Object.assign(console, orig);
  }
  const everything = logs.join('\n');
  assert.ok(!everything.includes(SECRET_PREFIX) && !everything.includes('ghr_SECRET') && !everything.includes('client-secret-value') && !everything.includes('ghs_INSTALLTOKEN'), 'no token or secret in the logs');
});

test('callback refuses a missing, forged, expired or other-browser state', async () => {
  const env = await boot();
  resetAttempts();
  const orig = console.error; console.error = () => undefined;
  try {
    const { post } = await startAuthorize(env);
    const state = new URL(post.headers.get('location')!).searchParams.get('state')!;
    const cookie = cookiesOf(post);
    const get = (qs: string, c?: string) => fetch(`${env.base}/auth/github/callback?${qs}`, { redirect: 'manual', headers: c ? { cookie: c } : {} });
    assert.equal((await get('code=good')).status, 400, 'no state');
    assert.equal((await get(`code=good&state=${encodeURIComponent(state)}`)).status, 400, 'no cookie: another browser');
    assert.equal((await get(`code=good&state=${encodeURIComponent(`${state}x`)}`, cookie)).status, 400, 'forged');
    assert.equal((await get(`code=good&state=${encodeURIComponent(packState({ client_id: 'x' }, 'n9'))}`, cookie)).status, 400, 'someone else\'s nonce');
    assert.equal((await get('error=access_denied')).status, 400, 'cancelled');
    assert.equal((await get(`code=wrong&state=${encodeURIComponent(state)}`, cookie)).status, 400, 'GitHub refuses the code');
    assert.equal(env.store.users.size, 0, 'nobody was created');
    assert.equal((await fetch(`${env.base}/github/installed`)).status, 401, 'no session');
  } finally {
    console.error = orig;
    env.close();
  }
});

test('GitHub "authorize during installation" callback (no state) signs in and goes back to the first-run journey', async () => {
  const env = await boot();
  try {
    const cb = await fetch(`${env.base}/auth/github/callback?code=good&installation_id=77&setup_action=install`, { redirect: 'manual' });
    assert.equal(cb.status, 303);
    assert.equal(cb.headers.get('location'), '/welcome', 'installed from /welcome: step 2 done, step 3 next');
    const page = await (await fetch(`${env.base}/github/installed`, { headers: { cookie: cookiesOf(cb) } })).text();
    assert.match(page, /acme\/shop/);
    // Without the install parameters a stateless callback is refused.
    assert.equal((await fetch(`${env.base}/auth/github/callback?code=good&installation_id=x&setup_action=other`, { redirect: 'manual' })).status, 400);
  } finally {
    env.close();
  }
});

test('nothing selected: the chooser says so and links to the install page', async () => {
  const env = await boot();
  env.gh.state.repos = [];
  try {
    const cb = await fetch(`${env.base}/auth/github/callback?code=good&installation_id=77&setup_action=install`, { redirect: 'manual' });
    const page = await (await fetch(`${env.base}/github/installed`, { headers: { cookie: cookiesOf(cb) } })).text();
    assert.match(page, /No repos are selected yet/);
    assert.match(page, /github\.com\/apps\/openpocket-test\/installations\/new/);
  } finally {
    env.close();
  }
});

test('the sign-up limit counts only new accounts: an existing user signs in after more than 10 attempts (OP #796)', async () => {
  const gh = mockGithub();
  const app = new GithubApp(cfg, gh.http);
  const win = new RateWindow(3_600_000);
  const gate = async () => { const w = win.take('1.2.3.4', 10); return w === null ? null : signupRateMessage(10, w); };
  const store = new MemoryStore();
  await completeSignIn(app, store, 'good', 'https://op/x', 'v', gate); // creates the account: one count
  for (let i = 0; i < 15; i++) await completeSignIn(app, store, 'good', 'https://op/x', 'v', gate); // existing: never counted
  assert.equal(win.take('1.2.3.4', 10), null, 'only one attempt was counted');

  // New accounts are still limited to 10 an hour from one address.
  const fresh = new MemoryStore();
  fresh.userExists = async () => false;
  const win2 = new RateWindow(3_600_000);
  const gate2 = async () => { const w = win2.take('9.9.9.9', 10); return w === null ? null : signupRateMessage(10, w); };
  for (let i = 0; i < 10; i++) await completeSignIn(app, fresh, 'good', 'https://op/x', 'v', gate2);
  await assert.rejects(completeSignIn(app, fresh, 'good', 'https://op/x', 'v', gate2), /Too many sign-up attempts.*10 an hour/);
});
