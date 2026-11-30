import { ApiError } from './spikehttp.js';
import { NeonApi, PRODUCTION_DB_BRANCH, SEED_BRANCH, STAGING_BRANCH, type NeonProject } from './neonapi.js';
import type { VercelApi } from './vercelapi.js';

// Connect Neon (OP T27): pasted API key, then on "yes" to a database recommendation one project
// `openpocket-<app>` with branches `main` (production data), `preview-seed` and `staging` (both fake
// data), and DATABASE_URL per Vercel scope. Storage, audit, SQL and the Vercel API are injected so this
// is tested without a database or network.
//
// Real data is never copied: `main` is created empty in the same call that makes the seed branch, the
// seed branch is the only thing forked from `main`, and everything else (staging, and previews in T28)
// is forked from `preview-seed`. Nothing here ever writes to `main` or branches from it afterwards.

export interface ConnStore {
  save(userId: number, key: string, externalId: string): Promise<{ id: number }>;
  token(userId: number, id: number): Promise<string | undefined>;
  revoke(userId: number, id: number): Promise<boolean>;
}
export interface Deps {
  store: ConnStore;
  audit(userId: number, action: 'connect' | 'disconnect' | 'token_use', detail: string): Promise<void>;
  api(key: string): NeonApi;
}

export async function connectNeon(d: Deps, userId: number, key: string) {
  const k = key.trim();
  if (k.length < 8) throw new Error('Paste the Neon API key');
  const me = await d.api(k).whoami(); // a bad key fails here, nothing is stored
  const conn = await d.store.save(userId, k, me.id);
  await d.audit(userId, 'connect', `neon ${me.id}`);
  return { id: conn.id, account: me.name };
}

// Runs fn with the stored key; a 401/403 marks the connection revoked and says so.
export async function withNeon<T>(d: Deps, userId: number, connId: number, fn: (api: NeonApi) => Promise<T>): Promise<T> {
  const key = await d.store.token(userId, connId);
  if (!key) throw new Error('The Neon connection is revoked. Connect Neon again.');
  try {
    return await fn(d.api(key));
  } catch (err) {
    if (err instanceof ApiError && err.unauthorized) {
      await d.store.revoke(userId, connId);
      await d.audit(userId, 'disconnect', 'neon key rejected, marked revoked');
      throw new Error('Neon rejected the key, so the connection is marked revoked. Connect Neon again.');
    }
    throw err;
  }
}

// ---- detecting that a task needs a database ----------------------------------------------------

// The marker the rules ask the session to put in the PR description: `needs_database: true`.
const MARKER = /^\s*[-*]?\s*needs[_-]database\s*[:=]\s*(true|yes|1)\b/im;
const IMPORT = /(from\s+['"](pg|@neondatabase\/serverless)['"]|require\(\s*['"](pg|@neondatabase\/serverless)['"]\s*\)|import\s+['"](pg|@neondatabase\/serverless)['"])/;
const SCHEMA_FILE = 'db/schema.sql';

export interface NeedsDatabase { needed: boolean; reason: 'marker' | 'schema_file' | 'import' | null; file?: string }

export function detectNeedsDatabase(i: { prBody?: string | null; files: Array<{ path: string; text?: string }> }): NeedsDatabase {
  if (i.prBody && MARKER.test(i.prBody)) return { needed: true, reason: 'marker' };
  const schema = i.files.find((f) => f.path === SCHEMA_FILE);
  if (schema) return { needed: true, reason: 'schema_file', file: schema.path };
  const imp = i.files.find((f) => /\.(m?[jt]sx?|cjs)$/.test(f.path) && f.text && IMPORT.test(f.text));
  return imp ? { needed: true, reason: 'import', file: imp.path } : { needed: false, reason: null };
}

// ---- setting the database up -------------------------------------------------------------------

