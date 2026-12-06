// Feature sessions (OP #721): the database side of featuresession.ts. What a job carries (`featureId`, `session`) and what the
// machine's result writes back. Best effort everywhere: a failure here costs one cold start, never a run.
import { buildSeed, cleanReport, limitsFrom, sessionPlan, stateAfter, resumedHeader, type SessionMode } from './featuresession.js';
import { getFeatureSession, saveFeatureSession, seedRows, sessionBusy } from './repos/featuresessions.js';
import { refOrId } from './taskref.js';
import { pool } from './db.js';
import { getSettings } from './repos/settings.js';
import { releaseOfTask } from './repos/releases.js';

export interface JobSession { mode: SessionMode; id?: string; seed?: string; keep: boolean; reason: string; header: string }

/** The payload part of a machine job: the feature and what to do with its session. Empty when the task has no feature. */
export async function sessionPayload(task: { id: number; ref?: string | null; branch: string; baseBranch?: string | null }, runnerId: number, settings: Record<string, unknown>, defaultBranch: string): Promise<{ featureId?: number; session?: JobSession }> {
  try {
    const feature = await releaseOfTask(task.id);
    if (!feature) return {};
    const [stored, busy, rows] = await Promise.all([getFeatureSession(feature.id, runnerId), sessionBusy(feature.id, runnerId, task.id), seedRows(feature.id)]);
    const ref = refOrId(task);
    const seed = buildSeed({ number: feature.number, title: feature.title }, rows.map((r) => ({ ref: r.ref, title: r.title, state: r.state, summary: r.summary })), { thisTask: ref });
    const plan = sessionPlan({ stored, runnerId, busy, seed }, limitsFrom(settings));
    const header = resumedHeader({ ref, branch: task.branch, base: task.baseBranch || defaultBranch });
    return { featureId: feature.id, session: { ...plan, header } };
  } catch (err) {
    console.error(`feature session of task ${task.id}`, (err as Error).message);
    return {};
  }
}

/** The machine's result: the session id and the size of its context. Written only for a run that was meant to keep it (the job says). */
export async function recordSessionReport(jobId: number, taskId: number, runnerId: number, raw: unknown): Promise<void> {
  const report = cleanReport(raw);
  if (!report) return;
  try {
    const feature = await releaseOfTask(taskId);
    if (!feature) return;
    const { rows } = await pool.query<{ keep: boolean | null }>(`SELECT (payload->'session'->>'keep')::boolean AS keep FROM runner_jobs WHERE id = $1`, [jobId]);
    if (rows[0]?.keep === false) return;
    const settings = (await getSettings(feature.projectId)) ?? {};
    await saveFeatureSession(feature.id, runnerId, report.id, report.contextTokens, stateAfter(report.contextTokens, limitsFrom(settings)), report.resumed);
  } catch (err) { console.error(`feature session report of task ${taskId}`, (err as Error).message); }
}

