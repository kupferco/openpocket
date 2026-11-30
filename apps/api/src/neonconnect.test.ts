import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, type FetchLike } from './spikehttp.js';
import { NeonApi } from './neonapi.js';
import { VercelApi } from './vercelapi.js';
import { connectNeon, detectNeedsDatabase, setupDatabase, withNeon, type Deps, type SetupDeps } from './neonconnect.js';

interface Call { method: string; url: string; body?: any }
const calls: Call[] = [];
let branches: any[];

// A tiny fake Neon + Vercel.
function fake(): FetchLike {
  return async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, url, body });
    const ok = (b: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(b) });
    if (/\/users\/me/.test(url)) return ok({ id: 'u1', login: 'me' });
    if (/POST .*\/projects$/.test(`${init.method} ${url}`)) {
      branches = [{ id: 'br-main', name: 'main', primary: true }];
      return ok({ project: { id: 'p1', name: body.project.name }, branch: { id: 'br-main' }, databases: [{ name: 'appdb' }], roles: [{ name: 'owner' }], connection_uris: [{ connection_uri: 'postgres://prod-main' }] });
    }
    if (/GET .*\/branches$/.test(`${init.method} ${url}`)) return ok({ branches });
    if (/POST .*\/branches$/.test(`${init.method} ${url}`)) {
      const b = { id: `br-${body.branch.name}`, name: body.branch.name, parent_id: body.branch.parent_id };
      branches.push(b);
      return ok({ branch: b });
    }
    if (/connection_uri/.test(url)) return ok({ uri: `postgres://${new URL(url).searchParams.get('branch_id')}` });
    if (/\/env/.test(url)) return ok({});
    return { status: 404, ok: false, text: async () => '{}' };
  };
}

function setup(over: { f?: FetchLike } = {}) {
  calls.length = 0;
  branches = [];
  const f = over.f ?? fake();
  const log: string[] = [];
  const sql: Array<{ uri: string; sql: string }> = [];
  const saved: any[] = [];
  let key: string | undefined;
  const revoked: number[] = [];
  const neon: Deps = {
    store: { save: async (_u, k) => { key = k; return { id: 3 }; }, token: async (_u, id) => (revoked.includes(id) ? undefined : key), revoke: async (_u, id) => { revoked.push(id); key = undefined; return true; } },
    audit: async (_u, a, d) => { log.push(`${a}: ${d}`); },
    api: (k) => new NeonApi(k, f),
  };
  const d: SetupDeps = { neon, vercel: () => new VercelApi('vt', 'team', f), runSql: async (uri, s) => { sql.push({ uri, sql: s }); }, save: async (s) => { saved.push(s); } };
  return { neon, d, log, sql, saved, revoked };
}
const input = { userId: 1, connId: 3, slug: 'webapp', vercelProjectId: 'prj_1', schemaSql: 'create table t();', seedSql: "insert into t default values;" };

test('connect: checks the key, stores it, audits without the key', async () => {
  const s = setup();
  const r = await connectNeon(s.neon, 1, 'neon-secret-key');
  assert.deepEqual(r, { id: 3, account: 'me' });
  assert.ok(!s.log.join().includes('neon-secret-key'));
  assert.ok(s.log[0]!.startsWith('connect'));
});

test('connect: a bad key stores nothing', async () => {
  const s = setup({ f: async () => ({ status: 401, ok: false, text: async () => '{}' }) });
  await assert.rejects(connectNeon(s.neon, 1, 'bad-key-value'), (e) => e instanceof ApiError && e.unauthorized);
  assert.equal(await s.neon.store.token(1, 3), undefined);
});

test('401 later marks the connection revoked', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  await assert.rejects(withNeon({ ...s.neon, api: (k) => new NeonApi(k, async () => ({ status: 401, ok: false, text: async () => '{}' })) }, 1, 3, (a) => a.whoami()), /marked revoked/);
  assert.deepEqual(s.revoked, [3]);
});

