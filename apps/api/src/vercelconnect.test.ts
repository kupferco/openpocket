import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, type FetchLike } from './spikehttp.js';
import { VercelApi } from './vercelapi.js';
import { HOBBY_NOTICE, checkPreview, connectVercel, linkProject, previewForSha, type Deps } from './vercelconnect.js';

interface Call { method: string; url: string; body?: any }
function mockApi(routes: Array<[RegExp, number, unknown]>, calls: Call[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined });
    const r = routes.find(([re]) => re.test(`${init.method} ${url}`));
    const [, status, body] = r ?? [/./, 404, {}];
    return { status, ok: status < 300, text: async () => JSON.stringify(body) };
  };
}

function deps(f: FetchLike) {
  const log: string[] = [];
  const revoked: number[] = [];
  let stored: string | undefined;
  const d: Deps = {
    store: {
      save: async (_u, token) => { stored = token; return { id: 7 }; },
      token: async (_u, id) => (revoked.includes(id) ? undefined : stored),
      revoke: async (_u, id) => { revoked.push(id); stored = undefined; return true; },
    },
    audit: async (_u, a, detail) => { log.push(`${a}: ${detail}`); },
    api: (t, team) => new VercelApi(t, team, f),
  };
  return { d, log, revoked, stored: () => stored };
}

test('connect: checks the token, stores it, audits without the token, shows the Hobby notice', async () => {
  const { d, log, stored } = deps(mockApi([[/GET .*\/v2\/user/, 200, { user: { id: 'u1', username: 'me' } }]]));
  const r = await connectVercel(d, 1, 'vercel-secret-token');
  assert.equal(r.id, 7);
  assert.equal(r.account, 'me');
  assert.equal(r.notice, HOBBY_NOTICE);
  assert.match(HOBBY_NOTICE, /non-commercial use\. If this app earns money you need Vercel Pro\./);
  assert.equal(stored(), 'vercel-secret-token');
  assert.ok(!log.join().includes('vercel-secret-token'));
});

test('connect: a bad token stores nothing', async () => {
  const { d, stored } = deps(mockApi([[/./, 403, {}]]));
  await assert.rejects(connectVercel(d, 1, 'bad-token-value'), (e) => e instanceof ApiError && e.unauthorized);
  assert.equal(stored(), undefined);
});

test('project: created linked to the repo with production branch `production`, env vars set', async () => {
  const calls: Call[] = [];
  const { d } = deps(mockApi([
    [/GET .*\/v2\/user/, 200, { user: { id: 'u1' } }],
    [/POST .*\/v11\/projects/, 200, { id: 'prj_1', name: 'my-app' }],
    [/PATCH .*\/v9\/projects\/prj_1/, 200, {}],
    [/POST .*\/env/, 201, { created: {} }],
  ], calls));
  await connectVercel(d, 1, 'tokentoken');
  const p = await linkProject(d, 1, 7, 'team1', 'my-app', 'o/my-app', { A: '1', B: '2' });
  assert.equal(p.id, 'prj_1');
  assert.deepEqual(calls.find((c) => c.method === 'POST' && /v11/.test(c.url))!.body.gitRepository, { type: 'github', repo: 'o/my-app' });
  assert.equal(calls.find((c) => c.method === 'PATCH')!.body.productionBranch, 'production');
  assert.equal(calls.filter((c) => /\/env/.test(c.url)).length, 2);
  assert.ok(calls.every((c) => /teamId=team1/.test(c.url) || /v2\/user/.test(c.url)));
});

test('deployment status for a head SHA, and "Preview ready" once when READY', async () => {
  const dep = (state: string) => ({ deployments: [{ uid: 'd1', url: 'app-git-feat.vercel.app', readyState: state, created: 5, meta: { githubCommitSha: 'abc' } }] });
  let state = 'BUILDING';
  const f: FetchLike = async (url) => ({ status: 200, ok: true, text: async () => JSON.stringify(/v2\/user/.test(url) ? { user: { id: 'u' } } : dep(state)) });
  const { d } = deps(f);
  await connectVercel(d, 1, 'tokentoken');
  const seen: string[] = [];
  const o = { userId: 1, connId: 7, projectId: 'prj_x', sha: 'abc', onReady: async (u: string) => { seen.push(u); } };
  assert.equal((await checkPreview(d, o)).state, 'BUILDING');
  assert.deepEqual(seen, []);
  state = 'READY';
  assert.equal((await checkPreview(d, o)).ready, true);
  await checkPreview(d, o);
  assert.deepEqual(seen, ['https://app-git-feat.vercel.app']);
});

test('no deployment yet is NOT_FOUND', async () => {
  const { d } = deps(mockApi([[/GET .*v6\/deployments/, 200, { deployments: [] }], [/v2\/user/, 200, { user: { id: 'u' } }]]));
  await connectVercel(d, 1, 'tokentoken');
  assert.deepEqual(await previewForSha(d, 1, 7, undefined, 'p', 'sha'), { state: 'NOT_FOUND', url: null, ready: false });
});

test('401 on a later call marks the connection revoked, audits it, and never logs the token', async () => {
  let first = true;
  const f: FetchLike = async () => (first ? ((first = false), { status: 200, ok: true, text: async () => '{"user":{"id":"u"}}' }) : { status: 401, ok: false, text: async () => '{"echo":"tokentoken"}' });
  const { d, log, revoked } = deps(f);
  await connectVercel(d, 1, 'tokentoken');
  await assert.rejects(previewForSha(d, 1, 7, undefined, 'p', 's'), (e: Error) => /marked revoked/.test(e.message) && !e.message.includes('tokentoken'));
  assert.deepEqual(revoked, [7]);
  assert.ok(log.some((l) => l.startsWith('disconnect')));
  assert.ok(!log.join().includes('tokentoken'));
  await assert.rejects(previewForSha(d, 1, 7, undefined, 'p', 's'), /revoked/);
});
