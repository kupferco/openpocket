import { formatRef } from '../taskref.js';
import { pool } from '../db.js';
import { publish } from '../hub.js';
import { conflictLine, conflictType, type AiResolution, type ConflictCounts, type ConflictEvent, type ConflictResolution } from '../conflicts.js';

// One row per round of work on a task. History is built from these.

export type RoundKind = 'start' | 'followup' | 'steer' | 'staging' | 'prod' | 'stop' | 'close' | 'archive' | 'unarchive' | 'backlog' | 'kind' | 'conflict' | 'autopilot' | 'machine';
export type RoundOrigin = 'owner' | 'auto';
export type RoundOutcome = 'running' | 'done' | 'failed' | 'stopped' | 'deployed';
export interface RoundFile { path: string; add: number; del: number }

export interface Round {
  id: number;
  taskId: number;
  /** The per-project ref of the task (OP-12), what History shows. */
  taskRef: string;
  taskTitle: string;
  projectId: number;
  projectName: string;
  n: number;
  kind: RoundKind;
  origin: RoundOrigin;
  brief: string;
  summary: string | null;
  finalAnswer: string | null;
  outcome: RoundOutcome;
  detail: string | null;
  checks: string | null;
  previewUrl: string | null;
  files: RoundFile[] | null;
  runUrl: string | null;
  prUrl: string | null;
  conflict: ConflictEvent | null;
  // Where the run happened ("Ran on"), null for rounds that are not runs or older ones.
  machineName: string | null;
  // Which coding agent did the round (OP #535): claude or grok, its model, and why Claude ran when Grok was wanted.
  coder: string | null;
  coderModel: string | null;
  coderNote: string | null;
  // The Claude model of the run (OP #536): what the run reported, else what OpenPocket asked for; null for non-runs and older rounds.
  model: string | null;
  // Test cost of the round (OP #638): seconds, tests selected, tests in the suite; null when not reported.
  testSeconds: number | null;
  testsSelected: number | null;
  testsTotal: number | null;
  startedAt: string;
  endedAt: string | null;
}

interface Row {
  id: string; task_id: string; task_title: string; project_code?: string | null; project_number?: string | null; project_id: string; project_name: string; n: number;
  kind: RoundKind; origin: RoundOrigin; brief: string; summary: string | null; final_answer: string | null; outcome: RoundOutcome; detail: string | null;
  checks: string | null; preview_url: string | null; files: RoundFile[] | null; run_url: string | null;
  pr_url: string | null; conflict: ConflictEvent | null; machine_name: string | null; coder: string | null; coder_model: string | null; coder_note: string | null; model: string | null; test_seconds: number | null; tests_selected: number | null; tests_total: number | null; started_at: Date; ended_at: Date | null;
}

const map = (r: Row): Round => ({
  id: Number(r.id), taskId: Number(r.task_id), taskRef: formatRef(r.project_code, r.project_number ?? r.task_id), taskTitle: r.task_title, projectId: Number(r.project_id),
  projectName: r.project_name, n: r.n, kind: r.kind, origin: r.origin ?? 'owner', brief: r.brief, summary: r.summary, finalAnswer: r.final_answer, outcome: r.outcome,
  detail: r.detail, checks: r.checks, previewUrl: r.preview_url, files: r.files, runUrl: r.run_url,
  prUrl: r.pr_url, conflict: r.conflict, machineName: r.machine_name ?? null, coder: r.coder ?? null, coderModel: r.coder_model ?? null, coderNote: r.coder_note ?? null, model: r.model ?? null, testSeconds: r.test_seconds ?? null, testsSelected: r.tests_selected ?? null, testsTotal: r.tests_total ?? null, startedAt: r.started_at.toISOString(), endedAt: r.ended_at?.toISOString() ?? null,
});

export interface NewRound {
  taskId: number;
  kind: RoundKind;
  origin?: RoundOrigin;
  // For kind 'autopilot': what the engine did (send_back, rerun_checks, rerun_preview, approve, give_up).
  autoAction?: string;
  brief?: string;
  outcome?: RoundOutcome;
  detail?: string | null;
  runUrl?: string | null;
}

