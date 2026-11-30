// The feature a task belongs to, for the board's Feature filter and the "Part of feature" strip in the task window (OP #672).
// Solo features (a feature of one) are not shown: such a task is "not in a feature".
import { pool } from './db.js';
import { DEFAULT_AGENT, DEFAULT_MACHINE, agentOf } from './featureruns.js';
import { STAGE_WORDS } from './featureapi.js';

export interface TaskFeatureInfo { id: number; number: number; title: string; stageLabel: string; state: string; taskState: string | null; machine: string; agent: string }

export async function featureOfTasks(taskIds: number[]): Promise<Map<number, TaskFeatureInfo>> {
  const out = new Map<number, TaskFeatureInfo>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query(
    `SELECT t.id AS task_id, r.id, r.number, r.title, r.stage, r.state, r.runs_machine, r.runs_agent, rt.state AS task_state,
            (SELECT m.name FROM runners m WHERE r.runs_machine = 'machine:' || m.id LIMIT 1) AS machine_name
       FROM tasks t JOIN releases r ON r.id = t.release_id LEFT JOIN release_tasks rt ON rt.task_id = t.id
      WHERE t.id = ANY($1::bigint[]) AND NOT r.solo`, [taskIds]);
  for (const r of rows) {
    const machine = r.runs_machine ?? DEFAULT_MACHINE;
    out.set(Number(r.task_id), {
      id: Number(r.id), number: r.number, title: r.title, stageLabel: STAGE_WORDS[r.stage]?.label ?? r.stage, state: r.state, taskState: r.task_state ?? null,
      machine: r.machine_name ?? (machine === 'cloud' ? 'Cloud' : 'GitHub'), agent: agentOf(r.runs_agent ?? DEFAULT_AGENT).label,
    });
  }
  return out;
}
