import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCleanup, emptyFeatureExpired, type CleanupFeature, type CleanupTask } from './boardcleanup.js';
import { boardGroup } from './status.js';
import { featureIsBacklog } from './taskrules.js';

const f = (id: number, tasks: number, state = 'open'): CleanupFeature => ({ id, title: `F${id}`, state, tasks });
const t = (id: number, o: Partial<CleanupTask> = {}): CleanupTask => ({ id, title: `T${id}`, state: 'backlog', backlogPrevState: null, releaseId: 1, ...o });

test('only open features with no task at all are deleted; live, going out and any with tasks stay', () => {
  const p = planCleanup([f(1, 0), f(2, 3), f(3, 0, 'live'), f(4, 0, 'going_out'), f(5, 1), f(6, 0)], []);
  assert.deepEqual(p.deleteFeatures.map((x) => x.id), [1, 6]);
});

// OP #775
test('a closed feature with no task by either link is deleted too (the Archive "Closed · No tasks yet" rows)', () => {
  const p = planCleanup([f(1, 0, 'closed'), f(2, 1, 'closed'), f(3, 0, 'live')], []);
  assert.deepEqual(p.deleteFeatures.map((x) => x.id), [1]);
});

test('the sweep reopens wrongly closed features, counts both task links and deletes closed empties', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const s = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  assert.match(s, /reopenWronglyClosedFeatures\(\);\n\s*const closed = await closeFinishedFeatures/);
  assert.match(s, /r\.state IN \('open', 'closed'\)\s+AND NOT EXISTS \(SELECT 1 FROM \$\{featureTaskIdsSql/);
  assert.match(readFileSync(join(here, 'repos', 'releases.ts'), 'utf8'), /release_tasks rt WHERE rt\.release_id = .*UNION SELECT t\.id FROM tasks t WHERE t\.release_id/);
});

test('boardGroup: a closed or archived task is never in Needs action', () => {
  const ready = { key: 'ready', waiting: null } as never;
  assert.equal(boardGroup(ready), 'Needs action');
  assert.equal(boardGroup(ready, { state: 'pr_open', archiveOverride: 'archived' }), 'Closed');
  assert.equal(boardGroup({ key: 'backlog', waiting: null } as never, { state: 'closed' }), 'Closed');
  assert.equal(boardGroup(ready, { state: 'pr_open', archiveOverride: null }), 'Needs action');
});

test('OP #775: a not-started task is in the Backlog, not Needs action; its feature is Backlog and never Closed', () => {
  assert.equal(boardGroup({ key: 'backlog', waiting: null } as never, { state: 'backlog' }), 'Backlog');
  assert.equal(boardGroup({ key: 'backlog', waiting: null } as never), 'Backlog');
  assert.equal(featureIsBacklog({ tasksTotal: 1, notStarted: 1 }), true);
  const b = bucketFeatures([{ title: 'F1', state: 'open', tasksTotal: 1, notStarted: 1 }, { title: 'F2', state: 'open', tasksTotal: 2, notStarted: 1 }]);
  assert.deepEqual(b, { live: [], backlog: ['F1'], active: ['F2'] });
});

test('parked tasks go back to where they were, never-started ones stay not started', () => {
  const p = planCleanup([], [t(1, { backlogPrevState: 'pr_open' }), t(2), t(3, { releaseId: null }), t(4, { state: 'working' })]);
  assert.deepEqual(p.restoreParked.map((x) => x.id), [1]);
  assert.deepEqual(p.needFeature.map((x) => x.id), [3]);
});

test('after the reconcile nothing is left to do (idempotent)', () => {
  const p = planCleanup([f(1, 2)], [t(2), t(3)]);
  assert.deepEqual(p, { deleteFeatures: [], restoreParked: [], needFeature: [] });
});

test('a feature whose tasks are all not started is Backlog, an empty one is not', () => {
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 2 }), true);
  assert.equal(featureIsBacklog({ tasksTotal: 2, notStarted: 1 }), false);
  assert.equal(featureIsBacklog({ tasksTotal: 0, notStarted: 0 }), false);
});

test('the reconcile runs at start, under the backfill lock, and never deletes a feature that has tasks', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  assert.match(readFileSync(join(here, 'index.ts'), 'utf8'), /await reconcileBoard\(/);
  const s = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  assert.match(s, /withBackfillLock/);
  assert.match(s, /f\.state === 'open' \|\| f\.state === 'closed'\) && f\.tasks === 0/);
});

import { bucketFeatures } from './boardcleanup.js';
import { taskAbandoned } from './taskrules.js';

test('buckets: live stays live, all-not-started and empty are Backlog, the rest Active', () => {
  const b = bucketFeatures([
    { title: 'A', state: 'live', tasksTotal: 2, notStarted: 0 }, { title: 'B', state: 'open', tasksTotal: 2, notStarted: 2 },
    { title: 'C', state: 'open', tasksTotal: 3, notStarted: 1 }, { title: 'D', state: 'open', tasksTotal: 0, notStarted: 0 },
  ]);
  assert.deepEqual(b, { live: ['A'], backlog: ['B', 'D'], active: ['C'] });
});

