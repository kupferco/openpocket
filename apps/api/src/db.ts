import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';
import { previewDatabaseName } from './previewdb.js';
import { databaseModeProblem, type Mode } from './modeguard.js';
import { convertToMulti } from './conversionstore.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  // Neon requires TLS; a local Postgres in Docker usually has none.
  ssl: /localhost|127\.0\.0\.1/.test(config.databaseUrl) ? false : { rejectUnauthorized: true },
  max: 5,
});

export async function migrate(): Promise<void> {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  await assertDatabaseMode();
  // Single mode's implicit user is the owner; show their real name (OWNER_NAME, else the GitHub account that owns
  // this instance's repo) and email (NOTIFY_EMAIL) instead of the placeholder "owner".
  if (config.mode === 'single') {
    const name = singleOwnerName();
    if (name) {
      await pool.query("UPDATE users SET name = $1 WHERE id = 1 AND name IS DISTINCT FROM $1", [name]);
      await pool.query("UPDATE orgs SET name = $1 WHERE id = (SELECT default_org_id FROM users WHERE id = 1) AND name IS DISTINCT FROM $1", [name]);
      await pool.query("UPDATE workspaces SET name = $1 WHERE is_default AND org_id = (SELECT default_org_id FROM users WHERE id = 1) AND name IS DISTINCT FROM $1", [name]);
    }
    if (config.notifyEmail) await pool.query("UPDATE users SET email = $1 WHERE id = 1 AND email IS NULL", [config.notifyEmail]);
  }
}

/** The single-mode owner's display name: OWNER_NAME if set, else the GitHub account of the instance repo. */
export function singleOwnerName(): string | undefined {
  if (config.ownerName && config.ownerName !== 'the owner') return config.ownerName;
  return (config.openpocketRepo ?? '').split('/')[0] || undefined;
}

// A preview's own database, made on first start. Connects to the server
// through the viber-staging database only to issue CREATE DATABASE.
export async function ensurePreviewDatabase(): Promise<void> {
  if (!config.isPreview || !config.previewId) return;
  const name = previewDatabaseName(config.previewId);
  const admin = new pg.Client({
    connectionString: config.serverUrl,
    ssl: /localhost|127\.0\.0\.1/.test(config.serverUrl) ? false : { rejectUnauthorized: true },
  });
  await admin.connect();
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) await admin.query(`CREATE DATABASE "${name}"`); // name is digits only, checked above
  } finally {
    await admin.end();
  }
}

// The database remembers whether it is a single or a hosted instance (OP T36). Set once, on the first start;
// a different OPENPOCKET_MODE afterwards, or several users in a single instance, refuses to boot.
async function assertDatabaseMode(): Promise<void> {
  let rec = await pool.query<{ value: unknown }>("SELECT value FROM instance_settings WHERE key = 'mode'");
  // A single database started with OPENPOCKET_MODE=multi is converted in place, once, in one transaction (OP #725, conversion.ts).
  // Without OWNER_GITHUB_LOGIN, or with other users in it, this throws and nothing changes.
  if (rec.rows[0]?.value === 'single' && config.mode === 'multi' && !config.isPreview) {
    const client = await pool.connect();
    try {
      const report = await convertToMulti(client, { ownerLogin: config.ownerGithubLogin });
      if (report) console.log(`Converted this instance from single to multi mode. Owner ${report.ownerLogin} claims it with the first GitHub sign-in.`);
    } finally {
      client.release();
    }
    rec = await pool.query<{ value: unknown }>("SELECT value FROM instance_settings WHERE key = 'mode'");
  }
  const recorded = rec.rows[0]?.value;
  const users = await pool.query<{ id: string }>('SELECT id FROM users');
  // A preview lets reviewers make fresh test users, so the one-user rule does not apply there.
  const problem = databaseModeProblem(config.mode, recorded === 'single' || recorded === 'multi' ? (recorded as Mode) : null, config.environment === 'preview' ? [1] : users.rows.map((r) => Number(r.id)));
  if (problem) throw new Error(problem);
  if (!recorded) await pool.query("INSERT INTO instance_settings (key, value) VALUES ('mode', $1::jsonb) ON CONFLICT (key) DO NOTHING", [JSON.stringify(config.mode)]);
}
