import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { sign } from './crypto.js';
import { GithubApp, packSession, type Fetch, type Installation, type RepoInfo } from './githubapp.js';
import type { AppStore } from './githubsignin.js';
import { MemoryOAuthStore } from './oauth.js';
import { createRepoForMe, templateUrl } from './reposcreate.js';
import { githubAuthRoutes } from './routes/githubauth.js';

const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const cfg = { appId: '1', slug: 'op', clientId: 'c', clientSecret: 's', privateKey: PEM };
const TEMPLATE = 'acme-tpl/starter';

function store(role: string | null = 'owner') {
  const projects: string[] = [];
  const s: AppStore = {
    async upsertUser() { return { userId: 1, active: true }; },
    async saveConnection() {},
    async loadConnection() { return { accessToken: 'user-token', refreshToken: null, expiresAt: null }; },
    async markConnection() {},
    async saveInstallation() {},
    async createProject(_u, repo: RepoInfo) { projects.push(repo.fullName); return { id: projects.length, created: true }; },
    async projectCount() { return projects.length; },
    async orgRole() { return role; },
  };
  return { s, projects };
}

// A tiny GitHub for repo creation.
function github(o: { generate?: number; selection?: 'all' | 'selected'; installed?: boolean } = {}) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const created: string[] = [];
  const json = (st: number, b: unknown) => new Response(JSON.stringify(b), { status: st });
  const http: Fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, body });
    if (u.pathname === '/user') return json(200, { id: 9, login: 'alex' });
    if (u.pathname === `/repos/${TEMPLATE}/generate`) {
      if ((o.generate ?? 201) !== 201) return json(o.generate!, {});
      created.push(body.name);
      return json(201, { id: 555, full_name: `alex/${body.name}`, name: body.name, owner: { login: 'alex' }, default_branch: 'main', private: true });
    }
    if (u.pathname === '/user/installations') return json(200, { installations: o.installed === false ? [] : [{ id: 77, account: { login: 'alex' }, repository_selection: o.selection ?? 'selected' }] });
    if (u.pathname === '/user/installations/77/repositories/555') return new Response(null, { status: 204 });
    if (u.pathname === '/user/installations/77/repositories') return json(200, { repositories: created.map((n) => ({ full_name: `alex/${n}`, name: n, owner: { login: 'alex' }, default_branch: 'main', private: true })) });
    if (u.pathname === '/app/installations/77/access_tokens') return json(201, { token: 'inst' });
    if (method === 'PUT' && u.pathname.includes('/contents/')) return json(201, {});
    if (u.pathname.includes('/contents/')) return json(404, {});
    if (u.pathname.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'abc' } });
    if (u.pathname.endsWith('/git/refs')) return json(201, {});
    if (u.pathname.endsWith('/pulls')) return json(201, { html_url: 'https://github.com/alex/x/pull/1' });
    return json(404, {});
  };
  return { http, calls, created };
}

test('creates the repo from the template, gives the App access to it and adds the project', async () => {
  const gh = github({ selection: 'selected' });
  const { s, projects } = store();
  const out = await createRepoForMe(new GithubApp(cfg, gh.http), s, 1, { name: 'my-app', template: TEMPLATE });
  assert.equal(out.kind, 'created');
  assert.deepEqual(projects, ['alex/my-app']);
  const gen = gh.calls.find((c) => c.path.endsWith('/generate'))!;
  assert.deepEqual(gen.body, { owner: 'alex', name: 'my-app', private: true, include_all_branches: false });
  assert.ok(gh.calls.some((c) => c.method === 'PUT' && c.path === '/user/installations/77/repositories/555'), 'selected installation gets the new repo');
});

test('an installation on all repos needs no extra access call', async () => {
  const gh = github({ selection: 'all' });
  await createRepoForMe(new GithubApp(cfg, gh.http), store().s, 1, { name: 'my-app', template: TEMPLATE });
  assert.ok(!gh.calls.some((c) => c.method === 'PUT' && c.path.startsWith('/user/installations')));
});

test('fallback: when GitHub refuses, the answer is the one-tap template link and nothing is created', async () => {
  for (const status of [403, 404]) {
    const gh = github({ generate: status });
    const { s, projects } = store();
    const out = await createRepoForMe(new GithubApp(cfg, gh.http), s, 1, { name: 'my-app', template: TEMPLATE });
    assert.deepEqual(out, { kind: 'template_link', templateUrl: templateUrl(TEMPLATE), installUrl: 'https://github.com/apps/op/installations/new' });
    assert.equal(projects.length, 0);
  }
});

test('repo created but the App is not installed on the account yet: asks for the install', async () => {
  const out = await createRepoForMe(new GithubApp(cfg, github({ installed: false }).http), store().s, 1, { name: 'my-app', template: TEMPLATE });
  assert.equal(out.kind, 'install_needed');
});

test('only an org owner or admin may create; names are validated; a taken name says so', async () => {
  const app = new GithubApp(cfg, github().http);
  for (const role of ['contributor', 'viewer', null]) {
    await assert.rejects(createRepoForMe(app, store(role).s, 1, { name: 'x', template: TEMPLATE }), { code: 'forbidden' });
  }
  await createRepoForMe(app, store('admin').s, 1, { name: 'fine', template: TEMPLATE });
  for (const bad of ['', '../evil', 'a b', '-x', 'x.git', 'a'.repeat(101)]) {
    await assert.rejects(createRepoForMe(app, store().s, 1, { name: bad, template: TEMPLATE }), { code: 'bad_name' }, bad);
  }
  await assert.rejects(createRepoForMe(new GithubApp(cfg, github({ generate: 422 }).http), store().s, 1, { name: 'dup', template: TEMPLATE }), { code: 'name_taken' });
});

test('the route needs the session and the CSRF token, and shows the template link on refusal', async () => {
  const gh = github({ generate: 404 });
  const { s } = store();
  const web = express();
  web.use(githubAuthRoutes({ app: new GithubApp(cfg, gh.http), store: s, oauth: new MemoryOAuthStore(), template: TEMPLATE }));
  const server = createServer(web).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (headers: Record<string, string>, body: Record<string, string>) =>
    fetch(`${base}/github/repos/new`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body).toString() });
  try {
    assert.equal((await post({}, { name: 'x', csrf: 'x' })).status, 401);
    const session = packSession(1);
    const cookie = `openpocket_gh_session=${encodeURIComponent(session)}`;
    assert.equal((await post({ cookie }, { name: 'x', csrf: 'wrong' })).status, 403);
    const ok = await post({ cookie }, { name: 'my-app', csrf: sign(`ghcsrf:${session}`) });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /Use this template on GitHub/);
  } finally {
    server.close();
  }
});
