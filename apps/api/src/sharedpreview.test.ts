import test from 'node:test';
import assert from 'node:assert/strict';
import { holdForDatabase, databaseBranchFor, ensureShared, ensureTaskBranch, migrateShared, needsOwnDatabase, resetShared, sharedDatabaseName, SHARED_BRANCH, type SharedPorts } from './sharedpreview.js';
import type { AtlasRunner } from './atlasplan.js';
import type { NeonBranchLite } from './neonpreview.js';

function ports(branches: NeonBranchLite[]) {
  const log: string[] = [];
  let n = 100;
  const p: SharedPorts = {
    listBranches: async () => branches,
    createBranch: async (name, parent) => { log.push(`create ${name} from ${parent}`); const b = { id: `br-${n++}`, name, parent_id: parent }; branches.push(b); return b; },
    deleteBranch: async (b) => { log.push(`delete ${b.name}`); branches.splice(branches.findIndex((x) => x.id === b.id), 1); },
    connectionUri: async (id) => `postgres://u@${id}/db`,
  };
  return { p, log, branches };
}
const base = (): NeonBranchLite[] => [{ id: 'main', name: 'main', primary: true }, { id: 'seed', name: 'preview-seed', parent_id: 'main' }];

test('OP #552 shared preview data: made from the seed once, never from main', async () => {
  const t = ports(base());
  const a = await ensureShared(t.p);
  assert.equal(a.kind, 'created');
  assert.equal(a.branch, SHARED_BRANCH);
  assert.deepEqual(t.log, ['create preview-shared from seed']);
  assert.equal((await ensureShared(t.p)).kind, 'exists');
  assert.equal(t.log.length, 1);
});

test('OP #552 shared preview data: refuses a missing or production seed, deletes a look-alike branch', async () => {
  await assert.rejects(ensureShared(ports([{ id: 'main', name: 'main', primary: true }]).p), /no preview-seed branch/);
  await assert.rejects(ensureShared(ports([{ id: 'main', name: 'preview-seed', primary: true }]).p), /production branch/);
  const t = ports([...base(), { id: 'x', name: 'preview-shared', parent_id: 'main' }]);
  await assert.rejects(ensureShared(t.p), /not made from preview-seed/);
  assert.deepEqual(t.log, ['delete preview-shared']);
});

test('OP #552 a database task gets its own branch from the seed; others share', async () => {
  const t = ports(base());
  assert.equal((await ensureTaskBranch(t.p, 12)).branch, 'preview/pr-12');
  assert.deepEqual(t.log, ['create preview/pr-12 from seed']);
  assert.equal(needsOwnDatabase({ kind: 'database' }), true);
  assert.equal(needsOwnDatabase({ changeType: 'database' }), true);
  assert.equal(needsOwnDatabase({ kind: 'preview', changeType: 'app' }), false);
  assert.equal(databaseBranchFor({ number: 3, prNumber: 12, kind: 'database' }), 'preview/pr-12');
  assert.equal(databaseBranchFor({ number: 3, prNumber: null, kind: 'database' }), SHARED_BRANCH);
  assert.equal(databaseBranchFor({ number: 3, prNumber: 12, kind: 'preview' }), SHARED_BRANCH);
});

test('OP #552 Reset preview data: only on request, recreated from the seed, production untouched', async () => {
  const t = ports([...base(), { id: 's1', name: 'preview-shared', parent_id: 'seed' }]);
  assert.equal((await resetShared(t.p, { requested: false })).ok, false);
  assert.deepEqual(t.log, []);
  const r = await resetShared(t.p, { requested: true });
  assert.equal(r.ok, true);
  assert.deepEqual(t.log, ['delete preview-shared', 'create preview-shared from seed']);
  assert.match(r.uri!, /^postgres:/);
  assert.equal((await resetShared(ports([{ id: 'main', name: 'main', primary: true }]).p, { requested: true })).ok, false);
});

const atlas = (sql: string): AtlasRunner & { applied: number } => { const r = { applied: 0, dryRun: async () => sql, apply: async () => { r.applied++; } }; return r; };

test('OP #552 migrating the shared copy after a database task: plain changes go through, data loss asks first', async () => {
  const safe = atlas('-- Add column\nALTER TABLE "todos" ADD COLUMN "done" boolean;');
  const a = await migrateShared(safe, 'postgres://x', 'create table todos (done boolean);');
  assert.equal(a.kind, 'applied');
  assert.equal(safe.applied, 1);
  const none = atlas('');
  assert.equal((await migrateShared(none, 'postgres://x', 'x')).kind, 'noop');
  const lossy = atlas('ALTER TABLE "todos" DROP COLUMN "note";');
  const asks = await migrateShared(lossy, 'postgres://x', 'x');
  assert.equal(asks.kind, 'asks');
  assert.equal(lossy.applied, 0);
  // approved by the hash of exactly that plan
  const hash = asks.kind === 'asks' ? asks.plan.hash : '';
  assert.equal((await migrateShared(lossy, 'postgres://x', 'x', 'wrong')).kind, 'asks');
  assert.equal((await migrateShared(lossy, 'postgres://x', 'x', hash)).kind, 'applied');
  assert.equal(lossy.applied, 1);
  assert.equal((await migrateShared(safe, 'postgres://x', '  ')).kind, 'skipped');
});

test('OP #552 databases without Neon: <app>_preview', () => {
  assert.equal(sharedDatabaseName('Shopper'), 'shopper_preview');
  assert.equal(sharedDatabaseName('my-app.v2'), 'my_app_v2_preview');
  assert.equal(sharedDatabaseName('!!!'), 'app_preview');
});

test('OP #666: a version waits for its preview database; a project without one starts at once', () => {
  const start = [{ taskId: 1 }, { taskId: 2 }];
  assert.deepEqual(holdForDatabase(start, new Set([2]), 'neon'), [{ taskId: 2 }]);
  assert.deepEqual(holdForDatabase(start, new Set(), 'server'), []);
  assert.deepEqual(holdForDatabase(start, new Set(), 'local'), start);
});

test('holdForDatabase: a local or no database never holds a version (the machine makes it, or none is needed)', () => {
  const start = [{ taskId: 1 }];
  assert.deepEqual(holdForDatabase(start, new Set(), 'local'), start);
  assert.deepEqual(holdForDatabase(start, new Set(), 'none'), start);
});
