import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import type { Member } from './approvals.js';
import type { GitOps } from './releaseengine.js';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const actor = { userId: 1, member: { userId: 1, agent: false, role: 'contributor', riskLimit: null, kinds: null, legs: null, canOverride: null } as Member };

test('features engine: every task in a feature, approve, reject, put back, take out, one at a time, revert, comments', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_555_engine';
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
    const mk = async (title: string): Promise<number> => {
      const { rows } = await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id, state, checks) VALUES (1,$1,'p',$2,1,'ready','passed') RETURNING id`, [title, `feat/${title.replace(/\W/g, '')}`]);
      return Number(rows[0].id);
    };
    const [t1, t2, t3, t4] = [await mk('one'), await mk('two'), await mk('three'), await mk('four')] as [number, number, number, number];

    // ---- no switch: features work for a project that never set anything (OP #669)

    // ---- every task lives in a feature, named after it and listed like any other (OP #696)
    const own = await eng.featureFor(t4, null);
    assert.equal((await repo.releaseOfTask(t4))?.id, own.id);
    assert.equal(own.title, 'four');
    assert.equal((await eng.featureFor(t4, null)).id, own.id, 'idempotent');
    assert.equal((await repo.listReleases(1)).length, 1);

    // ---- a fake GitHub
    const calls: string[] = [];
    let revertResult: Awaited<ReturnType<GitOps['revertMerge']>> = { result: 'reverted', sha: 'rev1' };
    let n = 0;
    const git: GitOps = {
      ensureBranch: async (_r, b) => void calls.push(`branch ${b}`),
      openPull: async (_r, head, base) => (calls.push(`pr ${head}->${base}`), { number: ++n, url: `u${n}` }),
      mergePull: async (_r, _n, title, body) => (calls.push(`merge ${title}|${body ?? ''}`), { ok: true, message: 'ok', sha: `m${n}` }),
      headSha: async () => 'head',
      mergeBranch: async (_r, base, head) => (calls.push(`update ${base}<-${head}`), { result: 'merged' as const, sha: 'mb' }),
      revertMerge: async (_r, b, sha) => (calls.push(`revert ${b} ${sha}`), revertResult),
      comment: async () => undefined,
      files: async () => ['src/a.ts'],
    };
    const sent: string[] = [];
    const events: unknown[] = [];
    const lives: number[] = [];
    const deps = { git, raiseComment: async (e: unknown) => void events.push(e), raiseStage: async () => undefined, sendBackConflict: async (t: { id: number }) => void sent.push(`conflict ${t.id}`), taskLive: async (t: { id: number }) => void lives.push(t.id) };

    // ---- a feature of several tasks
    const A = await eng.createFeature(1, 'Checkout flow', actor, [t1, t2]);
    assert.equal(A.branch, `release/${A.number}-checkout-flow`);
    assert.equal(A.number, 2, 'numbers are per project; the task own feature was 1');
    assert.equal((await repo.listReleaseTasks(A.id)).length, 2);
    assert.ok((await eng.addTask(A.id, t3, actor)).ok);
    assert.equal((await eng.addTask(A.id, t3, actor)).ok, false, 'already in this feature');

    // approve t1 with a reason: a merge commit (title names the task), reason and trailer in the body, PR task -> feature branch
    const ok = await eng.approveIntoFeature(t1, actor, deps, '  looks right ');
    assert.ok(ok.ok);
    assert.ok(calls.some((c) => c === `pr feat/one->${A.branch}`));
    const merge = calls.find((c) => c.startsWith('merge Merge '))!;
    assert.match(merge, /into feature #2/);
    assert.match(merge, /Reason: looks right/);
    assert.match(merge, /Approved-by:/);
    assert.equal((await repo.getReleaseTask(t1))!.state, 'in_feature');
    // OP #759 (1): approving into a feature starts no full check: main is not merged in and no pull request into main is opened
    assert.ok(!calls.some((c) => c.startsWith('update ')), 'no merge of main on approve');
    assert.ok(!calls.some((c) => c.endsWith('->main')), 'no pull request into main on approve');
    assert.equal((await repo.listReleaseEvents(A.id)).find((e) => e.kind === 'task_approved')!.reason, 'looks right');
    assert.equal((await eng.approveIntoFeature(t1, actor, deps)).ok, false, 'not twice');

    // reject t2: stays listed, never blocks Next; put back in, then approve
    assert.ok((await eng.rejectFromFeature(t2, actor, 'not now')).ok);
    assert.equal((await repo.getReleaseTask(t2))!.state, 'rejected');
    assert.equal((await repo.listReleaseTasks(A.id)).length, 3);
    assert.equal((await eng.approveIntoFeature(t2, actor, deps)).ok, false, 'put it back in first');
    assert.ok((await eng.putBackIn(t2, actor)).ok);
    assert.ok((await eng.approveIntoFeature(t2, actor, deps)).ok);

    // OP #762: approving a task that conflicts merges nothing, starts the resolver and says so plainly (a result, never a live Approve)
    const t5 = await mk('five');
    assert.ok((await eng.addTask(A.id, t5, actor)).ok);
    const realMerge = git.mergePull;
    git.mergePull = async () => ({ ok: false, conflict: true, message: 'conflict' }) as Awaited<ReturnType<GitOps['mergePull']>>;
    const clashed = await eng.approveIntoFeature(t5, actor, deps);
    git.mergePull = realMerge;
    assert.ok(!clashed.ok && clashed.conflict);
    assert.equal((clashed as { reason: string }).reason, eng.NOT_MERGED_CONFLICT);
    assert.match(eng.NOT_MERGED_CONFLICT, /^Not merged yet: this task clashes with other work in the feature\. OpenPocket is fixing the clash now; approve it again when it's back to awaiting approval\.$/);
    assert.deepEqual(sent, [`conflict ${t5}`]);
    assert.equal((await repo.getReleaseTask(t5))!.state, 'waiting', 'nothing merged');

    // take out: reverts the merge commit and keeps the row; a conflict goes to the resolver and the task stays in
    revertResult = { result: 'conflict', message: 'later merges' };
    const conflict = await eng.takeOut(t1, actor, deps);
    assert.ok(!conflict.ok && conflict.conflict);
    assert.deepEqual(sent, [`conflict ${t1}`]);
    assert.equal((await repo.getReleaseTask(t1))!.state, 'in_feature');
    revertResult = { result: 'reverted', sha: 'rev1' };
    assert.ok((await eng.takeOut(t2, actor, deps, 'bad')).ok);
    assert.equal((await repo.getReleaseTask(t2))!.state, 'taken_out');
    assert.ok(calls.some((c) => c.startsWith('revert release/2-checkout-flow')));
    assert.equal((await repo.listReleaseTasks(A.id)).length, 3, 'taken-out task stays listed');

    // a task that is in a feature merged cannot leave; a waiting one can
    assert.equal((await eng.removeTask(t1, actor)).ok, false);

    // t3 is still waiting: Next is held
    const held = await eng.goOut(A.id, actor, deps);
    assert.ok(!held.ok && /still waiting/.test(held.reason));
    const B = await eng.createFeature(1, 'Second', actor, []);
    assert.ok((await eng.removeTask(t3, actor, deps, B.id)).ok, 'every task lives in a feature: moved to the second one');
    assert.equal((await repo.releaseOfTask(t3))?.id, B.id);

    // ---- no lock of ours (OP #669): a second feature goes out right after the first; GitHub queues the deploys
    assert.ok((await eng.approveIntoFeature(t3, actor, deps)).ok);
    const before = calls.length;
    const out = await eng.goOut(A.id, actor, deps);
    // OP #759 (2): going out merges main into the feature first, then opens the pull request into main (one full check on the result), once each
    const after = calls.slice(before);
    const upd = after.findIndex((c) => c === `update ${A.branch}<-main`);
    const pr = after.findIndex((c) => c === `pr ${A.branch}->main`);
    assert.ok(upd >= 0 && pr > upd, `main is merged first, then the check starts: ${after.join(' | ')}`);
    assert.equal(after.filter((c) => c.startsWith(`update ${A.branch}`)).length, 1);
    assert.ok(after.findIndex((c) => c.startsWith('merge Feature')) > upd, 'the feature merges only after main was brought in (the pull request is reused, not opened twice)');
    assert.ok(out.ok && !('queued' in out && out.queued));
    assert.equal((await repo.getRelease(A.id))!.state, 'going_out');
    const second = await eng.goOut(B.id, actor, deps);
    assert.ok(second.ok && !('queued' in second && second.queued), 'not held back by the first');
    assert.equal((await repo.getRelease(B.id))!.state, 'going_out');
    assert.equal((await eng.addTask(A.id, t4, actor)).ok, false, 'a feature going out takes no new task');

    // the deploy of the feature's merge: its merged tasks go live together
    const deploySha = (await repo.getRelease(A.id))!.deploySha!;
    assert.ok(deploySha);
    assert.equal((await repo.releaseByDeploySha(1, deploySha))!.id, A.id);
    const live = await eng.releaseLive(A.id, deps);
    assert.equal(live.next, null);
    assert.deepEqual(lives, [t1]);
    assert.equal((await repo.getRelease(A.id))!.state, 'live');
    assert.equal((await repo.getRelease(B.id))!.state, 'going_out');

    // ---- whole-feature revert: reopens as Building, tasks and history intact
    assert.ok((await eng.revertFeature(A.id, actor, deps, 'broke checkout')).ok);
    const again = (await repo.getRelease(A.id))!;
    assert.equal(again.state, 'open');
    assert.equal(again.stage, 'building');
    assert.equal((await repo.getReleaseTask(t1))!.state, 'waiting');
    assert.equal((await repo.getReleaseTask(t2))!.state, 'taken_out');
    const kinds = (await repo.listReleaseEvents(A.id)).map((e) => e.kind);
    assert.ok(kinds.includes('live') && kinds.includes('reverted') && kinds.includes('reopened') && kinds.includes('task_approved'));
    assert.equal((await eng.revertFeature(A.id, actor, deps)).ok, false, 'only a feature that went out');

    // ---- OP #757: main (or a feature going out) is brought into the feature before it goes out; the checks run once, after the merge
    const C = await eng.createFeature(1, 'Third', actor, [t4]);
    assert.ok((await eng.approveIntoFeature(t4, actor, deps)).ok);
    const merges: string[] = [];
    let mbResult: Awaited<ReturnType<GitOps['mergeBranch']>> = { result: 'merged', sha: 'mb2' };
    const gitC: GitOps = { ...git, mergeBranch: async (_r, base, head) => (merges.push(`${head}->${base}`), mbResult) };
    const withMain = { ...deps, git: gitC, mergeFirst: async () => [{ branch: 'main', label: 'main', files: ['src/a.ts'] }] };
    const brought = await eng.goOut(C.id, actor, withMain);
    assert.ok(brought.ok && 'queued' in brought && brought.queued, 'merged: it waits for the checks of the merged result');
    assert.deepEqual(merges, [`main->${C.branch}`]);
    assert.equal((await repo.getRelease(C.id))!.state, 'open');
    assert.equal((await repo.getRelease(C.id))!.prodState, 'checking');
    mbResult = { result: 'conflict' };
    const clash = await eng.goOut(C.id, actor, withMain);
    assert.ok(!clash.ok && clash.conflict && /main conflicts/.test(clash.reason));
    assert.ok((await repo.listReleaseEvents(C.id)).some((e) => e.kind === 'merge_conflict' && /src\/a\.ts/.test(e.body ?? '')));
    mbResult = { result: 'nothing' };
    const same = await eng.bringInNow(C.id, actor, withMain);
    assert.ok(same.ok && !same.merged);
    const noOverlap = await eng.goOut(C.id, actor, { ...deps, mergeFirst: async () => [] });
    assert.ok(noOverlap.ok && !('queued' in noOverlap && noOverlap.queued), 'nothing to bring in: goes out as before');

    await pool.query(`INSERT INTO users (login) VALUES ('other')`); // user 2
    // ---- comments: one history row and one event, no run, and the next brief of a member task carries them
    assert.ok((await eng.commentOnFeature(A.id, { userId: 2 }, '  Keep it small ', deps)).ok);
    await assert.rejects(eng.commentOnFeature(A.id, { userId: 2 }, '   ', deps), /needs some text/);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { kind: 'feature.comment', releaseId: A.id, projectId: 1, authorUserId: 2, text: 'Keep it small' });
    assert.equal((await eng.commentsForTask(t2))[0]!.body, 'Keep it small');

    // org_id is filled by trigger on every new table
    for (const t of ['releases', 'release_tasks', 'release_events']) assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE org_id IS NULL`)).rows[0].n, 0, t);
    // the schema is additive and can be applied twice
    await pool.query(sql);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
