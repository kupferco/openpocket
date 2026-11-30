import { idRef } from './taskref.js';
// Fast mode, the database and notification side (OP #557, plan #554 part 3). The rules are in fastmode.ts.
// Per-task checks choice, the offline-machine prompt and its answer, and the sweep that asks once and lets a waiting task go on.
import { pool } from './db.js';
import { announce } from './activity.js';
import { getSettings } from './repos/settings.js';
import { getProject } from './repos/projects.js';
import { getTask, updateTask, type Task } from './repos/tasks.js';
import { addRound } from './repos/rounds.js';
import { previewHosts } from './previewtasklinkwire.js';
import { OFFLINE_OPTIONS, OFFLINE_PROMPT, effectiveChecks, isChecksMode, needsOfflineAnswer, offlineHistory, startFailureHistory, startFailurePrompt, type EffectiveChecks, type OfflineChoice, type StartFailurePrompt } from './fastmode.js';
import type { ChecksMode } from './releases.js';

/** Is a machine set up to serve previews of the project, and is it online right now? */
export async function hostState(projectId: number): Promise<{ served: boolean; online: boolean; name: string | null }> {
  const mine = (await previewHosts()).filter((h) => h.projects.includes(projectId));
  return { served: mine.length > 0, online: mine.some((h) => h.online), name: (mine.find((h) => h.online) ?? mine[0])?.name ?? null };
}

/** The mode a task's rounds run with, from the project's setting, the task's own choice and whether a machine serves the project. */
export async function checksFor(task: Pick<Task, 'projectId' | 'checksChoice' | 'kind' | 'kindAlso'>): Promise<EffectiveChecks & { served: boolean }> {
  const settings = await getSettings(task.projectId);
  const served = (await hostState(task.projectId)).served;
  const e = effectiveChecks({ project: (settings?.checks_mode as ChecksMode | undefined) ?? 'full', choice: task.checksChoice, kind: task.kind ?? null, also: task.kindAlso ?? [], hostServed: served });
  return { ...e, served };
}

/** The per-task choice (web chip, MCP `set_checks_mode`): full, cheap or none; null goes back to the project's mode. */
export async function setChecksChoice(taskId: number, choice: unknown): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(`There's no task ${idRef(taskId)}.`);
  if (choice !== null && !isChecksMode(choice)) throw new Error('Pick full, cheap or none (or auto to follow the project).');
  if (['merged', 'closed'].includes(task.state)) throw new Error('That task is finished, so its checks can not change.');
  const next = choice as ChecksMode | null;
  await updateTask(task.id, { checksChoice: next });
  const now = await checksFor({ ...task, checksChoice: next });
  const text = next === null ? 'follows the project setting for checks' : next === 'none' ? 'runs no checks between rounds' : next === 'cheap' ? 'runs cheap checks between rounds (typecheck, lint, tests of changed files)' : 'runs the full checks';
  await addRound({ taskId: task.id, kind: 'kind', brief: `Checks: this task ${text}.`, outcome: 'done' });
  const tail = now.note ? ` ${now.note}` : now.mode === 'none' ? ' The full run on the feature before staging or prod still happens.' : '';
  return `${task.ref} ${text}.${tail}`;
}

/** The prompt a card shows while the machine is offline in fast mode, or null. Never answered silently. */
export async function offlinePrompt(task: Task): Promise<{ prompt: string; options: typeof OFFLINE_OPTIONS; choice: OfflineChoice | null } | null> {
  if (['merged', 'closed'].includes(task.state)) return null;
  const c = await checksFor(task);
  const h = await hostState(task.projectId);
  const ask = needsOfflineAnswer({ fast: c.mode !== 'full' && c.served, hostOnline: h.online, choice: task.hostOfflineChoice, choiceRound: task.hostOfflineRound, round: task.followups.length });
  if (!ask && !(task.hostOfflineChoice === 'wait' && !h.online && c.mode !== 'full')) return null;
  return { prompt: OFFLINE_PROMPT, options: OFFLINE_OPTIONS, choice: ask ? null : task.hostOfflineChoice };
}

