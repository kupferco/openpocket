import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';

// Needs a real Postgres: set TEST_DATABASE_URL (skipped otherwise; CI's check job sets it).
const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const OLD_TABLES = ['projects', 'tasks', 'task_rounds', 'task_events', 'schema_waits', 'activity', 'deploy_codes'];

async function freshDb(admin: pg.Client, name: string): Promise<pg.Client> {
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  return c;
}

test('schema: static checks (additive, user_id on every owned table)', () => {
  assert.ok(!/DROP TABLE|DROP COLUMN(?! IF EXISTS has_deploy)/i.test((sql.split('Multi-user (OP T6')[1] ?? '')));
  for (const t of OLD_TABLES) assert.match(sql, new RegExp(`ALTER TABLE ${t}\\s+ADD COLUMN IF NOT EXISTS user_id`));
});

test('multi-user migration: twice on empty, and backfills user_id = 1 on a populated copy', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    // Empty database, run twice.
    const empty = await freshDb(admin, 'op_t6_empty');
    await empty.query(sql);
    await empty.query(sql);
    const users = await empty.query('SELECT id, is_test FROM users');
    assert.deepEqual(users.rows, [{ id: '1', is_test: false }]);
    await empty.end();

    // Populated: the schema as it was before T6, with rows, then migrate.
    const pop = await freshDb(admin, 'op_t6_pop');
    const before = sql.slice(0, sql.indexOf('-- Multi-user (OP T6'));
    await pop.query(before);
    await pop.query(`INSERT INTO projects (slug, name, repo_owner, repo_name) VALUES ('a','A','o','a'), ('b','B','o','b')`);
    await pop.query(`INSERT INTO tasks (project_id, title, plan, branch) VALUES (1,'t1','p','feat/1'), (1,'t2','p','feat/2'), (2,'t3','p','feat/3')`);
    await pop.query(`INSERT INTO task_rounds (task_id, n, kind) VALUES (1, 1, 'start')`);
    await pop.query(`INSERT INTO task_events (task_id, kind) VALUES (1, 'start')`);
    await pop.query(`INSERT INTO schema_waits (project_id, env, sha, plan, plan_hash) VALUES (1,'prod','s','p','h')`);
    await pop.query(`INSERT INTO deploy_codes (key, code_hash, expires_at) VALUES ('k','h', now())`);
    await pop.query(sql);
    await pop.query(sql);
    for (const t of OLD_TABLES) {
      const r = await pop.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE user_id = 1)::int AS owner FROM ${t}`);
      assert.ok(r.rows[0].n > 0, `${t} has rows`);
      assert.equal(r.rows[0].owner, r.rows[0].n, `${t}: every row has user_id = 1`);
    }
    // Existing tasks keep #n = id; the next task for the owner continues after the highest.
    const nums = await pop.query('SELECT id::int, user_task_number::int AS n FROM tasks ORDER BY id');
    assert.ok(nums.rows.every((r) => r.id === r.n));
    await pop.query(`INSERT INTO tasks (project_id, title, plan, branch) VALUES (1,'t4','p','feat/4')`);
    const next = await pop.query(`SELECT user_task_number::int AS n FROM tasks WHERE branch = 'feat/4'`);
    assert.equal(next.rows[0].n, 4);
    // A second user numbers from 1, internal ids stay global.
    await pop.query(`INSERT INTO users (login) VALUES ('other')`);
    await pop.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('a2','A','o','a',2)`);
    await pop.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (3,'x','p','feat/x',2)`);
    const second = await pop.query(`SELECT id::int, user_task_number::int AS n FROM tasks WHERE user_id = 2`);
    assert.equal(second.rows[0].n, 1);
    assert.ok(second.rows[0].id > 4);
    await pop.end();
  } finally {
    await admin.query('DROP DATABASE IF EXISTS op_t6_empty');
    await admin.query('DROP DATABASE IF EXISTS op_t6_pop');
    await admin.end();
  }
});

const ORG_TABLES = [...OLD_TABLES, 'github_installations', 'provider_connections', 'audit_log'];

test('orgs schema: static checks (additive, org_id on every owned table, no tenant)', () => {
  const part = sql.split('Organisations (OP #438')[1] ?? '';
  assert.ok(part.length > 0);
  assert.ok(!/DROP TABLE|DROP COLUMN/i.test(part));
  for (const t of ORG_TABLES) assert.match(part, new RegExp(`ALTER TABLE ${t}\\s+ADD COLUMN IF NOT EXISTS org_id`), t);
  assert.match(part, /CREATE UNIQUE INDEX IF NOT EXISTS projects_org_repo ON projects \(org_id, repo_owner, repo_name\)/);
  for (const t of ['orgs', 'org_members', 'org_invites']) assert.match(part, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  assert.ok(!/tenant/i.test(part.replace(/--[^\n]*/g, '')));
  for (const c of ['task_transitions\\s+ADD COLUMN IF NOT EXISTS actor_user_id', 'task_comments\\s+ADD COLUMN IF NOT EXISTS author_user_id', 'tasks\\s+ADD COLUMN IF NOT EXISTS created_by_user_id']) assert.match(part, new RegExp(c));
});

test('orgs migration: every user is an org of one, rows get org_id, projects get codes and per-project numbers', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    const db = await freshDb(admin, 'op_438_pop');
    const before = sql.slice(0, sql.indexOf('-- Organisations (OP #438'));
    await db.query(before);
    await db.query(`INSERT INTO users (id, login, name) VALUES (2, 'ana', 'Ana')`);
    await db.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('atlas','Atlas','o','a',1), ('pebble','Pebble','o','b',1), ('ana','Atlantic','o','c',2)`);
    await db.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (1,'t1','p','feat/1',1), (1,'t2','p','feat/2',1), (2,'t3','p','feat/3',1), (3,'t4','p','feat/4',2)`);
    await db.query(`INSERT INTO task_rounds (task_id, n, kind) VALUES (1, 1, 'start')`);
    await db.query(sql);
    await db.query(sql); // twice: a no-op

    const members = await db.query(`SELECT user_id::int, role, status FROM org_members ORDER BY user_id`);
    assert.deepEqual(members.rows, [{ user_id: 1, role: 'owner', status: 'active' }, { user_id: 2, role: 'owner', status: 'active' }]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM orgs')).rows[0].n, 2);
    for (const t of ORG_TABLES) {
      const r = await db.query(`SELECT count(*)::int AS missing FROM ${t} WHERE org_id IS NULL`);
      assert.equal(r.rows[0].missing, 0, `${t}: no row without org_id`);
    }
    const own = await db.query(`SELECT p.slug, p.org_id = u.default_org_id AS mine FROM projects p JOIN users u ON u.id = p.user_id`);
    assert.ok(own.rows.every((r) => r.mine));

    // Codes: three letters from the name, unique within the org; existing numbers kept.
    const codes = await db.query(`SELECT slug, code FROM projects ORDER BY id`);
    assert.deepEqual(codes.rows.map((r) => r.code), ['ATL', 'PEB', 'ATL']);
    const nums = await db.query(`SELECT user_task_number::int AS u, project_number::int AS n FROM tasks ORDER BY id`);
    assert.ok(nums.rows.every((r) => r.u === r.n)); // the number they had (the user's own), now with the project's prefix

    // New project in the org without a code gets one; a second Atlas-like name gets a suffix.
    await db.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('a2','Atlas two','o','d',1)`);
    assert.equal((await db.query(`SELECT code FROM projects WHERE slug = 'a2'`)).rows[0].code, 'ATL2');
    // New tasks continue from the project's highest number, not from other projects.
    await db.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (1,'t5','p','feat/5',1)`);
    assert.equal((await db.query(`SELECT project_number::int AS n, created_by_user_id::int AS by, org_id IS NOT NULL AS org FROM tasks WHERE branch = 'feat/5'`)).rows[0].n, 3);
    await db.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (2,'t6','p','feat/6',1)`);
    assert.equal((await db.query(`SELECT project_number::int AS n FROM tasks WHERE branch = 'feat/6'`)).rows[0].n, 4);

    // A new user gets an org of one at once; projects are unique per org, not per user.
    await db.query(`INSERT INTO users (login) VALUES ('bo')`);
    const bo = await db.query(`SELECT m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE u.login = 'bo' AND m.org_id = u.default_org_id`);
    assert.equal(bo.rows[0].role, 'owner');
    await assert.rejects(db.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('dup','Dup','o','a',1)`));
    await db.end();
  } finally {
    await admin.end();
  }
});