// Rounds that do work (a run), as opposed to deploys, stops and closes.
const WORK = `('start', 'followup', 'steer')`;

// Which coding agent does (or did) the latest work round (OP #535). Written at dispatch and again from the run's report,
// which knows whether Grok really ran or Claude took over. A null field leaves what is there. Never fails the caller.
export async function recordCoder(taskId: number, c: { coder: string; model?: string | null; note?: string | null }): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET coder = $2, coder_model = COALESCE($3, coder_model), coder_note = CASE WHEN $4::text IS NULL THEN coder_note ELSE NULLIF($4, '') END
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind IN ${WORK} ORDER BY n DESC LIMIT 1)`,
      [taskId, c.coder, c.model || null, c.note ?? null],
    );
    publish({ type: 'activity', projectId: 0, taskId });
  } catch (err) {
    console.error('recordCoder failed', err);
  }
}

// Never fails the caller: a missing history row must not fail a task.
export async function addRound(r: NewRound): Promise<void> {
  try {
    const done = r.outcome && r.outcome !== 'running';
    await pool.query(
      `INSERT INTO task_rounds (task_id, n, kind, brief, outcome, detail, run_url, ended_at, origin, auto_action, user_id)
       VALUES ($1, (SELECT COALESCE(MAX(n), 0) + 1 FROM task_rounds WHERE task_id = $1), $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() END, $8, $9, (SELECT user_id FROM tasks WHERE id = $1))`,
      [r.taskId, r.kind, r.brief ?? '', r.outcome ?? 'running', r.detail ?? null, r.runUrl ?? null, !!done, r.origin ?? 'owner', r.autoAction ?? null],
    );
    publish({ type: 'activity', projectId: 0, taskId: r.taskId });
  } catch (err) {
    console.error('addRound failed', err);
  }
}

const CONFLICT_WORDS: Record<ConflictResolution, string> = {
  open: 'Sent to a coding session to resolve.',
  mechanical: 'Merged without AI.',
  ai: 'Resolved by AI.',
  dani: 'Needed you to resolve it.',
};

// One conflict event for a task. While one is still open for the task no second is written.
// Never fails the caller.
export async function recordConflict(taskId: number, files: string[], resolution: ConflictResolution, ai?: AiResolution): Promise<void> {
  try {
    if (resolution === 'open') {
      const { rows } = await pool.query(`SELECT 1 FROM task_rounds WHERE task_id = $1 AND kind = 'conflict' AND conflict->>'resolution' = 'open' LIMIT 1`, [taskId]);
      if (rows.length) return;
    }
    if (resolution !== 'open' && !ai && (await settleConflict(taskId, resolution))) return; // the open event ends instead of a second one
    const ev: ConflictEvent = { files: files.slice(0, 50), type: conflictType(files), resolution, ...(ai ? { ai } : {}) };
    await pool.query(
      `INSERT INTO task_rounds (task_id, n, kind, brief, outcome, detail, conflict, ended_at)
       VALUES ($1, (SELECT COALESCE(MAX(n), 0) + 1 FROM task_rounds WHERE task_id = $1), 'conflict', $2, $3, $4, $5::jsonb, CASE WHEN $6 THEN now() END)`,
      [taskId, 'Conflict with the default branch', resolution === 'dani' ? 'failed' : resolution === 'open' ? 'running' : 'done', CONFLICT_WORDS[resolution], JSON.stringify(ev), resolution !== 'open'],
    );
    publish({ type: 'activity', projectId: 0, taskId });
  } catch (err) {
    console.error('recordConflict failed', err);
  }
}

// The task's open conflict event is settled: how it ended.
export async function settleConflict(taskId: number, resolution: Exclude<ConflictResolution, 'open'>): Promise<boolean> {
  try {
    const r = await pool.query(
      `UPDATE task_rounds SET conflict = jsonb_set(conflict, '{resolution}', to_jsonb($2::text)), outcome = $3, detail = $4, ended_at = now()
       WHERE task_id = $1 AND kind = 'conflict' AND conflict->>'resolution' = 'open'`,
      [taskId, resolution, resolution === 'dani' ? 'failed' : 'done', CONFLICT_WORDS[resolution]],
    );
    if (r.rowCount) publish({ type: 'activity', projectId: 0, taskId });
    return !!r.rowCount;
  } catch (err) {
    console.error('settleConflict failed', err);
    return false;
  }
}

// AI-resolved conflicts of one task: each adds risk points (risk.ts).
export async function aiConflictCount(taskId: number): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM task_rounds WHERE task_id = $1 AND kind = 'conflict' AND conflict->>'resolution' = 'ai'`, [taskId]);
  return Number(rows[0]?.n ?? 0);
}

