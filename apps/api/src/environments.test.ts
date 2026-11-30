import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FetchLike } from './spikehttp.js';
import { VercelApi } from './vercelapi.js';
import { LEAK_MESSAGE, PROTECTION_FALLBACK, checkNoProductionLeak, ensureEnvironments, stagingDomain, type GitPort } from './environments.js';

interface Call { method: string; url: string; body?: any }
function fakeVercel(opts: { productionBranch?: string | null; envs?: any[]; domains?: any[] } = {}) {
  const calls: Call[] = [];
  const state = { productionBranch: opts.productionBranch ?? null, domains: [...(opts.domains ?? [])], envs: [...(opts.envs ?? [])] };
  const f: FetchLike = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, url, body });
    const ok = (b: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(b) });
    if (init.method === 'GET' && /\/v9\/projects\/prj_1$/.test(url)) return ok({ id: 'prj_1', name: 'my-app', link: { productionBranch: state.productionBranch } });
    if (init.method === 'PATCH') { state.productionBranch = body.productionBranch; return ok({}); }
    if (init.method === 'GET' && /\/domains/.test(url)) return ok({ domains: state.domains });
    if (init.method === 'POST' && /\/domains/.test(url)) { state.domains.push({ name: body.name, gitBranch: body.gitBranch }); return ok({}); }
    if (init.method === 'GET' && /\/env/.test(url)) return ok({ envs: state.envs });
    if (init.method === 'POST' && /\/env/.test(url)) { state.envs.push({ id: 'e', key: body.key, target: body.target, gitBranch: body.gitBranch }); return ok({}); }
    return { status: 404, ok: false, text: async () => '{}' };
  };
  return { api: new VercelApi('tok-tok-tok', undefined, f), calls, state };
}
function fakeGit(protect: 'protected' | 'unavailable' = 'protected', hasProduction = false) {
  const branches = new Set(['main', ...(hasProduction ? ['production'] : [])]);
  const created: string[] = [];
  const g: GitPort = {
    headSha: async (b) => (branches.has(b) ? 'sha-' + b : null),
    ensureBranch: async (b, from) => { assert.equal(from, 'main'); branches.add(b); created.push(b); },
    protectForApp: async () => protect,
  };
  return { g, created };
}

test('creates all three environments', async () => {
  const v = fakeVercel(); const { g, created } = fakeGit();
  const r = await ensureEnvironments(g, v.api, { vercelProjectId: 'prj_1', appName: 'my-app', stagingEnv: { DATABASE_URL: 'postgres://staging' } });
  assert.deepEqual(created, ['production']);
  assert.equal(v.state.productionBranch, 'production');
  assert.deepEqual(v.state.domains, [{ name: 'my-app-staging.vercel.app', gitBranch: 'main' }]);
  const env = v.state.envs.find((e) => e.key === 'DATABASE_URL');
  assert.deepEqual([env.target, env.gitBranch], [['preview'], 'main']);
  assert.equal(r.stagingSubdomain, 'my-app-staging.vercel.app');
  assert.equal(r.productionBranch, 'production');
  assert.equal(r.state.production.protected, true);
  assert.equal(r.state.protectionWarning, null);
  assert.deepEqual(r.state.leaks, []);
});

test('idempotent: a second run creates and changes nothing', async () => {
  const v = fakeVercel({ productionBranch: 'production', domains: [{ name: 'my-app-staging.vercel.app', gitBranch: 'main' }] });
  const { g, created } = fakeGit('protected', true);
  const r = await ensureEnvironments(g, v.api, { vercelProjectId: 'prj_1', appName: 'my-app' });
  assert.deepEqual(created, []);
  assert.deepEqual(v.calls.filter((c) => c.method !== 'GET'), []);
  assert.equal(r.state.staging.domain, 'my-app-staging.vercel.app');
});

test('detects a production DATABASE_URL visible in Preview scope', async () => {
  const v = fakeVercel({ envs: [{ id: '1', key: 'DATABASE_URL', target: ['production', 'preview'] }, { id: '2', key: 'API_KEY', target: ['production', 'preview'] }] });
  const r = await ensureEnvironments(fakeGit().g, v.api, { vercelProjectId: 'prj_1', appName: 'my-app' });
  assert.equal(r.state.leaks.length, 1);
  const c = await checkNoProductionLeak(v.api, 'prj_1');
  assert.equal(c.ok, false);
  assert.equal(c.message, LEAK_MESSAGE);
});

test('separate scopes are not a leak', async () => {
  const v = fakeVercel({ envs: [{ id: '1', key: 'DATABASE_URL', target: ['production'] }, { id: '2', key: 'DATABASE_URL', target: ['preview'], gitBranch: 'main' }] });
  assert.equal((await checkNoProductionLeak(v.api, 'prj_1')).ok, true);
});

test('branch protection not available: plain warning, nothing blocked', async () => {
  const v = fakeVercel();
  const r = await ensureEnvironments(fakeGit('unavailable').g, v.api, { vercelProjectId: 'prj_1', appName: 'my-app' });
  assert.equal(r.state.production.protected, false);
  assert.equal(r.state.protectionWarning, PROTECTION_FALLBACK);
  assert.match(PROTECTION_FALLBACK, /spoken code/);
  assert.equal(r.state.production.ready, true);
});

test('staging domain is a safe slug', () => {
  assert.equal(stagingDomain('My_App!'), 'my-app-staging.vercel.app');
});
