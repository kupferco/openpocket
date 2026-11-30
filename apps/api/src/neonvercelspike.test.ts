import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NeonClient, previewBranchName } from './neonspike.js';
import { ApiError, type FetchLike } from './spikehttp.js';
import { VercelClient } from './vercelspike.js';

const fx = (n: string) => readFileSync(new URL(`./spike-fixtures/${n}.json`, import.meta.url), 'utf8');

interface Call { method: string; url: string; body?: any; auth?: string }
function mock(routes: Array<[RegExp, number, string]>, calls: Call[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.authorization });
    const key = `${init.method} ${url}`;
    const r = routes.find(([re]) => re.test(key));
    const [, status, body] = r ?? [/./, 404, ''];
    return { status, ok: status < 300, text: async () => body };
  };
}

test('vercel: sets a branch-scoped preview env var', async () => {
  const calls: Call[] = [];
  const v = new VercelClient('tok', mock([[/^POST .*\/v10\/projects\/p1\/env\?/, 201, fx('vercel-env-create')]], calls), 'team1');
  const e = await v.setBranchEnv('p1', 'feat/x', 'DATABASE_URL', 'postgres://x');
  assert.equal(e.id, 'env_fixture1');
  assert.match(calls[0]!.url, /upsert=true/);
  assert.match(calls[0]!.url, /teamId=team1/);
  assert.deepEqual(calls[0]!.body.target, ['preview']);
  assert.equal(calls[0]!.body.gitBranch, 'feat/x');
  assert.equal(calls[0]!.auth, 'Bearer tok');
});

test('vercel: cleanup deletes only that branch\'s vars', async () => {
  const calls: Call[] = [];
  const v = new VercelClient('tok', mock([
    [/^GET .*\/env\?/, 200, fx('vercel-env-list')],
    [/^DELETE /, 200, '{}'],
  ], calls));
  assert.equal(await v.cleanupBranch('p1', 'feat/x'), 1);
  const del = calls.filter(c => c.method === 'DELETE');
  assert.equal(del.length, 1);
  assert.match(del[0]!.url, /env\/env_fixture1/);
});

test('vercel: 401 is reported as unauthorized without leaking the token', async () => {
  const v = new VercelClient('secret-token', mock([[/./, 401, '{"error":"secret-token"}']]));
  await assert.rejects(v.listBranchEnvs('p1', 'b'), (e: unknown) =>
    e instanceof ApiError && e.unauthorized && !e.message.includes('secret-token'));
});

test('retries a 429 then succeeds', async () => {
  let n = 0;
  const f: FetchLike = async () => (++n < 2
    ? { status: 429, ok: false, text: async () => '' }
    : { status: 200, ok: true, text: async () => fx('vercel-env-list') });
  const v = new VercelClient('t', f);
  assert.equal((await v.listBranchEnvs('p', 'feat/x')).length, 1);
  assert.equal(n, 2);
});

test('neon: preview branch is forked from preview-seed, never main', async () => {
  const calls: Call[] = [];
  const n = new NeonClient('key', mock([
    [/^GET .*\/branches$/, 200, fx('neon-branches')],
    [/^POST .*\/branches$/, 201, fx('neon-branch-create')],
  ], calls));
  const r = await n.createPreviewBranch('proj', 7);
  assert.equal(r.branch.name, previewBranchName(7));
  assert.equal(calls[1]!.body.branch.parent_id, 'br-seed');
  assert.notEqual(calls[1]!.body.branch.parent_id, 'br-main');
  assert.equal(r.host, 'ep-fixture-1.example.neon.tech');
});

test('neon: refuses without a seed branch', async () => {
  const n = new NeonClient('key', mock([[/^GET /, 200, '{"branches":[{"id":"m","name":"main","primary":true}]}']]));
  await assert.rejects(n.createPreviewBranch('proj', 1), /preview-seed/);
});

test('neon: connection uri and cleanup', async () => {
  const calls: Call[] = [];
  const n = new NeonClient('key', mock([
    [/connection_uri/, 200, fx('neon-connection-uri')],
    [/^GET .*\/branches$/, 200, fx('neon-branches')],
    [/^DELETE /, 200, '{}'],
  ], calls));
  assert.match(await n.connectionUri('proj', 'br-fixture-1', 'db', 'role'), /^postgresql:/);
  assert.equal(await n.deletePreviewBranch('proj', 7), true);
  assert.equal(await n.deletePreviewBranch('proj', 99), false);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.url.endsWith('/branches/br-fixture-1')));
});