// How many conflicts were recorded and how they ended, optionally for one project.
export async function conflictCounts(projectId?: number, userId?: number): Promise<ConflictCounts & { line: string }> {
  const { rows } = await pool.query<{ resolution: string; n: string }>(
    `SELECT r.conflict->>'resolution' AS resolution, count(*) AS n FROM task_rounds r JOIN tasks t ON t.id = r.task_id
     WHERE r.kind = 'conflict' AND ($1::bigint IS NULL OR t.project_id = $1) AND ($2::bigint IS NULL OR t.user_id = $2) GROUP BY 1`,
    [projectId ?? null, userId ?? null],
  );
  const c: ConflictCounts = { total: 0, mechanical: 0, ai: 0, dani: 0, open: 0 };
  for (const r of rows) {
    const k = r.resolution as keyof Omit<ConflictCounts, 'total'>;
    if (k in c) { c[k] += Number(r.n); c.total += Number(r.n); }
  }
  return { ...c, line: conflictLine(c) };
}

export interface RoundEnd {
  outcome: RoundOutcome;
  detail?: string | null;
  summary?: string | null;
  finalAnswer?: string | null;
  runUrl?: string | null;
  files?: RoundFile[] | null;
}

// Ends the task's latest round that is still running.
export async function finishRound(taskId: number, e: RoundEnd): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET outcome = $2, detail = $3, summary = COALESCE($4, summary), run_url = COALESCE($5, run_url),
         files = COALESCE($6::jsonb, files), final_answer = COALESCE($7, final_answer), ended_at = now()
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND outcome = 'running' ORDER BY n DESC LIMIT 1)`,
      [taskId, e.outcome, e.detail ?? null, e.summary || null, e.runUrl ?? null, e.files ? JSON.stringify(e.files) : null, e.finalAnswer || null],
    );
    publish({ type: 'activity', projectId: 0, taskId });
  } catch (err) {
    console.error('finishRound failed', err);
  }
}

// What the latest work round learned afterwards: its checks, preview and files.
export async function noteLatestWork(taskId: number, p: { checks?: string | null; previewUrl?: string | null; files?: RoundFile[] | null }): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET checks = COALESCE($2, checks), preview_url = COALESCE($3, preview_url), files = COALESCE($4::jsonb, files)
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind IN ${WORK} ORDER BY n DESC LIMIT 1)`,
      [taskId, p.checks ?? null, p.previewUrl ?? null, p.files ? JSON.stringify(p.files) : null],
    );
  } catch (err) {
    console.error('noteLatestWork failed', err);
  }
}

// A pipeline's report for the latest deploy round of that kind.
export async function finishDeploy(taskId: number, kind: 'staging' | 'prod', ok: boolean, runUrl: string, detail?: string): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET outcome = $3, detail = $4, run_url = $5, ended_at = now()
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind = $2 ORDER BY n DESC LIMIT 1)`,
      [taskId, kind, ok ? 'deployed' : 'failed', ok ? null : detail ?? 'The deploy pipeline failed', runUrl],
    );
    publish({ type: 'activity', projectId: 0, taskId });
  } catch (err) {
    console.error('finishDeploy failed', err);
  }
}

// The model OpenPocket asked for on the latest work round (OP #536); the run's own report wins when it arrives.
export async function recordRoundModel(taskId: number, model: string): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET model = $2
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind IN ('start','followup','steer') ORDER BY n DESC LIMIT 1)`,
      [taskId, model],
    );
  } catch (err) {
    console.error('recordRoundModel failed', err);
  }
}