/** The answer to the prompt: for this round only (a new round asks again). Recorded in History. */
export async function answerHostOffline(taskId: number, choice: unknown): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(`There's no task ${idRef(taskId)}.`);
  if (choice !== 'github' && choice !== 'wait') throw new Error('Answer "github" (use GitHub now) or "wait" (wait for the machine).');
  const h = await hostState(task.projectId);
  if (!h.served) throw new Error('No preview machine serves this project, so there is nothing to wait for.');
  await updateTask(task.id, { hostOfflineChoice: choice, hostOfflineRound: task.followups.length, hostOfflineAskedAt: null });
  await addRound({ taskId: task.id, kind: 'machine', brief: offlineHistory(choice, h.name ?? undefined), outcome: 'done' });
  if (choice === 'github') {
    // The repo variable goes to "0" in the next minute's sweep (fastHostVariable); the preview is then asked for on GitHub.
    const { syncPreviewHostVariables } = await import('./previewtasklinkwire.js');
    await syncPreviewHostVariables().catch(() => 0);
    const { rerunPreview } = await import('./service.js');
    await rerunPreview(task.id).catch((err: Error) => console.error(`GitHub preview of task ${task.id}`, err.message));
    return `${task.ref}: using GitHub now. The preview is being built there.`;
  }
  return `${task.ref}: waiting for the preview machine. It goes on by itself when the machine is back.`;
}

/** Fast-mode tasks of a project that are open (not finished, not archived): what fastHostVariable looks at. */
export async function fastTasksOf(projectId: number): Promise<{ choice: OfflineChoice | null }[]> {
  const settings = await getSettings(projectId);
  const projectMode = (settings?.checks_mode as ChecksMode | undefined) ?? 'full';
  const { rows } = await pool.query<{ id: string; checks_choice: ChecksMode | null; kind: string | null; host_offline_choice: OfflineChoice | null; host_offline_round: number | null; rounds: number }>(
    `SELECT id, checks_choice, kind, host_offline_choice, host_offline_round, COALESCE(jsonb_array_length(followups), 0) AS rounds
       FROM tasks WHERE project_id = $1 AND state NOT IN ('merged','closed') AND COALESCE(archive_override, '') <> 'archived'`, [projectId]);
  return rows
    .filter((r) => effectiveChecks({ project: projectMode, choice: r.checks_choice, kind: r.kind, hostServed: true }).mode !== 'full')
    .map((r) => ({ choice: r.host_offline_choice && r.host_offline_round === Number(r.rounds) ? r.host_offline_choice : null }));
}

/**
 * The sweep (every minute): when the machine of a fast-mode project is offline, ask once per task (one quiet-by-default notice per
 * project, not per task); when it is back, clear the answers so a waiting task goes on and the next outage asks again.
 */
export async function checkHostOffline(): Promise<number> {
  const hosts = await previewHosts();
  const projectIds = [...new Set(hosts.flatMap((h) => h.projects))];
  let changed = 0;
  for (const pid of projectIds) {
    const h = await hostState(pid);
    const project = await getProject(pid);
    if (!project) continue;
    const { rows } = await pool.query<{ id: string }>(`SELECT id FROM tasks WHERE project_id = $1 AND state NOT IN ('merged','closed') AND COALESCE(archive_override, '') <> 'archived'`, [pid]);
    let asked = 0;
    for (const r of rows) {
      const task = await getTask(Number(r.id));
      if (!task) continue;
      if (h.online) {
        if (task.hostOfflineChoice || task.hostOfflineAskedAt) { await updateTask(task.id, { hostOfflineChoice: null, hostOfflineRound: null, hostOfflineAskedAt: null }); changed++; }
        continue;
      }
      const c = await checksFor(task);
      const ask = needsOfflineAnswer({ fast: c.mode !== 'full' && c.served, hostOnline: false, choice: task.hostOfflineChoice, choiceRound: task.hostOfflineRound, round: task.followups.length });
      if (ask && !task.hostOfflineAskedAt) { await updateTask(task.id, { hostOfflineAskedAt: new Date().toISOString() }); asked++; changed++; }
    }
    if (asked) {
      await announce({
        projectId: pid, kind: 'info', status: 'Preview machine offline', title: `${project.name}: preview machine offline`,
        summary: `The preview machine ${h.name ?? ''} is offline, so ${asked === 1 ? 'one task is' : `${asked} tasks are`} waiting for your choice.`.replace('  ', ' '),
        action: 'Choose "Use GitHub now" or "Wait for the machine" on the task.', body: OFFLINE_PROMPT,
      }, true);
    }
  }
  return changed;
}

