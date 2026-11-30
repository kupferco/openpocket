import { pool } from '../db.js';
import { JOB_KINDS, type JobKind } from '../actionsbilling.js';

export interface ActionsRunRow {
  runId: number; projectId: number; taskId: number | null; workflow: string; kind: JobKind; event: string | null;
  ubuntuMs: number; windowsMs: number; macosMs: number; costUsd: number; startedAt: string | null;
}

export async function knownRunIds(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const { rows } = await pool.query('SELECT run_id FROM actions_runs WHERE run_id = ANY($1::bigint[])', [ids]);
  return new Set(rows.map((r) => Number(r.run_id)));
}

// One row per run: a run seen twice is the same row. Also puts the run's billable time on the usage record of its task run.
export async function recordActionsRun(r: ActionsRunRow): Promise<void> {
  await pool.query(
    `INSERT INTO actions_runs (run_id, project_id, task_id, workflow, kind, event, ubuntu_ms, windows_ms, macos_ms, cost_usd, run_started_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (run_id) DO NOTHING`,
    [r.runId, r.projectId, r.taskId, r.workflow, r.kind, r.event, r.ubuntuMs, r.windowsMs, r.macosMs, r.costUsd, r.startedAt],
  );
  await pool.query('UPDATE run_usage SET actions_billable_ms = $2 WHERE run_id = $1', [r.runId, r.ubuntuMs + r.windowsMs + r.macosMs]);
}

export interface ActionsBreakdown {
  recordedMinutes: number;
  recordedUsd: number;
  byKind: { kind: JobKind; runs: number; minutes: number; usd: number }[];
  byProject: { projectId: number; runs: number; minutes: number; usd: number; byKind: Partial<Record<JobKind, number>> }[];
}

const mins = (ms: unknown) => Math.round((Number(ms) / 60000) * 10) / 10;

// Recorded run minutes since a date (inclusive), per kind and per project (minutes by kind inside each project).
export async function actionsBreakdown(since: Date, until: Date = new Date(Date.now() + 86400000)): Promise<ActionsBreakdown> {
  const { rows } = await pool.query(
    `SELECT project_id, kind, count(*)::int AS runs, sum(ubuntu_ms + windows_ms + macos_ms) AS ms, sum(cost_usd) AS usd
     FROM actions_runs WHERE run_started_at >= $1 AND run_started_at < $2 GROUP BY project_id, kind`,
    [since, until],
  );
  const kinds = new Map<JobKind, { runs: number; ms: number; usd: number }>();
  const projects = new Map<number, { runs: number; ms: number; usd: number; byKind: Partial<Record<JobKind, number>> }>();
  for (const r of rows) {
    const kind = (JOB_KINDS as readonly string[]).includes(r.kind) ? (r.kind as JobKind) : 'other';
    const k = kinds.get(kind) ?? { runs: 0, ms: 0, usd: 0 };
    k.runs += r.runs; k.ms += Number(r.ms); k.usd += Number(r.usd); kinds.set(kind, k);
    const pid = Number(r.project_id);
    const p = projects.get(pid) ?? { runs: 0, ms: 0, usd: 0, byKind: {} };
    p.runs += r.runs; p.ms += Number(r.ms); p.usd += Number(r.usd);
    p.byKind[kind] = (p.byKind[kind] ?? 0) + mins(r.ms);
    projects.set(pid, p);
  }
  const byKind = [...kinds].map(([kind, v]) => ({ kind, runs: v.runs, minutes: mins(v.ms), usd: Math.round(v.usd * 100) / 100 })).sort((a, b) => b.usd - a.usd);
  const byProject = [...projects].map(([projectId, v]) => ({ projectId, runs: v.runs, minutes: mins(v.ms), usd: Math.round(v.usd * 100) / 100, byKind: v.byKind })).sort((a, b) => b.usd - a.usd);
  return { recordedMinutes: byKind.reduce((s, k) => s + k.minutes, 0), recordedUsd: Math.round(byKind.reduce((s, k) => s + k.usd, 0) * 100) / 100, byKind, byProject };
}

// Minutes per task, for the task usage line (part 3).
export async function actionsForTask(taskId: number): Promise<{ runs: number; minutes: number }> {
  const { rows } = await pool.query('SELECT count(*)::int AS runs, COALESCE(sum(ubuntu_ms + windows_ms + macos_ms),0) AS ms FROM actions_runs WHERE task_id = $1', [taskId]);
  return { runs: rows[0].runs, minutes: mins(rows[0].ms) };
}

export interface CostSnapshot { provider: string; projectId: number; period: string; amountUsd: number | null; source: 'api' | 'estimate' | 'unavailable'; note: string | null }

export async function saveCostSnapshot(c: CostSnapshot): Promise<void> {
  await pool.query(
    `INSERT INTO cost_snapshots (provider, project_id, period, amount_usd, source, note) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (provider, project_id, period) DO UPDATE SET amount_usd = EXCLUDED.amount_usd, source = EXCLUDED.source, note = EXCLUDED.note, recorded_at = now()`,
    [c.provider, c.projectId, c.period, c.amountUsd, c.source, c.note],
  );
}

export async function costSnapshots(period: string): Promise<CostSnapshot[]> {
  const { rows } = await pool.query('SELECT provider, project_id, period, amount_usd, source, note FROM cost_snapshots WHERE period = $1 ORDER BY provider, project_id', [period]);
  return rows.map((r) => ({ provider: r.provider, projectId: Number(r.project_id), period: r.period, amountUsd: r.amount_usd == null ? null : Number(r.amount_usd), source: r.source, note: r.note }));
}
