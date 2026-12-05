import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import { claimDecision, parseConversion, passwordLoginAllowed, planConversion, revertProblem, type ConversionRecord } from './conversion.js';
import { claimOwner, convertToMulti, loadConversion, openRecovery, revertConversion } from './conversionstore.js';
import { seed } from './seed.js';

const rec = (o: Partial<ConversionRecord> = {}): ConversionRecord => ({ state: 'converting', startedAt: 'x', ownerLogin: 'Owner', ...o });
const one = { id: 1, githubId: null };

test('plan: only a plain single database with an owner login converts', () => {
  const base = { mode: 'multi' as const, recorded: 'single' as const, record: null, users: [one], ownerLogin: 'owner-login' };
  assert.equal(planConversion(base).action, 'convert');
  assert.match(JSON.stringify(planConversion({ ...base, ownerLogin: '' })), /OWNER_GITHUB_LOGIN/);
  assert.equal(planConversion({ ...base, ownerLogin: 'not a login!' }).action, 'refuse');
  assert.equal(planConversion({ ...base, users: [one, { id: 2, githubId: 5 }] }).action, 'refuse');
  assert.equal(planConversion({ ...base, users: [{ id: 1, githubId: 9 }] }).action, 'refuse');
  assert.equal(planConversion({ ...base, mode: 'single' }).action, 'none');
  assert.equal(planConversion({ ...base, recorded: 'multi', record: rec() }).action, 'already');
  assert.equal(planConversion({ ...base, recorded: null }).action, 'none');
});

test('claim: only the owner, only once, by login and (when pinned) numeric id', () => {
  const o = { record: rec(), user1GithubId: null, ownerLogin: 'Owner', gh: { id: 7, login: 'owner' }, githubIdTakenBy: null };
  assert.equal(claimDecision(o), true);
  assert.equal(claimDecision({ ...o, gh: { id: 7, login: 'someone' } }), false);
  assert.equal(claimDecision({ ...o, ownerId: 8 }), false);
  assert.equal(claimDecision({ ...o, ownerId: 7 }), true);
  assert.equal(claimDecision({ ...o, user1GithubId: 7 }), false);
  assert.equal(claimDecision({ ...o, githubIdTakenBy: 4 }), false);
  assert.equal(claimDecision({ ...o, record: rec({ state: 'claimed' }) }), false);
  assert.equal(claimDecision({ ...o, record: null }), false);
});

test('password login: single always, converted only before the claim or in recovery', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  assert.equal(passwordLoginAllowed('single', null, now), true);
  assert.equal(passwordLoginAllowed('multi', rec(), now), true);
  assert.equal(passwordLoginAllowed('multi', rec({ state: 'claimed' }), now), false);
  assert.equal(passwordLoginAllowed('multi', rec({ state: 'claimed', recoveryUntil: '2026-12-04T10:30:00Z' }), now), true);
  assert.equal(passwordLoginAllowed('multi', rec({ state: 'claimed', recoveryUntil: '2026-12-04T09:30:00Z' }), now), false);
});

test('revert: only before the claim and while alone', () => {
  assert.equal(revertProblem(rec(), [one]), null);
  assert.match(revertProblem(rec({ state: 'claimed' }), [one])!, /backup/);
  assert.match(revertProblem(rec(), [one, { id: 2, githubId: 1 }])!, /backup/);
  assert.match(revertProblem(null, [one])!, /nothing to revert/);
  assert.deepEqual(parseConversion({ state: 'nope' }), null);
});

// ---- Against a copy of seeded single-instance data (needs Postgres: TEST_DATABASE_URL) ------------------------------------
const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

async function fresh(admin: pg.Client, name: string): Promise<pg.Client> {
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  return c;
}

