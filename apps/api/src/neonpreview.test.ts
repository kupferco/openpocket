import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPreviewDb, deletePreviewDb, prFromBranchName, reconcileOrphans, recreateStaging, type NeonBranchLite, type PreviewPorts } from './neonpreview.js';

function fake(initial?: NeonBranchLite[]) {
  const branches: NeonBranchLite[] = initial ?? [
    { id: 'm', name: 'main', primary: true }, { id: 's', name: 'preview-seed', parent_id: 'm' }, { id: 'st', name: 'staging', parent_id: 's' },
  ];
  const env = new Map<string, string>();
  const log: string[] = [];
  const recorded: Array<[number, string | null]> = [];
  let staging = '';
  const p: PreviewPorts = {
    listBranches: async () => branches.map((b) => ({ ...b })),
    createBranch: async (name, parent) => { const b = { id: `b-${name}`, name, parent_id: parent }; branches.push(b); log.push(`create ${name} from ${parent}`); return b; },
    deleteBranch: async (b) => { if (b.primary) throw new Error('refusing to delete the production branch'); branches.splice(branches.findIndex((x) => x.id === b.id), 1); log.push(`delete ${b.name}`); },
    connectionUri: async (id) => { assert.notEqual(id, 'm', 'production uri requested'); return `postgres://${id}`; },
    setBranchUrl: async (g, u) => { env.set(g, u); },
    deleteBranchUrl: async (g) => { env.delete(g); },
    setStagingUrl: async (u) => { staging = u; },
    recordBranch: async (t, n) => { recorded.push([t, n]); },
  };
  return { p, branches, env, log, recorded, staging: () => staging };
}

test('create: forks the seed, sets the url for that git branch, records the task', async () => {
  const f = fake();
  const r = await createPreviewDb(f.p, { pr: 7, gitBranch: 'feat/x', taskId: 3 });
  assert.deepEqual(r, { kind: 'created', branch: 'preview/pr-7', uri: 'postgres://b-preview/pr-7' });
  assert.deepEqual(f.log, ['create preview/pr-7 from s']);
  assert.equal(f.env.get('feat/x'), 'postgres://b-preview/pr-7');
  assert.deepEqual(f.recorded, [[3, 'preview/pr-7']]);
});

test('create twice is idempotent and repairs a missing variable', async () => {
  const f = fake();
  await createPreviewDb(f.p, { pr: 7, gitBranch: 'feat/x' });
  f.env.clear();
  const r = await createPreviewDb(f.p, { pr: 7, gitBranch: 'feat/x' });
  assert.equal(r.kind, 'exists');
  assert.equal(f.log.length, 1);
  assert.ok(f.env.has('feat/x'));
});

test('production data never reaches a preview: no seed, seed is primary, or a branch forked from main', async () => {
  const none = fake([{ id: 'm', name: 'main', primary: true }]);
  await assert.rejects(createPreviewDb(none.p, { pr: 1, gitBranch: 'g' }), /no preview-seed/);
  assert.equal(none.env.size, 0);
  const prim = fake([{ id: 's', name: 'preview-seed', primary: true }]);
  await assert.rejects(createPreviewDb(prim.p, { pr: 1, gitBranch: 'g' }), /production branch/);
  const bad = fake();
  bad.branches.push({ id: 'x', name: 'preview/pr-9', parent_id: 'm' });
  await assert.rejects(createPreviewDb(bad.p, { pr: 9, gitBranch: 'g' }), /not made from preview-seed/);
  assert.ok(!bad.branches.some((b) => b.name === 'preview/pr-9'));
  assert.equal(bad.env.size, 0);
  assert.ok(![...none.log, ...prim.log, ...bad.log].some((l) => l.includes('from m')));
});

test('delete: variable and branch go, task cleared; repeat is harmless', async () => {
  const f = fake();
  await createPreviewDb(f.p, { pr: 7, gitBranch: 'feat/x', taskId: 3 });
  assert.deepEqual(await deletePreviewDb(f.p, { pr: 7, gitBranch: 'feat/x', taskId: 3 }), { deleted: true });
  assert.equal(f.env.size, 0);
  assert.deepEqual(f.recorded.at(-1), [3, null]);
  assert.deepEqual(await deletePreviewDb(f.p, { pr: 7, gitBranch: 'feat/x', taskId: 3 }), { deleted: false });
});

test('orphans: only preview/pr-n branches of closed PRs are deleted', async () => {
  const f = fake();
  await createPreviewDb(f.p, { pr: 1, gitBranch: 'a' });
  await createPreviewDb(f.p, { pr: 2, gitBranch: 'b' });
  const gone = await reconcileOrphans(f.p, new Set([2]), async (pr) => (pr === 1 ? 'a' : null));
  assert.deepEqual(gone, [1]);
  assert.deepEqual(f.branches.map((b) => b.name).sort(), ['main', 'preview-seed', 'preview/pr-2', 'staging']);
  assert.ok(!f.env.has('a'));
  assert.equal(prFromBranchName('preview-seed'), null);
  assert.equal(prFromBranchName('preview/pr-12'), 12);
});

test('reset staging: request-only, recreated from the seed, production untouched', async () => {
  const f = fake();
  assert.equal((await recreateStaging(f.p, { requested: false })).ok, false);
  assert.equal(f.log.length, 0);
  const r = await recreateStaging(f.p, { requested: true });
  assert.ok(r.ok);
  assert.deepEqual(f.log, ['delete staging', 'create staging from s']);
  assert.equal(f.staging(), 'postgres://b-staging');
  assert.ok(f.branches.some((b) => b.name === 'main'));
});
