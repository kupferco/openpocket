// Project memory (OP #722): the GitHub reads, the refresh task and the webhook trigger. The rules are in projectmemory.ts.
import { config } from './config.js';
import * as github from './github.js';
import { pool } from './db.js';
import { getProject, type Project } from './repos/projects.js';
import { startTask } from './service.js';
import { memoryInfo, memoryNotes, memoryRules, memoryTitle, refreshDue, MEMORY_FILE, type MemoryInfo, type RefreshDecision } from './projectmemory.js';

const repoOf = (p: Project): github.Repo => ({ owner: p.repoOwner, name: p.repoName });
const DONE = ['closed', 'merged', 'failed', 'no_changes', 'stopped'];

export interface MemoryStatus extends MemoryInfo { open: boolean; lastRefreshAt: string | null }

async function refreshTasks(projectId: number): Promise<{ open: boolean; lastRefreshAt: string | null }> {
  const { rows } = await pool.query<{ state: string; created_at: string }>('SELECT state, created_at FROM tasks WHERE project_id = $1 AND title = $2 ORDER BY id DESC', [projectId, memoryTitle]);
  return { open: rows.some((r) => !DONE.includes(r.state)), lastRefreshAt: rows[0] ? new Date(rows[0].created_at).toISOString() : null };
}

/** Size and age of a project's memory on its default branch, for the project modal and the refresh decision. */
export async function memoryStatus(project: Project): Promise<MemoryStatus> {
  const t = await refreshTasks(project.id);
  if (config.isPreview) return { ...memoryInfo(null, null), ...t };
  const repo = repoOf(project);
  const file = await github.getFile(repo, MEMORY_FILE, project.defaultBranch).catch(() => null);
  const when = file ? await github.lastCommitDate(repo, MEMORY_FILE, project.defaultBranch).catch(() => null) : null;
  return { ...memoryInfo(file?.text ?? null, when), ...t };
}

/** Starts a memory refresh task: a normal change task whose pull request may only touch the memory (the workflow checks it). */
export async function startMemoryRefresh(project: Project, reason: string): Promise<{ id: number }> {
  const since = (await refreshTasks(project.id)).lastRefreshAt ?? '1970-01-01';
  const { rows } = await pool.query<{ final_answer: string | null }>(
    `SELECT r.final_answer FROM task_rounds r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = $1 AND r.final_answer LIKE '%OpenPocket-Memory:%' AND r.started_at > $2 ORDER BY r.id DESC LIMIT 50`,
    [project.id, since],
  );
  const task = await startTask(project, memoryTitle, `Refresh ${MEMORY_FILE} from the default branch.${memoryRules(reason, memoryNotes(rows.map((r) => r.final_answer)))}`, [], false, 'change', 'review');
  return { id: task.id };
}

/** Whether a refresh is due now (a project's own view, no merge needed): the modal's button and the webhook share it. */
export async function memoryDecision(project: Project, changed: string[]): Promise<RefreshDecision & { status: MemoryStatus }> {
  const status = await memoryStatus(project);
  return { ...refreshDue({ changed, info: status, open: status.open, lastRefreshAt: status.lastRefreshAt }), status };
}

/**
 * Webhook trigger: a pull request merged into the default branch moved main. One refresh task when the memory is due.
 * Best effort; a failure here is logged and costs nothing.
 */
export async function onMainMerged(owner: string, name: string, prNumber: number): Promise<string> {
  if (config.isPreview) return 'preview: no memory refresh';
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM projects WHERE lower(repo_owner) = lower($1) AND lower(repo_name) = lower($2) AND enabled', [owner, name]);
  const out: string[] = [];
  for (const r of rows) {
    const project = await getProject(Number(r.id));
    if (!project) continue;
    const files = await github.pullFiles(repoOf(project), prNumber).catch(() => null);
    if (!files) continue;
    const d = await memoryDecision(project, files.map((f) => f.path));
    if (!d.due) { out.push(`${project.slug}: ${d.reason}`); continue; }
    const t = await startMemoryRefresh(project, d.reason);
    out.push(`${project.slug}: memory refresh task ${t.id} (${d.reason})`);
  }
  return out.join('; ') || 'no project';
}
