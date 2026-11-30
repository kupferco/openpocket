// Which coding agent does a round (OP #535): Claude Code, or xAI's Grok driven by the opencode CLI. Pure.
//
// Both run inside the same `claude_actions` engine (the app's openpocket.yml on GitHub, or the agent on the owner's
// machine): branch, merge of main, sync, push, PR and checks are the same; only the session step differs. The pick is
//  1. the task's own override (tasks.coder), when set;
//  2. else, with routing on (setting coder_small_to_grok, default on) and Grok set up: Grok for small rounds
//     (follow-ups, send-backs, conflict and failing-check fixes, small change tasks), Claude for large builds, big tasks,
//     planning, and database or workflow changes;
//  3. else (routing off, or no xAI key yet) the project's default (setting coder_grok_default, default off = Claude).
// Grok without an xAI key falls back to Claude, and says so. A Grok session that fails at run time also falls back to
// Claude inside the same run (workflow step "Claude Code", agent runJob); the report names who really did the round.

export const CODERS = ['claude', 'grok'] as const;
export type Coder = (typeof CODERS)[number];
export const isCoder = (x: unknown): x is Coder => x === 'claude' || x === 'grok';

export const DEFAULT_GROK_MODEL = 'grok-code-fast-1';
export const CODER_LABEL: Record<Coder, string> = { claude: 'Claude', grok: 'Grok' };

export interface CoderInput {
  override: Coder | null;
  grokDefault: boolean;
  smallToGrok: boolean;
  grokReady: boolean;
  op: 'start' | 'continue';
  taskType: 'change' | 'planning' | 'diagnosis';
  kind: string | null;
  bigTask: boolean;
  // The brief's effort level (effort.ts) for a first run.
  effort: 'low' | 'medium' | 'high' | null;
  grokModel?: string;
}

export interface CoderChoice {
  coder: Coder;
  // The Grok model, or '' for Claude (the session reports its own model).
  model: string;
  // Why this agent, in a few plain words ("small round", "planning", "your choice").
  why: string;
  // Set when Grok was wanted but Claude runs instead.
  fallback: string | null;
}

const HEAVY_KINDS = new Set(['database', 'workflow', 'planning']);

// A small round: anything on work that exists already, or a first run of a small change.
export function isSmallRound(i: Pick<CoderInput, 'op' | 'taskType' | 'kind' | 'bigTask' | 'effort'>): boolean {
  if (i.bigTask || i.taskType === 'planning' || i.taskType === 'diagnosis' || (i.kind && HEAVY_KINDS.has(i.kind))) return false;
  return i.op === 'continue' || i.effort === 'low';
}

export const NO_GROK_KEY = 'Grok is not set up (no xAI API key), so Claude did this round.';
export const OLD_WORKFLOW_NO_GROK = 'This app still has the workflow from before the rename, which cannot run Grok, so Claude did this round.';

export function chooseCoder(i: CoderInput): CoderChoice {
  const model = i.grokModel || DEFAULT_GROK_MODEL;
  let want: Coder;
  let why: string;
  if (i.override) { want = i.override; why = 'chosen for this task'; }
  else if (i.smallToGrok && i.grokReady && isSmallRound(i)) { want = 'grok'; why = i.op === 'continue' ? 'small round' : 'small change'; }
  else if (i.smallToGrok && i.grokReady) { want = 'claude'; why = i.taskType === 'planning' || i.kind === 'planning' ? 'planning' : i.bigTask ? 'big task' : i.kind && HEAVY_KINDS.has(i.kind) ? `${i.kind} change` : 'large build'; }
  else { want = i.grokDefault ? 'grok' : 'claude'; why = 'project default'; }
  if (want === 'grok' && !i.grokReady) return { coder: 'claude', model: '', why, fallback: NO_GROK_KEY };
  return { coder: want, model: want === 'grok' ? model : '', why, fallback: null };
}

// Published API prices in dollars per million tokens. Cached input is what a repeated prefix costs.
export interface Price { input: number; cachedInput: number; cacheWrite: number; output: number }
export const PRICES: Record<string, Price> = {
  'grok-code-fast-1': { input: 0.2, cachedInput: 0.02, cacheWrite: 0.2, output: 1.5 },
  'grok-4-fast': { input: 0.2, cachedInput: 0.05, cacheWrite: 0.2, output: 0.5 },
  'grok-4': { input: 3, cachedInput: 0.75, cacheWrite: 3, output: 15 },
  // Claude, for the comparison: Sonnet-class and Opus-class prices.
  'claude-sonnet': { input: 3, cachedInput: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-opus': { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 25 },
};

export function priceOf(model: string | null | undefined): Price | null {
  const m = (model ?? '').toLowerCase().replace(/^xai\//, '');
  if (PRICES[m]) return PRICES[m]!;
  if (m.startsWith('grok-code')) return PRICES['grok-code-fast-1']!;
  if (m.startsWith('grok-4-fast') || m.startsWith('grok-4-1-fast')) return PRICES['grok-4-fast']!;
  if (m.startsWith('grok')) return PRICES['grok-4']!;
  if (m.includes('opus')) return PRICES['claude-opus']!;
  if (m.includes('claude') || m.includes('sonnet')) return PRICES['claude-sonnet']!;
  return null;
}

export interface TokenCounts { inputTokens?: number | null; outputTokens?: number | null; cacheReadTokens?: number | null; cacheWriteTokens?: number | null }

// Dollars for a round's tokens at a model's price; null when the price is unknown. Rounded to a tenth of a cent.
export function costOf(model: string | null | undefined, t: TokenCounts): number | null {
  const p = priceOf(model);
  if (!p) return null;
  const usd = ((t.inputTokens ?? 0) * p.input + (t.cacheReadTokens ?? 0) * p.cachedInput + (t.cacheWriteTokens ?? 0) * p.cacheWrite + (t.outputTokens ?? 0) * p.output) / 1e6;
  return Math.round(usd * 1000) / 1000;
}

// What the same tokens would have cost on Claude (Sonnet-class), for "Grok saved about …".
export const claudeEquivalent = (t: TokenCounts): number => costOf('claude-sonnet', t) ?? 0;

// A typical small round (a follow-up or a fix), from Claude Code sessions: most input is a cached prefix.
export const TYPICAL_SMALL_ROUND: Required<TokenCounts> = { inputTokens: 60_000, cacheReadTokens: 1_500_000, cacheWriteTokens: 120_000, outputTokens: 25_000 };

// Expected dollars per small round on each agent, for the Usage page and the setting's help text.
export function expectedRoundCost(grokModel: string = DEFAULT_GROK_MODEL): { claude: number; grok: number } {
  return { claude: costOf('claude-sonnet', TYPICAL_SMALL_ROUND)!, grok: costOf(grokModel, TYPICAL_SMALL_ROUND) ?? 0 };
}

// "Grok (grok-code-fast-1)" or "Claude (claude-sonnet-4-5)"; the model only when known.
export function coderText(coder: string | null | undefined, model?: string | null): string {
  const name = isCoder(coder) ? CODER_LABEL[coder] : coder || 'Claude';
  return model ? `${name} (${model})` : name;
}
