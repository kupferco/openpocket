import { idRef , missingTask } from './taskref.js';
// The one door to user-owned data for route handlers and MCP tools (OP T7).
//
// `scope(userId)` returns an object whose every method is limited to that user's
// projects and tasks: a task or project that belongs to someone else behaves
// exactly like one that does not exist (NotFound). Handlers (routes/*.ts, mcp.ts)
// must not import `db.js`, `repos/*` or `service.js` themselves; scope.test.ts
// fails if they do. Background work (sweep, startup) and the hook receivers'
// repo lookup are the only unscoped readers, and are named below.
import { retryPreviewSlot, stopPreviewSlot, listMachines, addMachine, updateMachine, removeMachine, repairMachine, getProjectPlacement, setProjectPlacement, setProjectDefaultMachine, setTaskAsleep, taskLivePreview, type MachinePatch } from './machines.js';
import type { AsleepChoice } from './placement.js';
import { config } from './config.js';
import { dismissDropped, missingSecrets, setExtraSecrets, addProject, enablePreviewLogin, enableScreenshots, setAutoDeploy, setEnhancedSecurity, setProdApproval, setPreviewKind, setAutopilot, applyAutopilotTemplate, type AddProjectInput, type ToggleSource } from './projects.js';
import { previewOpenLink, previewSecretNames, recentOpens, removePreviewSecret, setPreviewSecrets } from './previewslots.js';
import { previewDataStatus, queueSharedMigrate, resetPreviewData } from './sharedpreviewwire.js';
import { getSettings, setSettings, checkPatch, userDefaults, setUserDefaults } from './repos/settings.js';
import type { SettingValue } from './settings.js';
import { addEvent, listEvents, type NewEvent } from './repos/events.js';
import { listActivity, type ListOptions as ActivityOptions } from './repos/activity.js';
import { deleteProject, findProject, findProjectByRepo, getProject, listProjects, updateProject, type Project, type ProjectPatch } from './repos/projects.js';
import { findTemplate, listTemplates, removeTemplate, saveTemplate } from './repos/autopilot.js';
import { usageGrouped, usageTotals } from './repos/usage.js';
import { actionsReport } from './actionsusage.js';
import { startOfMonth, taskUsageLines, totalTokens, usageReport } from './usagereport.js';
import { getRequests } from './repos/requests.js';
import { addComment, deleteComment, listComments } from './repos/comments.js';
import { reportFiles, listTaskFiles } from './repos/taskfiles.js';
import { fileMeasures } from './repos/filemeasures.js';
import { fileView } from './filetrackwire.js';
import type { FileMode } from './filetrack.js';
import { conflictCounts, finalAnswers, latestFiles, listRounds, type RoundFilter } from './repos/rounds.js';
import { resolveTaskArg, resolveTaskArgs } from './taskref.js';
import { findTaskByBranch, getTask, listTasks, refLookupFor, updateTask, tasksQueuedForProd, type Task } from './repos/tasks.js';
import { openWaits } from './repos/waits.js';
import { getSketch } from './repos/sketches.js';
import * as service from './service.js';
import { getChannels, rotateTopic, setTopic, setContacts, setEnhancedSecurityForUser } from './notifychannels.js';
import { notify } from './notify.js';
import { usageState } from './usagepause.js';
import { pool } from './db.js';
import { principalFor, roleOnProject } from './orgs.js';
import { moveProject } from './projectmovewire.js';
import { featuresFor } from './featureapi.js';
import { orgsFor } from './orgapi.js';
import { orgAdminFor } from './orgadmin.js';
import { teamFor } from './teamapi.js';
import { can, type Action } from './permissions.js';
import { getKillSwitch, getLimits, monthlyStatus, setKillSwitch, setLimits, setOrgLimits } from './userlimitsdb.js';
import { signupView } from './signupview.js';
import { previewSavings } from './previewrule.js';
import { ledgerBaseline } from './repos/actions.js';
import { usageByTag } from './repos/usage.js';
import { outsideSince, saveOutsideUsage } from './repos/outsideusage.js';
import { combineUsage, parseCcusageDaily } from './ccusage.js';
import * as sketches from './sketch.js';
import * as github from './github.js';
import { dropProjectKey } from './enginewire.js';
import { listConnections, revokeConnection } from './repos/connections.js';
import { writeAudit } from './repos/audit.js';
import { HOBBY_NOTICE, checkPreview, connectVercel, linkProject } from './vercelconnect.js';
import { linkProjectRow, vercelDeps } from './vercelwire.js';
import { type JitState, type Moment, type Provider } from './justintime.js';
import { mayActOnOwned, OWNER_DENIED } from './owners.js';
import { taskOwnerId } from './repos/owners.js';
import { setChecksChoice, answerHostOffline, answerStartFailure } from './fastmodewire.js';
import { setTaskPreviewPlace } from './previewplacewire.js';
import { listUntracked, trackUntracked, closeUntracked, previewUntracked } from './untrackedwire.js';
import { setUntrackedPreview } from './repos/untracked.js';
import { connectNeon, detectNeedsDatabase, setupDatabase, NEON_KEYS_URL } from './neonconnect.js';
import { neonDeps, readDbState, runSqlOn, saveDbState } from './neonwire.js';

