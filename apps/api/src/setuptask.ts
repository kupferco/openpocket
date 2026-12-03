// Task one of every new project is the project's own setup (OP #576): a real task row for the setup pull request,
// so a new account sees a task move through preview, approve and live like any other, and the first-run tour has
// something real to point at. Never fake data: with a pull request the task follows it (refresh takes over from
// the first read); on a preview instance, which has no GitHub, it is a stand-in marked as such in its summary.
import { createTask, updateTask } from './repos/tasks.js';
import { SETUP_BRANCH } from './githubsignin.js';
import { pool } from './db.js';
import { featureFor } from './releaseengine.js';

export const setupTaskTitle = (projectName: string): string => `Set up ${projectName}`;

export const prNumberOf = (url: string | null): number | null => {
  const m = url ? /\/pull\/(\d+)(?:[/?#].*)?$/.exec(url) : null;
  return m ? Number(m[1]) : null;
};

/** Makes the setup task once per project (a second call returns the first). `standIn` is a link to show as its preview on a preview instance. */
export async function createSetupTask(projectId: number, projectName: string, prUrl: string | null, standIn: string | null = null): Promise<number> {
  const had = await pool.query<{ id: string }>('SELECT id FROM tasks WHERE project_id = $1 AND branch = $2 ORDER BY id LIMIT 1', [projectId, SETUP_BRANCH]);
  if (had.rows[0]) return Number(had.rows[0].id);
  const plan = `Set up ${projectName} for OpenPocket: add the project marker and the stack rules for coding agents. Only documentation and a marker file; nothing runs.`;
  const t = await createTask(projectId, setupTaskTitle(projectName), plan, SETUP_BRANCH);
  await featureFor(t.id, null, null).catch((err) => console.error('feature for the setup task failed', err));
  const hasPr = prUrl !== null;
  await updateTask(t.id, {
    state: 'pr_open',
    ...(prUrl ? { prNumber: prNumberOf(prUrl) ?? undefined, prUrl, reviewUrl: `${prUrl}/files` } : {}),
    ...(standIn ? { previewUrl: standIn } : {}),
    summary: hasPr && !standIn ? 'Adds the OpenPocket marker and stack rules. Safe to approve.' : 'This is a preview: nothing was made on GitHub, so this is a stand-in for the setup pull request.',
    codeChanged: false,
    needsPreview: false,
    ...(standIn ? { checks: "passed" } : {}),
  }, { cause: 'setup.task' });
  return t.id;
}
