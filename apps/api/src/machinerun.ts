// Live progress for runs on the owner's own machines (OP #528). A GitHub run has its page and live log; a machine run
// gets the same here: the job row says where it runs, since when and in which phase, and holds the run log the agent
// streams (`POST /runner/jobs/:id/log`). The log stays after the run (30 days) and feeds "Find out what failed".
// The pure parts (steps of the progress bar, the failure read from a log, the log window) are tested in machinerun.test.ts.
import { idParam } from './taskref.js';
import { config } from './config.js';
import { pool } from './db.js';
import { coderText } from './coder.js';
import { tailLog } from './details.js';
import { redact } from './redact.js';
import { machineStatus, machineWaitText, type Machine } from './placement.js';
import type { RunProgress } from './runprogress.js';

// The newest part of a run log kept per job; the agent keeps the whole file on the machine.
export const LOG_KEEP = 512 * 1024;
// One append from the agent.
export const LOG_CHUNK_MAX = 256 * 1024;
export const LOG_KEEP_DAYS = 30;

// What the agent reports it is doing, in order.
export const PHASES = ['prepare', 'install', 'session', 'sync', 'push', 'preview', 'done'] as const;
export type Phase = (typeof PHASES)[number];
export const isPhase = (s: unknown): s is Phase => typeof s === 'string' && (PHASES as readonly string[]).includes(s);

const PHASE_LABEL: Record<Phase, string> = {
  prepare: 'Get the code',
  install: 'Install dependencies',
  session: 'Run Claude Code',
  sync: 'Sync with main',
  push: 'Push the branch',
  preview: 'Build the preview',
  done: 'Finish',
};
export const phaseLabel = (p: string | null): string => (isPhase(p) ? PHASE_LABEL[p] : 'Get the code');

export type MachineRunStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'lost';

export interface MachineRun {
  jobId: number;
  taskId: number;
  machineId: number;
  machineName: string;
  status: MachineRunStatus;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  phase: Phase | null;
  // success / failure / cancelled, from the agent's result; null while it runs.
  outcome: string | null;
  logBytes: number;
  logAt: string | null;
  // Where the live log is: /run-log?task=n&job=m on this OpenPocket.
  url: string;
}

interface Row {
  id: string; task_id: string; runner_id: string; name: string; status: string; created_at: Date; started_at: Date | null; finished_at: Date | null;
  phase: string | null; outcome: string | null; log_bytes: string; log_at: Date | null;
}

// The link names the task by its ref (OP-644) once it is known; the job id is the machine's own and stays.
export const runLogPath = (taskId: number, jobId: number): string => `/run-log?task=${idParam(taskId)}&job=${jobId}`;
export const runLogUrl = (taskId: number, jobId: number): string => `${(config.publicUrl || '').replace(/\/$/, '')}${runLogPath(taskId, jobId)}`;

// queued + a lease = running; the stored statuses otherwise.
export function runStatus(status: string): MachineRunStatus {
  if (status === 'leased') return 'running';
  return status === 'queued' || status === 'done' || status === 'cancelled' || status === 'lost' ? status : 'done';
}

const toRun = (r: Row): MachineRun => ({
  jobId: Number(r.id), taskId: Number(r.task_id), machineId: Number(r.runner_id), machineName: r.name, status: runStatus(r.status),
  queuedAt: r.created_at.toISOString(), startedAt: r.started_at?.toISOString() ?? null, finishedAt: r.finished_at?.toISOString() ?? null,
  phase: isPhase(r.phase) ? r.phase : null, outcome: r.outcome, logBytes: Number(r.log_bytes), logAt: r.log_at?.toISOString() ?? null,
  url: runLogUrl(Number(r.task_id), Number(r.id)),
});

const SELECT = `SELECT j.id, j.task_id, j.runner_id, r.name, j.status, j.created_at, j.started_at, j.finished_at, j.phase, j.outcome, j.log_bytes, j.log_at
  FROM runner_jobs j JOIN runners r ON r.id = j.runner_id`;