export class NotFound extends Error {
  constructor(what: string) {
    super(what);
    this.name = 'NotFound';
  }
}

// Single mode: the implicit owner. Multi mode: the signed-in user (identity arrives with the
// OAuth and GitHub sign-in tasks); until then nothing resolves, so nothing is served.
export const SINGLE_USER_ID = 1;

export function currentUserId(identity?: { userId?: number | null }): number | null {
  if (config.mode === 'single') return SINGLE_USER_ID;
  return identity?.userId ?? null;
}

type Fn = (...a: never[]) => unknown;
type Tail<F extends Fn> = F extends (first: never, ...rest: infer R) => infer Ret ? (taskId: number, ...rest: R) => Ret : never;

async function actorName(userId: number): Promise<string> {
  const { rows } = await pool.query('SELECT name, login FROM users WHERE id = $1', [userId]);
  return (rows[0]?.name as string | undefined) || (rows[0]?.login as string | undefined) || 'The owner';
}

export function scope(userId: number, orgId?: number) {
  const project = async (id: number): Promise<Project> => {
    const p = Number.isFinite(id) ? await getProject(id, userId, orgId) : null;
    if (!p) throw new NotFound(`There's no project with id ${id}.`);
    return p;
  };
  const task = async (id: number): Promise<Task> => {
    const t = Number.isFinite(id) ? await getTask(id, userId, orgId) : null;
    if (!t) throw new NotFound(missingTask(id));
    return t;
  };
  const detectDatabase = async (taskId: number) => {
    const t = await getTask(taskId, userId, orgId);
    const p = t ? await getProject(t.projectId, userId, orgId) : null;
    if (!t || !p) throw new NotFound('task');
    const repo = { owner: p.repoOwner, name: p.repoName };
    const pr = await github.findTaskPull(repo, t.branch, t.prNumber);
    if (!pr) return { needed: false, reason: null };
    const changed = (await github.pullFiles(repo, pr.number)) ?? [];
    const files = await Promise.all(changed.slice(0, 60).map(async (f) => ({
      path: f.path,
      text: f.status !== 'removed' && /\.(m?[jt]sx?|cjs)$/.test(f.path) ? (await github.getFile(repo, f.path, t.branch))?.text : undefined,
    })));
    return detectNeedsDatabase({ prBody: await github.getPullBody(repo, pr.number), files });
  };

  // A service function whose first argument is a task id: ownership first, then the call.
  const byTask = <F extends (taskId: number, ...rest: never[]) => unknown>(fn: F): Tail<F> =>
    (async (id: number, ...rest: never[]) => {
      await task(id);
      return fn(id, ...rest);
    }) as unknown as Tail<F>;

  // OP #750: the one owner rule for tasks. The role on the task's project and the task's creator decide (owners.ts).
  const ownOnly = async (id: number): Promise<void> => {
    const t = await task(id);
    const p = await principalFor(userId, orgId);
    const role = p ? await roleOnProject(p, t.projectId) : null;
    if (role === null || !mayActOnOwned(role, userId, await taskOwnerId(id))) throw new Error(OWNER_DENIED);
  };

  return {
    userId,
    requireProject: project,
    // The org and role behind this user (OP #438). Reads still filter on the user's own projects until the
    // members page ships; `allowed` is the one question the web, MCP and handlers ask about a project.
    principal: () => principalFor(userId, orgId),
    // The org, members, workspaces and profile of this user (OP #496). `orgId` is the org picked in the profile menu.
    orgs: orgsFor(userId, orgId),
    // Org policies, roles, project code and archive, analytics and the org history feed (OP #497).
    orgAdmin: orgAdminFor(userId, orgId),
    // Project approvals and invites (OP #498).
    team: teamFor(userId, orgId),
    allowed: async (projectId: number, action: Action): Promise<boolean> => {
      const p = await principalFor(userId, orgId);
      const role = p ? await roleOnProject(p, projectId) : null;
      return role !== null && can(role, action);
    },
    requireTask: task,
    // Features (OP #558): list, open, approve, reject, take out, Next, revert, comments and the project rules.
    features: featuresFor(userId, orgId, { requireProject: project, requireTask: task }),

    // This user's own notification channels (OP T17). Single mode shows the instance topic.
    notifications: {
      get: async () => {
        if (config.mode === 'single') return { topic: config.ntfyTopic ?? null, email: config.notifyEmail ?? null, whatsapp: null, enhancedSecurity: false, rotatable: false };
        const c = await getChannels(userId);
        return { topic: c.ntfyTopic, email: c.email, whatsapp: c.whatsapp, enhancedSecurity: c.enhancedSecurity, emailReady: Boolean(config.resendApiKey && config.notifyFrom), rotatable: true };
      },
      rotate: async () => {
        if (config.mode === 'single') throw new Error('In single mode the topic is the NTFY_TOPIC setting; change it there.');
        return rotateTopic(userId);
      },
      setTopic: (topic: string) => {
        if (config.mode === 'single') throw new Error('In single mode the topic is the NTFY_TOPIC setting; change it there.');
        return setTopic(userId, topic);
      },
      setContacts: (patch: { email?: string | null; whatsapp?: string | null }) => {
        if (config.mode === 'single') throw new Error('In single mode email is set by NOTIFY_EMAIL; change it there.');
        return setContacts(userId, patch);
      },
      setEnhancedSecurity: (on: boolean) => {
        if (config.mode === 'single') throw new Error('In single mode enhanced security is a project setting.');
        return setEnhancedSecurityForUser(userId, on);
      },
      test: (title: string, body: string, link?: string) => notify(title, body, link, userId),
    },

    projects: {
      list: () => listProjects(userId, orgId),
      get: (id: number) => getProject(id, userId, orgId),
      find: (spoken: string) => findProject(spoken, userId, orgId),
      // OP #652: move the project to another repository. Org owner or admin only; the caller has confirmed.
      move: async (id: number, repo: string, confirm: boolean) => {
        const p = await project(id);
        const pr = await principalFor(userId, orgId);
        const role = pr ? await roleOnProject(pr, id) : null;
        if (role === null || !can(role, 'move_project')) throw new Error("Only an owner or admin of the organisation can move a project to another repository.");
        return moveProject(p, repo, { confirm, who: await actorName(userId) });
      },
      queuedForProdCount: async (id: number) => {
        await project(id);
        return (await tasksQueuedForProd()).filter((t) => Number(t.projectId) === id).length;
      },
      findByRepo: (owner: string, name: string) => findProjectByRepo(owner, name, userId),
      update: async (id: number, patch: ProjectPatch) => {
        await project(id);
        return updateProject(id, patch);
      },
      remove: async (id: number) => {
        await project(id);
        await dropProjectKey(id); // the repo secret goes with the project (hosted only; no-op otherwise)
        return deleteProject(id);
      },
      add: (input: AddProjectInput) => addProject(input, userId, orgId),
      missingSecrets: async (id: number) => missingSecrets(await project(id)),
      dismissDropped: async (id: number) => {
        await project(id);
        return dismissDropped(id);
      },
      setExtraSecrets: async (id: number, names: string[]) => {
        await project(id);
        return setExtraSecrets(id, names);
      },
      // Preview-only secrets for a project's preview host (OP #551): names come back, values never do.
      previewSecretNames: async (id: number) => { await project(id); return previewSecretNames(id); },
      setPreviewSecrets: async (id: number, values: Record<string, string>) => { await project(id); return setPreviewSecrets(id, values); },
      removePreviewSecret: async (id: number, name: string) => { await project(id); await removePreviewSecret(id, name); },
      enablePreviewLogin: (only?: string) => enablePreviewLogin(only, userId),
      enableScreenshots: (only?: string) => enableScreenshots(only, userId),
      setEnhancedSecurity: async (id: number, on: boolean, via: ToggleSource) => {
        await project(id);
        return setEnhancedSecurity(id, on, via, userId);
      },
      setPreviewKind: async (id: number, kind: Parameters<typeof setPreviewKind>[1]) => {
        await project(id);
        return setPreviewKind(id, kind, userId);
      },
      // The owner's own sizing defaults (not project data).
      defaults: () => userDefaults(),
      setDefaults: (patch: unknown, by: string) => setUserDefaults(checkPatch(patch) as Record<string, SettingValue>, by),
      settings: async (id: number) => {
        await project(id);
        return getSettings(id);
      },
      setSettings: async (id: number, patch: unknown, by: string) => {
        await project(id);
        return setSettings(id, checkPatch(patch) as Record<string, SettingValue>, by);
      },
      setAutopilot: async (id: number, patch: unknown, via: ToggleSource, source?: string) => {
        await project(id);
        return setAutopilot(id, patch, via, source, userId);
      },
      applyAutopilotTemplate: (templateId: number, ids: number[] | 'all', via: ToggleSource) => applyAutopilotTemplate(templateId, ids, via, userId),
      setProdApproval: async (id: number, to: 'github_approval' | 'voice_confirm', via: string) => {
        await project(id);
        return setProdApproval(id, to, via, userId);
      },
      setAutoDeploy: async (id: number, on: boolean, via: ToggleSource) => {
        await project(id);
        return setAutoDeploy(id, on, via, userId);
      },
    },

    // Pull requests opened outside OpenPocket (OP #582), in the projects this person sees.
    untracked: {
      list: (projectId?: number) => listUntracked({ userId, orgId, projectId }),
      track: (id: number, note?: string) => trackUntracked(id, { userId, orgId }, note),
      close: (id: number, reason?: string) => closeUntracked(id, { userId, orgId }, reason),
      preview: (id: number) => previewUntracked(id, { userId, orgId }),
      keepPreview: (projectId: number, branch: string, url: string) => setUntrackedPreview(projectId, branch, url),
    },

    tasks: {
      get: (id: number) => getTask(id, userId, orgId),
      // What a person said ("OP-12", "op 12", a number) to the global id, among the tasks this user may see.
      resolve: (input: unknown) => resolveTaskArg(input, refLookupFor(userId, orgId)),
      resolveArgs: (args: unknown) => resolveTaskArgs(args, refLookupFor(userId, orgId)),
      update: async (id: number, patch: Parameters<typeof updateTask>[1]) => {
        await task(id);
        return updateTask(id, patch);
      },
      list: (opts: Parameters<typeof listTasks>[0] = {}) => listTasks({ ...opts, userId, orgId }),
      findByBranch: async (owner: string, repo: string, branch: string) => {
        const t = await findTaskByBranch(owner, repo, branch);
        return t && (await getTask(t.id, userId, orgId)) ? t : null;
      },
    },

    // Autopilot templates are settings presets, not user data: shared by every user for now.
    autopilotTemplates: {
      list: listTemplates,
      find: findTemplate,
      save: saveTemplate,
      remove: removeTemplate,
    },

    // Usage and Actions minutes are recorded for the whole installation (no owner on the rows),
    // so they are read only by the single-mode owner. A project filter must be the user's own.
    // Per-user limits (OP T18). Reading is the user's own; changing is the admin override (admin auth guards the route).
    limits: {
      mine: async () => ({ limits: await getLimits(userId), monthly: await monthlyStatus(userId) }),
      override: (patch: unknown, forUser?: number | null) => setLimits(forUser === undefined ? userId : forUser, patch),
      overrideOrg: (orgId: number, patch: unknown) => setOrgLimits(orgId, patch),
      // Owner only: the instance owner is user 1 (converted instances keep it); single mode has one user.
      isOwner: () => config.mode === 'single' || userId === 1,
      kill: () => getKillSwitch(),
      setKill: (on: boolean, reason: string) => setKillSwitch(on, reason),
      signups: (days?: number) => signupView(days),
    },

    // Vercel connections and project links (OP T25), for this user only.
    vercel: {
      connections: async () => ({
        providers: [
          { provider: 'vercel', label: 'Vercel', connect: 'token', notice: HOBBY_NOTICE },
          { provider: 'neon', label: 'Neon', connect: 'token', notice: 'Neon creates the app\'s database. Production data stays in the main branch; previews and staging only ever get fake data.' },
        ],
        connections: await listConnections(userId),
      }),
      connect: (token: string, teamId?: string) => connectVercel(vercelDeps, userId, token, teamId),
      revoke: async (id: number) => {
        const ok = Number.isFinite(id) && (await revokeConnection(userId, id));
        if (ok) await writeAudit(userId, 'user', 'disconnect', `connection ${id}`);
        return ok;
      },
      link: async (p: Project, connectionId: number, teamId?: string, env?: Record<string, string>) => {
        await project(p.id);
        const v = await linkProject(vercelDeps, userId, connectionId, teamId, p.slug, `${p.repoOwner}/${p.repoName}`, env);
        await linkProjectRow(p.id, v.id, connectionId);
        return { vercelProjectId: v.id, name: v.name };
      },
      previewCheck: async (taskId: number): Promise<{ error: string } | { state: string; url?: string | null; ready: boolean }> => {
        const t = await getTask(taskId, userId, orgId);
        const p = t ? await getProject(t.projectId, userId, orgId) : null;
        const { rows } = p ? await pool.query<{ vercel_project_id: string | null; vercel_connection_id: string | null }>('SELECT vercel_project_id, vercel_connection_id FROM projects WHERE id = $1', [p.id]) : { rows: [] };
        const v = rows[0];
        if (!t || !p || !v?.vercel_project_id || !v.vercel_connection_id) return { error: 'No Vercel project is linked' };
        const pr = await github.findTaskPull({ owner: p.repoOwner, name: p.repoName }, t.branch, t.prNumber);
        if (!pr) return { error: 'No pull request yet' };
        const s = await checkPreview(vercelDeps, { userId, connId: Number(v.vercel_connection_id), projectId: v.vercel_project_id, sha: pr.headSha, onReady: (url) => service.previewReady(t, url, pr.headSha) });
        return { state: s.state, url: s.url, ready: s.ready };
      },
    },

    // Just-in-time prompts (OP T35): what a reply may ask for now, for this user's task only.
    jit: {
      state: async (taskId: number, moment: Moment): Promise<JitState> => {
        const t = await task(taskId);
        const p = await project(t.projectId);
        const conns = await listConnections(userId);
        const active = (provider: string) => conns.some((c) => c.provider === provider && c.status === 'active');
        const st = await readDbState(p.id);
        const { rows } = await pool.query<{ jit_declined: string[] }>('SELECT jit_declined FROM tasks WHERE id = $1', [t.id]);
        let needsDatabase = false;
        if (moment === 'database' && !st?.neon_project_id && t.prNumber) {
          needsDatabase = (await detectDatabase(taskId).catch(() => ({ needed: false }))).needed; // reads the PR; a GitHub hiccup asks nothing
        }
        const base = config.publicUrl || '';
        return {
          moment, hostedVercel: config.mode === 'multi' && !!st?.vercel_project_id, /* OP #820: only a project on Vercel is asked for it */ vercelConnected: active('vercel'), projectLinked: !!st?.vercel_project_id,
          neonConnected: active('neon'), dbReady: !!st?.neon_project_id, needsDatabase, declined: rows[0]?.jit_declined ?? [],
          vercelUrl: `${base}/#/account`, neonUrl: `${base}/#/account`,
        };
      },
      decline: async (taskId: number, provider: Provider) => {
        await task(taskId);
        await pool.query('UPDATE tasks SET jit_declined = array_append(jit_declined, $2) WHERE id = $1 AND NOT ($2 = ANY(jit_declined))', [taskId, provider]);
      },
    },

    // Neon connection and database setup (OP T27), for this user only.
    neon: {
      keysUrl: NEON_KEYS_URL,
      connect: (key: string) => connectNeon(neonDeps, userId, key),
      // Does the task's PR need a database? The PR marker, db/schema.sql, or imports of pg / @neondatabase/serverless.
      detect: (taskId: number) => detectDatabase(taskId),
      // "Yes" to the database recommendation: project, three branches, DATABASE_URL per scope.
      setup: async (p: Project, neonConnectionId: number) => {
        await project(p.id);
        const st = await readDbState(p.id);
        if (!st?.vercel_project_id || !st.vercel_connection_id) throw new Error('Link the Vercel project first.');
        const repo = { owner: p.repoOwner, name: p.repoName };
        const base = (await github.getRepo(repo))?.defaultBranch ?? 'main';
        const schema = (await github.getFile(repo, 'db/schema.sql', base))?.text ?? '';
        const seed = (await github.getFile(repo, 'db/seed.sql', base))?.text ?? '';
        const vToken = await vercelDeps.store.token(userId, Number(st.vercel_connection_id));
        if (!vToken) throw new Error('The Vercel connection is revoked. Connect Vercel again.');
        const { rows } = await pool.query<{ vercel_team_id: string | null }>('SELECT vercel_team_id FROM projects WHERE id = $1', [p.id]);
        const r = await setupDatabase({
          neon: neonDeps,
          vercel: () => vercelDeps.api(vToken, rows[0]?.vercel_team_id ?? undefined),
          runSql: runSqlOn,
          save: (s) => saveDbState(p.id, neonConnectionId, s),
        }, {
          userId, connId: neonConnectionId, slug: p.slug, vercelProjectId: st.vercel_project_id, schemaSql: schema, seedSql: seed,
          state: { neonProjectId: st.neon_project_id, seedBranchId: st.neon_preview_seed_branch, stagingBranchId: st.neon_staging_branch },
        });
        await writeAudit(userId, 'user', 'connect', `neon database for project ${p.id}`);
        return r;
      },
    },

    // Runner machines (machines.ts): the org's list, pairing, settings and the per-project placement.
    machines: {
      list: () => listMachines(userId),
      add: (name: string) => addMachine(userId, name),
      update: (id: number, patch: MachinePatch) => updateMachine(userId, id, patch),
      remove: (id: number) => removeMachine(userId, id),
      stopPreview: (id: number, taskId: number) => stopPreviewSlot(userId, id, taskId),
      retryPreview: (id: number, taskId: number) => retryPreviewSlot(userId, id, taskId),
      repair: (id: number) => repairMachine(userId, id),
      placement: async (projectId: number) => { await project(projectId); return getProjectPlacement(projectId); },
      setDefaultMachine: async (projectId: number, machineId: number | null, fallback: boolean) => { await project(projectId); return setProjectDefaultMachine(userId, projectId, machineId, fallback); },
      setPlacement: async (projectId: number, p: Parameters<typeof setProjectPlacement>[2]) => { await project(projectId); return setProjectPlacement(userId, projectId, p); },
      // Per task: wait for a sleeping machine or not, for this task only (null = the project's choice).
      setTaskAsleep: async (taskId: number, choice: AsleepChoice | null) => { await task(taskId); await setTaskAsleep(taskId, choice); },
      // The live preview link of a task that ran on a machine (null url while the tunnel is down, with the reason).
      livePreview: async (taskId: number) => { await task(taskId); return taskLivePreview(taskId); },
    },

    usage: {
      totals: async (p: Parameters<typeof usageTotals>[0]) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        if (p.projectId !== undefined) await project(p.projectId);
        return usageTotals(p);
      },
      report: async (now?: Date) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return usageReport(now);
      },
      taskLines: async () => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return taskUsageLines();
      },
      byProject: async () => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        const out: Record<number, { runs: number; tokens: number; costUsd: number }> = {};
        for (const g of await usageGrouped('project', startOfMonth(new Date()))) out[g.id] = { runs: g.runs, tokens: totalTokens(g), costUsd: g.costUsd };
        return out;
      },
      actions: async (now?: Date) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return actionsReport(now);
      },
      limits: async () => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return usageState();
      },
      // OP #716: the Actions job ledger baseline, usage by tag, and OpenPocket plus outside (ccusage) usage in total.
      ledger: async (days = 30) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return ledgerBaseline(new Date(Date.now() - Math.min(Math.max(days, 1), 120) * 86400000));
      },
      byTag: async (by: 'purpose' | 'provider' | 'task_type' | 'release_id', days = 30) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return usageByTag(by, new Date(Date.now() - Math.min(Math.max(days, 1), 120) * 86400000));
      },
      combined: async (days = 7) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        const since = new Date(Date.now() - Math.min(Math.max(days, 1), 120) * 86400000);
        const op = await usageTotals({ since });
        return combineUsage({ tokens: op.inputTokens + op.outputTokens + op.cacheReadTokens + op.cacheWriteTokens, costUsd: op.costUsd }, await outsideSince(since));
      },
      saveOutside: async (source: string, raw: unknown) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return saveOutsideUsage(source.slice(0, 60) || 'ccusage', parseCcusageDaily(raw));
      },
      previewSavings: async () => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        const { rows } = await pool.query<{ id: number; created_at: Date }>(`SELECT id, created_at FROM tasks WHERE created_at > now() - interval '12 weeks' AND task_type = 'change' AND pr_number IS NOT NULL ORDER BY id`);
        const files = await latestFiles(rows.map((r) => Number(r.id)));
        return previewSavings(rows.filter((r) => files.has(Number(r.id))).map((r) => ({ id: Number(r.id), at: r.created_at.toISOString(), files: files.get(Number(r.id))! })));
      },
      raiseLimit: async (monthlyUsd: unknown) => {
        if (config.mode !== 'single') throw new NotFound('Usage is not available in multi-user mode yet.');
        return service.raiseMonthlyLimit(monthlyUsd);
      },
    },

    // Per-task data: the task is checked first, so another user's id returns nothing.
    // Files a session declared or edited (paths only), for live file tracking (filetrack.ts).
    files: {
      report: async (taskId: number, paths: string[], mode: FileMode, source: 'declared' | 'edit') => {
        await task(taskId);
        return reportFiles(taskId, paths, mode, source);
      },
      list: async (taskId: number) => {
        await task(taskId);
        return listTaskFiles(taskId);
      },
      // What the card and the status tools show (OP #635), and the History numbers.
      view: async (taskId: number) => fileView(await task(taskId)),
      measures: (projectId?: number) => fileMeasures(projectId, userId),
    },
    events: {
      list: async (taskId: number, opts: { limit?: number; after?: number } = {}) => {
        await task(taskId);
        return listEvents(taskId, opts);
      },
      add: async (e: NewEvent) => {
        await task(e.taskId);
        return addEvent(e);
      },
    },
    // Plain notes on a task: they start no run, the next run's brief carries them.
    comments: {
      list: async (taskId: number) => {
        await task(taskId);
        return listComments(taskId);
      },
      add: async (taskId: number, text: string, author = 'owner') => {
        await task(taskId);
        return addComment(taskId, text, author, userId);
      },
      remove: async (taskId: number, id: number) => {
        await task(taskId);
        return deleteComment(taskId, id);
      },
    },

    requests: {
      get: async (taskId: number) => {
        await task(taskId);
        return getRequests(taskId);
      },
    },
    rounds: {
      list: (f: RoundFilter = {}) => listRounds({ ...f, userId }),
      conflictCounts: (projectId?: number) => conflictCounts(projectId, userId),
      finalAnswers: async (taskId: number) => {
        await task(taskId);
        return finalAnswers(taskId);
      },
    },
    activity: {
      list: (o: ActivityOptions = {}) => listActivity({ ...o, userId }),
    },
    waits: {
      open: (projectId?: number) => openWaits(projectId, userId),
    },

    // Sketches: the sketch's owner is checked first; another user's sketch behaves like a missing one.
    sketches: {
      start: async (input: Parameters<typeof sketches.startSketch>[0]) => {
        await project(input.project);
        return sketches.startSketch({ ...input, userId });
      },
      revise: async (input: Parameters<typeof sketches.reviseSketch>[0]) => {
        const s = await getSketch(input.id);
        if (!s || s.userId !== userId) return { ok: false as const, message: `There's no sketch ${input.id}.` };
        return sketches.reviseSketch(input);
      },
      show: async (id: string, version?: number) => {
        const s = await getSketch(id);
        return s && s.userId === userId ? sketches.showSketch(id, version) : null;
      },
      list: async (projectId?: number) => (await sketches.listSketches(projectId)).filter((s) => s.userId === userId),
      keep: async (id: string, version?: number) => {
        const s = await getSketch(id);
        if (!s || s.userId !== userId) return { ok: false as const, message: `There's no sketch ${id}.` };
        return sketches.keepSketch(id, version);
      },
      makeReal: async (ids: string[], extra?: string) => {
        for (const id of ids) {
          const s = await getSketch(id);
          if (!s || s.userId !== userId) return { ok: false as const, message: `There's no sketch ${id}.` };
        }
        return sketches.makeSketchReal(ids, extra);
      },
      discard: async (id: string) => {
        const s = await getSketch(id);
        if (!s || s.userId !== userId) return { ok: false as const, message: `There's no sketch ${id}.` };
        return sketches.discardSketch(id);
      },
    },

    // The service layer, every entry point checked for ownership.
    svc: {
      startTask: async (p: Project, ...rest: Parameters<typeof service.startTask> extends [unknown, ...infer R] ? R : never) => {
        await project(p.id);
        return service.startTask(p, ...rest);
      },
      deriveTitle: service.deriveTitle,
      backfillPullTitles: async (p: Project) => {
        await project(p.id);
        return service.backfillPullTitles(p);
      },
      // Preview host (OP #552): the signed link to the fixed address, the open log and the shared preview data.
      previewOpen: async (p: Project, i: { task?: number | string | null; path?: string | null }) => { await project(p.id); return previewOpenLink(p.id, userId, i); },
      previewOpens: async (p: Project) => { await project(p.id); return recentOpens(p.id); },
      previewData: async (p: Project) => { await project(p.id); return previewDataStatus(p.id); },
      resetPreviewData: async (p: Project, requested: boolean) => { await project(p.id); return resetPreviewData(p.id, requested); },
      approvePreviewMigration: async (p: Project, hash: string) => { await project(p.id); await queueSharedMigrate(p.id, hash); return { text: 'Queued: the schema change is applied to the shared preview data.' }; },
      resetStaging: async (p: Project, requested: boolean) => {
        await project(p.id);
        return service.resetStaging(p, requested);
      },
      approveSchema: async (p: Project, env: string, code?: string) => {
        await project(p.id);
        return service.approveSchema(p, env, code);
      },
      editBacklogTask: async (id: number, e: Parameters<typeof service.editBacklogTask>[1]) => {
        await task(id);
        if (e.projectId !== undefined) await project(e.projectId);
        return service.editBacklogTask(id, e);
      },
      startBacklogTask: byTask(service.startBacklogTask),
      startAwaitingNow: byTask(service.startAwaitingNow),
      setTaskDependencies: async (id: number, deps: Parameters<typeof service.setTaskDependencies>[1]) => {
        await task(id);
        for (const d of deps) await task(d.task_id);
        return service.setTaskDependencies(id, deps);
      },
      // Bulk actions: every task must be this user's before anything runs.
      // Settles only tasks the caller already got from a scoped list.
      settleProdTasks: service.settleProdTasks,
      deployManyToProd: async (ids: number[], ...rest: DropFirst<typeof service.deployManyToProd>) => {
        for (const i of ids) await task(i);
        return service.deployManyToProd(ids, ...rest);
      },
      sendBackManyToUpdate: async (ids: number[], ...rest: DropFirst<typeof service.sendBackManyToUpdate>) => {
        for (const i of ids) await task(i);
        return service.sendBackManyToUpdate(ids, ...rest);
      },
      archiveMany: async (ids: number[], ...rest: DropFirst<typeof service.archiveMany>) => {
        for (const i of ids) await ownOnly(i);
        return service.archiveMany(ids, ...rest);
      },
      scheduleTask: async (id: number, deps: Parameters<typeof service.scheduleTask>[1], instruction?: string | null) => {
        await task(id);
        for (const d of deps) await task(d.task_id);
        return service.scheduleTask(id, deps, instruction);
      },
      unscheduleTask: byTask(service.unscheduleTask),
      chainTasks: async (ids: number[], ...rest: DropFirst<typeof service.chainTasks>) => {
        for (const i of ids) await task(i);
        return service.chainTasks(ids, ...rest);
      },
      setTaskKind: byTask(service.setTaskKind),
      setTaskExclusive: byTask(service.setTaskExclusive),
      deployToProdWeb: byTask(service.deployToProdWeb),
      continueTask: byTask(service.continueTask),
      stopTask: byTask(service.stopTask),
      steerTask: byTask(service.steerTask),
      reconcileRun: byTask(service.reconcileRun),
      refresh: byTask(service.refresh),
      deployToStaging: byTask(service.deployToStaging),
      putOnStaging: byTask(service.putOnStaging),
      deployToProd: byTask(service.deployToProd),
      cancelDeployAfter: byTask(service.cancelDeployAfter),
      cancelSendAfter: byTask(service.cancelSendAfter),
      goesLiveWith: (async (id: number, fixId?: number) => {
        await task(id);
        if (fixId !== undefined) await task(fixId);
        return service.goesLiveWith(id, fixId);
      }) as (id: number, fixId?: number) => Promise<string>,
      rerunFailedChecks: byTask(service.rerunFailedChecks),
      findOutWhatFailed: byTask(service.findOutWhatFailed),
      removeFromProdBatch: byTask(service.removeFromProdBatch),
      // OP #647: Release the prod lock. The project must be this user's, and the role must be one that can approve there.
      releaseProdLock: async (projectId: number) => {
        await project(projectId);
        const p = await principalFor(userId, orgId);
        const role = p ? await roleOnProject(p, projectId) : null;
        if (role === null || !can(role, 'release_prod_lock')) throw new Error("Your role on this project can't release the prod lock: only people who can approve deploys here can.");
        return service.releaseProdLock(projectId, userId);
      },
      // OP #750: only the task's owner or a project owner/admin closes or archives it.
      closeTask: byTask(async (id: number, ...rest: DropFirst<typeof service.closeTask>) => { await ownOnly(id); return service.closeTask(id, ...rest); }),
      archiveTask: byTask(async (id: number, ...rest: DropFirst<typeof service.archiveTask>) => { await ownOnly(id); return service.archiveTask(id, ...rest); }),
      unarchiveTask: byTask(service.unarchiveTask),
      rerunPreview: byTask(service.rerunPreview),
      requestFullCheck: byTask(service.requestFullCheck),
      setPreviewChoice: byTask(service.setPreviewChoice),
      // OP #702: one rename for tasks (features have `features.rename`); owner, admin and project admin.
      renameTask: async (id: number, title: unknown) => {
        const t = await task(id);
        const p = await principalFor(userId, orgId);
        const role = p ? await roleOnProject(p, t.projectId) : null;
        if (role === null || !can(role, 'rename')) throw new Error("Your role on this project can't rename tasks: only owners and admins can.");
        return service.renameTask(id, title);
      },
      setChecksChoice: byTask(setChecksChoice),
      answerHostOffline: byTask(answerHostOffline),
      answerStartFailure: byTask(answerStartFailure),
      setTaskPreviewPlace: byTask(setTaskPreviewPlace),
      markLive: byTask(service.markLive),
      stopDeploy: byTask(service.stopDeploy),
      retryStuck: byTask(service.retryStuck),
      runOnGithubInstead: byTask(service.runOnGithubInstead),
      manualDone: byTask(service.manualDone),
      schemaApprovalView: byTask(service.schemaApprovalView),
      requestSchemaCode: byTask(service.requestSchemaCode),
      approveSchemaWeb: byTask(service.approveSchemaWeb),
      planView: byTask(service.planView),
      diagnosisView: byTask(service.diagnosisView),
      turnDiagnosisIntoTask: byTask(service.turnDiagnosisIntoTask),
      answerPlanQuestion: byTask(service.answerPlanQuestion),
      commitPlanAnswers: byTask(service.commitPlanAnswers),
      spawnTasksFromPlan: byTask(service.spawnTasksFromPlan),
      computerPushed: byTask(service.computerPushed),
      // Reports from a project's own pipeline: the project is this user's by construction (see `forRepo`).
      runFinished: service.runFinished,
      previewReady: service.previewReady,
      deployReported: service.deployReported,
    },
  };
}

type DropFirst<F> = F extends (a: never, ...rest: infer R) => unknown ? R : never;

export type Scope = ReturnType<typeof scope>;

// The hook receivers are called by a project's pipeline with the repo's secret, not by a user.
// The repo names the owner: this returns the project together with its owner's scope.
// (Two users onboarding the same repo needs per-repo secrets: the GitHub App tasks.)
export async function forRepo(owner: string, name: string): Promise<{ project: Project; scope: Scope } | null> {
  const project = await findProjectByRepo(owner, name);
  return project ? { project, scope: scope(project.userId) } : null;
}
