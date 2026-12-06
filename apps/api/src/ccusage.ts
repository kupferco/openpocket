// Usage outside OpenPocket (OP #716, part 1 of plan #701, Q9): `ccusage daily --json` run on the Mac reads Claude Code's local
// session files. Pure parsing and the total with OpenPocket's own recorded usage. Nothing is typed by hand.
export interface OutsideDay { day: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number; models: string[] }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

// ccusage's JSON: { daily: [{ date: "2026-12-01", inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, totalCost, modelsUsed }] }.
// Bad rows are dropped one by one; anything else gives an empty list.
export function parseCcusageDaily(raw: unknown): OutsideDay[] {
  const list = (raw as { daily?: unknown } | null)?.daily;
  if (!Array.isArray(list)) return [];
  const out: OutsideDay[] = [];
  for (const d of list.slice(0, 400) as Record<string, unknown>[]) {
    const day = typeof d?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null;
    if (!day) continue;
    out.push({
      day, inputTokens: num(d.inputTokens), outputTokens: num(d.outputTokens), cacheReadTokens: num(d.cacheReadTokens),
      cacheWriteTokens: num(d.cacheCreationTokens ?? d.cacheWriteTokens), costUsd: num(d.totalCost ?? d.costUSD),
      models: Array.isArray(d.modelsUsed) ? (d.modelsUsed as unknown[]).filter((m): m is string => typeof m === 'string').slice(0, 10) : [],
    });
  }
  return out;
}

export interface Side { tokens: number; costUsd: number }
export interface CombinedUsage { openpocket: Side; outside: Side; total: Side; outsideShare: number | null }

// OpenPocket's recorded usage plus the outside part. Share = outside / total, null when nothing is known.
export function combineUsage(op: Side, outside: Side): CombinedUsage {
  const total = { tokens: op.tokens + outside.tokens, costUsd: Math.round((op.costUsd + outside.costUsd) * 10000) / 10000 };
  return { openpocket: op, outside, total, outsideShare: total.tokens > 0 ? outside.tokens / total.tokens : null };
}

export const outsideTokens = (d: OutsideDay): number => d.inputTokens + d.outputTokens + d.cacheReadTokens + d.cacheWriteTokens;
