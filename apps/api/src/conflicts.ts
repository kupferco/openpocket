import { idRef } from './taskref.js';
// Conflict events (part 1 of the conflict strategy, docs/plans/plan-conflict-strategy.md).
// Each one is a task_rounds row of kind 'conflict' with a `conflict` JSON: the files, a type from
// the paths, and how it was resolved. Measurement only: nothing is gated on it.

export type ConflictType = 'lockfile' | 'generated' | 'schema' | 'pipeline' | 'other';
// open: sent to a coding session, not yet resolved. mechanical: merged without AI. ai: a session fixed it.
// dani: it needed the owner.
export type ConflictResolution = 'open' | 'mechanical' | 'ai' | 'dani';

// An AI resolution (part 3): the resolved hunks as a diff, the tokens the focused session used, and which
// round of at most AI_MAX_ROUNDS on the branch it was.
export interface AiResolution { hunks: string; tokens: number; round: number }
export const AI_MAX_ROUNDS = 2;

export interface ConflictEvent { files: string[]; type: ConflictType; resolution: ConflictResolution; ai?: AiResolution }

// What the card shows for a sync that an AI session finished: its note, or why a person is needed.
export function aiSyncNote(status: string, files: string[], note: string): string {
  if (status === 'resolved') return `Resolved by AI, look at it: fixed a conflict in ${files.join(', ') || 'the merge'}`;
  return note;
}

// The hunks stay short enough for History.
export const trimHunks = (h: string): string => (h.length > 6000 ? h.slice(0, 6000) + '\n... (cut)' : h).trim();

const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum)$/;
const GENERATED = /^docs\/screenshots\//;
const SCHEMA = /(^|\/)(schema\.sql|atlas\.hcl|schema\.hcl)$|(^|\/)migrations?\//;
const PIPELINE = /^\.github\/workflows\/|(^|\/)Dockerfile$/;

export function conflictFileType(path: string): ConflictType {
  if (LOCKFILE.test(path)) return 'lockfile';
  if (GENERATED.test(path)) return 'generated';
  if (SCHEMA.test(path)) return 'schema';
  if (PIPELINE.test(path)) return 'pipeline';
  return 'other';
}

// The riskiest type wins: schema, then pipeline, then code; lockfile and generated only when all files are.
export function conflictType(files: string[]): ConflictType {
  const types = new Set(files.map(conflictFileType));
  for (const t of ['schema', 'pipeline', 'other'] as const) if (types.has(t)) return t;
  if (types.has('generated')) return 'generated';
  return types.has('lockfile') ? 'lockfile' : 'other';
}

export interface ConflictCounts { total: number; mechanical: number; ai: number; dani: number; open: number }

const WORDS: [keyof Omit<ConflictCounts, 'total'>, string][] = [['mechanical', 'by script'], ['ai', 'by AI'], ['dani', 'needed you'], ['open', 'not resolved yet']];

// "3 conflicts: 1 by script, 1 by AI, 1 needed you" for the feed.
export function conflictLine(c: ConflictCounts): string {
  if (!c.total) return 'No conflicts recorded yet.';
  const parts = WORDS.filter(([k]) => c[k] > 0).map(([k, w]) => `${c[k]} ${w}`);
  return `${c.total} ${c.total === 1 ? 'conflict' : 'conflicts'}: ${parts.join(', ')}.`;
}

export interface ConflictOther { id: number; files: string[]; state: string; at?: string | null }

// "Conflicts with #196 (merged), in status.ts": the other tasks on the project whose files the
// conflicted task also changes. Merged ones first, they are the likely cause. Null when none is known.
export function conflictWithNote(mine: string[], others: ConflictOther[]): string | null {
  const set = new Set(mine);
  const hits = others.map((o) => ({ ...o, shared: o.files.filter((f) => set.has(f)) })).filter((o) => o.shared.length > 0)
    .sort((a, b) => Number(b.state === 'merged') - Number(a.state === 'merged') || b.id - a.id).slice(0, 3);
  if (!hits.length) return null;
  const word = (s: string) => (s === 'merged' ? 'merged' : s === 'on_staging' ? 'on staging' : 'still open');
  return 'Conflicts with ' + hits.map((h) => `${idRef(h.id)} (${word(h.state)}), in ${h.shared.slice(0, 2).join(', ')}${h.shared.length > 2 ? ` and ${h.shared.length - 2} more` : ''}`).join('; ') + '.';
}