/** What the task list shows per task: the mode that applies, its chip, and the offline prompt. Reads settings and hosts once per project. */
export async function fastView(tasks: Task[]): Promise<Map<number, { checksMode: ChecksMode; checksChip: string | null; hostOffline: { prompt: string; options: typeof OFFLINE_OPTIONS; choice: OfflineChoice | null } | null }>> {
  const out = new Map<number, { checksMode: ChecksMode; checksChip: string | null; hostOffline: { prompt: string; options: typeof OFFLINE_OPTIONS; choice: OfflineChoice | null } | null }>();
  const per = new Map<number, { mode: ChecksMode; host: Awaited<ReturnType<typeof hostState>> }>();
  for (const t of tasks) {
    if (!per.has(t.projectId)) per.set(t.projectId, { mode: ((await getSettings(t.projectId))?.checks_mode as ChecksMode | undefined) ?? 'full', host: await hostState(t.projectId) });
    const p = per.get(t.projectId)!;
    const e = effectiveChecks({ project: p.mode, choice: t.checksChoice, kind: t.kind ?? null, also: t.kindAlso ?? [], hostServed: p.host.served });
    const open = !['merged', 'closed'].includes(t.state);
    const fast = e.mode !== 'full' && p.host.served;
    const ask = open && needsOfflineAnswer({ fast, hostOnline: p.host.online, choice: t.hostOfflineChoice, choiceRound: t.hostOfflineRound, round: t.followups.length });
    const waiting = open && fast && !p.host.online && !ask && t.hostOfflineChoice === 'wait';
    out.set(t.id, { checksMode: e.mode, checksChip: e.chip, hostOffline: ask || waiting ? { prompt: OFFLINE_PROMPT, options: OFFLINE_OPTIONS, choice: ask ? null : t.hostOfflineChoice } : null });
  }
  return out;
}

// ---- A version that failed to start (OP #596) ---------------------------------------------------------------------------------
/** The warning per task whose version is failed on the machine of its project. One query per call; the program's output is not in it. */
export async function startFailureView(tasks: Task[]): Promise<Map<number, StartFailurePrompt>> {
  const out = new Map<number, StartFailurePrompt>();
  const open = tasks.filter((t) => !['merged', 'closed'].includes(t.state) && t.startFailureChoice !== 'github' && !t.approveWithoutPreview);
  if (!open.length) return out;
  const { rows } = await pool.query<{ task_id: string; error: string | null; name: string }>(
    `SELECT s.task_id, s.error, r.name FROM preview_slots s JOIN runners r ON r.id = s.runner_id
      WHERE s.task_id = ANY($1::bigint[]) AND s.state = 'failed' AND r.serves_previews AND NOT r.disabled`, [open.map((t) => t.id)]);
  const by = new Map(rows.map((r) => [Number(r.task_id), r]));
  for (const t of open) {
    const r = by.get(t.id);
    if (!r) continue;
    const p = startFailurePrompt({ slot: 'failed', reason: r.error, hostName: r.name, choice: t.startFailureChoice, choiceRound: t.startFailureRound, round: t.followups.length });
    if (p) out.set(t.id, p);
  }
  return out;
}

/** The answer to the warning. Only a yes to GitHub moves the preview there: the PR gets the label and the pipeline builds it. */
export async function answerStartFailure(taskId: number, choice: unknown): Promise<string> {
  const task = await getTask(taskId);
  if (!task) throw new Error(`There's no task ${idRef(taskId)}.`);
  if (choice !== 'github' && choice !== 'machine' && choice !== 'approve') throw new Error('Answer "github" (build the preview on GitHub instead), "machine" (keep trying on the machine) or "approve" (approve without a preview).');
  const h = await hostState(task.projectId);
  if (choice === 'approve') {
    // OP #666: only the owner's explicit choice. History records it; the normal Approve and go-live options follow.
    await updateTask(task.id, { approveWithoutPreviewRound: task.followups.length });
    await addRound({ taskId: task.id, kind: 'machine', brief: startFailureHistory('approve', h.name ?? undefined), outcome: 'done' });
    const { refresh } = await import('./service.js');
    await refresh(task.id).catch(() => undefined);
    return `#${task.number}: your choice to approve without a preview is recorded in History. The normal Approve and go-live options are available now.`;
  }
  if (!h.served) throw new Error('No preview machine serves this project, so there is nothing to choose.');
  await updateTask(task.id, { startFailureChoice: choice, startFailureRound: task.followups.length });
  await addRound({ taskId: task.id, kind: 'machine', brief: startFailureHistory(choice, h.name ?? undefined), outcome: 'done' });
  if (choice === 'machine') return `${task.ref}: the machine keeps trying. It tells you again if the next round fails too.`;
  const { requestGithubPreview } = await import('./service.js');
  return `${task.ref}: ${await requestGithubPreview(task.id)}`;
}
