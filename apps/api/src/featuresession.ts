// Feature sessions on the owner's machine (OP #721, part 2 of plan #710). The pure rules: one coding session per feature,
// resumed for every task in it; a new feature starts a fresh one; the only reset is size. OpenPocket owns just this policy
// (resume, fresh or compact, and the short seed of a fresh session); the CLI does the resuming, compaction and caching.
// Own machines only: a GitHub run never resumes. Storage is repos/featuresessions.ts, the wiring featuresessionwire.ts.

export type SessionMode = 'resume' | 'fresh' | 'compact';
export type SessionState = 'fresh' | 'active' | 'heavy';

/** Guesses to start with (plan #710 Q12); tune them from run_usage once usage is visible. */
export const SOFT_TOKENS = 120_000;
export const HARD_TOKENS = 170_000;

export interface StoredSession { sessionId: string; runnerId: number; state: SessionState; lastContextTokens: number }
export interface SessionLimits { softTokens: number; hardTokens: number }

export interface SessionPlan {
  mode: SessionMode;
  /** The CLI session to resume (resume and compact). */
  id?: string;
  /** Short orientation for a fresh session; empty otherwise. */
  seed?: string;
  /** Whether the run's session id is written back. False for a fresh run beside a busy session, so the main thread stays clean. */
  keep: boolean;
  /** Why, in a few plain words (run log, History). */
  reason: string;
}

/** Limits from settings: a bad value falls back, and the hard limit is never under the soft one. */
export function limitsFrom(settings: Record<string, unknown>): SessionLimits {
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 1000 ? Math.floor(v) : d);
  const softTokens = n(settings.session_soft_tokens, SOFT_TOKENS);
  return { softTokens, hardTokens: Math.max(n(settings.session_hard_tokens, HARD_TOKENS), softTokens) };
}

/** Resume, fresh or compact. `busy`: another run of the same feature holds the session on this machine right now. */
export function sessionPlan(input: { stored: StoredSession | null; runnerId: number; busy: boolean; seed: string }, limits: SessionLimits): SessionPlan {
  const { stored, runnerId, busy, seed } = input;
  const fresh = (reason: string, keep = true): SessionPlan => ({ mode: 'fresh', seed, keep, reason });
  if (!stored) return fresh('first task of this feature on this machine');
  if (stored.runnerId !== runnerId) return fresh('the feature last ran on another machine');
  if (busy) return fresh('another task of this feature is using the session', false);
  if (stored.state === 'heavy' || stored.lastContextTokens >= limits.hardTokens) return fresh(`the context is over ${limits.hardTokens.toLocaleString('en-US')} tokens`);
  if (stored.lastContextTokens >= limits.softTokens) return { mode: 'compact', id: stored.sessionId, keep: true, reason: `the context is over ${limits.softTokens.toLocaleString('en-US')} tokens` };
  return { mode: 'resume', id: stored.sessionId, keep: true, reason: 'the feature session continues' };
}

/** What is stored after a run: the size of the context decides the state. */
export function stateAfter(tokens: number, limits: SessionLimits): SessionState {
  return tokens >= limits.hardTokens ? 'heavy' : 'active';
}

export interface SeedTask { ref: string; title: string; state: string; summary: string | null }

const clip = (t: string, n: number): string => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

/**
 * The orientation of a fresh session, about 500 tokens: the feature, its tasks with one line each, and where the project memory is.
 * Never the earlier conversation, error output or secrets.
 */
export function buildSeed(feature: { number: number; title: string }, tasks: SeedTask[], opts: { thisTask?: string; hasMemory?: boolean } = {}): string {
  const others = tasks.filter((t) => t.ref !== opts.thisTask).slice(0, 12);
  return [
    `Feature F${feature.number}: ${clip(feature.title, 120)}. This session is shared by the tasks of this feature.`,
    others.length ? 'Other tasks in it:' : '',
    ...others.map((t) => `- ${t.ref} ${clip(t.title, 80)} (${t.state})${t.summary ? `: ${clip(t.summary, 140)}` : ''}`),
    opts.hasMemory === false ? '' : 'Project notes: read .openpocket/memory.md first if it exists.',
  ].filter(Boolean).join('\n').slice(0, 2500);
}

/** One header line for every resumed prompt: the conversation may mention an earlier task's branch, the tree is this one. */
export const resumedHeader = (p: { ref: string; branch: string; base: string }): string =>
  `You are continuing the feature session. Current task: ${p.ref}, on branch ${p.branch}, based on ${p.base}. The files on disk are the truth; earlier tasks' branches are not checked out.`;

/** What the agent reports back after a run. */
export interface SessionReport { id: string; contextTokens: number; resumed: boolean; compacted?: boolean; note?: string }

export function cleanReport(raw: unknown): SessionReport | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) return null;
  const tokens = typeof r.contextTokens === 'number' && Number.isFinite(r.contextTokens) ? Math.max(0, Math.min(10_000_000, Math.floor(r.contextTokens))) : 0;
  return { id, contextTokens: tokens, resumed: r.resumed === true, ...(r.compacted === true ? { compacted: true } : {}), ...(typeof r.note === 'string' && r.note ? { note: r.note.slice(0, 200) } : {}) };
}
