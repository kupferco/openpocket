import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';

// OP #823: the usage report (UI and connector share it) counts only the asking user's projects.
const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

test('usage is per user: one user never sees another user\'s runs', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_823_usage';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const { usageTotals } = await import('./repos/usage.js');
  const { usageReport } = await import('./usagereport.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO users (login) VALUES ('other')`); // user 2
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('pa','Pa','o','a',1), ('pb','Pb','o','b',2)`);
    await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (1,'a task','p','feat/a',1), (2,'b task','p','feat/b',2)`);
    await pool.query(`INSERT INTO run_usage (task_id, project_id, run_id, input_tokens, output_tokens, cost_usd) VALUES (1,1,101,1000,100,1.5), (2,2,102,5000,500,7)`);
    const since = new Date(Date.now() - 86400000);
    const a = await usageTotals({ since, userId: 1 });
    const b = await usageTotals({ since, userId: 2 });
    assert.deepEqual([a.runs, a.costUsd, a.inputTokens], [1, 1.5, 1000]);
    assert.deepEqual([b.runs, b.costUsd, b.inputTokens], [1, 7, 5000]);
    assert.equal((await usageTotals({ since, userId: 1, projectId: 2 })).runs, 0, "a project of someone else counts nothing");
    assert.equal((await usageTotals({ since })).runs, 2, 'no user = everyone (single mode)');
    const ra = await usageReport(new Date(), 1);
    assert.equal(ra.month.costUsd, 1.5);
    assert.deepEqual(ra.projects.map((p) => p.name), ['Pa']);
    assert.deepEqual(ra.tasks.map((t) => t.title), ['a task']);
    assert.equal(ra.limit.usedUsd, 1.5);
    const rb = await usageReport(new Date(), 2);
    assert.equal(rb.month.costUsd, 7);
    assert.deepEqual(rb.projects.map((p) => p.name), ['Pb']);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});
