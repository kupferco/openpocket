// The database and GitHub side of task links from the preview host (OP #553, plan #475 tasks 7 and 9). The rules are in
// previewtasklink.ts and previewhost.ts; this reads slots, marks tasks Ready and writes the repo variable (OP #800: it writes no link of its own).
import { pool } from './db.js';
import { config } from './config.js';
import { getTask, updateTask } from './repos/tasks.js';
import { getProject } from './repos/projects.js';
import * as github from './github.js';
import { previewAddressOf } from './previewroutewire.js';
import { tunnelOf } from './livepreview.js';
import { listedVersions } from './previewhost.js';
import { slotsOf, versionTasks } from './previewslots.js';
import { PREVIEW_HOST_VARIABLE, hostOnline, hostPreview } from './previewtasklink.js';
import { fastHostVariable } from './fastmode.js';

// When each version was first seen not warm (in memory: a restart restarts the clock, which only delays the failure text).
const waitingSince = new Map<string, number>();

export interface Host { id: number; name: string; projects: number[]; online: boolean }
export async function previewHosts(now = Date.now()): Promise<Host[]> {
  const { rows } = await pool.query<{ id: string; name: string; preview_projects: string[]; last_seen_at: Date | null; load: Record<string, unknown> | null }>(
    `SELECT id, name, preview_projects, last_seen_at, load FROM runners WHERE kind = 'local_agent' AND serves_previews AND NOT disabled AND credential_hash IS NOT NULL`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, projects: (r.preview_projects ?? []).map(Number), online: hostOnline({ tunnelUp: tunnelOf(r.load)?.state === 'up', lastSeenAt: r.last_seen_at?.getTime() ?? null, now }) }));
}

// After a heartbeat: every open task of a served project whose version is warm on the branch head is Ready (OP #800: the link is the
// one computed address, the same as for a cloud preview; this only marks the task Ready); one that is not up yet says why. The next-heartbeat
// plan (`planHost`) already warms Ready and Needs-action tasks first, which is the pre-warm.
export async function syncHostPreviews(machineId: number, previewReady: (task: NonNullable<Awaited<ReturnType<typeof getTask>>>, url: string, sha?: string | null) => Promise<void>): Promise<number> {
  const domain = config.cloudflare.domain;
  if (!domain || config.isPreview || config.environment !== 'production') return 0;
  const host = (await previewHosts()).find((h) => h.id === machineId);
  if (!host || !host.online) return 0;
  let changed = 0;
  const slots = await slotsOf(machineId);
  for (const pid of host.projects) {
    for (const v of listedVersions(await versionTasks(pid)).filter((x) => !x.feature)) {
      const raw = (await pool.query<{ state: string; preview_url: string | null; preview_sha: string | null; head_sha: string | null; preview_host_note: string | null }>(
        'SELECT state, preview_url, preview_sha, head_sha, preview_host_note FROM tasks WHERE id = $1', [v.taskId])).rows[0];
      if (!raw || !['pr_open', 'preview_ready'].includes(raw.state)) continue;
      const slot = slots.find((s) => s.projectId === pid && s.taskId === v.taskId);
      const key = `${machineId}:${v.taskId}`;
      const now = Date.now();
      if (slot?.state === 'warm') waitingSince.delete(key); else if (!waitingSince.has(key)) waitingSince.set(key, now);
      const d = hostPreview({ served: true, hostOnline: true, slot: slot?.state ?? null, slotSha: slot?.sha ?? null, headSha: raw.head_sha, githubUrl: null, hostName: host.name, waitingSince: waitingSince.get(key) ?? null, now });
      if (d.source === 'host') {
        const url = await previewAddressOf(pid, v.taskId);
        if (!url) continue;
        const sha = slot?.sha ?? raw.head_sha;
        if (raw.preview_url !== url || (sha && raw.preview_sha !== sha) || raw.preview_host_note) {
          const task = await getTask(v.taskId);
          if (!task) continue;
          await previewReady(task, url, sha);
          await updateTask(v.taskId, { previewHostNote: null });
          changed++;
        }
      } else if ((d.reason ?? null) !== raw.preview_host_note) {
        await updateTask(v.taskId, { previewHostNote: d.reason });
        changed++;
      }
    }
  }
  return changed;
}

// What the repo variable says for a project and what it should say. Writing it is the only place GitHub is told.
export async function syncPreviewHostVariables(now = Date.now()): Promise<number> {
  if (config.isPreview || config.environment !== 'production') return 0;
  const hs = await previewHosts(now);
  const served = new Map<number, boolean>();
  for (const h of hs) for (const p of h.projects) served.set(p, (served.get(p) ?? false) || h.online);
  const { rows } = await pool.query<{ id: string; preview_host_var: string | null; enabled: boolean }>('SELECT id, preview_host_var, enabled FROM projects WHERE enabled');
  let n = 0;
  for (const r of rows) {
    const pid = Number(r.id);
    // OP #557: in fast mode the value is held at "1" while the machine is offline until someone says "Use GitHub now" (Q8).
    const { fastTasksOf } = await import('./fastmodewire.js');
    const want = fastHostVariable({ hasAddress: !!config.cloudflare.domain, served: served.has(pid), online: served.get(pid) ?? false, fastTasks: served.has(pid) && !served.get(pid) ? await fastTasksOf(pid) : [] });
    // Never written for a project that was never served: nothing changes for it.
    if (r.preview_host_var === want || (r.preview_host_var === null && !served.has(pid))) continue;
    const project = await getProject(pid);
    if (!project) continue;
    try {
      await github.setVariable({ owner: project.repoOwner, name: project.repoName }, PREVIEW_HOST_VARIABLE, want);
      await pool.query('UPDATE projects SET preview_host_var = $2 WHERE id = $1', [pid, want]);
      n++;
    } catch (err) { console.error(`preview host variable of project ${pid}`, (err as Error).message); }
  }
  return n;
}

// Onboarding and re-sync: the variable is set for the project right away (a served project's value, else "0" so nothing is skipped).
export async function setPreviewHostVariable(projectId: number, repo: github.Repo, now = Date.now()): Promise<'1' | '0'> {
  const hs = await previewHosts(now);
  const mine = hs.filter((h) => h.projects.includes(projectId));
  const { fastTasksOf } = await import('./fastmodewire.js');
  const online = mine.some((h) => h.online);
  const want = fastHostVariable({ hasAddress: !!config.cloudflare.domain, served: mine.length > 0, online, fastTasks: mine.length > 0 && !online ? await fastTasksOf(projectId) : [] });
  await github.setVariable(repo, PREVIEW_HOST_VARIABLE, want);
  await pool.query('UPDATE projects SET preview_host_var = $2 WHERE id = $1', [projectId, want]);
  return want;
}
// Onboarding knows the repo, not the project row (a new app has none yet: its value is "0").
export async function setPreviewHostVariableForRepo(repo: github.Repo): Promise<'1' | '0'> {
  const row = (await pool.query<{ id: string }>('SELECT id FROM projects WHERE repo_owner = $1 AND repo_name = $2 ORDER BY id LIMIT 1', [repo.owner, repo.name])).rows[0];
  if (row) return setPreviewHostVariable(Number(row.id), repo);
  await github.setVariable(repo, PREVIEW_HOST_VARIABLE, '0');
  return '0';
}