export interface DbState { neonProjectId?: string | null; seedBranchId?: string | null; stagingBranchId?: string | null }
export interface SetupDeps {
  neon: Deps;
  vercel(): VercelApi;
  /** Runs SQL on a branch (the schema, then the seed). The connection string is never logged. */
  runSql(uri: string, sql: string): Promise<void>;
  /** Remembers progress as it happens, so a crash can be resumed. */
  save(state: { neonProjectId: string; seedBranchId: string; stagingBranchId: string }): Promise<void>;
}
export interface SetupInput {
  userId: number; connId: number; slug: string; vercelProjectId: string;
  schemaSql: string; seedSql: string; state?: DbState;
}
export interface SetupResult { neonProjectId: string; seedBranchId: string; stagingBranchId: string; created: boolean; envVars: Array<{ key: string; scope: string }> }

export const SEED_MISSING = 'No fake-data seed script was found. Add db/seed.sql so previews and staging get fake data, then try again.';

export async function setupDatabase(d: SetupDeps, i: SetupInput): Promise<SetupResult> {
  if (!i.schemaSql.trim()) throw new Error('db/schema.sql is empty or missing, so there is nothing to build the database from.');
  if (!i.seedSql.trim()) throw new Error(SEED_MISSING);
  const st = { ...i.state };
  return withNeon(d.neon, i.userId, i.connId, async (api) => {
    let project: NeonProject | undefined;
    let created = false;
    let projectId = st.neonProjectId ?? '';
    if (!projectId) {
      project = await api.createProject(`openpocket-${i.slug}`);
      projectId = project.id;
      created = true;
      await d.save({ neonProjectId: projectId, seedBranchId: '', stagingBranchId: '' });
    }
    const branches = await api.listBranches(projectId);
    const main = branches.find((b) => b.primary) ?? branches.find((b) => b.name === PRODUCTION_DB_BRANCH);
    if (!main) throw new Error('The Neon project has no main branch.');
    const db = project ? { database: project.database, role: project.role } : databaseOf();

    let seed = branches.find((b) => b.name === SEED_BRANCH);
    if (!seed) {
      // The only fork from `main`, and only for a project this call just created (main is empty).
      if (!created) throw new Error(`The Neon project exists but has no ${SEED_BRANCH} branch. It is not recreated from main, which may hold real data. Create it by hand from an empty branch.`);
      seed = await api.createBranch(projectId, SEED_BRANCH, main.id);
      const uri = await api.connectionUri(projectId, seed.id, db.database, db.role);
      await d.runSql(uri, i.schemaSql);
      await d.runSql(uri, i.seedSql);
    }
    if (seed.primary) throw new Error(`${SEED_BRANCH} must not be the production branch.`);

    let staging = branches.find((b) => b.name === STAGING_BRANCH);
    if (!staging) staging = await api.createBranch(projectId, STAGING_BRANCH, seed.id); // fake data, from the seed
    await d.save({ neonProjectId: projectId, seedBranchId: seed.id, stagingBranchId: staging.id });

    const prodUri = project?.mainUri || (await api.connectionUri(projectId, main.id, db.database, db.role));
    const stagingUri = await api.connectionUri(projectId, staging.id, db.database, db.role);
    const v = d.vercel();
    // Production scope: the real data. Staging is `main` as a Preview, so its var is scoped to that git
    // branch (Vercel refuses it for the production branch `production`). No all-previews value is set:
    // each preview gets its own branch var in T28, and until then a preview has no database.
    await v.setScopedEnv(i.vercelProjectId, 'DATABASE_URL', prodUri, 'production');
    await v.setScopedEnv(i.vercelProjectId, 'DATABASE_URL', stagingUri, 'preview', 'main');
    return {
      neonProjectId: projectId, seedBranchId: seed.id, stagingBranchId: staging.id, created,
      envVars: [{ key: 'DATABASE_URL', scope: 'production' }, { key: 'DATABASE_URL', scope: 'preview (git branch main = staging)' }],
    };
  });
}

// A resumed project: the names are Neon's defaults unless the user changed them.
const databaseOf = () => ({ database: 'neondb', role: 'neondb_owner' });
export const NEON_KEYS_URL = 'https://console.neon.tech/app/settings/api-keys';
