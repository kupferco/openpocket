import { createHash } from 'node:crypto';
import { describePlan } from './schema-words.js';

// Atlas schema planning (OP T29, plan 5.3 "declarative schema with Atlas", decision 13). `db/schema.sql` is
// the desired state; Atlas (`atlas schema apply --dry-run`, Apache-2.0 core only, see docs/spikes/atlas.md)
// says what would change on a target branch. This module turns that SQL into plain words, flags what loses
// data, hashes the plan, and applies a plan only if it is still the plan that was read. The Atlas run is a
// port, so this is tested without the binary or a database. It runs from the job runner, never the build.

export interface AtlasRunner {
  /** The SQL Atlas would run to bring the target to `desiredSql` (empty when nothing differs). Changes nothing. */
  dryRun(targetUri: string, desiredSql: string): Promise<string>;
  /** Applies the changes. Only called by applyIfUnchanged, after the hash was re-checked. */
  apply(targetUri: string, desiredSql: string): Promise<void>;
}

export interface SchemaPlan {
  sql: string;
  hash: string;
  /** Plain sentences, e.g. "adds a column, done, to todos". */
  lines: string[];
  /** The subset that loses or may reject data. */
  destructive: string[];
  empty: boolean;
}

/** The statements only: Atlas's comment lines ("-- Planned Changes:", "-- Add column ...") are not part of the plan. */
export const normalisePlanSql = (sql: string): string =>
  sql.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--')).join('\n').replace(/\s+/g, ' ').trim();

export const planHash = (sql: string): string => createHash('sha256').update(normalisePlanSql(sql)).digest('hex');

export function toPlan(sql: string): SchemaPlan {
  const norm = normalisePlanSql(sql);
  const empty = norm === '';
  const w = empty ? { lines: [], destructive: [] } : describePlan(sql);
  return { sql, hash: planHash(sql), lines: w.lines, destructive: w.destructive, empty };
}

export async function planSchema(r: AtlasRunner, targetUri: string, desiredSql: string): Promise<SchemaPlan> {
  if (!desiredSql.trim()) throw new Error('db/schema.sql is empty or missing, so there is no desired schema to plan against.');
  return toPlan(await r.dryRun(targetUri, desiredSql));
}

/** One sentence for people (and for reading aloud): what changes and whether it loses data. */
export function sayPlanSummary(p: SchemaPlan): string {
  if (p.empty) return 'The database already matches the schema. Nothing changes.';
  const list = p.lines.length > 1 ? `${p.lines.slice(0, -1).join('; ')}; and ${p.lines.at(-1)}` : p.lines[0] ?? 'makes changes I could not describe';
  return `It ${list}. ${p.destructive.length ? `This loses data: ${p.destructive.join('; ')}.` : 'It loses no data.'}`;
}

export type ApplyResult = { kind: 'applied' | 'noop'; plan: SchemaPlan } | { kind: 'changed'; plan: SchemaPlan };

/**
 * Re-plans right now and applies only when the plan still has `expectedHash`. A changed plan applies nothing and
 * returns the new one so it can be read again.
 */
export async function applyIfUnchanged(r: AtlasRunner, targetUri: string, desiredSql: string, expectedHash: string): Promise<ApplyResult> {
  const now = await planSchema(r, targetUri, desiredSql);
  if (now.hash !== expectedHash) return { kind: 'changed', plan: now };
  if (now.empty) return { kind: 'noop', plan: now };
  await r.apply(targetUri, desiredSql);
  return { kind: 'applied', plan: now };
}

/**
 * Preview branches carry fake data, so their plan is applied right after it is made, on creation and on each push.
 * (Staging is applied on merge, production only after its own approval: T30, T32.)
 */
export async function applyToPreview(r: AtlasRunner, previewUri: string, desiredSql: string): Promise<ApplyResult> {
  const plan = await planSchema(r, previewUri, desiredSql);
  return applyIfUnchanged(r, previewUri, desiredSql, plan.hash);
}
