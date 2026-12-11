// The feature a task belongs to, for the board's Feature filter and the "Part of feature" strip in the task window (OP #672).
// Every task is in a feature (OP #696).
import { pool } from './db.js';
import { DEFAULT_AGENT, DEFAULT_MACHINE, agentOf } from './featureruns.js';
import { getProjectPlacement } from './machines.js';
import { STAGE_WORDS } from './featureapi.js';

export interface TaskFeatureInfo { id: number; number: number; title: string; stageLabel: string; state: string; taskState: string | null; machine: string; agent: string }

export async function featureOfTasks(taskIds: number[]): Promise<Map<number, TaskFeatureInfo>> {
  const memo = new Map<number, Promise<{ key: string; label: string }>>();
  const defaultFor = (projectId: number) => { if (!memo.has(projectId)) memo.set(projectId, getProjectPlacement(projectId).then((p) => p.default, () => ({ key: 'github', label: 'GitHub' }))); return memo.get(projectId)!; };
  const out = new Map<number, TaskFeatureInfo>();
  if (!taskIds.length) return out;
  const { rows } = await pool.query(
    `SELECT t.id AS task_id, t.project_id, r.id, r.number, r.title, r.stage, r.state, r.runs_machine, r.runs_agent, rt.state AS task_state,
            (SELECT m.name FROM runners m WHERE r.runs_machine = 'machine:' || m.id LIMIT 1) AS machine_name
       FROM tasks t JOIN releases r ON r.id = t.release_id LEFT JOIN release_tasks rt ON rt.task_id = t.id
      WHERE t.id = ANY($1::bigint[]) `, [taskIds]);
  for (const r of rows) {
    const own: string | null = r.runs_machine ?? null;
    const inherited = !own ? (await defaultFor(Number(r.project_id))) : null;
    const machine = own ?? inherited?.key ?? DEFAULT_MACHINE;
    out.set(Number(r.task_id), {
      id: Number(r.id), number: r.number, title: r.title, stageLabel: STAGE_WORDS[r.stage]?.label ?? r.stage, state: r.state, taskState: r.task_state ?? null,
      machine: own ? (r.machine_name ?? (machine === 'cloud' ? 'Cloud' : 'GitHub')) : inherited?.label ?? 'GitHub', agent: agentOf(r.runs_agent ?? DEFAULT_AGENT).label,
    });
  }
  return out;
}
