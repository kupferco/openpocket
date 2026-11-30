import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyIfUnchanged, applyToPreview, normalisePlanSql, planHash, planSchema, sayPlanSummary, type AtlasRunner } from './atlasplan.js';

const runner = (plans: string[]) => {
  const applied: string[] = [];
  const r: AtlasRunner = { dryRun: async () => plans.length > 1 ? plans.shift()! : plans[0]!, apply: async (u) => { applied.push(u); } };
  return { r, applied };
};
const ADD = '-- Planned Changes:\n-- Add column "done" to table: "todos"\nALTER TABLE "public"."todos" ADD COLUMN "done" boolean NOT NULL DEFAULT false;\n';
const DROP = 'ALTER TABLE "public"."todos" DROP COLUMN "note";\nDROP TABLE "public"."old";\n';

test('non-destructive plan: plain words, no data lost', async () => {
  const p = await planSchema(runner([ADD]).r, 'u', 'create table x();');
  assert.equal(p.empty, false);
  assert.deepEqual(p.destructive, []);
  assert.match(p.lines[0]!, /adds a column, done, to todos/);
  assert.match(sayPlanSummary(p), /loses no data/);
});

test('destructive plan: dropped column and table are flagged', async () => {
  const p = await planSchema(runner([DROP]).r, 'u', 's');
  assert.equal(p.destructive.length, 2);
  assert.match(sayPlanSummary(p), /This loses data: removes the column note from todos, and its data; removes the table old/);
});

test('no-op plan: empty, nothing applied', async () => {
  const x = runner(['-- Schema is synced, no changes to be made\n']);
  const p = await planSchema(x.r, 'u', 's');
  assert.equal(p.empty, true);
  assert.match(sayPlanSummary(p), /already matches/);
  assert.equal((await applyIfUnchanged(x.r, 'u', 's', p.hash)).kind, 'noop');
  assert.deepEqual(x.applied, []);
});

test('the hash ignores comments and spacing, and differs for another plan', () => {
  assert.equal(planHash(ADD), planHash(`ALTER TABLE "public"."todos"   ADD COLUMN "done" boolean NOT NULL DEFAULT false;`));
  assert.notEqual(planHash(ADD), planHash(DROP));
  assert.ok(!normalisePlanSql(ADD).includes('--'));
});

test('applying a plan whose hash changed is refused and applies nothing', async () => {
  const x = runner([ADD, DROP]); // the second read is a different plan
  const first = await planSchema(x.r, 'u', 's');
  const r = await applyIfUnchanged(x.r, 'u', 's', first.hash);
  assert.equal(r.kind, 'changed');
  assert.equal(r.plan.destructive.length, 2);
  assert.deepEqual(x.applied, []);
});

test('the same hash applies', async () => {
  const x = runner([ADD]);
  const p = await planSchema(x.r, 'u', 's');
  assert.equal((await applyIfUnchanged(x.r, 'uri', 's', p.hash)).kind, 'applied');
  assert.deepEqual(x.applied, ['uri']);
});

test('preview branches are planned and applied automatically, even a destructive plan (fake data)', async () => {
  const x = runner([DROP]);
  assert.equal((await applyToPreview(x.r, 'prev', 's')).kind, 'applied');
  assert.deepEqual(x.applied, ['prev']);
});

test('an empty desired schema is refused', async () => {
  await assert.rejects(planSchema(runner([ADD]).r, 'u', '  '), /empty or missing/);
});
