import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toPlan } from './atlasplan.js';
import { abortProdSchema, applyProdSchema, checkProdSchema, type ProdSchemaPorts } from './prodschema.js';
import { promote, type PromotePorts } from './promote.js';

const ADD = toPlan('ALTER TABLE todos ADD COLUMN done boolean;');
const DROP = toPlan('ALTER TABLE todos DROP COLUMN note;');
const NONE = toPlan('-- no changes');

function world(initial = ADD) {
  const w = { plan: initial, wait: null as { hash: string; approved: boolean } | null, applied: [] as string[], log: [] as string[] };
  const ports: ProdSchemaPorts = {
    plan: async () => w.plan,
    openWait: async () => w.wait,
    recordWait: async (p) => { w.wait = { hash: p.hash, approved: false }; w.log.push(`wait ${p.hash.slice(0, 6)}`); },
    applyIfUnchanged: async (h) => { if (w.plan.hash !== h) return 'changed'; if (w.plan.empty) return 'noop'; w.applied.push(h); return 'applied'; },
    resolveWait: async () => { w.wait = null; },
  };
  return { w, ports };
}

test('a schema change asks first: plain words, data loss, hash; nothing applied', async () => {
  const { w, ports } = world(DROP);
  const g = await checkProdSchema(ports);
  assert.equal(g.kind, 'needs_approval');
  assert.match((g as { note: string }).note, /loses data/);
  assert.match((g as { note: string }).note, new RegExp(DROP.hash.slice(0, 8)));
  assert.deepEqual(w.applied, []);
  assert.equal(w.wait?.approved, false);
});

test('no code path applies to main without the approval', async () => {
  const { w, ports } = world();
  assert.equal((await applyProdSchema(ports, ADD.hash)).kind, 'refused'); // no wait at all
  await checkProdSchema(ports);
  assert.equal((await applyProdSchema(ports, ADD.hash)).kind, 'refused'); // wait, not approved
  w.wait = { hash: 'other', approved: true };
  assert.equal((await applyProdSchema(ports, ADD.hash)).kind, 'refused'); // approved a different plan
  assert.deepEqual(w.applied, []);
});

test('approved plan applies once and closes the wait', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  w.wait!.approved = true;
  assert.deepEqual(await checkProdSchema(ports), { kind: 'approved', hash: ADD.hash });
  assert.deepEqual(await applyProdSchema(ports, ADD.hash), { kind: 'applied' });
  assert.deepEqual(w.applied, [ADD.hash]);
  assert.equal(w.wait, null);
});

test('a plan that changes after approval is refused, the approval is dropped and it is asked again', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  w.wait!.approved = true;
  w.plan = DROP; // a new commit changed the plan
  const g = await checkProdSchema(ports);
  assert.equal(g.kind, 'needs_approval');
  assert.equal(w.wait?.approved, false);
  // the race: approved, plan changes between the check and the apply
  w.wait = { hash: DROP.hash, approved: true };
  w.plan = ADD;
  const r = await applyProdSchema(ports, DROP.hash);
  assert.equal(r.kind, 'refused');
  assert.deepEqual(w.applied, []);
  assert.equal(w.wait?.approved, false);
});

test('no change: nothing to approve', async () => {
  const { ports } = world(NONE);
  assert.deepEqual(await checkProdSchema(ports), { kind: 'none' });
});

test('abort closes the wait and changes nothing', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  await abortProdSchema(ports);
  assert.equal(w.wait, null);
  assert.deepEqual(w.applied, []);
});

// ---- inside promote: held until approved, applied right before the fast-forward ----
function promotePorts(order: string[], over: Partial<PromotePorts> = {}): PromotePorts {
  return {
    productionSha: async () => 'old', isAncestor: async () => true,
    fastForward: async () => { order.push('fast-forward'); return { ok: true }; },
    deployment: async () => ({ state: 'READY', url: 'https://prod' }),
    confirm: async () => ({ ok: true }), sleep: async () => undefined, now: () => 0, ...over,
  };
}
const input = { projectId: 900, taskId: 1, userId: 1, sha: 'new', testedOnStaging: true, checks: 'passed' as const };

test('promote with an unapproved schema change moves nothing, not even the code', async () => {
  const { w, ports } = world();
  const order: string[] = [];
  const r = await promote(promotePorts(order, { schema: ports }), { ...input, projectId: 901 });
  assert.equal(r.kind, 'schema');
  assert.deepEqual(order, []);
  assert.deepEqual(w.applied, []);
});

test('promote applies the approved plan right before the fast-forward', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  w.wait!.approved = true;
  const order: string[] = [];
  ports.applyIfUnchanged = async (h) => { order.push('schema'); w.applied.push(h); return 'applied'; };
  const r = await promote(promotePorts(order, { schema: ports }), { ...input, projectId: 902 });
  assert.equal(r.kind, 'live');
  assert.deepEqual(order, ['schema', 'fast-forward']);
});

test('promote: a rejected spoken code applies nothing', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  w.wait!.approved = true;
  const order: string[] = [];
  const r = await promote(promotePorts(order, { schema: ports, confirm: async () => ({ ok: false, ask: true, line: 'say the code' }) }), { ...input, projectId: 903 });
  assert.equal(r.kind, 'ask');
  assert.deepEqual(w.applied, []);
  assert.deepEqual(order, []);
});

test('promote: a schema apply that throws leaves production untouched', async () => {
  const { w, ports } = world();
  await checkProdSchema(ports);
  w.wait!.approved = true;
  ports.applyIfUnchanged = async () => { throw new Error('boom postgres://secret'); };
  const order: string[] = [];
  const r = await promote(promotePorts(order, { schema: ports }), { ...input, projectId: 904 });
  assert.equal(r.kind, 'refused');
  assert.ok(!r.note.includes('secret'));
  assert.deepEqual(order, []);
});
