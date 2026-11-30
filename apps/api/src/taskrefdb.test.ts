// OP #665 against a real database (skipped without TEST_DATABASE_URL): refs resolve by code and per-project number,
// the code switch from VIB to OP keeps numbers and leaves no alias, and a clashing code is refused.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

test('refs resolve in the database, VIB becomes OP without an alias', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_665_refs';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const { scope } = await import('./scope.js');
  const { switchOwnProjectCode } = await import('./codeswitch.js');
  const { projectCodeTaken } = await import('./repos/projects.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id, code) VALUES ('openpocket','Viber','acme','openpocket',1,'VIB'), ('bakery','Bakery','o','bakery',1,'BAK')`);
    // 24 tasks in the first project keep their old numbers, then a task made later continues its own counter (not the global id).
    await pool.query(`UPDATE projects SET task_counter = 624 WHERE slug = 'openpocket'`);
    await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (2,'bakery one','p','feat/b1',1), (1,'late one','p','feat/l',1)`);
    const sc = scope(1);
    const late = (await sc.tasks.list()).find((t) => t.title === 'late one')!;
    assert.equal(late.ref, 'VIB-625');
    assert.notEqual(late.id, 625, 'the global id is not the per-project number');
    assert.deepEqual(await sc.tasks.resolve('vib 625'), { ok: true, id: late.id });
    assert.deepEqual(await sc.tasks.resolve('BAK-1'), { ok: true, id: 1 });
    assert.equal((await sc.tasks.resolve('OP-625')).ok, false, 'OP does not exist yet');

    const orgId = Number((await pool.query(`SELECT org_id FROM projects WHERE slug = 'bakery'`)).rows[0].org_id);
    assert.equal(await projectCodeTaken(orgId, 'BAK'), true);
    assert.equal(await projectCodeTaken(orgId, 'BAK', 2), false, 'its own code is not a clash');
    assert.equal(await projectCodeTaken(orgId, 'ZZZ'), false);

    // The switch: once, no alias, numbers unchanged.
    const done = await switchOwnProjectCode();
    assert.equal(done.length, 1);
    const after = (await sc.tasks.list()).find((t) => t.title === 'late one')!;
    assert.equal(after.ref, 'OP-625');
    assert.deepEqual(await sc.tasks.resolve('OP-625'), { ok: true, id: late.id });
    const old = await sc.tasks.resolve('VIB-625');
    assert.equal(old.ok, false, 'VIB no longer resolves');
    assert.equal((await pool.query('SELECT 1 FROM project_code_aliases')).rowCount, 0);
    assert.equal((await pool.query(`SELECT 1 FROM activity WHERE title LIKE 'Task code changed from VIB to OP'`)).rowCount, 1, 'the step is recorded');
    assert.deepEqual(await switchOwnProjectCode(), [], 'a second run changes nothing');
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
