import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import express from 'express';
import { ApiKeyError, SECRET_NAME, apiKeyWorkflow, checkKeyShape, removeApiKey, saveApiKey, validateKey, type ApiKeyStore, type KeyProject } from './apikey.js';
import { sign } from './crypto.js';
import { GithubApp, packSession, type Fetch } from './githubapp.js';
import { routeEngine } from './routing.js';
import { engineRoutes, type EngineDeps } from './routes/engine.js';

const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const app = (http: Fetch) => new GithubApp({ appId: '1', slug: 'op', clientId: 'c', clientSecret: 's', privateKey: PEM }, http);
const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ-1234';
const proj: KeyProject = { id: 1, owner: 'acme', name: 'shop', defaultBranch: 'main', installationId: 77 };

function store() {
  const s = { engines: new Map<number, string | null>(), userEngine: null as string | null, last4: null as string | null, audits: [] as string[], saved: [] as string[] };
  const impl: ApiKeyStore = {
    async projects() { return [proj]; },
    async setEngine(id, e) { s.engines.set(id, e); },
    async setDefaultEngine(_u, e) { s.userEngine = e; },
    async setLast4(_u, l) { s.last4 = l; s.saved.push(String(l)); },
    async audit(_u, a, d) { s.audits.push(`${a}:${d}`); },
  };
  return { s, impl };
}

