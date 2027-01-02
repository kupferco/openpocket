import { pool } from '../db.js';
import type { UsageEntry } from '../usage.js';
import { providerOf, usagePurpose } from '../usagetags.js';

// Where the task's latest run happened. A local machine's runs are billed by how it runs Claude (Q9); GitHub runs: null.
export async function machineBilling(taskId: number): Promise<{ machineId: number | null; billing: 'subscription' | 'api_key' | null }> {
  const { rows } = await pool.query<{ id: string; kind: string; auth_mode: string }>(
    `SELECT r.id, r.kind, r.auth_mode FROM tasks t JOIN runners r ON r.id = t.machine_id WHERE t.id = $1`, [taskId]);
  const r = rows[0];
  if (!r) return { machineId: null, billing: null };
  return { machineId: Number(r.id), billing: r.kind === 'local_agent' ? (r.auth_mode === 'api_key' ? 'api_key' : 'subscription') : null };
}

// One row per (run, kind): a report sent twice updates the row instead of counting twice.
// Never throws: usage must not fail a run's report.
export async function recordUsage(p: { taskId: number; projectId: number; runId: number | null; entries: UsageEntry[] }): Promise<void> {
  for (const u of p.entries) {
    try {
      const { machineId, billing: machineBill } = await machineBilling(p.taskId);
      // Grok is always paid by its xAI key, even on a machine whose Claude runs on a subscription.
      const billing = u.coder === 'grok' && machineBill ? 'api_key' : machineBill;
      const round = await pool.query(`SELECT id, kind, auto_action FROM task_rounds WHERE task_id = $1 AND kind <> 'conflict' ORDER BY n DESC LIMIT 1`, [p.taskId]);
      const t = await pool.query(`SELECT task_type, release_id, failure FROM tasks WHERE id = $1`, [p.taskId]);
      const purpose = usagePurpose({ entryKind: u.kind, taskType: t.rows[0]?.task_type ?? null, roundKind: round.rows[0]?.kind ?? null, autoAction: round.rows[0]?.auto_action ?? null, investigating: !!t.rows[0]?.failure?.investigating });
      const args = [p.taskId, round.rows[0]?.id ?? null, p.projectId, p.runId, u.kind, u.inputTokens ?? null, u.outputTokens ?? null, u.cacheReadTokens ?? null, u.cacheWriteTokens ?? null, u.costUsd ?? null, u.durationMs ?? null, u.apiMs ?? null, u.turns ?? null, u.model ?? null, machineId, billing, u.coder ?? 'claude', purpose, providerOf(u.coder), t.rows[0]?.release_id ?? null, t.rows[0]?.task_type ?? null];
      const cols = `(task_id, round_id, project_id, run_id, kind, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, duration_ms, api_ms, turns, model, machine_id, billing, coder, purpose, provider, release_id, task_type)`;
      const vals = `($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`;
      if (p.runId != null) {
        await pool.query(
          `INSERT INTO run_usage ${cols} VALUES ${vals}
           ON CONFLICT (run_id, kind) DO UPDATE SET input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens,
             cache_read_tokens = EXCLUDED.cache_read_tokens, cache_write_tokens = EXCLUDED.cache_write_tokens, cost_usd = EXCLUDED.cost_usd,
             duration_ms = EXCLUDED.duration_ms, api_ms = EXCLUDED.api_ms, turns = EXCLUDED.turns, model = EXCLUDED.model,
             machine_id = EXCLUDED.machine_id, billing = EXCLUDED.billing, coder = EXCLUDED.coder,
             purpose = EXCLUDED.purpose, provider = EXCLUDED.provider, release_id = EXCLUDED.release_id, task_type = EXCLUDED.task_type`,
          args,
        );
      } else {
        await pool.query(`INSERT INTO run_usage ${cols} VALUES ${vals}`, args);
      }
    } catch (err) {
      console.error('recordUsage failed', err);
    }
  }
}

// The one owner rule: a user's usage is the runs of the projects they own. Undefined = everyone (single mode, background jobs).
const ownedBy = (n: number): string => `($${n}::bigint IS NULL OR project_id IN (SELECT id FROM projects WHERE user_id = $${n}))`;

