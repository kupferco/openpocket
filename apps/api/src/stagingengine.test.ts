import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import type { Member } from './approvals.js';
import type { GitOps } from './releaseengine.js';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const mem = (role: string, userId = 1): { userId: number; member: Member } => ({ userId, member: { userId, agent: false, role, riskLimit: null, kinds: null, legs: null, canOverride: null } as Member });
const owner = mem('owner');
const qaUser = mem('qa', 2);
const viewer = mem('viewer', 3);

test('staging and QA: one feature at a time, queue, QA approve and send back, prod first then catch-up', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_556_staging';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const eng = await import('./releaseengine.js');
  const repo = await import('./repos/releases.js');
  const { setLayerValue } = await import('./repos/settings.js');
  try {
    await pool.query(sql);
    for (const [id, login] of [[2, 'qa'], [3, 'view'], [4, 'con']] as const) await pool.query(`INSERT INTO users (id, login) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, login]);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('p','P','o','r',1)`);
    const mk = async (title: string): Promise<number> => {
      const { rows } = await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id, state, checks) VALUES (1,$1,'p',$2,1,'ready','passed') RETURNING id`, [title, `feat/${title}`]);
      return Number(rows[0].id);
    };
    const calls: string[] = [];
    let n = 0;
    let revert: Awaited<ReturnType<GitOps['revertMerge']>> = { result: 'reverted', sha: 'rev' };
    const git: GitOps = {
      ensureBranch: async (_r, b) => void calls.push(`branch ${b}`),
      openPull: async (_r, head, base) => (calls.push(`pr ${head}->${base}`), { number: ++n, url: 'u' }),
      mergePull: async (_r, _n, title) => (calls.push(`merge ${title}`), { ok: true, message: 'ok', sha: `m${n}` }),
      headSha: async () => 'head',
      mergeBranch: async (_r, base, head) => (calls.push(`catchup ${base}<-${head}`), { result: 'merged', sha: 'c' }),
      revertMerge: async (_r, b, sha) => (calls.push(`revert ${b} ${sha}`), revert),
      comment: async () => undefined,
      files: async () => [],
    };
    const stages: string[] = [];
    const deps = { git, raiseComment: async () => undefined, raiseStage: async (e: { stage: string; releaseId: number }) => void stages.push(`${e.stage}:${e.releaseId}`), sendBackConflict: async () => undefined, taskLive: async () => undefined };

    await setLayerValue('project', 1, 1, 'features_enabled', true, 'test');
    const feature = async (title: string) => {
      const t = await mk(title);
      const f = await eng.createFeature(1, title, owner, [t]);
      assert.ok((await eng.approveIntoFeature(t, owner, deps)).ok);
      return { f, t };
    };

    // ---- staging off: the old road; requestStaging refuses; staging is not maintained
    const solo = await feature('Plain');
    assert.match((await eng.requestStaging(solo.f.id, owner, deps) as { reason: string }).reason, /does not use staging/);
    assert.ok((await eng.goOut(solo.f.id, owner, deps)).ok);
    await eng.releaseLive(solo.f.id, deps);
    assert.ok(!calls.some((c) => c.startsWith('catchup')), 'staging off: no catch-up');
    calls.length = 0;

    // ---- staging on, QA on
    await setLayerValue('project', 1, 1, 'use_staging', true, 'test');
    await setLayerValue('project', 1, 1, 'require_qa', true, 'test');
    const A = await feature('Alpha');
    const B = await feature('Beta');
    const C = await feature('Gamma');

    // prod is locked: not before staging, not before QA
    assert.match((await eng.goOut(A.f.id, owner, deps) as { reason: string }).reason, /QA approval is required/);

    // A takes the slot, merges into staging with a merge commit, Ready for QA
    const a1 = await eng.requestStaging(A.f.id, owner, deps, ' ready ');
    assert.ok(a1.ok && !a1.queued);
    assert.ok(calls.includes('branch staging') && calls.includes(`pr ${A.f.branch}->staging`));
    let a = (await repo.getRelease(A.f.id))!;
    assert.deepEqual([a.stage, a.stagingState], ['ready_for_qa', 'on_staging']);
    assert.ok(stages.includes(`ready_for_qa:${A.f.id}`));
    assert.match((await eng.goOut(A.f.id, owner, deps) as { reason: string }).reason, /locked until QA approves/);
    assert.equal((await eng.addTask(A.f.id, await mk('late'), owner)).ok, false, 'nothing joins a feature on staging');
    assert.match((await eng.takeOut(A.t, owner, deps) as { reason: string }).reason, /on staging/);

    // B and C wait, in request order
    const b1 = await eng.requestStaging(B.f.id, owner, deps);
    assert.ok(b1.ok && b1.queued);
    await eng.requestStaging(C.f.id, owner, deps);
    assert.equal((await repo.getRelease(B.f.id))!.stagingState, 'queued');
    assert.ok((await repo.listReleaseEvents(B.f.id)).some((e) => e.kind === 'moved' && /Staging is busy with feature #\d+/.test(e.body ?? '')));
    assert.match((await eng.requestStaging(B.f.id, owner, deps) as { reason: string }).reason, /already waits/);

    // only QA (or admins) decide; a viewer and a contributor cannot
    assert.match((await eng.qaApprove(A.f.id, viewer, deps) as { reason: string }).reason, /Only QA/);
    assert.match((await eng.qaApprove(A.f.id, mem('contributor', 4), deps) as { reason: string }).reason, /Only QA/);

    // QA approves with a reason: prod opens, the slot frees, B (first in line) goes in
    assert.ok((await eng.qaApprove(A.f.id, qaUser, deps, 'works on my phone')).ok);
    a = (await repo.getRelease(A.f.id))!;
    assert.deepEqual([a.stage, a.stagingState, a.qaByUserId], ['qa_approved', null, 2]);
    assert.equal((await repo.getRelease(B.f.id))!.stagingState, 'on_staging');
    assert.equal((await repo.getRelease(C.f.id))!.stagingState, 'queued');
    assert.ok((await repo.listReleaseEvents(A.f.id)).some((e) => e.kind === 'qa_approved' && e.reason === 'works on my phone' && e.actorUserId === 2));

    // QA sends B back: reverted off staging (exact), reopens as Building with its tasks, C goes in
    assert.ok((await eng.qaSendBack(B.f.id, qaUser, deps, 'wrong colour')).ok);
    assert.ok(calls.some((c) => c.startsWith('revert staging')));
    const b = (await repo.getRelease(B.f.id))!;
    assert.deepEqual([b.stage, b.stagingState], ['building', null]);
    assert.equal((await repo.listReleaseTasks(B.f.id))[0]!.state, 'in_feature', 'its tasks stay');
    assert.equal((await repo.getRelease(C.f.id))!.stagingState, 'on_staging');
    assert.ok((await repo.listReleaseEvents(B.f.id)).some((e) => e.kind === 'qa_sent_back' && e.reason === 'wrong colour'));
    assert.ok(stages.includes(`qa_sent_back:${B.f.id}`));

    // A goes to prod (QA approved), then staging catches up with main
    assert.ok((await eng.goOut(A.f.id, owner, deps)).ok);
    await eng.releaseLive(A.f.id, deps);
    assert.ok(calls.some((c) => c.startsWith('catchup staging<-')));

    // Back from staging: C is reverted off staging; a conflict keeps it there and says so
    revert = { result: 'conflict', message: 'later merge' };
    const back = await eng.moveBack(C.f.id, owner, deps);
    assert.equal(back.ok, false);
    assert.equal((await repo.getRelease(C.f.id))!.stagingState, 'on_staging');
    revert = { result: 'reverted', sha: 'rev2' };
    assert.ok((await eng.moveBack(C.f.id, owner, deps, 'rethink')).ok);
    assert.equal((await repo.getRelease(C.f.id))!.stage, 'building');
    assert.match((await eng.moveBack(C.f.id, owner, deps) as { reason: string }).reason, /already building/);

    // ---- staging on, QA off: "both": prod first without staging, then staging catches up; or via staging
    await setLayerValue('project', 1, 1, 'require_qa', false, 'test');
    assert.match((await eng.goOut(C.f.id, owner, deps) as { reason: string }).reason, /staging first/);
    calls.length = 0;
    assert.ok((await eng.goOut(C.f.id, owner, deps, 'urgent', { skipStaging: true })).ok);
    await eng.releaseLive(C.f.id, deps);
    assert.ok(calls.some((c) => c.startsWith('catchup staging<-')), 'prod first, then staging catches up');
    const D = await feature('Delta');
    assert.ok((await eng.requestStaging(D.f.id, owner, deps)).ok);
    assert.equal((await repo.getRelease(D.f.id))!.stage, 'on_staging', 'no QA: On staging');
    assert.match((await eng.qaApprove(D.f.id, qaUser, deps) as { reason: string }).reason, /not required/);
    assert.ok((await eng.goOut(D.f.id, owner, deps)).ok);
    assert.equal((await repo.getRelease(D.f.id))!.stagingState, null, 'going out frees the slot');
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
