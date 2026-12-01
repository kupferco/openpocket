import { pool } from './db.js';
import { addActivity } from './repos/activity.js';
import { forgetRefs } from './taskref.js';

// OP #665 (plan #657 step 5, `docs/move-to-openpocket.md`): OpenPocket's own project switches its task code from VIB to OP.
// One rename, once, NO alias: `VIB-625` stops resolving and `OP-625` is the same task. Existing numbers are not touched.
// It runs at start and does nothing when the project already has another code, or when the org already has an `OP` project.
export const OLD_CODE = 'VIB';
export const NEW_CODE = 'OP';
const OWN_REPOS = ['openpocket', 'viber'];

export const codeSwitchNote = (n: number): string =>
  `Task code changed from ${OLD_CODE} to ${NEW_CODE}. ${OLD_CODE}-${n} is now ${NEW_CODE}-${n}; no alias is kept, so the old code no longer works. Numbers were not changed.`;

export async function switchOwnProjectCode(): Promise<string[]> {
  const client = await pool.connect();
  const done: string[] = [];
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string; org_id: string | null; counter: string }>(
      `SELECT p.id, p.org_id, p.task_counter AS counter FROM projects p
        WHERE p.code = $1 AND lower(p.repo_name) = ANY($2::text[])
          AND NOT EXISTS (SELECT 1 FROM projects o WHERE o.org_id IS NOT DISTINCT FROM p.org_id AND o.code = $3)
        FOR UPDATE`, [OLD_CODE, OWN_REPOS, NEW_CODE]);
    for (const p of rows) {
      await client.query('UPDATE projects SET code = $2 WHERE id = $1', [p.id, NEW_CODE]);
      await client.query('DELETE FROM project_code_aliases WHERE project_id = $1', [p.id]);
      done.push(`${p.id}:${p.counter}`);
    }
    await client.query('COMMIT');
    forgetRefs();
    for (const d of done) {
      const [id, counter] = d.split(':');
      // The record of the step: one entry in the activity feed of the project.
      await addActivity({ projectId: Number(id), kind: 'info', title: `Task code changed from ${OLD_CODE} to ${NEW_CODE}`, body: codeSwitchNote(Number(counter)) }).catch((err) => console.error('code switch note failed', err));
    }
    return done;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
