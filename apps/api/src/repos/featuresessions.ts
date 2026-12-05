import { pool } from '../db.js';
import type { SessionState, StoredSession } from '../featuresession.js';

export async function getFeatureSession(releaseId: number, runnerId: number): Promise<StoredSession | null> {
  const { rows } = await pool.query('SELECT session_id, runner_id, state, last_context_tokens FROM feature_sessions WHERE release_id = $1 AND runner_id = $2', [releaseId, runnerId]);
  const r = rows[0];
  return r ? { sessionId: r.session_id, runnerId: Number(r.runner_id), state: r.state, lastContextTokens: r.last_context_tokens } : null;
}

/** Keeps the newest session id of the feature on that machine; `rounds` counts the runs that resumed it. */
export async function saveFeatureSession(releaseId: number, runnerId: number, sessionId: string, tokens: number, state: SessionState, resumed: boolean): Promise<void> {
  await pool.query(
    `INSERT INTO feature_sessions (release_id, runner_id, session_id, last_context_tokens, state) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (release_id, runner_id) DO UPDATE SET
       rounds = CASE WHEN $6 AND feature_sessions.session_id = EXCLUDED.session_id THEN feature_sessions.rounds + 1 ELSE 1 END,
       started_at = CASE WHEN feature_sessions.session_id = EXCLUDED.session_id THEN feature_sessions.started_at ELSE now() END,
       session_id = EXCLUDED.session_id, last_context_tokens = EXCLUDED.last_context_tokens, state = EXCLUDED.state, updated_at = now()`,
    [releaseId, runnerId, sessionId, tokens, state, resumed],
  );
}

export async function forgetFeatureSessions(runnerId: number): Promise<void> {
  await pool.query('DELETE FROM feature_sessions WHERE runner_id = $1', [runnerId]);
}

/** Another leased or running job of the same feature on this machine holds the session. */
export async function sessionBusy(releaseId: number, runnerId: number, exceptTaskId: number): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM runner_jobs j JOIN tasks t ON t.id = j.task_id
     WHERE j.runner_id = $1 AND j.status = 'leased' AND t.release_id = $2 AND j.task_id <> $3 LIMIT 1`,
    [runnerId, releaseId, exceptTaskId],
  );
  return rows.length > 0;
}

/** Tasks of the feature with the latest round summary, for the seed of a fresh session. */
export async function seedRows(releaseId: number): Promise<{ taskId: number; ref: string; title: string; state: string; summary: string | null }[]> {
  const { rows } = await pool.query(
    `SELECT t.id, p.code || '-' || COALESCE(t.project_number, t.id) AS ref, t.title, t.state, (SELECT summary FROM task_rounds r WHERE r.task_id = t.id AND r.summary IS NOT NULL ORDER BY r.n DESC LIMIT 1) AS summary
     FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.release_id = $1 ORDER BY t.id LIMIT 30`,
    [releaseId],
  );
  return rows.map((r) => ({ taskId: Number(r.id), ref: String(r.ref), title: r.title, state: r.state, summary: r.summary }));
}
