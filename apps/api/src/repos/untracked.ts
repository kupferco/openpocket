import { pool } from '../db.js';
import { visibleProjects } from './projects.js';
import type { UntrackedRow } from '../untracked.js';

interface Row {
  id: string; project_id: string; project_name: string; pr_number: number; title: string; branch: string; url: string; author: string;
  draft: boolean; fork: boolean; files: number | null; conflicts: boolean | null; checks: string | null; opened_at: Date;
}
const map = (r: Row): UntrackedRow => ({
  id: Number(r.id), projectId: Number(r.project_id), projectName: r.project_name, number: r.pr_number, title: r.title, branch: r.branch, url: r.url,
  author: r.author, draft: r.draft, fork: r.fork, files: r.files, conflicts: r.conflicts,
  checks: r.checks === 'passing' || r.checks === 'failing' || r.checks === 'running' ? r.checks : null, openedAt: r.opened_at.toISOString(),
});
const select = `SELECT u.*, p.name AS project_name FROM untracked_prs u JOIN projects p ON p.id = u.project_id`;

export async function listUntracked(o: { userId?: number; orgId?: number; projectId?: number } = {}): Promise<UntrackedRow[]> {
  const { rows } = await pool.query<Row>(
    `${select} WHERE ($3::bigint IS NULL OR u.project_id = $3) AND ${visibleProjects('$1', '$2', 'p')} ORDER BY u.opened_at DESC, u.id DESC`,
    [o.userId ?? null, o.orgId ?? null, o.projectId ?? null],
  );
  return rows.map(map);
}

export async function getUntracked(id: number, o: { userId?: number; orgId?: number } = {}): Promise<UntrackedRow | null> {
  const { rows } = await pool.query<Row>(`${select} WHERE u.id = $3 AND ${visibleProjects('$1', '$2', 'p')}`, [o.userId ?? null, o.orgId ?? null, id]);
  return rows[0] ? map(rows[0]) : null;
}

export interface UntrackedInput {
  number: number; title: string; branch: string; url: string; author: string; openedAt: string; draft: boolean; fork: boolean; headSha: string;
  files: number | null; conflicts: boolean | null; checks: string | null;
}

export async function upsertUntracked(projectId: number, i: UntrackedInput): Promise<void> {
  await pool.query(
    `INSERT INTO untracked_prs (project_id, pr_number, title, branch, url, author, draft, fork, head_sha, files, conflicts, checks, opened_at, seen_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now())
     ON CONFLICT (project_id, pr_number) DO UPDATE SET title = EXCLUDED.title, branch = EXCLUDED.branch, url = EXCLUDED.url, author = EXCLUDED.author,
       draft = EXCLUDED.draft, fork = EXCLUDED.fork, head_sha = EXCLUDED.head_sha, files = EXCLUDED.files, conflicts = EXCLUDED.conflicts,
       checks = EXCLUDED.checks, seen_at = now()`,
    [projectId, i.number, i.title, i.branch, i.url, i.author, i.draft, i.fork, i.headSha, i.files, i.conflicts, i.checks, i.openedAt],
  );
}

export async function removeUntracked(projectId: number, number: number): Promise<void> {
  await pool.query('DELETE FROM untracked_prs WHERE project_id = $1 AND pr_number = $2', [projectId, number]);
}

/** Drops rows of this project that are not in `keep` (closed, merged or adopted since the last read). */
export async function pruneUntracked(projectId: number, keep: number[]): Promise<void> {
  await pool.query('DELETE FROM untracked_prs WHERE project_id = $1 AND NOT (pr_number = ANY($2::int[]))', [projectId, keep]);
}

/** The stored head sha of a row, so unchanged PRs skip the detail calls. */
export async function storedHeads(projectId: number): Promise<Map<number, string | null>> {
  const { rows } = await pool.query<{ pr_number: number; head_sha: string | null }>('SELECT pr_number, head_sha FROM untracked_prs WHERE project_id = $1', [projectId]);
  return new Map(rows.map((r) => [r.pr_number, r.head_sha]));
}

/** A preview the app's pipeline reported for this branch (no task owns it), or null. */
export async function setUntrackedPreview(projectId: number, branch: string, url: string): Promise<boolean> {
  const r = await pool.query('UPDATE untracked_prs SET preview_url = $3 WHERE project_id = $1 AND branch = $2', [projectId, branch, url]);
  return (r.rowCount ?? 0) > 0;
}

export async function storedPreview(id: number): Promise<string | null> {
  const { rows } = await pool.query<{ preview_url: string | null }>('SELECT preview_url FROM untracked_prs WHERE id = $1', [id]);
  return rows[0]?.preview_url ?? null;
}
