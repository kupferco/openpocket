import { pool } from '../db.js';
import { type OutsideDay } from '../ccusage.js';

export async function saveOutsideUsage(source: string, days: OutsideDay[]): Promise<number> {
  for (const d of days) {
    await pool.query(
      `INSERT INTO outside_usage (source, day, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, models)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (source, day) DO UPDATE SET input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens,
         cache_read_tokens = EXCLUDED.cache_read_tokens, cache_write_tokens = EXCLUDED.cache_write_tokens, cost_usd = EXCLUDED.cost_usd, models = EXCLUDED.models, recorded_at = now()`,
      [source, d.day, d.inputTokens, d.outputTokens, d.cacheReadTokens, d.cacheWriteTokens, d.costUsd, d.models],
    );
  }
  return days.length;
}

export async function outsideSince(since: Date): Promise<{ tokens: number; costUsd: number }> {
  const { rows } = await pool.query(
    `SELECT COALESCE(sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens),0) AS t, COALESCE(sum(cost_usd),0) AS c FROM outside_usage WHERE day >= $1::date`, [since]);
  return { tokens: Number(rows[0].t), costUsd: Number(rows[0].c) };
}