test('conversion on a copy of seeded single data: dry run changes nothing, real run keeps every row, claim, revert', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const db = await fresh(admin, 'op_725_convert');
  try {
    await db.query(sql);
    await db.query(`INSERT INTO instance_settings (key, value) VALUES ('mode', '"single"') ON CONFLICT (key) DO UPDATE SET value = '"single"'`);
    const pu = new URL(url!);
    pu.pathname = '/op_725_convert';
    const pool = new pg.Pool({ connectionString: pu.toString() });
    const seeded = await seed(pool);
    await pool.end();
    assert.ok(seeded.tasks > 0);
    const snapshot = async () => (await db.query<{ p: string; t: string; r: string; o: string }>(
      `SELECT (SELECT count(*) FROM projects) p, (SELECT count(*) FROM tasks) t, (SELECT count(*) FROM task_rounds) r, (SELECT count(*) FROM tasks WHERE user_id = 1 AND org_id IS NOT NULL) o`)).rows[0]!;
    const before = await snapshot();
    assert.ok(Number(before.p) > 0 && Number(before.r) > 0);

    // Refused without an owner login, nothing written.
    await assert.rejects(convertToMulti(db, { ownerLogin: '' }), /OWNER_GITHUB_LOGIN/);
    assert.equal(await loadConversion(db), null);

    // Dry run: report says what it found, database unchanged.
    const dry = await convertToMulti(db, { ownerLogin: 'owner-login', dryRun: true });
    assert.equal(dry!.rolledBack, true);
    assert.equal(dry!.counts.projects, Number(before.p));
    assert.equal(await loadConversion(db), null);
    assert.equal((await db.query("SELECT value FROM instance_settings WHERE key = 'mode'")).rows[0].value, 'single');

    // The real conversion: all rows stay on user 1.
    const done = await convertToMulti(db, { ownerLogin: 'owner-login' });
    assert.equal(done!.rolledBack, false);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await db.query("SELECT value FROM instance_settings WHERE key = 'mode'")).rows[0].value, 'multi');
    assert.equal((await loadConversion(db))!.state, 'converting');
    assert.equal(await convertToMulti(db, { ownerLogin: 'owner-login' }), null); // once

    // Revert before the claim is a one-liner and leaves the data alone.
    await revertConversion(db);
    assert.equal(await loadConversion(db), null);
    assert.equal((await db.query("SELECT value FROM instance_settings WHERE key = 'mode'")).rows[0].value, 'single');
    assert.deepEqual(await snapshot(), before);
    await convertToMulti(db, { ownerLogin: 'owner-login' });

    // A stranger signing in during the window never gets user 1; the owner does, by login and numeric id.
    assert.equal(await claimOwner(db, { gh: { id: 99, login: 'stranger' }, ownerLogin: 'owner-login' }), false);
    assert.equal(await claimOwner(db, { gh: { id: 5, login: 'owner-login', name: 'Owner-Login' }, ownerLogin: 'owner-login', ownerId: 6 }), false);
    assert.equal(await claimOwner(db, { gh: { id: 5, login: 'Owner-Login', name: 'Owner-Login' }, ownerLogin: 'owner-login', ownerId: 5 }), true);
    const u1 = (await db.query('SELECT github_id, login, name FROM users WHERE id = 1')).rows[0];
    assert.deepEqual(u1, { github_id: '5', login: 'Owner-Login', name: 'Owner-Login' });
    assert.equal((await loadConversion(db))!.state, 'claimed');
    assert.deepEqual(await snapshot(), before);

    // After the claim: no second claim, no revert, password login off, command-line recovery reopens it for a while.
    assert.equal(await claimOwner(db, { gh: { id: 77, login: 'owner-login' }, ownerLogin: 'owner-login' }), false);
    await assert.rejects(revertConversion(db), /backup/);
    assert.equal(passwordLoginAllowed('multi', await loadConversion(db)), false);
    await openRecovery(db);
    assert.equal(passwordLoginAllowed('multi', await loadConversion(db)), true);
  } finally {
    await db.end();
    await admin.query('DROP DATABASE IF EXISTS op_725_convert');
    await admin.end();
  }
});

test('conversion is refused when another user exists', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const db = await fresh(admin, 'op_725_refuse');
  try {
    await db.query(sql);
    await db.query(`INSERT INTO instance_settings (key, value) VALUES ('mode', '"single"') ON CONFLICT (key) DO UPDATE SET value = '"single"'`);
    await db.query("INSERT INTO users (github_id, login) VALUES (3, 'other')");
    await assert.rejects(convertToMulti(db, { ownerLogin: 'owner-login' }), /more than one user/);
    assert.equal((await db.query("SELECT value FROM instance_settings WHERE key = 'mode'")).rows[0].value, 'single');
  } finally {
    await db.end();
    await admin.query('DROP DATABASE IF EXISTS op_725_refuse');
    await admin.end();
  }
});