test('setup: project openpocket-<app>, main + preview-seed + staging, schema and fake seed run on the seed branch only', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  const r = await setupDatabase(s.d, input);
  const created = calls.find((c) => c.method === 'POST' && /\/projects$/.test(c.url))!;
  assert.equal(created.body.project.name, 'openpocket-webapp');
  assert.equal(created.body.project.branch.name, 'main');
  assert.deepEqual(branches.map((b) => b.name), ['main', 'preview-seed', 'staging']);
  assert.equal(r.created, true);
  assert.deepEqual(s.sql.map((x) => x.sql), ['create table t();', 'insert into t default values;']);
  assert.ok(s.sql.every((x) => x.uri === 'postgres://br-preview-seed'), 'SQL only ever runs on the seed branch');
  assert.ok(!s.sql.some((x) => x.uri.includes('main') || x.uri.includes('prod')));
});

test('no code path branches anything but the fresh seed from main: staging is forked from the seed', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  await setupDatabase(s.d, input);
  const forks = calls.filter((c) => c.method === 'POST' && /\/branches$/.test(c.url)).map((c) => c.body.branch);
  assert.equal(forks.length, 2);
  assert.deepEqual(forks.map((b) => [b.name, b.parent_id]), [['preview-seed', 'br-main'], ['staging', 'br-preview-seed']]);
  assert.ok(forks.filter((b) => b.parent_id === 'br-main').every((b) => b.name === 'preview-seed'));
});

test('env vars: production gets main, staging is Preview scoped to git branch main; nothing else', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  await setupDatabase(s.d, input);
  const envs = calls.filter((c) => /\/env/.test(c.url)).map((c) => c.body);
  assert.deepEqual(envs, [
    { key: 'DATABASE_URL', value: 'postgres://prod-main', type: 'encrypted', target: ['production'] },
    { key: 'DATABASE_URL', value: 'postgres://br-staging', type: 'encrypted', target: ['preview'], gitBranch: 'main' },
  ]);
  assert.ok(!envs.some((e) => e.target.includes('preview') && !e.gitBranch), 'no all-branches Preview value');
  assert.ok(!envs.some((e) => e.target.includes('preview') && e.value.includes('prod')), 'production URL never in Preview scope');
});

test('setup is idempotent: a second run creates nothing and records the ids', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  const first = await setupDatabase(s.d, input);
  calls.length = 0;
  const again = await setupDatabase(s.d, { ...input, state: { neonProjectId: first.neonProjectId } });
  assert.equal(again.created, false);
  assert.equal(calls.filter((c) => c.method === 'POST' && /\/(projects|branches)$/.test(c.url)).length, 0);
  assert.equal(s.saved.at(-1).stagingBranchId, 'br-staging');
});

test('an existing project without a seed branch is never re-forked from main', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  branches = [{ id: 'br-main', name: 'main', primary: true }];
  await assert.rejects(setupDatabase(s.d, { ...input, state: { neonProjectId: 'p1' } }), /not recreated from main/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
});

test('missing schema or seed stops before anything is created', async () => {
  const s = setup();
  await connectNeon(s.neon, 1, 'neon-secret-key');
  await assert.rejects(setupDatabase(s.d, { ...input, seedSql: ' ' }), /seed/i);
  await assert.rejects(setupDatabase(s.d, { ...input, schemaSql: '' }), /schema/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
});

test('detects needs_database from the marker, the schema file or imports', () => {
  assert.deepEqual(detectNeedsDatabase({ prBody: 'Adds todos\n\nneeds_database: true', files: [] }), { needed: true, reason: 'marker' });
  assert.equal(detectNeedsDatabase({ prBody: 'needs_database: false', files: [] }).needed, false);
  assert.deepEqual(detectNeedsDatabase({ files: [{ path: 'db/schema.sql' }] }), { needed: true, reason: 'schema_file', file: 'db/schema.sql' });
  assert.equal(detectNeedsDatabase({ files: [{ path: 'api/a.ts', text: "import { Pool } from 'pg';" }] }).reason, 'import');
  assert.equal(detectNeedsDatabase({ files: [{ path: 'api/b.js', text: "const { neon } = require('@neondatabase/serverless')" }] }).reason, 'import');
  assert.equal(detectNeedsDatabase({ prBody: 'Fix typo', files: [{ path: 'src/a.ts', text: "import x from 'pgx'" }] }).needed, false);
});