export interface TestCost { seconds?: number | null; selected?: number | null; total?: number | null }

// What the tests of the task's latest work round cost (OP #638). Never fails the caller.
export async function recordTestCost(taskId: number, c: TestCost): Promise<void> {
  try {
    await pool.query(
      `UPDATE task_rounds SET test_seconds = COALESCE($2, test_seconds), tests_selected = COALESCE($3, tests_selected), tests_total = COALESCE($4, tests_total)
       WHERE id = (SELECT id FROM task_rounds WHERE task_id = $1 AND kind IN ${WORK} ORDER BY n DESC LIMIT 1)`,
      [taskId, c.seconds ?? null, c.selected ?? null, c.total ?? null],
    );
  } catch (err) {
    console.error('recordTestCost failed', err);
  }
}

export interface RoundFilter {
  projectId?: number;
  taskId?: number;
  q?: string;
  before?: number; // id of the last round shown; pages on (started_at, id)
  limit?: number;
  userId?: number;
}

const SELECT = `
  SELECT r.id, r.task_id, t.title AS task_title, p.code AS project_code, t.project_number, t.project_id, p.name AS project_name, r.n, r.kind, r.origin, r.brief, r.summary, r.final_answer,
         r.outcome, r.detail, r.checks, CASE WHEN t.state IN ('merged', 'closed') THEN NULL ELSE COALESCE(r.preview_url, CASE WHEN r.kind IN ${WORK} THEN t.preview_url END) END AS preview_url,
         r.files, r.run_url, t.pr_url, r.conflict, r.machine_name, r.coder, r.coder_model, r.coder_note,
         COALESCE((SELECT u.model FROM run_usage u WHERE u.round_id = r.id AND u.kind = 'session' AND u.model IS NOT NULL ORDER BY u.id DESC LIMIT 1), r.model) AS model,
         r.test_seconds, r.tests_selected, r.tests_total, r.started_at, r.ended_at
  FROM task_rounds r JOIN tasks t ON t.id = r.task_id JOIN projects p ON p.id = t.project_id`;

export function roundsQuery(f: RoundFilter): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (cond: string, v: unknown) => {
    params.push(v);
    where.push(cond.replace('?', `$${params.length}`));
  };
  if (f.userId !== undefined) add('t.user_id = ?', f.userId);
  if (f.projectId !== undefined) add('t.project_id = ?', f.projectId);
  if (f.taskId !== undefined) add('r.task_id = ?', f.taskId);
  if (f.before !== undefined) add('(r.started_at, r.id) < (SELECT started_at, id FROM task_rounds WHERE id = ?)', f.before);
  const q = f.q?.trim().replace(/^#/, '');
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
    const like = `$${params.length}`;
    params.push(/^\d+$/.test(q) ? Number(q) : -1);
    where.push(`(t.title ILIKE ${like} OR r.brief ILIKE ${like} OR r.summary ILIKE ${like} OR t.id = $${params.length})`);
  }
  params.push(Math.min(Math.max(f.limit ?? 50, 1), 200));
  const sql = `${SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY r.started_at DESC, r.id DESC LIMIT $${params.length}`;
  return { sql, params };
}

export async function listRounds(f: RoundFilter = {}): Promise<Round[]> {
  const { sql, params } = roundsQuery(f);
  const { rows } = await pool.query<Row>(sql, params);
  return rows.map(map);
}

// --- Backfill ----------------------------------------------------------------

// Follow-ups are appended to the plan under a dated heading.
const FOLLOW = /\n\n## Follow-up (\d{4}-\d\d-\d\d \d\d:\d\d)\n\n/;