export interface UsageRow { runs: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number; durationMs: number }

// usageTotals: what #324's monthly summary and the later usage page read. `since` is inclusive.
export async function usageTotals(p: { since: Date; until?: Date; projectId?: number; taskId?: number; userId?: number }): Promise<UsageRow> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS runs, COALESCE(sum(input_tokens),0) AS i, COALESCE(sum(output_tokens),0) AS o, COALESCE(sum(cache_read_tokens),0) AS cr,
            COALESCE(sum(cache_write_tokens),0) AS cw, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c, COALESCE(sum(duration_ms),0) AS d
     FROM run_usage WHERE recorded_at >= $1 AND recorded_at < $2 AND ($3::int IS NULL OR project_id = $3) AND ($4::int IS NULL OR task_id = $4) AND ${ownedBy(5)}`,
    [p.since, p.until ?? new Date(Date.now() + 86400000), p.projectId ?? null, p.taskId ?? null, p.userId ?? null],
  );
  const r = rows[0];
  return { runs: r.runs, inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), costUsd: Number(r.c), durationMs: Number(r.d) };
}

export async function getMonthlyLimit(): Promise<number> {
  const { rows } = await pool.query(`SELECT monthly_limit_usd FROM usage_settings WHERE id = 1`);
  return rows[0] ? Number(rows[0].monthly_limit_usd) : 100;
}

export async function setMonthlyLimit(usd: number): Promise<void> {
  await pool.query(`INSERT INTO usage_settings (id, monthly_limit_usd) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET monthly_limit_usd = $1, updated_at = now()`, [usd]);
}

// True the first time a key is seen: the caller sends the notification only then.
export async function claimAlert(key: string): Promise<boolean> {
  const r = await pool.query(`INSERT INTO usage_alerts (key) VALUES ($1) ON CONFLICT (key) DO NOTHING`, [key]);
  return (r.rowCount ?? 0) > 0;
}

// A raised limit lets the same warnings fire again at the new level.
export async function forgetMoneyAlerts(period: string): Promise<void> {
  await pool.query(`DELETE FROM usage_alerts WHERE key LIKE $1`, [`money:${period}:%`]);
}

export interface UsageDay { day: string; projectId: number; costUsd: number }
// Cost per day and project since a date, for the bar chart.
export async function usageByDay(since: Date, userId?: number): Promise<UsageDay[]> {
  const { rows } = await pool.query(
    `SELECT to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, project_id, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c
     FROM run_usage WHERE recorded_at >= $1 AND ${ownedBy(2)} GROUP BY 1, 2 ORDER BY 1`, [since, userId ?? null]);
  return rows.map((r) => ({ day: r.day, projectId: Number(r.project_id), costUsd: Number(r.c) }));
}

export interface UsageGroup extends UsageRow { id: number }
// Totals per task or per project since a date, biggest cost first.
export async function usageGrouped(by: 'task' | 'project', since: Date, limit = 500, userId?: number): Promise<UsageGroup[]> {
  const col = by === 'task' ? 'task_id' : 'project_id';
  const { rows } = await pool.query(
    `SELECT ${col} AS id, count(*)::int AS runs, COALESCE(sum(input_tokens),0) AS i, COALESCE(sum(output_tokens),0) AS o, COALESCE(sum(cache_read_tokens),0) AS cr,
            COALESCE(sum(cache_write_tokens),0) AS cw, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c, COALESCE(sum(duration_ms),0) AS d
     FROM run_usage WHERE recorded_at >= $1 AND ${ownedBy(3)} GROUP BY ${col} ORDER BY c DESC LIMIT $2`, [since, limit, userId ?? null]);
  return rows.map((r) => ({ id: Number(r.id), runs: r.runs, inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), costUsd: Number(r.c), durationMs: Number(r.d) }));
}

export interface MachineUsage extends UsageRow { machineId: number | null; billing: 'subscription' | 'api_key' | null }
// Totals per machine since a date (null machine = GitHub Actions). Subscription rows carry no dollars (Q9).
export async function usageByMachine(since: Date, userId?: number): Promise<MachineUsage[]> {
  const { rows } = await pool.query(
    `SELECT machine_id, billing, count(*)::int AS runs, COALESCE(sum(input_tokens),0) AS i, COALESCE(sum(output_tokens),0) AS o, COALESCE(sum(cache_read_tokens),0) AS cr,
            COALESCE(sum(cache_write_tokens),0) AS cw, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c, COALESCE(sum(duration_ms),0) AS d
     FROM run_usage WHERE recorded_at >= $1 AND ${ownedBy(2)} GROUP BY machine_id, billing ORDER BY c DESC, runs DESC`, [since, userId ?? null]);
  return rows.map((r) => ({ machineId: r.machine_id == null ? null : Number(r.machine_id), billing: (r.billing ?? null) as MachineUsage['billing'], runs: r.runs, inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), costUsd: Number(r.c), durationMs: Number(r.d) }));
}

export interface CoderUsage extends UsageRow { coder: string; model: string | null }
// Totals per coding agent and model since a date (OP #535). Rows from before the column count as Claude.
export async function usageByCoder(since: Date, userId?: number): Promise<CoderUsage[]> {
  const { rows } = await pool.query(
    `SELECT COALESCE(coder, 'claude') AS coder, model, count(*)::int AS runs, COALESCE(sum(input_tokens),0) AS i, COALESCE(sum(output_tokens),0) AS o, COALESCE(sum(cache_read_tokens),0) AS cr,
            COALESCE(sum(cache_write_tokens),0) AS cw, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c, COALESCE(sum(duration_ms),0) AS d
     FROM run_usage WHERE recorded_at >= $1 AND ${ownedBy(2)} GROUP BY 1, 2 ORDER BY c DESC, runs DESC`, [since, userId ?? null]);
  return rows.map((r) => ({ coder: String(r.coder), model: r.model ?? null, runs: r.runs, inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), costUsd: Number(r.c), durationMs: Number(r.d) }));
}

export interface ModelUsage extends UsageRow { model: string | null }
// Totals per reported model since a date (OP #536), most runs first; null = the run did not say.
export async function usageByModel(since: Date, userId?: number): Promise<ModelUsage[]> {
  const { rows } = await pool.query(
    `SELECT model, count(*)::int AS runs, COALESCE(sum(input_tokens),0) AS i, COALESCE(sum(output_tokens),0) AS o, COALESCE(sum(cache_read_tokens),0) AS cr,
            COALESCE(sum(cache_write_tokens),0) AS cw, COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c, COALESCE(sum(duration_ms),0) AS d
     FROM run_usage WHERE recorded_at >= $1 AND kind = 'session' AND ${ownedBy(2)} GROUP BY model ORDER BY runs DESC, c DESC`, [since, userId ?? null]);
  return rows.map((r) => ({ model: r.model ?? null, runs: r.runs, inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), costUsd: Number(r.c), durationMs: Number(r.d) }));
}

export interface TaggedUsage { key: string; runs: number; tokens: number; costUsd: number }

// Recorded usage grouped by what the run was for (purpose), provider, task type or feature, since a date. Subscription dollars are not counted (as in usageTotals).
export async function usageByTag(by: 'purpose' | 'provider' | 'task_type' | 'release_id', since: Date, until: Date = new Date(Date.now() + 86400000)): Promise<TaggedUsage[]> {
  const col = { purpose: 'purpose', provider: 'provider', task_type: 'task_type', release_id: 'release_id' }[by];
  const { rows } = await pool.query(
    `SELECT COALESCE(${col}::text, 'untagged') AS k, count(*)::int AS runs,
            COALESCE(sum(COALESCE(input_tokens,0) + COALESCE(output_tokens,0) + COALESCE(cache_read_tokens,0) + COALESCE(cache_write_tokens,0)),0) AS t,
            COALESCE(sum(cost_usd) FILTER (WHERE billing IS DISTINCT FROM 'subscription'),0) AS c
     FROM run_usage WHERE recorded_at >= $1 AND recorded_at < $2 GROUP BY 1 ORDER BY t DESC`, [since, until]);
  return rows.map((r) => ({ key: r.k, runs: r.runs, tokens: Number(r.t), costUsd: Number(r.c) }));
}
