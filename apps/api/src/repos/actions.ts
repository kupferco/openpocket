import { pool } from '../db.js';
import { JOB_KINDS, type JobKind } from '../actionsbilling.js';
import { type LedgerJob } from '../actionsledger.js';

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
export async function actionsBreakdown(since: Date, until: Date = new Date(Date.now() + 86400000), userId?: number): Promise<ActionsBreakdown> {
  const { rows } = await pool.query(
    `SELECT project_id, kind, count(*)::int AS runs, sum(ubuntu_ms + windows_ms + macos_ms) AS ms, sum(cost_usd) AS usd
     FROM actions_runs WHERE run_started_at >= $1 AND run_started_at < $2 AND ($3::bigint IS NULL OR project_id IN (SELECT id FROM projects WHERE user_id = $3)) GROUP BY project_id, kind`,
    [since, until, userId ?? null],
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

// Actions ledger (actionsledger.ts): one row per job; a job seen twice is the same row (a rerun has new job ids).
export async function recordLedgerJobs(jobs: LedgerJob[]): Promise<void> {
  for (const j of jobs) {
    await pool.query(
      `INSERT INTO actions_jobs (job_id, run_id, project_id, workflow, job_name, event, branch, pr_number, task_id, release_id, started_at, finished_at, conclusion, minutes, runner, why)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (job_id) DO UPDATE SET conclusion = EXCLUDED.conclusion, finished_at = EXCLUDED.finished_at, minutes = EXCLUDED.minutes`,
      [j.jobId, j.runId, j.projectId, j.workflow, j.jobName, j.event, j.branch, j.prNumber, j.taskId, j.releaseId, j.startedAt, j.finishedAt, j.conclusion, j.minutes, j.runner, j.why],
    );
  }
}

export async function ledgerRunIds(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const { rows } = await pool.query('SELECT DISTINCT run_id FROM actions_jobs WHERE run_id = ANY($1::bigint[])', [ids]);
  return new Set(rows.map((r) => Number(r.run_id)));
}

export interface LedgerBaseline {
  since: string; jobs: number; minutes: number; wastedMinutes: number;
  byWorkflowJob: { workflow: string; job: string; jobs: number; minutes: number; wastedMinutes: number }[];
  byWhy: { why: string; jobs: number; minutes: number }[];
  byTask: { taskId: number; jobs: number; minutes: number }[];
  byFeature: { releaseId: number; jobs: number; minutes: number }[];
}

// The baseline: what the ledger holds since a date, by workflow and job, reason, task and feature (top 20 of the last two).
export async function ledgerBaseline(since: Date, projectId: number | null = null): Promise<LedgerBaseline> {
  const where = 'started_at >= $1 AND ($2::bigint IS NULL OR project_id = $2)';
  const a = [since, projectId];
  const [wj, why, task, feat] = await Promise.all([
    pool.query(`SELECT workflow, job_name, count(*)::int AS jobs, sum(minutes)::int AS minutes, COALESCE(sum(minutes) FILTER (WHERE conclusion IN ('cancelled','failure','timed_out')),0)::int AS wasted FROM actions_jobs WHERE ${where} GROUP BY 1,2 ORDER BY minutes DESC`, a),
    pool.query(`SELECT why, count(*)::int AS jobs, sum(minutes)::int AS minutes FROM actions_jobs WHERE ${where} GROUP BY 1 ORDER BY minutes DESC`, a),
    pool.query(`SELECT task_id, count(*)::int AS jobs, sum(minutes)::int AS minutes FROM actions_jobs WHERE ${where} AND task_id IS NOT NULL GROUP BY 1 ORDER BY minutes DESC LIMIT 20`, a),
    pool.query(`SELECT release_id, count(*)::int AS jobs, sum(minutes)::int AS minutes FROM actions_jobs WHERE ${where} AND release_id IS NOT NULL GROUP BY 1 ORDER BY minutes DESC LIMIT 20`, a),
  ]);
  const byWorkflowJob = wj.rows.map((r) => ({ workflow: r.workflow, job: r.job_name, jobs: r.jobs, minutes: r.minutes, wastedMinutes: r.wasted }));
  return {
    since: since.toISOString(),
    jobs: byWorkflowJob.reduce((s, r) => s + r.jobs, 0), minutes: byWorkflowJob.reduce((s, r) => s + r.minutes, 0), wastedMinutes: byWorkflowJob.reduce((s, r) => s + r.wastedMinutes, 0),
    byWorkflowJob,
    byWhy: why.rows.map((r) => ({ why: r.why, jobs: r.jobs, minutes: r.minutes })),
    byTask: task.rows.map((r) => ({ taskId: Number(r.task_id), jobs: r.jobs, minutes: r.minutes })),
    byFeature: feat.rows.map((r) => ({ releaseId: Number(r.release_id), jobs: r.jobs, minutes: r.minutes })),
  };
}
