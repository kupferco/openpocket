// Usage per run (part 1 of docs/plans/usage-and-analytics-view.md). Provider-generic: we store what a
// run reports (tokens, model, duration, API-equivalent dollars) and nothing else. Missing values are
// null, never 0, so "not reported" stays different from "used nothing". No prompts or output text.
import { z } from 'zod';

// attempt: a Grok session that failed before Claude took the round over (OP #535); its tokens still cost money.
export const USAGE_KINDS = ['session', 'resolve', 'attempt'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

const count = z.number().int().min(0).nullable().optional();
export const usageEntry = z.object({
  kind: z.enum(USAGE_KINDS).default('session'),
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
  costUsd: z.number().min(0).nullable().optional(),
  durationMs: count,
  apiMs: count,
  turns: count,
  model: z.string().max(100).nullable().optional(),
  // Which coding agent (coder.ts): claude or grok. Missing = the report's agent, else claude.
  coder: z.enum(['claude', 'grok']).nullable().optional(),
});
export type UsageEntry = z.infer<typeof usageEntry>;

// The report's usage list: bad entries are dropped one by one, they never fail the report.
export function parseUsage(raw: unknown): UsageEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: UsageEntry[] = [];
  for (const e of raw.slice(0, 10)) {
    const p = usageEntry.safeParse(e);
    if (p.success && hasAnything(p.data)) out.push(p.data);
  }
  return out;
}

function hasAnything(u: UsageEntry): boolean {
  return [u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.costUsd, u.durationMs, u.apiMs, u.turns, u.model].some((v) => v != null && v !== '');
}

// The GitHub Actions run id from the run URL (.../actions/runs/123/...), null when there is none.
export function runIdFromUrl(url: string): number | null {
  const m = /\/actions\/runs\/(\d+)/.exec(url);
  return m ? Number(m[1]) : null;
}

export interface UsageTotals { runs: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number; durationMs: number }

export function sumUsage(rows: UsageEntry[]): UsageTotals {
  const t: UsageTotals = { runs: rows.length, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 };
  for (const r of rows) {
    t.inputTokens += r.inputTokens ?? 0;
    t.outputTokens += r.outputTokens ?? 0;
    t.cacheReadTokens += r.cacheReadTokens ?? 0;
    t.cacheWriteTokens += r.cacheWriteTokens ?? 0;
    t.costUsd += r.costUsd ?? 0;
    t.durationMs += r.durationMs ?? 0;
  }
  return t;
}
