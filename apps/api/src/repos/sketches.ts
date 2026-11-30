import { pool } from '../db.js';
import type { SketchKind, SketchState } from '../sketchrules.js';

export interface Artifact { name: string; key: string; contentType: string; bytes: number }
export interface SketchVersion { sketchId: string; version: number; instruction: string; source: string; artifacts: Artifact[]; createdAt: string }
export interface Sketch {
  id: string; userId: number; projectId: number; kind: SketchKind; title: string; brief: string; state: SketchState;
  currentVersion: number; keptVersion: number | null; taskId: number | null;
  createdAt: string; lastActivityAt: string; keptAt: string | null; expiryNoticeAt: string | null; draftBranch: string | null; before: string;
}

interface Row {
  id: string; user_id: string; project_id: string; kind: string; title: string; brief: string; state: string;
  current_version: number; kept_version: number | null; task_id: string | null;
  created_at: Date; last_activity_at: Date; kept_at: Date | null; expiry_notice_at: Date | null; draft_branch: string | null; before_text: string;
}
const COLS = 'id, user_id, project_id, kind, title, brief, state, current_version, kept_version, task_id, created_at, last_activity_at, kept_at, expiry_notice_at, draft_branch, before_text';
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const map = (r: Row): Sketch => ({
  id: r.id, userId: Number(r.user_id), projectId: Number(r.project_id), kind: r.kind as SketchKind, title: r.title, brief: r.brief,
  state: r.state as SketchState, currentVersion: r.current_version, keptVersion: r.kept_version,
  taskId: r.task_id ? Number(r.task_id) : null, createdAt: r.created_at.toISOString(), lastActivityAt: r.last_activity_at.toISOString(),
  keptAt: iso(r.kept_at), expiryNoticeAt: iso(r.expiry_notice_at), draftBranch: r.draft_branch, before: r.before_text,
});

export async function insertSketch(s: { id: string; projectId: number; kind: SketchKind; title: string; brief: string; before?: string; userId?: number }): Promise<Sketch> {
  const { rows } = await pool.query<Row>(
    `INSERT INTO sketches (id, user_id, project_id, kind, title, brief, before_text) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLS}`,
    [s.id, s.userId ?? 1, s.projectId, s.kind, s.title, s.brief, s.before ?? ''],
  );
  return map(rows[0]!);
}

export async function getSketch(id: string): Promise<Sketch | null> {
  const { rows } = await pool.query<Row>(`SELECT ${COLS} FROM sketches WHERE id = $1 AND state <> 'discarded'`, [id]);
  return rows[0] ? map(rows[0]) : null;
}

export async function listSketchRows(projectId?: number): Promise<Sketch[]> {
  const { rows } = await pool.query<Row>(
    `SELECT ${COLS} FROM sketches WHERE state IN ('open', 'kept') AND ($1::bigint IS NULL OR project_id = $1) ORDER BY last_activity_at DESC LIMIT 100`,
    [projectId ?? null],
  );
  return rows.map(map);
}

export async function allSketchesForSweep(): Promise<Sketch[]> {
  const { rows } = await pool.query<Row>(`SELECT ${COLS} FROM sketches WHERE state IN ('open', 'kept')`);
  return rows.map(map);
}

// Next version number is taken in one statement so two revisions at once can't share a number.
export async function addVersion(sketchId: string, instruction: string, source: string, artifacts: Artifact[]): Promise<number> {
  const { rows } = await pool.query<{ current_version: number }>(
    `UPDATE sketches SET current_version = current_version + 1, last_activity_at = now() WHERE id = $1 AND state IN ('open', 'kept') RETURNING current_version`,
    [sketchId],
  );
  if (!rows[0]) throw new Error('Sketch not found');
  const v = rows[0].current_version;
  await pool.query(`INSERT INTO sketch_versions (sketch_id, version, instruction, source, artifacts) VALUES ($1, $2, $3, $4, $5)`, [sketchId, v, instruction, source, JSON.stringify(artifacts)]);
  return v;
}

export async function getVersion(sketchId: string, version: number): Promise<SketchVersion | null> {
  const { rows } = await pool.query(
    `SELECT sketch_id, version, instruction, source, artifacts, created_at FROM sketch_versions WHERE sketch_id = $1 AND version = $2`,
    [sketchId, version],
  );
  const r = rows[0];
  return r ? { sketchId: r.sketch_id, version: r.version, instruction: r.instruction, source: r.source, artifacts: r.artifacts, createdAt: r.created_at.toISOString() } : null;
}

export async function versionArtifacts(sketchId: string): Promise<Artifact[]> {
  const { rows } = await pool.query<{ artifacts: Artifact[] }>(`SELECT artifacts FROM sketch_versions WHERE sketch_id = $1`, [sketchId]);
  return rows.flatMap((r) => r.artifacts);
}

export async function versionNumbers(sketchId: string): Promise<number[]> {
  const { rows } = await pool.query<{ version: number }>(`SELECT version FROM sketch_versions WHERE sketch_id = $1 ORDER BY version`, [sketchId]);
  return rows.map((r) => r.version);
}

export async function setSketchState(id: string, state: SketchState, extra: { keptVersion?: number; taskId?: number; draftBranch?: string } = {}): Promise<void> {
  await pool.query(
    `UPDATE sketches SET state = $2, last_activity_at = now(),
       kept_version = COALESCE($3, kept_version), task_id = COALESCE($4, task_id), draft_branch = COALESCE($5, draft_branch),
       kept_at = CASE WHEN $2 = 'kept' THEN COALESCE(kept_at, now()) ELSE kept_at END
     WHERE id = $1`,
    [id, state, extra.keptVersion ?? null, extra.taskId ?? null, extra.draftBranch ?? null],
  );
}

export async function markNotice(id: string): Promise<void> {
  await pool.query(`UPDATE sketches SET expiry_notice_at = now() WHERE id = $1`, [id]);
}

export async function deleteSketchRow(id: string): Promise<void> {
  await pool.query(`DELETE FROM sketches WHERE id = $1`, [id]); // versions cascade
}

export async function setVersionArtifacts(sketchId: string, version: number, artifacts: Artifact[]): Promise<void> {
  await pool.query('UPDATE sketch_versions SET artifacts = $3 WHERE sketch_id = $1 AND version = $2', [sketchId, version, JSON.stringify(artifacts)]);
}

// Takes kept sketches for a task in one statement, so two "make real" calls can't both get them. Returns the ids won.
export async function claimKept(ids: string[]): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(`UPDATE sketches SET state = 'made_real', last_activity_at = now() WHERE id = ANY($1::text[]) AND state = 'kept' RETURNING id`, [ids]);
  return rows.map((r) => r.id);
}
export async function releaseClaim(ids: string[]): Promise<void> {
  await pool.query(`UPDATE sketches SET state = 'kept', task_id = NULL WHERE id = ANY($1::text[]) AND state = 'made_real'`, [ids]);
}
export async function linkTask(ids: string[], taskId: number): Promise<void> {
  await pool.query(`UPDATE sketches SET task_id = $2 WHERE id = ANY($1::text[])`, [ids, taskId]);
}
