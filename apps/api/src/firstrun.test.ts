import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { checkProjectInput, currentStep, suggestCode, suggestSlug } from './firstrun.js';
import { FirstRunError, firstRunRoutes, type FirstRunDeps } from './routes/firstrun.js';
import { signupRoutes } from './routes/welcome.js';
import { SetupPrWaiting, assertSetupMerged, setupState, type SetupDeps } from './setuppr.js';

test('the step is the first one not done, read from real state', () => {
  const ai = { copilot: false, key: false, last4: null };
  assert.equal(currentStep({ signedIn: false, installed: false, ai }), 0);
  assert.equal(currentStep({ signedIn: true, installed: false, ai }), 1);
  assert.equal(currentStep({ signedIn: true, installed: true, ai }), 2);
  assert.equal(currentStep({ signedIn: true, installed: true, ai: { ...ai, copilot: true } }), 3);
  assert.equal(currentStep({ signedIn: true, installed: true, ai: { ...ai, key: true, last4: 'abcd' } }), 3);
});

test('repo name and task code are suggested from the name; the form is checked', () => {
  assert.equal(suggestSlug('Bakery Orders!'), 'bakery-orders');
  assert.equal(suggestCode('Bakery orders'), 'BO');
  assert.equal(suggestCode('Bakery'), 'BAKE');
  assert.deepEqual(checkProjectInput({ mode: 'new', name: 'Bakery', types: ['mobile', 'website'], slug: 'bakery', code: 'bak' }), { mode: 'new', name: 'Bakery', type: 'website', types: ['website', 'mobile'], slug: 'bakery', code: 'BAK' });
  assert.deepEqual(checkProjectInput({ mode: 'new', name: 'Bakery', type: 'mobile', slug: 'bakery', code: 'bak' }), { mode: 'new', name: 'Bakery', type: 'mobile', types: ['mobile'], slug: 'bakery', code: 'BAK' });
  assert.match((checkProjectInput({ mode: 'new', name: 'Bakery', types: [], slug: 'bakery', code: 'BAK' }) as { error: string }).error, /website/);
  assert.match((checkProjectInput({ mode: 'new', name: 'Bakery', type: 'other', slug: 'bakery', code: 'BAK' }) as { error: string }).error, /website, a mobile app or both/);
  assert.match((checkProjectInput({ mode: 'new', name: 'Bakery', type: 'website', slug: 'Bad slug', code: 'BAK' }) as { error: string }).error, /slug/);
  assert.match((checkProjectInput({ mode: 'new', name: 'Bakery', type: 'website', slug: 'bakery', code: '1X' }) as { error: string }).error, /task code/);
  assert.deepEqual(checkProjectInput({ mode: 'existing', repo: 'acme/shop', installationId: 77 }), { mode: 'existing', repo: 'acme/shop', installationId: 77 });
  assert.ok('error' in checkProjectInput({ mode: 'existing', repo: 'not a repo', installationId: 77 }));
});

test('setup PR: marker on the default branch means merged; hosted only; GitHub errors never block', async () => {
  const p = { repoOwner: 'a', repoName: 'b', defaultBranch: 'main' };
  const deps = (has: boolean, enforce = true): SetupDeps => ({ enforce, hasMarker: async () => has, setupPrUrl: async () => 'https://github.com/a/b/pull/1' });
  assert.deepEqual(await setupState(p, deps(false)), { state: 'waiting', prUrl: 'https://github.com/a/b/pull/1' });
  assert.deepEqual(await setupState(p, deps(true)), { state: 'merged' });
  assert.deepEqual(await setupState(p, deps(false, false)), { state: 'merged' });
  assert.deepEqual(await setupState(p, { ...deps(false), hasMarker: async () => { throw new Error('down'); } }), { state: 'merged' });
  await assert.rejects(assertSetupMerged({ ...p, name: 'App' }, deps(false)), SetupPrWaiting);
  await assertSetupMerged({ ...p, name: 'App' }, deps(true));
});

function fakeDeps(over: Partial<FirstRunDeps> = {}) {
  const calls: string[] = [];
  const state = { installed: true, copilot: false, hasCopilot: false, last4: null as string | null };
  const deps: FirstRunDeps = {
    preview: false,
    signInUrl: '/account/signin?next=/welcome',
    canCreateRepo: true,
    installUrl: (origin) => `https://github.com/apps/x/installations/new?from=${origin}`,
    login: async (u) => (u === 1 ? 'alex' : null),
    installed: async () => state.installed,
    ai: async () => ({ copilot: state.copilot, key: state.last4 !== null, last4: state.last4 }),
    saveKey: async (_u, key) => { calls.push('key'); state.last4 = key.slice(-4); },
    setCopilot: async (_u, on) => { calls.push(`copilot:${on}`); state.copilot = on; },
    copilotCheck: async () => (state.hasCopilot ? { found: true, reason: null } : { found: false, reason: 'Copilot is not turned on.' }),
    repos: async () => [{ fullName: 'acme/shop', installationId: 77 }],
    vercel: async () => false,
    connectVercel: async () => { calls.push('vercel'); },
    startProject: async (_u, input) => { calls.push(`start:${input.mode}`); return { projectId: 9, prUrl: 'https://github.com/alex/bakery/pull/1', note: null, link: null }; },
    linkVercel: async (_u, id) => { calls.push(`link:${id}`); },
    hasProject: async () => false,
    ...over,
  };
  return { deps, calls, state };
}