// The task's newest run on a machine (open or not), or null when it never ran on one.
export async function latestMachineRun(taskId: number): Promise<MachineRun | null> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE j.task_id = $1 ORDER BY j.id DESC LIMIT 1`, [taskId]);
  return rows[0] ? toRun(rows[0]) : null;
}

// The task's run that is queued on or running on a machine right now.
export async function openMachineRun(taskId: number): Promise<MachineRun | null> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE j.task_id = $1 AND j.status IN ('queued','leased') ORDER BY j.id DESC LIMIT 1`, [taskId]);
  return rows[0] ? toRun(rows[0]) : null;
}

export async function machineRunsOfTask(taskId: number, limit = 10): Promise<MachineRun[]> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE j.task_id = $1 ORDER BY j.id DESC LIMIT $2`, [taskId, limit]);
  return rows.map(toRun);
}

export async function machineRunById(taskId: number, jobId: number): Promise<MachineRun | null> {
  const { rows } = await pool.query<Row>(`${SELECT} WHERE j.task_id = $1 AND j.id = $2`, [taskId, jobId]);
  return rows[0] ? toRun(rows[0]) : null;
}

// Which machine each of these tasks runs on (or waits for) right now; a task not in the map runs on GitHub, if at all.
export async function openRunMachines(taskIds: number[]): Promise<Map<number, string>> {
  if (!taskIds.length) return new Map();
  const { rows } = await pool.query<{ task_id: string; name: string }>(
    `SELECT DISTINCT ON (j.task_id) j.task_id, r.name FROM runner_jobs j JOIN runners r ON r.id = j.runner_id
      WHERE j.task_id = ANY($1::bigint[]) AND j.status IN ('queued','leased') ORDER BY j.task_id, j.id DESC`, [taskIds]);
  return new Map(rows.map((r) => [Number(r.task_id), r.name]));
}

export interface CurrentRun { jobId: number; taskId: number; number: number; ref: string | null; title: string; projectName: string; status: MachineRunStatus; startedAt: string | null; queuedAt: string; phase: Phase | null; url: string }

// What each machine is doing now, for the Machines page: open jobs with their tasks.
export async function currentRunsByMachine(orgId: number): Promise<Map<number, CurrentRun[]>> {
  const { rows } = await pool.query<Row & { title: string; project_name: string; number: string | null; code: string | null }>(
    `SELECT j.id, j.task_id, j.runner_id, r.name, j.status, j.created_at, j.started_at, j.finished_at, j.phase, j.outcome, j.log_bytes, j.log_at,
            t.title, p.name AS project_name, t.project_number AS number, p.code
       FROM runner_jobs j JOIN runners r ON r.id = j.runner_id JOIN tasks t ON t.id = j.task_id JOIN projects p ON p.id = t.project_id
      WHERE r.org_id = $1 AND j.status IN ('queued','leased') ORDER BY j.id`, [orgId]);
  const out = new Map<number, CurrentRun[]>();
  for (const r of rows) {
    const run = toRun(r);
    const list = out.get(run.machineId) ?? [];
    list.push({ jobId: run.jobId, taskId: run.taskId, number: run.taskId, ref: r.code && r.number ? `${r.code}-${r.number}` : null, title: r.title, projectName: r.project_name, status: run.status, startedAt: run.startedAt, queuedAt: run.queuedAt, phase: run.phase, url: runLogPath(run.taskId, run.jobId) });
    out.set(run.machineId, list);
  }
  return out;
}

// ---- the log ----------------------------------------------------------------------------------------------------

// One chunk from the agent, redacted here whatever the agent did. Keeps the newest LOG_KEEP characters.
export async function appendLog(jobId: number, text: string, phase?: Phase | null): Promise<void> {
  const clean = redact(text.slice(0, LOG_CHUNK_MAX));
  await pool.query(
    `UPDATE runner_jobs SET log = right(log || $2, $3), log_bytes = log_bytes + length($2), log_at = now(), phase = COALESCE($4, phase) WHERE id = $1`,
    [jobId, clean, LOG_KEEP, phase ?? null],
  );
}

export async function setPhase(jobId: number, phase: Phase): Promise<void> {
  await pool.query('UPDATE runner_jobs SET phase = $2 WHERE id = $1', [jobId, phase]);
}

export async function setOutcome(jobId: number, outcome: string): Promise<void> {
  await pool.query('UPDATE runner_jobs SET outcome = $2 WHERE id = $1', [jobId, outcome.slice(0, 20)]);
}

// The part of a log a reader has not seen. `after` is how many characters of the whole log it already has
// (log_bytes of its last read); the stored text covers the last `text.length` of `total` characters.
export function logWindow(text: string, total: number, after: number | null): { text: string; from: number; to: number; cut: boolean } {
  const start = total - text.length;
  const want = after === null || !Number.isFinite(after) || after < 0 ? start : Math.min(after, total);
  const from = Math.max(want, start);
  return { text: text.slice(from - start), from, to: total, cut: from > (after ?? 0) && start > 0 };
}

// "Claude (claude-sonnet-4-5)", "Claude" when only the coder is known, or null when nothing is recorded for the run.
export function modelLabel(coder: string | null | undefined, model: string | null | undefined): string | null {
  const m = (model ?? '').trim();
  if (!coder && !m) return null;
  return coderText(coder || 'claude', m || null);
}

export async function readLog(taskId: number, jobId: number, after: number | null): Promise<{ run: MachineRun; text: string; from: number; to: number; cut: boolean; model: string | null } | null> {
  const run = await machineRunById(taskId, jobId);
  if (!run) return null;
  const { rows } = await pool.query<{ log: string; log_bytes: string; payload: { model?: unknown } | null }>('SELECT log, log_bytes, payload FROM runner_jobs WHERE id = $1', [jobId]);
  const r = rows[0]!;
  // The round that ran it: its reported model, else what was asked for (the job's own payload, then the round's).
  const rr = await pool.query<{ coder: string | null; model: string | null }>(
    `SELECT r.coder, COALESCE((SELECT u.model FROM run_usage u WHERE u.round_id = r.id AND u.kind = 'session' AND u.model IS NOT NULL ORDER BY u.id DESC LIMIT 1), r.coder_model, r.model) AS model
       FROM task_rounds r WHERE r.task_id = $1 AND r.started_at <= COALESCE($2::timestamptz, now()) AND r.kind <> 'conflict' ORDER BY r.started_at DESC, r.id DESC LIMIT 1`,
    [taskId, run.queuedAt]).catch(() => ({ rows: [] as { coder: string | null; model: string | null }[] }));
  const asked = typeof r.payload?.model === 'string' ? r.payload.model : null;
  const model = modelLabel(rr.rows[0]?.coder, rr.rows[0]?.model ?? asked) ?? modelLabel(null, asked);
  return { run, ...logWindow(r.log, Number(r.log_bytes), after), model };
}

export async function fullLog(jobId: number): Promise<string> {
  const { rows } = await pool.query<{ log: string }>('SELECT log FROM runner_jobs WHERE id = $1', [jobId]);
  return rows[0]?.log ?? '';
}

// Old logs go; the job rows stay (they are History's "Ran on").
export async function pruneLogs(): Promise<number> {
  const r = await pool.query(`UPDATE runner_jobs SET log = '' WHERE log <> '' AND finished_at < now() - ($1 || ' days')::interval`, [String(LOG_KEEP_DAYS)]);
  return r.rowCount ?? 0;
}

// ---- progress bar and failure -----------------------------------------------------------------------------------

// The progress bar of a machine run, shaped like a GitHub run's: one step per phase, the session pulsing.
export function machineProgress(run: Pick<MachineRun, 'status' | 'phase' | 'machineName' | 'startedAt'>, latest: string | null, now = Date.now()): RunProgress {
  const queued = run.status === 'queued';
  const shown: Phase[] = ['prepare', 'install', 'session', 'sync', 'push'];
  const at = queued ? -1 : Math.max(0, shown.indexOf((run.phase === 'preview' || run.phase === 'done' ? 'push' : run.phase ?? 'prepare') as Phase));
  const finished = run.phase === 'done' || run.status === 'done';
  const steps = [
    { name: `Wait for ${run.machineName}`, state: queued ? ('running' as const) : ('done' as const), seconds: null, job: run.machineName, coding: false },
    ...shown.map((p, i) => ({
      name: PHASE_LABEL[p],
      state: finished || i < at ? ('done' as const) : i === at ? ('running' as const) : ('todo' as const),
      seconds: null,
      job: run.machineName,
      coding: p === 'session',
    })),
  ];
  const idx = steps.findIndex((s) => s.state === 'running');
  const cur = idx >= 0 ? idx : steps.length - 1;
  const done = steps.filter((s) => s.state === 'done').length;
  const since = run.startedAt ? Math.max(0, Math.round((now - Date.parse(run.startedAt)) / 60000)) : null;
  const where = queued ? `waiting for ${run.machineName} to pick it up` : `on ${run.machineName}${since !== null ? `, started ${since < 1 ? 'just now' : `${since} min ago`}` : ''}`;
  const label = steps[cur]!.name;
  const indeterminate = steps[cur]!.coding && steps[cur]!.state === 'running';
  return {
    kind: 'coding', run: `Run on ${run.machineName}`, step: cur + 1, total: steps.length, done, label, indeterminate,
    latest: indeterminate ? latest : null, etaSeconds: null, steps,
    text: `Step ${cur + 1} of ${steps.length}: ${label} ${where}`,
    speech: `working on it ${where}, step ${cur + 1} of ${steps.length}`,
  };
}

// The failed step and key error line of a machine run, read from its log (the same reading as a GitHub job log).
export function failureFromLog(log: string, phase: string | null, machineName: string): { step: string; error: string } {
  const t = tailLog(log, 200);
  const marked = [...log.matchAll(/^(?:\S+\s+)?(?:ERROR|FAILED|error):\s*(.+)$/gm)].map((m) => m[1]!.trim()).filter(Boolean);
  const error = marked.at(-1) ?? t.errors.at(-1) ?? '';
  return { step: `${phaseLabel(phase)} (on ${machineName})`, error: error.slice(0, 500) };
}

// OP #774: tasks whose open run is on a machine that is offline, asleep or disabled, with the plain line to show instead of "Coding".
export async function offlineRunMachines(taskIds: number[], now = Date.now()): Promise<Map<number, string>> {
  if (!taskIds.length) return new Map();
  const { rows } = await pool.query<{ task_id: string; name: string; kind: Machine['kind']; disabled: boolean; capacity: number; last_seen_at: Date | null }>(
    `SELECT DISTINCT ON (j.task_id) j.task_id, r.name, r.kind, r.disabled, r.capacity, r.last_seen_at FROM runner_jobs j JOIN runners r ON r.id = j.runner_id
      WHERE j.task_id = ANY($1::bigint[]) AND j.status IN ('queued','leased') ORDER BY j.task_id, j.id DESC`, [taskIds]);
  const out = new Map<number, string>();
  for (const r of rows) {
    const text = machineWaitText(r.name, machineStatus({ kind: r.kind, disabled: r.disabled, capacity: r.capacity, lastSeenAt: r.last_seen_at ? r.last_seen_at.getTime() : null, running: 0 }, now));
    if (text) out.set(Number(r.task_id), text);
  }
  return out;
}
