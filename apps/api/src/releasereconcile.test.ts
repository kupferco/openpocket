import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import type { Member } from './approvals.js';
import type { EngineDeps, GitOps } from './releaseengine.js';
import type { DeployReading, MergeFact } from './featurestate.js';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const actor = { userId: 1, member: { userId: 1, agent: false, role: 'owner', riskLimit: null, kinds: null, legs: null, canOverride: null } as Member };

// OP #760: a feature's going-out state is derived from GitHub, in one place.
test('reconcile: merged release with a deploy run, with no deploy run, approve on a merged release, an impossible stored state', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_760_reconcile';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const eng = await import('./releaseengine.js');
  const repo = await import('./repos/releases.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('p','P','o','r',1)`);
    const calls: string[] = [];
    const git: GitOps = {
      ensureBranch: async () => undefined,
      openPull: async (_r, head) => (calls.push(`openPull ${head}`), { number: 999, url: 'u' }),
      mergePull: async () => (calls.push('mergePull'), { ok: true, message: 'ok', sha: 'x' }),
      headSha: async () => 'head',
      mergeBranch: async () => ({ result: 'nothing' as const }),
      revertMerge: async () => ({ result: 'reverted' as const }),
      comment: async () => undefined,
      files: async () => [],
    };
    let merge: MergeFact | null = { merged: true, sha: 'm1', prNumber: 132 };
    let deploy: DeployReading | null = { run: null, later: null, activeRuns: 0, commitRuns: 1 };
    const lives: number[] = [];
    const deps: EngineDeps = {
      git, raiseComment: async () => undefined, raiseStage: async () => undefined, sendBackConflict: async () => undefined,
      taskLive: async (t) => void lives.push(t.id),
      reconcile: { merge: async () => merge, deploy: async () => deploy, rerunFailed: async () => false },
    };
    // a feature with one task in it, as OP-F28 was
    const mk = async (title: string) => {
      const { rows } = await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id, state, checks) VALUES (1,$1,'p',$2,1,'merged','passed') RETURNING id`, [title, `feat/${title}`]);
      const f = await eng.createFeature(1, title, actor, []);
      await pool.query(`INSERT INTO release_tasks (release_id, project_id, task_id, state) VALUES ($1,1,$2,'in_feature')`, [f.id, rows[0].id]);
      return { f, taskId: Number(rows[0].id) };
    };
    const stuck = async (id: number, set: string) => { await pool.query(`UPDATE releases SET ${set} WHERE id = $1`, [id]); };

    // 1. F28's stored state: open, prod_state deploying, merge_sha set. No deploy run will start: it simply goes Live, with its task.
    const a = await mk('docsonly');
    await stuck(a.f.id, `state = 'open', prod_state = 'deploying', merge_sha = 'm1', pr_number = 132`);
    assert.equal((await eng.reconcileRelease(a.f.id, deps)).state, 'live');
    const a2 = (await repo.getRelease(a.f.id))!;
    assert.deepEqual([a2.state, a2.stage, a2.prodState, a2.mergeSha, a2.deploySha], ['live', 'live', 'live', 'm1', 'm1']);
    assert.deepEqual(lives, [a.taskId], 'its tasks are Live too');
    assert.ok((await repo.listReleaseEvents(a.f.id)).some((e) => e.kind === 'live'));
    assert.ok(!(await repo.listReleaseEvents(a.f.id)).some((e) => /nothing to deploy/i.test(e.body ?? '')), 'no special wording');
    assert.equal((await eng.reconcileRelease(a.f.id, deps)).changed, false, 'idempotent');

    // 2. Merged with a deploy run that is still going, then fails, then succeeds on a re-run.
    const b = await mk('withrun');
    await stuck(b.f.id, `state = 'going_out', prod_state = 'deploying', merge_sha = 'm2', deploy_sha = 'm2', pr_number = 140, going_out_at = now() - interval '1 hour'`);
    merge = { merged: true, sha: 'm2', prNumber: 140 };
    deploy = { run: { status: 'in_progress', conclusion: null }, later: null, activeRuns: 1, commitRuns: null };
    await eng.reconcileRelease(b.f.id, deps);
    assert.equal((await repo.getRelease(b.f.id))!.state, 'going_out');
    deploy = { run: { status: 'completed', conclusion: 'failure', url: 'https://run/2' }, later: null, activeRuns: 0, commitRuns: null };
    await eng.reconcileRelease(b.f.id, deps);
    const failed = (await repo.getRelease(b.f.id))!;
    assert.deepEqual([failed.state, failed.prodState], ['going_out', 'failed'], 'failed with the reason, not Building');
    assert.ok((await repo.listReleaseEvents(b.f.id)).some((e) => /https:\/\/run\/2/.test(e.body ?? '')));
    deploy = { run: { status: 'completed', conclusion: 'success' }, later: null, activeRuns: 0, commitRuns: null };
    await eng.reconcileRelease(b.f.id, deps);
    assert.equal((await repo.getRelease(b.f.id))!.state, 'live');

    // 3. Approve (go out) on an already merged release: no new pull request, no second merge.
    const c = await mk('alreadymerged');
    await stuck(c.f.id, `state = 'open', prod_state = 'deploying', merge_sha = 'm3', pr_number = 141`);
    merge = { merged: true, sha: 'm3', prNumber: 141 };
    deploy = { run: null, later: null, activeRuns: 0, commitRuns: 2 };
    calls.length = 0;
    const out = await eng.goOut(c.f.id, actor, deps);
    assert.equal(out.ok, true);
    assert.deepEqual(calls, [], 'no pull request opened, nothing merged again');
    assert.equal((await repo.getRelease(c.f.id))!.state, 'live');

    // 4. An impossible state with a failed run: never Building with an Approve button.
    const d = await mk('impossible');
    await stuck(d.f.id, `state = 'open', prod_state = 'deploying', merge_sha = 'm4', pr_number = 142`);
    merge = { merged: true, sha: 'm4', prNumber: 142 };
    deploy = { run: { status: 'completed', conclusion: 'cancelled' }, later: null, activeRuns: 0, commitRuns: 1 };
    await eng.reconcileRelease(d.f.id, deps);
    const d2 = (await repo.getRelease(d.f.id))!;
    assert.deepEqual([d2.state, d2.prodState], ['going_out', 'failed']);

    // 5. Stored as merged but GitHub says it never was: the traces are removed and it can be approved again.
    const e = await mk('notmerged');
    await stuck(e.f.id, `state = 'open', prod_state = 'deploying', merge_sha = 'bogus', pr_number = 7`);
    merge = { merged: false, sha: null, prNumber: null };
    await eng.reconcileRelease(e.f.id, deps);
    const e2 = (await repo.getRelease(e.f.id))!;
    assert.deepEqual([e2.state, e2.prodState, e2.mergeSha, e2.prNumber], ['open', null, null, null]);

    // GitHub unreadable: nothing is touched.
    const f2 = await mk('unreadable');
    await stuck(f2.f.id, `state = 'going_out', prod_state = 'deploying', merge_sha = 'm5'`);
    merge = null;
    assert.equal((await eng.reconcileRelease(f2.f.id, deps)).changed, false);
  } finally {
    const { pool } = await import('./db.js');
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