// GitHub: public key, secrets, contents, refs, pulls. Records every request body so tests can search them.
function github() {
  const calls: { method: string; path: string; body: string }[] = [];
  const keys = generateKeyPairSyncBox();
  const json = (st: number, b: unknown) => new Response(JSON.stringify(b), { status: st });
  const http: Fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: u.pathname, body: String(init.body ?? '') });
    if (u.host === 'api.anthropic.com') return json(200, { data: [] });
    if (u.pathname.endsWith('/access_tokens')) return json(201, { token: 'inst-token' });
    if (u.pathname.endsWith('/actions/secrets/public-key')) return json(200, { key: keys, key_id: 'kid' });
    if (u.pathname.includes('/actions/secrets/')) return method === 'DELETE' ? new Response(null, { status: 204 }) : new Response(null, { status: 201 });
    if (method === 'PUT' && u.pathname.includes('/contents/')) return json(201, {});
    if (u.pathname.includes('/contents/')) return json(404, {});
    if (u.pathname.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'abc' } });
    if (u.pathname.endsWith('/git/refs')) return json(201, {});
    if (u.pathname.endsWith('/pulls')) return json(201, { html_url: 'https://github.com/acme/shop/pull/9' });
    return json(404, {});
  };
  return { http, calls };
}
function generateKeyPairSyncBox(): string {
  // A real libsodium public key (base64), so the sealed box really is sealed.
  const out = execFileSync(process.execPath, ['-e', "const s=require('libsodium-wrappers');s.ready.then(()=>process.stdout.write(s.to_base64(s.crypto_box_keypair().publicKey,s.base64_variants.ORIGINAL)))"], { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8' });
  return out;
}

test('hosted + a subscription token (sk-ant-oat…) is a 400, before any network call', async () => {
  assert.throws(() => checkKeyShape('sk-ant-oat01-' + 'a'.repeat(40)), (e: Error) => e instanceof ApiKeyError && e.status === 400 && /subscription token/.test(e.message));
  assert.throws(() => checkKeyShape('not a key'), { status: 400 });
  const gh = github();
  await assert.rejects(saveApiKey({ app: app(gh.http), store: store().impl, http: gh.http }, 1, 'sk-ant-oat01-' + 'a'.repeat(40)), { status: 400 });
  assert.equal(gh.calls.length, 0);
});

test('the boot check refuses ALLOW_SUBSCRIPTION_TOKEN=true in multi (hosted) mode, and starts without it', () => {
  const dir = fileURLToPath(new URL('../', import.meta.url));
  const env = { ...process.env, DATABASE_URL: 'x', ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', ADMIN_PASSWORD: 'x', MCP_SECRET: 'x', HOOK_SECRET: 'x', GITHUB_TOKEN: 'x', CLAUDE_OAUTH_TOKEN: '', OPENPOCKET_MODE: 'multi', PUBLIC_URL: 'https://x.vercel.app', GITHUB_APP_ID: '1', GITHUB_APP_SLUG: 's', GITHUB_APP_CLIENT_ID: 'c', GITHUB_APP_CLIENT_SECRET: 'cs', GITHUB_APP_PRIVATE_KEY: 'k', GITHUB_WEBHOOK_SECRET: 'w', STARTER_TEMPLATE: 'o/starter' };
  const load = (extra: Record<string, string>) => execFileSync(process.execPath, ['--import', 'tsx', '-e', "import('./src/config.js').then(()=>console.log('booted'))"], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.throws(() => load({ ALLOW_SUBSCRIPTION_TOKEN: 'true' }), /ALLOW_SUBSCRIPTION_TOKEN=true is refused/);
  assert.match(load({}), /booted/);
});

test('the key is validated once and written only as a sealed repo secret; the workflow and every record are free of it', async () => {
  const gh = github();
  const { s, impl } = store();
  const logs: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  try {
    const out = await saveApiKey({ app: app(gh.http), store: impl, http: gh.http }, 1, `  ${KEY} `);
    assert.equal(out.last4, '1234');
    assert.equal(out.projects[0]!.prUrl, 'https://github.com/acme/shop/pull/9');
  } finally { Object.assign(console, orig); }
  // One validation call, with the key as a header only.
  assert.equal(gh.calls.filter((c) => c.path === '/v1/models').length, 1);
  const secretPut = gh.calls.find((c) => c.method === 'PUT' && c.path === `/repos/acme/shop/actions/secrets/${SECRET_NAME}`)!;
  assert.ok(!secretPut.body.includes(KEY), 'sealed, not plain');
  assert.match(secretPut.body, /"key_id":"kid"/);
  // The workflow file written by PR reads the secret and never holds the key.
  const wf = Buffer.from(JSON.parse(gh.calls.find((c) => c.method === 'PUT' && c.path.endsWith('/workflows/openpocket.yml'))!.body).content, 'base64').toString('utf8');
  assert.match(wf, /anthropic_api_key: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}/);
  assert.ok(!wf.includes(KEY) && !wf.includes('CLAUDE_CODE_OAUTH_TOKEN'));
  // Nothing but the last four reached the store, the audit log or the console.
  const everything = JSON.stringify({ s: { ...s, engines: [...s.engines] }, logs, bodies: gh.calls.filter((c) => !c.path.includes('/actions/secrets/') && c.path !== '/v1/models').map((c) => c.body) });
  assert.ok(!everything.includes(KEY) && !everything.includes('ABCDEFGHIJKLMNOP'));
  assert.equal(s.last4, '1234');
  assert.equal(s.userEngine, 'claude_actions');
  assert.equal(s.engines.get(1), 'claude_actions');
});

test('a key Anthropic rejects stores nothing', async () => {
  const gh = github();
  const bad: Fetch = async (u, i) => (String(u).includes('anthropic') ? new Response('{}', { status: 401 }) : gh.http(u, i));
  const { s, impl } = store();
  await assert.rejects(saveApiKey({ app: app(bad), store: impl, http: bad }, 1, KEY), { status: 400 });
  assert.deepEqual(gh.calls, []);
  assert.equal(s.last4, null);
  await assert.rejects(validateKey(async () => new Response('{}', { status: 500 }), KEY), { status: 502 });
});

test('removing the key deletes the secret from the repos and forgets the last four', async () => {
  const gh = github();
  const { s, impl } = store();
  s.last4 = '1234';
  assert.equal(await removeApiKey({ app: app(gh.http), store: impl, http: gh.http }, 1), 1);
  assert.ok(gh.calls.some((c) => c.method === 'DELETE' && c.path === `/repos/acme/shop/actions/secrets/${SECRET_NAME}`));
  assert.equal(s.last4, null);
  assert.equal(s.userEngine, null);
});

test('the API-key workflow differs from the subscription one only in how the key is read', () => {
  const w = apiKeyWorkflow();
  assert.ok(!/CLAUDE_CODE_OAUTH_TOKEN|claude_code_oauth_token/.test(w));
  const steps = (w.match(/anthropic_api_key:/g) ?? []).length;
  assert.ok(steps >= 2, 'every Claude step reads the API key');
  assert.equal((w.match(/claude-code-action@/g) ?? []).length, steps);
});

test('routing: rule 1 project engine, rule 2 hosted choice with the Copilot fallback, rule 3 self-host default', () => {
  const base = { mode: 'multi' as const, projectEngine: null, userEngine: null, configuredDefault: 'claude_actions', copilotAssignable: null, hasApiKey: false };
  assert.deepEqual(routeEngine({ ...base, projectEngine: 'copilot', userEngine: 'claude_actions' }), { engine: 'copilot', rule: 1 });
  assert.deepEqual(routeEngine({ ...base, userEngine: 'copilot', copilotAssignable: true }), { engine: 'copilot', rule: 2 });
  assert.deepEqual(routeEngine({ ...base, userEngine: 'claude_actions', hasApiKey: true }), { engine: 'claude_actions', rule: 2 });
  const noCopilot = routeEngine({ ...base, userEngine: 'copilot', copilotAssignable: false });
  assert.equal(noCopilot.engine, null);
  assert.match((noCopilot as { reason: string }).reason, /Add a Claude API key/);
  assert.deepEqual(routeEngine({ ...base, userEngine: 'copilot', copilotAssignable: false, hasApiKey: true }), { engine: 'claude_actions', rule: 2 });
  assert.equal(routeEngine(base).engine, null, 'no choice yet: ask');
  assert.deepEqual(routeEngine({ ...base, mode: 'single', userEngine: 'copilot' }), { engine: 'claude_actions', rule: 3 });
});

test('the engine screen: two cards, copilot detection, CSRF, the key never echoed, a subscription token answers 400', async () => {
  const gh = github();
  const { s, impl } = store();
  let userEngine: string | null = null;
  const deps: EngineDeps = {
    keys: { app: app(gh.http), store: impl, http: gh.http }, copilotDocs: 'https://docs.example/copilot',
    last4: async () => s.last4, userEngine: async () => userEngine, setUserEngine: async (_u, e) => { userEngine = e; },
    copilotDetected: async () => ({ repo: 'acme/shop', assignable: false }),
    copilotSetup: async () => [], actionsChecks: async () => false, setActionsChecks: async () => [],
  };
  const web = express();
  web.use(engineRoutes(deps));
  const server = createServer(web).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = packSession(1);
  const cookie = `openpocket_gh_session=${encodeURIComponent(session)}`;
  const csrf = sign(`ghcsrf:${session}`);
  const post = (path: string, body: Record<string, string>) => fetch(`${base}${path}`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  try {
    assert.equal((await fetch(`${base}/engine`)).status, 401);
    const page = await (await fetch(`${base}/engine`, { headers: { cookie } })).text();
    assert.match(page, /Claude/); assert.match(page, /GitHub Copilot/);
    assert.match(page, /Copilot is not enabled on acme\/shop/);
    assert.match(page, /verify them/);
    assert.match(page, /spend limit/);
    assert.equal((await post('/engine/api-key', { csrf: 'bad', key: KEY })).status, 403);
    const oat = await post('/engine/api-key', { csrf, key: 'sk-ant-oat01-' + 'z'.repeat(40) });
    assert.equal(oat.status, 400);
    assert.ok(!(await oat.text()).includes('zzzz'), 'the pasted value is not echoed');
    assert.equal((await post('/engine/copilot', { csrf })).status, 400, 'Copilot cannot be chosen where it is not enabled');
    const ok = await post('/engine/api-key', { csrf, key: KEY });
    assert.equal(ok.status, 200);
    const text = await ok.text();
    assert.match(text, /ends in 1234/);
    assert.ok(!text.includes(KEY));
    assert.match(await (await fetch(`${base}/engine`, { headers: { cookie } })).text(), /set \(ends in 1234\)/);
  } finally {
    server.close();
  }
});