async function withServer<T>(deps: FirstRunDeps, fn: (base: string) => Promise<T>): Promise<T> {
  const web = express();
  web.use(express.json());
  web.use(signupRoutes());
  // Signed in when the request carries "x-user: 1" (the real app reads the GitHub session cookie).
  web.use('/api', firstRunRoutes(deps, () => 'https://op.example', (req) => (req.headers['x-user'] ? Number(req.headers['x-user']) : null)));
  const server = createServer(web).listen(0);
  try { return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); } finally { server.close(); }
}
const post = (b: string, path: string, body: unknown, user = '1', origin?: string) =>
  fetch(`${b}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': user, ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

test('/signup is public and leads to GitHub sign-in, then /welcome', async () => {
  await withServer(fakeDeps().deps, async (b) => {
    const s = await fetch(`${b}/signup`);
    assert.equal(s.status, 200);
    const text = await s.text();
    assert.match(text, /open to everyone/i);
    assert.match(text, /next=\/welcome/);
  });
});

test('GET /api/firstrun: signed out shows step 1 with the sign-in link; signed in reads real state', async () => {
  const { deps } = fakeDeps();
  await withServer(deps, async (b) => {
    const anon = await (await fetch(`${b}/api/firstrun`)).json() as any;
    assert.equal(anon.signedIn, false);
    assert.equal(anon.signInUrl, '/account/signin?next=/welcome');
    assert.deepEqual(anon.repos, []);
    const me = await (await fetch(`${b}/api/firstrun`, { headers: { 'x-user': '1' } })).json() as any;
    assert.equal(me.signedIn, true);
    assert.equal(me.login, 'alex');
    assert.equal(me.installed, true);
    assert.equal(me.installUrl, 'https://github.com/apps/x/installations/new?from=https://op.example');
    assert.deepEqual(me.repos, [{ fullName: 'acme/shop', installationId: 77 }]);
    assert.equal(me.hasProject, false);
  });
});

test('Copilot connects only when the GitHub sign-in really gives it', async () => {
  const { deps, calls, state } = fakeDeps();
  await withServer(deps, async (b) => {
    assert.equal(((await (await fetch(`${b}/api/firstrun/copilot`, { headers: { 'x-user': '1' } })).json()) as any).found, false);
    const no = await post(b, '/firstrun/copilot/connect', {});
    assert.equal(no.status, 400);
    assert.match(((await no.json()) as any).error, /not turned on/);
    assert.equal(state.copilot, false, 'nothing chosen without access');
    state.hasCopilot = true;
    assert.equal(((await (await post(b, '/firstrun/copilot/connect', {})).json()) as any).found, true);
    assert.equal(state.copilot, true);
    assert.ok(calls.includes('copilot:true'));
  });
});

test('the AI step saves Copilot and the key; only the last four come back', async () => {
  const { deps, calls } = fakeDeps();
  await withServer(deps, async (b) => {
    assert.equal((await post(b, '/firstrun/ai', { copilot: true }, '')).status, 401, 'needs a session');
    const ai = await (await post(b, '/firstrun/ai', { key: 'sk-ant-api03-secretWXYZ', copilot: true })).json() as any;
    assert.deepEqual(ai, { copilot: true, key: true, last4: 'WXYZ' });
    assert.deepEqual(calls, ['key', 'copilot:true']);
    assert.ok(!JSON.stringify(ai).includes('secret'));
  });
});

test('writes from another site are refused; plain errors only', async () => {
  const { deps, calls } = fakeDeps({ saveKey: async () => { throw Object.assign(new Error('internal detail sk-ant-xyz'), { name: 'TypeError' }); } });
  await withServer(deps, async (b) => {
    assert.equal((await post(b, '/firstrun/project', { mode: 'existing', repo: 'acme/shop', installationId: 77 }, '1', 'https://evil.example')).status, 403);
    assert.deepEqual(calls, []);
    const bad = await post(b, '/firstrun/ai', { key: 'sk-ant-api03-whatever' });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error, 'Something went wrong. Nothing was changed.');
  });
});

test('Start project: the form is checked, then the project is made and Vercel linked', async () => {
  const { deps, calls } = fakeDeps({ connectVercel: async () => { throw new FirstRunError('Vercel did not accept that token.'); } });
  await withServer(deps, async (b) => {
    const bad = await post(b, '/firstrun/project', { mode: 'new', name: 'Bakery', type: 'website', slug: 'Bad slug', code: 'BAK' });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as any).error, /slug/);
    const made = await (await post(b, '/firstrun/project', { mode: 'new', name: 'Bakery', type: 'website', slug: 'bakery', code: 'BAK' })).json() as any;
    assert.equal(made.projectId, 9);
    assert.equal(made.prUrl, 'https://github.com/alex/bakery/pull/1');
    assert.equal((await post(b, '/firstrun/project/9/vercel', {})).status, 200);
    assert.deepEqual(calls, ['start:new', 'link:9']);
    const v = await post(b, '/firstrun/vercel', { token: 'tok_1234567890' });
    assert.equal(v.status, 400);
    assert.equal(((await v.json()) as any).error, 'Vercel did not accept that token.');
  });
});
