// The preview databases of a served project (OP #552, plan #475 phase 4). Every version that does not change the schema shares
// one database, the Neon branch `preview-shared` made from `preview-seed` (never from `main`, so never production data). A
// database task gets its own copy, the existing `preview/pr-<n>` branch. After a database task goes Live, main's schema is
// applied to the shared copy; a plan that loses data asks first. "Reset preview data" recreates it from the seed.
// Ports are injected, so this runs without a network, like neonpreview.ts.
import { SEED_BRANCH } from './neonapi.js';
import { previewBranchName } from './neonspike.js';
import type { NeonBranchLite } from './neonpreview.js';
import type { AtlasRunner, SchemaPlan } from './atlasplan.js';
import { planSchema, applyIfUnchanged } from './atlasplan.js';
import { needsOwnDatabase, type PreviewDatabaseSource } from './taskrules.js';

export const SHARED_BRANCH = 'preview-shared';

export interface SharedPorts {
  listBranches(): Promise<NeonBranchLite[]>;
  createBranch(name: string, parentId: string): Promise<NeonBranchLite>;
  deleteBranch(b: NeonBranchLite): Promise<void>;
  connectionUri(branchId: string): Promise<string>;
}

// Does this task need its own copy? Kind database (chosen, guessed or detected) or change type database.
export { needsOwnDatabase };

// The branch a version's database lives on: its own for a database task, the shared one for everything else.
export const databaseBranchFor = (t: { number: number; prNumber?: number | null; kind?: string | null; changeType?: string | null }): string =>
  needsOwnDatabase(t) && t.prNumber ? previewBranchName(t.prNumber) : SHARED_BRANCH;

async function seedOf(p: SharedPorts): Promise<{ all: NeonBranchLite[]; seed: NeonBranchLite }> {
  const all = await p.listBranches();
  const seed = all.find((b) => b.name === SEED_BRANCH);
  if (!seed) throw new Error(`The Neon project has no ${SEED_BRANCH} branch, so there is no fake data to build the shared preview database from.`);
  if (seed.primary) throw new Error(`${SEED_BRANCH} is the production branch; a preview database is never made from production data.`);
  return { all, seed };
}

// Makes `preview-shared` from the seed when it is missing and returns its connection string. A branch with that name that was
// not made from the seed is deleted and not used.
export async function ensureShared(p: SharedPorts): Promise<{ kind: 'created' | 'exists'; branch: string; uri: string }> {
  const { all, seed } = await seedOf(p);
  let b = all.find((x) => x.name === SHARED_BRANCH);
  let kind: 'created' | 'exists' = 'exists';
  if (b && b.parent_id !== seed.id) {
    if (!b.primary) await p.deleteBranch(b);
    throw new Error(`${SHARED_BRANCH} was not made from ${SEED_BRANCH}, so it was deleted and not used. Try again.`);
  }
  if (!b) { b = await p.createBranch(SHARED_BRANCH, seed.id); kind = 'created'; }
  return { kind, branch: SHARED_BRANCH, uri: await p.connectionUri(b.id) };
}

// Reset preview data: recreated from the seed, on request only. Slots using it get the new connection string.
export async function resetShared(p: SharedPorts, i: { requested: boolean }): Promise<{ ok: boolean; note: string; uri?: string }> {
  if (!i.requested) return { ok: false, note: 'Preview data is only reset when you ask for it. Nothing was changed.' };
  let found: Awaited<ReturnType<typeof seedOf>>;
  try { found = await seedOf(p); } catch { return { ok: false, note: `There is no safe ${SEED_BRANCH} branch to rebuild the preview data from. Nothing was changed.` }; }
  const { all, seed } = found;
  const old = all.find((b) => b.name === SHARED_BRANCH);
  if (old?.primary) return { ok: false, note: 'The shared preview branch is the production branch, so I did not touch it.' };
  if (old) await p.deleteBranch(old);
  const fresh = await p.createBranch(SHARED_BRANCH, seed.id);
  return { ok: true, note: 'Preview data is reset to the fake seed data. Production was not touched.', uri: await p.connectionUri(fresh.id) };
}

export type MigrateResult =
  | { kind: 'applied' | 'noop'; plan: SchemaPlan }
  // The plan loses data: nothing was applied, the owner is asked (plan Q9).
  | { kind: 'asks'; plan: SchemaPlan }
  | { kind: 'skipped'; why: string };

// Applies main's schema to the shared copy after a database task went Live. Non-destructive plans go straight through; a
// destructive one is returned for the owner to approve with `approvedHash` (the hash of exactly that plan).
export async function migrateShared(r: AtlasRunner, sharedUri: string, mainSchemaSql: string, approvedHash?: string | null): Promise<MigrateResult> {
  if (!mainSchemaSql.trim()) return { kind: 'skipped', why: 'main has no db/schema.sql.' };
  const plan = await planSchema(r, sharedUri, mainSchemaSql);
  if (plan.empty) return { kind: 'noop', plan };
  if (plan.destructive.length && approvedHash !== plan.hash) return { kind: 'asks', plan };
  const done = await applyIfUnchanged(r, sharedUri, mainSchemaSql, plan.hash);
  return done.kind === 'changed' ? { kind: 'asks', plan: done.plan } : { kind: done.kind, plan: done.plan };
}

// Projects without Neon keep one `<app>_preview` database on their existing preview database server; for OpenPocket itself
// that is `viber_preview` on the viber-staging server. A name that is only letters, digits and underscores.
export function sharedDatabaseName(app: string): string {
  const base = app.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return `${base || 'app'}_preview`;
}

// A database task's own branch, same safety as the shared one (made from the seed only).
export async function ensureTaskBranch(p: SharedPorts, pr: number): Promise<{ kind: 'created' | 'exists'; branch: string; uri: string }> {
  const name = previewBranchName(pr);
  const { all, seed } = await seedOf(p);
  let b = all.find((x) => x.name === name);
  let kind: 'created' | 'exists' = 'exists';
  if (b && b.parent_id !== seed.id) {
    if (!b.primary) await p.deleteBranch(b);
    throw new Error(`${name} was not made from ${SEED_BRANCH}, so it was deleted and not used. Try again.`);
  }
  if (!b) { b = await p.createBranch(name, seed.id); kind = 'created'; }
  return { kind, branch: name, uri: await p.connectionUri(b.id) };
}

// OP #666, OP #679: the preview database is made BEFORE a version's server starts. A version whose database url does not exist yet
// is held back (the job making it is queued; the next heartbeat starts the version) when its source is Neon or the server. A
// `local` source is made by the machine itself, right before the server starts, and `none` needs nothing: neither is held.
export function holdForDatabase<T extends { taskId: number }>(start: T[], withUrl: ReadonlySet<number>, source: PreviewDatabaseSource): T[] {
  return source === 'neon' || source === 'server' ? start.filter((t) => withUrl.has(t.taskId)) : start;
}