export interface BackfillInput {
  state: string;
  plan: string;
  summary: string | null;
  lastNote: string | null;
  runUrl: string | null;
  checks: string | null;
  previewUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BackfillRound {
  kind: RoundKind; brief: string; summary: string | null; outcome: RoundOutcome; detail: string | null;
  checks: string | null; previewUrl: string | null; runUrl: string | null; startedAt: Date; endedAt: Date | null;
}

// Rounds that can be told from what was stored: the brief and each dated
// follow-up, plus one row for how the task ended or where it went. Summaries
// were not kept per round, so only the latest work round gets the task's.
export function backfillRounds(t: BackfillInput): BackfillRound[] {
  const parts = t.plan.split(FOLLOW);
  const out: BackfillRound[] = [{ kind: 'start', brief: parts[0]!.trim(), startedAt: t.createdAt } as BackfillRound];
  for (let i = 1; i < parts.length; i += 2) {
    out.push({ kind: 'followup', brief: (parts[i + 1] ?? '').trim(), startedAt: new Date(parts[i]!.replace(' ', 'T') + ':00Z') } as BackfillRound);
  }
  const live = t.state === 'queued' || t.state === 'working';
  const failed = t.state === 'failed';
  out.forEach((r, i) => {
    const last = i === out.length - 1;
    const next = out[i + 1]?.startedAt;
    r.summary = last ? t.summary : null;
    r.checks = last ? t.checks : null;
    r.previewUrl = last ? t.previewUrl : null;
    r.runUrl = last ? t.runUrl : null;
    r.detail = null;
    r.outcome = last ? (live ? 'running' : failed ? 'failed' : t.state === 'stopped' ? 'stopped' : 'done') : 'done';
    if (last && failed) r.detail = (t.lastNote ?? 'The run failed').split('\n')[0]!.slice(0, 120);
    r.endedAt = last ? (live ? null : t.updatedAt) : next ?? null;
  });
  if (t.state === 'on_staging') out.push({ kind: 'staging', brief: 'Deploy to staging', summary: null, outcome: 'deployed', detail: null, checks: null, previewUrl: null, runUrl: null, startedAt: t.updatedAt, endedAt: t.updatedAt });
  if (t.state === 'merged') out.push({ kind: 'prod', brief: 'Went live', summary: null, outcome: 'deployed', detail: null, checks: null, previewUrl: null, runUrl: null, startedAt: t.updatedAt, endedAt: t.updatedAt });
  if (t.state === 'closed') out.push({ kind: 'close', brief: 'Closed without merging', summary: null, outcome: 'stopped', detail: null, checks: null, previewUrl: null, runUrl: null, startedAt: t.updatedAt, endedAt: t.updatedAt });
  return out;
}

// Gives every task that has no rounds the ones that can be rebuilt. Safe to
// run on every start.
export async function backfillAllRounds(): Promise<number> {
  const { rows } = await pool.query<{
    id: string; state: string; plan: string; summary: string | null; last_note: string | null; run_url: string | null;
    checks: string | null; preview_url: string | null; created_at: Date; updated_at: Date;
  }>(`SELECT t.id, t.state, t.plan, t.summary, t.last_note, t.run_url, t.checks, t.preview_url, t.created_at, t.updated_at
      FROM tasks t WHERE NOT EXISTS (SELECT 1 FROM task_rounds r WHERE r.task_id = t.id)`);
  for (const t of rows) {
    const rounds = backfillRounds({
      state: t.state, plan: t.plan, summary: t.summary, lastNote: t.last_note, runUrl: t.run_url, checks: t.checks,
      previewUrl: t.preview_url, createdAt: t.created_at, updatedAt: t.updated_at,
    });
    for (const [i, r] of rounds.entries()) {
      await pool.query(
        `INSERT INTO task_rounds (task_id, n, kind, brief, summary, outcome, detail, checks, preview_url, run_url, started_at, ended_at, backfilled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE)`,
        [t.id, i + 1, r.kind, r.brief, r.summary, r.outcome, r.detail, r.checks, r.previewUrl, r.runUrl, r.startedAt, r.endedAt],
      );
    }
  }
  return rows.length;
}

// Files of each task's latest work round, for spotting tasks that overlap.
export async function latestFiles(taskIds: number[]): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query<{ task_id: number; files: RoundFile[] | null }>(
    `SELECT DISTINCT ON (task_id) task_id, files FROM task_rounds
     WHERE task_id = ANY($1) AND kind IN ${WORK} AND files IS NOT NULL ORDER BY task_id, n DESC`,
    [taskIds],
  );
  for (const r of rows) out.set(Number(r.task_id), (r.files ?? []).map((f) => f.path));
  return out;
}