test('an abandoned one-task container (no PR, over 3 days old) is not started, a fresh or busy one is not', () => {
  const now = Date.parse('2026-12-05T00:00:00Z');
  const old = '2026-11-20T00:00:00Z', fresh = '2026-12-04T00:00:00Z';
  assert.equal(taskAbandoned({ state: 'no_changes', prNumber: null, updatedAt: old }, 1, now), true);
  assert.equal(taskAbandoned({ state: 'no_changes', prNumber: null, updatedAt: fresh }, 1, now), false);
  assert.equal(taskAbandoned({ state: 'no_changes', prNumber: null, updatedAt: old }, 2, now), false);
  assert.equal(taskAbandoned({ state: 'pr_open', prNumber: 5, updatedAt: old }, 1, now), false);
  assert.equal(taskAbandoned({ state: 'merged', prNumber: null, updatedAt: old }, 1, now), false);
});

test('the reconcile detaches stale tasks before deleting empty features, so a second run finds nothing', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const s = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  assert.ok(s.indexOf('await detachStaleTasks()') < s.indexOf('deleteFeatures)'));
});

// OP #764: closing and archiving are one way.
test('closing a task leaves its feature in the same write, and the sweep tidies empty features after detaching', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const svc = readFileSync(join(here, 'service.ts'), 'utf8');
  const close = svc.slice(svc.indexOf('export async function closeTask'), svc.indexOf('export async function archiveClosedTasks'));
  assert.equal((close.match(/await detachClosedTask\(task\.id\)/g) ?? []).length, 3, 'every close path detaches');
  const idx = readFileSync(join(here, 'index.ts'), 'utf8');
  assert.match(idx, /\['[^']*',\s*throttled\(60_000, sweepStaleAndEmpty\)\]/);
  const b = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  const sweep = b.slice(b.indexOf('export async function sweepStaleAndEmpty'));
  assert.ok(sweep.indexOf('detachStaleTasks') < sweep.indexOf('deleteEmptyFeatures'), 'empty features are deleted right after detaching');
});

// OP #778: a feature is never closed over an open task, whichever link holds it.
import { featureIsFinished } from './releases.js';
test('a feature with one closed release_tasks row and one open task linked only by tasks.release_id stays open', () => {
  assert.equal(featureIsFinished([{ state: 'closed', place: 'waiting' }, { state: 'working', place: null }]), false);
  assert.equal(featureIsFinished([{ state: 'closed', place: 'waiting' }, { state: 'closed', place: null }]), true);
  assert.equal(featureIsFinished([]), false);
  assert.equal(featureIsFinished([{ state: 'closed', place: 'in_feature' }]), false);
});
test('the close step reads both links through the shared helper, and the start reopens wrongly closed features', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const b = readFileSync(join(here, 'boardcleanup.ts'), 'utf8');
  assert.match(b.slice(b.indexOf('export async function closeFinishedFeatures')), /featureTaskFacts/);
  assert.match(readFileSync(join(here, 'index.ts'), 'utf8'), /reopenWronglyClosedFeatures\(\)/);
});

test('OP #768: a feature made just now is kept, an old empty one is deleted by the same rule', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  const fresh: CleanupFeature = { ...f(1, 0), createdAt: '2026-12-06T11:59:00Z' };
  const old: CleanupFeature = { ...f(2, 0), createdAt: '2026-11-01T00:00:00Z' };
  assert.deepEqual(planCleanup([fresh, old], [], now).deleteFeatures.map((x) => x.id), [2]);
  assert.equal(emptyFeatureExpired('2026-12-05T12:00:01Z', now), false);
  assert.equal(emptyFeatureExpired('2026-12-05T12:00:00Z', now), true);
});

test('OP #768: the SQL delete honours the grace period too', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'boardcleanup.ts'), 'utf8');
  const fn = src.slice(src.indexOf('export async function deleteEmptyFeatures'), src.indexOf('export async function sweepStaleAndEmpty'));
  assert.match(fn, /created_at < now\(\) - make_interval/);
});

// OP #813: an archived Backlog task gets no feature, however many times the board cleanup runs.
test('OP #813: both "needs a feature" queries share the not-archived rule', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  assert.match(readFileSync(join(here, 'boardcleanup.ts'), 'utf8'), /state = 'backlog' AND \$\{NOT_ARCHIVED_SQL\}/);
  assert.match(readFileSync(join(here, 'repos', 'releases.ts'), 'utf8'), /t\.\$\{NOT_ARCHIVED_SQL\} AND t\.release_id IS NULL/);
});

test('OP #813: two reconcileBoard runs over an archived Backlog task make no feature', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const url = process.env.TEST_DATABASE_URL!;
  const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_813_archived';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const { reconcileBoard } = await import('./boardcleanup.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('p','P','o','r',1)`);
    await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id, state, archive_override) VALUES (1,'Archived idea','p','feat/a',1,'backlog','archived')`);
    await reconcileBoard();
    await reconcileBoard();
    assert.equal(Number((await pool.query(`SELECT count(*) FROM releases`)).rows[0].count), 0);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
