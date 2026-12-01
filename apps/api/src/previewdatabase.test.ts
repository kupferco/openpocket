// OP #679: the one rule for where a preview database comes from, and the guard that nothing else decides it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { previewDatabaseSource } from './taskrules.js';
import { previewDatabaseReason } from './status.js';
import { answerDatabase, type JitState } from './justintime.js';

const noServer = { previewDatabaseUrl: false };
const server = { previewDatabaseUrl: true };

test('previewDatabaseSource: none, neon, server, local, in that order', () => {
  // A project that says no database gets none, whatever is connected.
  assert.equal(previewDatabaseSource({ database: false, neonConnected: true }, {}, server), 'none');
  // No declaration, no schema file, nothing detected: none, no wait and no env var.
  assert.equal(previewDatabaseSource({ schemaFile: false, neonConnected: false }, {}, noServer), 'none');
  assert.equal(previewDatabaseSource({ schemaFile: false, neonConnected: true }, {}, server), 'none');
  // Neon first, then the server, then the machine.
  assert.equal(previewDatabaseSource({ database: {}, neonConnected: true }, {}, server), 'neon');
  assert.equal(previewDatabaseSource({ database: {}, neonConnected: false }, {}, server), 'server');
  assert.equal(previewDatabaseSource({ database: {}, neonConnected: false }, {}, noServer), 'local');
  // A schema file, or a task that needs a database, is enough to want one.
  assert.equal(previewDatabaseSource({ schemaFile: true, neonConnected: false }, {}, noServer), 'local');
  assert.equal(previewDatabaseSource({ schemaFile: false, neonConnected: false }, { needsDatabase: true }, noServer), 'local');
  assert.equal(previewDatabaseSource({ schemaFile: false, neonConnected: false }, { kind: 'database' }, noServer), 'local');
  // Not known (the machine reads the version): wants one; the machine says none when the version declares none.
  assert.equal(previewDatabaseSource({ neonConnected: false }, {}, noServer), 'local');
  // Neon connected as before: same source with or without a server.
  assert.equal(previewDatabaseSource({ neonConnected: true }, {}, noServer), 'neon');
});

test('plain reasons', () => {
  assert.equal(previewDatabaseReason({ kind: 'postgres_missing', machine: 'Demo Mac' }), 'Postgres is not installed on Demo Mac. Install it once with: brew install postgresql@16');
  assert.equal(previewDatabaseReason({ kind: 'no_database_here' }), 'No preview database here, use the machine preview.');
});

test('answerDatabase has no "link it first" dead end for a project without Vercel', () => {
  const s: Omit<JitState, 'moment'> = { hostedVercel: false, vercelConnected: false, projectLinked: false, neonConnected: false, dbReady: false, needsDatabase: true, declined: [], vercelUrl: 'u', neonUrl: 'n' };
  const a = answerDatabase('yes', s);
  assert.equal(a.action, 'nothing');
  assert.match((a as { text: string }).text, /local database on your machine|local database/);
  assert.doesNotMatch((a as { text: string }).text, /Link it first/i);
});

// The rule lives in taskrules.ts. Other files may ask it, never decide the same thing themselves.
test('no other file re-implements the preview database source choice', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const allowedConfigReaders = new Set(['config.ts', 'sharedpreviewwire.ts']); // wiring: reads the fact, hands it to the rule
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    assert.ok(!/databaseCanBeMade/.test(text), `${f}: databaseCanBeMade is gone, ask previewDatabaseSource`);
    if (f !== 'taskrules.ts') assert.ok(!/source\s*===\s*'(local|none)'\s*\?|=== 'neon' \|\| \w+ === 'server'/.test(text) || f === 'sharedpreview.ts' || f === 'previewslots.ts', `${f}: decides on the database source`);
    if (!allowedConfigReaders.has(f)) assert.ok(!/config\.previewDatabaseUrl/.test(text), `${f}: reads PREVIEW_DATABASE_URL, which only the source rule's wiring may do`);
  }
  // The agent never learns about Neon or the instance's server url.
  const agent = readFileSync(join(dir, '..', '..', 'agent', 'openpocket-agent.mjs'), 'utf8');
  assert.ok(!/previewDatabaseUrl|PREVIEW_DATABASE_URL|neonLink/.test(agent), 'the agent must not choose the database source');
  // The preview slot code asks the rule through the wire.
  assert.match(readFileSync(join(dir, 'sharedpreviewwire.ts'), 'utf8'), /previewDatabaseSource\(/);
  assert.match(readFileSync(join(dir, 'previewslots.ts'), 'utf8'), /databaseSourceFor\(/);
});

test('a DATABASE_URL from the environment or repo secrets is never used for a preview', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const agent = readFileSync(join(dir, '..', '..', 'agent', 'openpocket-agent.mjs'), 'utf8');
  assert.match(agent, /launchEnv\(process\.env, env\)/); // the slot's environment drops an inherited DATABASE_URL
  assert.ok(!/process\.env\.DATABASE_URL/.test(agent));
});