// Work rounds of a task with their final answers, oldest first (task_details).
export async function finalAnswers(taskId: number): Promise<{ n: number; kind: RoundKind; outcome: RoundOutcome; finalAnswer: string | null }[]> {
  const { rows } = await pool.query<{ n: number; kind: RoundKind; outcome: RoundOutcome; final_answer: string | null }>(
    `SELECT n, kind, outcome, final_answer FROM task_rounds WHERE task_id = $1 AND kind IN ${WORK} ORDER BY n`,
    [taskId],
  );
  return rows.map((r) => ({ n: r.n, kind: r.kind, outcome: r.outcome, finalAnswer: r.final_answer }));
}

// Who started the task's latest work round (start, follow-up, steer). Owner when there is none.
export async function latestWorkOrigin(taskId: number): Promise<RoundOrigin> {
  try {
    const { rows } = await pool.query<{ origin: RoundOrigin }>(`SELECT origin FROM task_rounds WHERE task_id = $1 AND kind IN ${WORK} ORDER BY n DESC LIMIT 1`, [taskId]);
    return rows[0]?.origin === 'auto' ? 'auto' : 'owner';
  } catch (err) {
    console.error('latestWorkOrigin failed', err);
    return 'owner';
  }
}

// Lengths (ms) of recent finished coding rounds, for the stuck-run limits.
export async function recentRunDurations(limit = 200): Promise<number[]> {
  const { rows } = await pool.query(
    `SELECT EXTRACT(EPOCH FROM (ended_at - started_at)) * 1000 AS ms FROM task_rounds
     WHERE kind IN ('start', 'followup', 'steer') AND outcome = 'done' AND ended_at IS NOT NULL
     ORDER BY id DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => Number(r.ms));
}

// What autopilot did on a task since the owner last acted on it (a follow-up, steer or start by hand).
// The engine writes these rows and never resets them, so its limits cannot loop.
export async function autopilotCounts(taskId: number): Promise<{ sendBacks: number; checkReruns: number; previewReruns: number; gaveUp: boolean }> {
  const { rows } = await pool.query<{ a: string; c: string }>(
    `SELECT auto_action AS a, count(*) AS c FROM task_rounds
      WHERE task_id = $1 AND kind = 'autopilot'
        AND n > COALESCE((SELECT MAX(n) FROM task_rounds WHERE task_id = $1 AND origin = 'owner' AND kind IN ${WORK}), 0)
      GROUP BY auto_action`,
    [taskId],
  );
  const n = (a: string) => Number(rows.find((r) => r.a === a)?.c ?? 0);
  return { sendBacks: n('send_back'), checkReruns: n('rerun_checks'), previewReruns: n('rerun_preview'), gaveUp: n('give_up') > 0 };
}

// Automatic runs today (UTC), for one project and across all projects, for the daily caps.
export async function autopilotRunsToday(projectId: number): Promise<{ projectToday: number; totalToday: number }> {
  const { rows } = await pool.query<{ project: string; total: string }>(
    `SELECT count(*) FILTER (WHERE t.project_id = $1) AS project, count(*) AS total
       FROM task_rounds r JOIN tasks t ON t.id = r.task_id
      WHERE r.kind = 'autopilot' AND r.auto_action IN ('send_back', 'rerun_checks', 'rerun_preview')
        AND r.started_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [projectId],
  );
  return { projectToday: Number(rows[0]?.project ?? 0), totalToday: Number(rows[0]?.total ?? 0) };
}
