import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

// OP #768: a feature closes only when no open task belongs to it by either link (release_tasks row or tasks.release_id).
test('closeFinishedFeatures: an open task linked only by tasks.release_id keeps the feature open', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_768_close';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const { closeFinishedFeatures } = await import('./boardcleanup.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('p','P','o','r',1)`);
    const mk = async (title: string, state: string): Promise<number> => {
      const { rows } = await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id, state) VALUES (1,$1,'p',$2,1,$3) RETURNING id`, [title, `feat/${title}`, state]);
      return Number(rows[0].id);
    };
    let num = 0;
    const mkFeature = async (title: string): Promise<number> =>
      Number((await pool.query(`INSERT INTO releases (project_id, number, title, branch, state) VALUES (1,$1,$2,$3,'open') RETURNING id`, [++num, title, `release/${num}`])).rows[0].id);
    const link = (rel: number, task: number) => pool.query(`INSERT INTO release_tasks (release_id, project_id, task_id) VALUES ($1,1,$2)`, [rel, task]);
    const stateOf = async (id: number) => (await pool.query(`SELECT state FROM releases WHERE id = $1`, [id])).rows[0].state as string;

    // A: one closed release_tasks row + one open task linked only by tasks.release_id -> stays open
    const a = await mkFeature('A');
    await link(a, await mk('closedA', 'closed'));
    const openA = await mk('openA', 'working');
    await pool.query(`UPDATE tasks SET release_id = $1 WHERE id = $2`, [a, openA]);
    // B: only closed tasks -> closes
    const b = await mkFeature('B');
    await link(b, await mk('closedB', 'closed'));
    // C: a brand-new empty feature stays open
    const c = await mkFeature('C');

    assert.deepEqual(await closeFinishedFeatures(), ['B']);
    assert.equal(await stateOf(a), 'open');
    assert.equal(await stateOf(b), 'closed');
    assert.equal(await stateOf(c), 'open');
    assert.deepEqual(await closeFinishedFeatures(), [], 'idempotent');
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
