// The feature a task is part of, as the task window shows it (OP #673): title, its stage, "N of M in", and what it runs with.
// Machine and agent come from the project's placement and run model, the same inputs `dispatchClaudeActions` uses; the feature sets them, not the task.
import { pool } from './db.js';
import { getSettings } from './repos/settings.js';
import { getProjectPlacement } from './machines.js';
import { PRESETS } from './placement.js';
import { chooseRunModel, RUN_MODELS } from './models.js';
import { STAGE_WORDS } from './featureapi.js';
import { featureRef, type TaskFeatureInfo, type TaskFeatureState } from './taskrules.js';

export async function featureInfoFor(taskIds: number[]): Promise<Map<number, TaskFeatureInfo>> {
  const out = new Map<number, TaskFeatureInfo>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query<{ task_id: string; id: string; number: number; title: string; stage: string; project_id: string; code: string | null; state: TaskFeatureState | null; n_in: string; n_all: string; fixing: boolean }>(
    `SELECT t.id AS task_id, r.id, r.number, r.title, r.stage, r.project_id, (SELECT code FROM projects p WHERE p.id = r.project_id) AS code, mine.state,
            (SELECT COUNT(*) FROM release_tasks x WHERE x.release_id = r.id AND x.state = 'in_feature') AS n_in,
            (SELECT COUNT(*) FROM tasks y WHERE y.release_id = r.id) AS n_all,
            (t.run_active AND COALESCE(mine.state, 'waiting') = 'waiting' AND EXISTS (
               SELECT 1 FROM release_events e WHERE e.task_id = t.id AND e.kind = 'merge_conflict' AND e.created_at > now() - interval '1 hour'
                  AND NOT EXISTS (SELECT 1 FROM release_events e2 WHERE e2.task_id = t.id AND e2.id > e.id AND e2.kind IN ('task_approved', 'task_rejected', 'task_put_back')))) AS fixing
       FROM tasks t JOIN releases r ON r.id = t.release_id
       LEFT JOIN release_tasks mine ON mine.task_id = t.id
      WHERE t.id = ANY($1::bigint[])`, [taskIds]);
  const per = new Map<number, { machine: string; agent: string }>();
  for (const r of rows) {
    const pid = Number(r.project_id);
    if (!per.has(pid)) {
      const place = await getProjectPlacement(pid).catch(() => null);
      const opus = (await getSettings(pid).catch(() => null))?.run_on_opus === true;
      per.set(pid, { machine: PRESETS.find((p) => p.id === place?.preset)?.label ?? 'Always GitHub', agent: RUN_MODELS[chooseRunModel({ projectOpus: opus })].label });
    }
    const w = per.get(pid)!;
    out.set(Number(r.task_id), { id: Number(r.id), number: r.number, ref: featureRef(r.code, r.number), title: r.title, stageLabel: STAGE_WORDS[r.stage]?.label ?? r.stage, taskState: r.state ?? 'waiting', tasksIn: Number(r.n_in), tasksTotal: Number(r.n_all), fixingConflict: r.fixing === true, machine: w.machine, agent: w.agent });
  }
  return out;
}
