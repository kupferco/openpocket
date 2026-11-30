import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { transitionsFor } from './transitions.js';

test('a write that changes the state is one transition; the same write again is none', () => {
  assert.deepEqual(transitionsFor({ state: 'queued', prod_state: null }, { state: 'working' }), [{ field: 'state', from: 'queued', to: 'working' }]);
  assert.deepEqual(transitionsFor({ state: 'working', prod_state: null }, { state: 'working' }), []);
});

test('state and prod_state are separate fields, one row each, only when they change', () => {
  const rows = transitionsFor({ state: 'prod_queued', prod_state: null }, { state: 'merged', prod_state: 'deploying' });
  assert.deepEqual(rows.map((r) => r.field), ['state', 'prod_state']);
  assert.deepEqual(transitionsFor({ state: 'merged', prod_state: 'deploying' }, { state: 'merged', prod_state: 'live' }), [{ field: 'prod_state', from: 'deploying', to: 'live' }]);
  assert.deepEqual(transitionsFor({ state: 'merged', prod_state: 'live' }, { prod_state: undefined }), []);
});

test('creation is a transition from nothing', () => {
  assert.deepEqual(transitionsFor(null, { state: 'queued' }), [{ field: 'state', from: null, to: 'queued' }]);
});

test('no file other than repos/tasks.ts writes a task state', () => {
  const dir = new URL('.', import.meta.url);
  const offenders: string[] = [];
  const walk = (d: URL) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const u = new URL(e.name + (e.isDirectory() ? '/' : ''), d);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(u); continue; }
      if (!e.name.endsWith('.ts') || e.name.endsWith('.test.ts') || e.name === 'seed.ts') continue;
      if (u.pathname.endsWith('/repos/tasks.ts')) continue;
      const src = readFileSync(u, 'utf8');
      for (const m of src.matchAll(/UPDATE\s+tasks\b[^;`']*?\bSET\b([^`']*)/gi)) {
        if (/(^|[\s,])(prod_)?state\s*=/i.test(m[1]!)) offenders.push(e.name);
      }
    }
  };
  walk(dir);
  assert.deepEqual(offenders, []);
});

// The real thing, against Postgres, when TEST_DATABASE_URL is set.
const url = process.env.TEST_DATABASE_URL;
if (url) {
  test('postgres: each state change logs exactly one transition and repeats log nothing', async () => {
    process.env.DATABASE_URL = url;
    const { pool, migrate } = await import('./db.js');
    const repo = await import('./repos/tasks.js');
    await migrate();
    const slug = `trans-${Date.now()}`;
    const u = await pool.query(`SELECT id FROM users ORDER BY id LIMIT 1`);
    const p = await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ($1, $1, 'o', $1, $2) RETURNING id`, [slug, u.rows[0]?.id ?? 1]);
    const projectId = Number(p.rows[0].id);
    try {
      const t = await repo.createTask(projectId, 'T', 'plan', `feat/${slug}`);
      const log = () => repo.listTransitions(t.id);
      assert.deepEqual((await log()).map((r) => [r.field, r.from, r.to]), [['state', null, 'queued']]);
      await repo.updateTask(t.id, { state: 'working' });
      await repo.updateTask(t.id, { state: 'working', summary: 'x' }); // same state again
      await repo.updateTask(t.id, { summary: 'y' });                   // no state at all
      assert.equal((await log()).length, 2);
      await repo.updateTask(t.id, { state: 'merged', prodState: 'deploying' }, { cause: 'pr.merged', actor: 'github' });
      await repo.updateTask(t.id, { prodState: 'live' });
      await repo.updateTask(t.id, { prodState: 'live' });
      const rows = await log();
      assert.deepEqual(rows.slice(2).map((r) => [r.field, r.from, r.to, r.cause, r.actor]), [
        ['state', 'working', 'merged', 'pr.merged', 'github'],
        ['prod_state', null, 'deploying', 'pr.merged', 'github'],
        ['prod_state', 'deploying', 'live', 'update', 'openpocket'],
      ]);
      // claims: one row each, and a second claim (which wins nothing) logs nothing
      const b = await repo.createTask(projectId, 'B', 'plan', `feat/${slug}-b`, [], true);
      assert.equal(await repo.claimBacklog(b.id, 'queued'), true);
      assert.equal(await repo.claimBacklog(b.id, 'queued'), false);
      assert.deepEqual((await repo.listTransitions(b.id)).map((r) => [r.from, r.to]), [[null, 'backlog'], ['backlog', 'queued']]);
      const a = await repo.createTask(projectId, 'A', 'plan', `feat/${slug}-a`, [{ task_id: t.id, criterion: 'after_live' } as never]);
      assert.equal(await repo.claimAwaiting(a.id, null), true);
      assert.equal(await repo.claimAwaiting(a.id, null), false);
      assert.deepEqual((await repo.listTransitions(a.id)).map((r) => [r.from, r.to]), [[null, 'awaiting'], ['awaiting', 'queued']]);
    } finally {
      await pool.query('DELETE FROM projects WHERE id = $1', [projectId]);
      await pool.end();
    }
  });
} else {
  test('postgres: transitions (skipped, TEST_DATABASE_URL not set)', { skip: true }, () => {});
}
