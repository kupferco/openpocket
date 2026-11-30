import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';
import { newTopic } from './notifychannels.js';

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

test('generated topics are long, URL-safe and different each time', () => {
  const a = newTopic();
  assert.match(a, /^op-[A-Za-z0-9_-]{20,}$/);
  assert.notEqual(a, newTopic());
});

test('two users get different topics and independent numbering; single mode keeps NTFY_TOPIC', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS op_t17');
  await admin.query('CREATE DATABASE op_t17');
  const u = new URL(url!);
  u.pathname = '/op_t17';
  process.env.DATABASE_URL = u.toString();
  process.env.NTFY_TOPIC = 'owner-topic';
  const { pool } = await import('./db.js');
  const { getChannels, rotateTopic, setContacts, destinationFor } = await import('./notifychannels.js');
  const { createTask, getTask } = await import('./repos/tasks.js');
  const { config } = await import('./config.js');
  try {
    await pool.query(sql);
    await pool.query(sql); // twice: additive
    await pool.query(`INSERT INTO users (login) VALUES ('other')`);
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('pa','Pa','o','a',1), ('pb','Pb','o','b',2)`);

    // Numbering: each user counts from 1 (global ids differ).
    const a1 = await createTask(1, 'a1', 'p', 'feat/a1');
    const b1 = await createTask(2, 'b1', 'p', 'feat/b1');
    const a2 = await createTask(1, 'a2', 'p', 'feat/a2');
    const b2 = await createTask(2, 'b2', 'p', 'feat/b2');
    assert.deepEqual([a1, a2, b1, b2].map((t) => t.id), [1, 3, 2, 4].map((n, i) => [a1, a2, b1, b2][i]!.id));
    const seqs = await pool.query<{ user_id: string; user_seq: number }>('SELECT user_id, user_seq FROM tasks ORDER BY id');
    assert.deepEqual(seqs.rows.map((r) => [Number(r.user_id), r.user_seq]), [[1, 1], [2, 1], [1, 2], [2, 2]]);

    // Multi mode shows the user's number; single mode shows the id.
    (config as { mode: string }).mode = 'multi';
    assert.equal((await getTask(b2.id))!.number, 2);
    (config as { mode: string }).mode = 'single';
    assert.equal((await getTask(b2.id))!.number, b2.id);

    // Topics: different per user, stable, rotatable.
    const ca = await getChannels(1);
    const cb = await getChannels(2);
    assert.notEqual(ca.ntfyTopic, cb.ntfyTopic);
    assert.equal((await getChannels(1)).ntfyTopic, ca.ntfyTopic);
    const rotated = await rotateTopic(1);
    assert.notEqual(rotated.ntfyTopic, ca.ntfyTopic);
    assert.equal((await getChannels(2)).ntfyTopic, cb.ntfyTopic);

    // Contacts are validated.
    assert.equal((await setContacts(2, { email: 'b@example.com', whatsapp: '+1 555 123 4567' })).whatsapp, '+15551234567');
    await assert.rejects(setContacts(2, { email: 'nope' }));
    await assert.rejects(setContacts(2, { whatsapp: '12' }));

    // Single mode keeps the instance topic; multi mode uses the user's.
    assert.equal((await destinationFor(2)).topic, config.ntfyTopic);
    (config as { mode: string }).mode = 'multi';
    assert.equal((await destinationFor(2)).topic, cb.ntfyTopic);
    assert.equal((await destinationFor(2)).email, 'b@example.com');
    (config as { mode: string }).mode = 'single';
  } finally {
    await pool.end();
    await admin.query('DROP DATABASE IF EXISTS op_t17');
    await admin.end();
  }
});
