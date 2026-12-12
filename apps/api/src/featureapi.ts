// Features UI and tools (OP #558, plan #554 part 4): the one place the web, the REST routes and MCP read and change features.
// The engine (releaseengine.ts) does the work; this checks who may, shapes what the screens need and keeps the words plain.
import { featureWaitingLine, showsChecks, type FeatureChecksView } from './featurechecks.js';
import { createChecksReader } from './featurechecksread.js';
import { loadMembers } from './repos/approvals.js';
import type { Member } from './approvals.js';
import { can, type Action, type Role } from './permissions.js';
import { principalFor, roleOnProject } from './orgs.js';
import { getProject, listProjects, type Project } from './repos/projects.js';
import { getTasksByIds, listTasks, type Task } from './repos/tasks.js';
import { taskExtras } from './taskextras.js';
import { loadOwners, taskOwnerId } from './repos/owners.js';
import { mayActOnOwned, OWNER_DENIED, type Owner } from './owners.js';
import { attachWaits } from './waits.js';
import { getRelease, getReleaseTask, updateRelease, addReleaseEvent, deleteRelease, removeTaskFromRelease, listReleaseEvents, listReleaseTasks, releaseTaskPlaces, countReleaseTasks, listReleases, releaseOfTask, type Release } from './repos/releases.js';
import { setSettings } from './repos/settings.js';
import { getProjectPlacement, loadMachines } from './machines.js';
import { AGENTS, DEFAULT_AGENT, DEFAULT_MACHINE, agentOf, checkRunsWith, runsWithLock } from './featureruns.js';
import * as engine from './releaseengine.js';
import { realDeps } from './releasewire.js';
import * as github from './github.js';
import { trackedFiles } from './repos/taskfiles.js';
import { projectFeatureVerdicts } from './conflictenginewire.js';
import { createSwr } from './swr.js';
import { warningLine, type FeatureVerdict } from './conflictengine.js';
import { approveButton, featureApproval, reconcileChecks, deleteGate, frontOfQueue, goFirstOverlap, goFirstWarning, goingOutBox, headerPill, releaseQueue, type ApproveButton, type DeleteGate, type GoingOutBox, type QueueView } from './featurepage.js';
import { featureRef, parseFeatureRef, featureTaskActions, featureTaskWaitsForOwner, taskHref, taskInFeatureClash, fixingFeatureClash, readyForFeatureReview, type FeatureTaskAction } from './taskrules.js';
import { featurePrUrl } from './featurepr.js';
import { checksLinkOf } from './statuslink.js';
import { previewPlace, type PreviewPlace } from './previewplace.js';
import { effectiveMachine, machineStatus, type MachineStatus } from './placement.js';
import { GITHUB_PREVIEW_LABEL } from './fastmode.js';
import { PREVIEW_ON_LABEL } from './previewrule.js';
import { config } from './config.js';
import { checkTitle, renamedLine } from './rename.js';
import { type BoardOverride, movedLine, overrideFor, parsePlace, whyNotMove } from './featuremove.js';
import { cannotJoin, nextHeldBy, stagePath, taskIsGone, type ChecksMode, type ReleaseTaskState } from './releases.js';

export const STAGE_WORDS: Record<string, { label: string; note: string }> = {
  building: { label: 'Building', note: 'Tasks are being added and approved into the feature.' },
  ready_for_qa: { label: 'Ready for QA', note: 'On staging, waiting for QA to test it.' },
  qa_approved: { label: 'QA approved', note: 'QA has approved, so prod is open.' },
  on_staging: { label: 'On staging', note: 'On staging. Next sends it to prod.' },
  live: { label: 'Live', note: 'Live in prod, all its tasks together.' },
};

export interface FeatureTaskView {
  taskId: number; ref: string; title: string; state: ReleaseTaskState; kind: string | null; mergeSha: string | null; updatedAt: string; runActive: boolean;
  /** What can be done with it right now, so the screen shows only buttons that work. */
  actions: FeatureTaskAction[];
  /** The task's own status label, shown instead of "Waiting for you" while it is not ready for review. */
  statusLabel: string;
  /** Waiting for the owner's decision: waiting and ready for review (taskrules `featureTaskWaitsForOwner`). */
  waitsForOwner: boolean;
  /** OP #785: in a clash with the feature right now (taskrules `taskInFeatureClash`). */
  clash: boolean;
}
/** One reader for the process: the checks of a branch head are kept for a few seconds and shared (OP #744). */
const checksReader = createChecksReader({ runsForSha: github.runsForSha, failedJobLabel: github.failedJobLabel });
/** How long a page waits for GitHub's checks before it says "Checking…" and lets the next poll fill it in. */
const CHECKS_WAIT_MS = 0; // OP #768: a page never waits on GitHub; the cache answers and a background read refreshes it
const factsCache = createSwr<{ runUrl: string | null; pending: string[]; failure: string | null }>(15_000);
const verdictCache = createSwr<Awaited<ReturnType<typeof projectFeatureVerdicts>>>(60_000);

export interface FeatureView {
  id: number; number: number; /** The customer-facing id, OP-F31 (OP #686). `id` is internal. */ ref: string; projectId: number; projectName: string; title: string; state: string; stage: string; stageLabel: string;
  tasksIn: number; tasksTotal: number; /** Tasks that have not started (taskrules `featureIsBacklog`). */ notStarted: number; going: boolean; prodState: string | null; createdAt: string; /** OP #805: where the owner put it, or null (derived). */ boardOverride: BoardOverride | null;
  /** True when the feature is empty and open, so Delete works (OP #704). */
  /** The feature's one machine and one agent (keys), for the list and the task window strip. */
  runsMachine: string; runsAgent: string;
  /** OP #750: who created the feature. */
  owner: Owner | null;
  /** OP #748: the feature's pull request on GitHub (or the compare page); null while the release branch holds nothing. Built from stored data only. */
  prUrl: string | null;
  /** OP #744: the checks of the feature branch's latest commit; null for Live and closed features. */
  checks?: FeatureChecksView | null;
  /** OP #791: what the Status column reads, for open features only (one batched read per project). */
  /** OP #806: where the Status text links to (`statuslink.ts`): the feature's checks run (never a cleanup or skipped run, else the PR's Checks tab) and its production run. */
  checksUrl?: string | null; deployUrl?: string | null;
  statusTasks?: { href: string; runUrl: string | null; prUrl: string | null; ref: string; place: 'waiting' | 'in_feature' | 'rejected' | 'taken_out'; statusKey: string; activityKey: string | null; waiting: string | null; checks: string | null; conflicts: boolean; previewDeploy: string | null }[];
}
export interface RunsWith {
  machine: string; agent: string; machineLabel: string; agentLabel: string;
  /** OP #774: true when the feature has no choice of its own and follows the project default; `machineLabel` is then the default's name. */
  inherited: boolean;
  machines: { key: string; label: string; sub: string; available: boolean; status?: string }[];
  /** OP #763: where the feature preview lives (machine or cloud), what to say about it and whether to offer the cloud. */
  previewPlace: PreviewPlace;
  agents: { id: string; label: string; connected: boolean }[];
  locked: string | null;
}
export interface FeatureDetail extends FeatureView {
  rules: { useStaging: boolean; requireQa: boolean; checksMode: ChecksMode };
  path: { id: string; label: string; note: string; current: boolean; done: boolean }[];
  tasks: FeatureTaskView[];
  /** The finished board rows of these tasks (same shape as `GET /tasks`, without the plan), so the page needs no other request. */
  rows: Record<string, unknown>[];
  events: { id: number; kind: string; taskId: number | null; actorUserId: number | null; reason: string | null; body: string | null; createdAt: string }[];
  next: { label: string; held: string | null; button?: ApproveButton; /** OP #762: false = no Approve button; `stateText` says why in words. */ approvable: boolean; stateText: string | null } | null;
  canBack: boolean; canRevert: boolean; previewUrl: string | null; branch: string; prNumber: number | null;
  queueNote: string | null;
  runsWith: RunsWith;
  /** OP #684: the one GitHub status box inside the Live step (null when there is nothing to say), the header pill, the release queue, the Go first warning and the Delete feature gate. */
  goingOut: GoingOutBox | null;
  pill: { label: string; tone: 'accent' | 'amber' | 'red' | 'plain' };
  queue: QueueView;
  goFirstWarning: string | null;
  /** OP #757: the conflict engine's verdict for this feature (API only, no screen yet): free, merge main first, or conflict; plus the warn-only overlaps with other features. */
  overlap: { verdict: FeatureVerdict['kind']; reason: string | null; files: string[]; target: string | null; warning: string | null } | null;
  deleteGate: DeleteGate;
}

export class FeatureError extends Error {}
const bad = (m: string): never => { throw new FeatureError(m); };

export function featuresFor(userId: number, orgId: number | undefined, sc: { requireProject(id: number): Promise<Project>; requireTask(id: number): Promise<Task> }) {
  const roleOn = async (projectId: number): Promise<Role> => {
    const p = await principalFor(userId, orgId);
    const role = p ? await roleOnProject(p, projectId) : null;
    if (!role) throw new FeatureError(`There's no project with id ${projectId}.`);
    return role;
  };
  const need = async (projectId: number, action: Action, what: string): Promise<Role> => {
    const role = await roleOn(projectId);
    if (!can(role, action)) bad(`Your role on this project can't ${what}.`);
    return role;
  };
  /** OP #750: only the owner of the thing, or a project owner/admin, may act on it; everyone else may comment. */
  const needOwn = (role: Role, ownerId: number | null | undefined): void => { if (!mayActOnOwned(role, userId, ownerId)) bad(OWNER_DENIED); };
  const actor = async (projectId: number, role: Role): Promise<engine.Actor> => {
    const m = (await loadMembers(projectId)).members.find((x) => x.userId === userId);
    const member: Member = m ?? { userId, agent: false, role, riskLimit: null, kinds: null, legs: null, canOverride: null };
    return { userId, member };
  };
  const feature = async (id: number): Promise<Release> => {
    const r = Number.isFinite(id) ? await getRelease(id) : null;
    if (!r) return bad(`There's no feature with id ${id}.`);
    await roleOn(r.projectId); // hides features of other projects
    return r;
  };
  const taskFeature = async (taskId: number): Promise<{ task: Task; rt: NonNullable<Awaited<ReturnType<typeof getReleaseTask>>>; release: Release }> => {
    const task = await sc.requireTask(taskId);
    const rt = await getReleaseTask(taskId);
    const release = rt ? await getRelease(rt.releaseId) : null;
    if (!rt || !release) return bad('This task is not in a feature.');
    return { task, rt, release };
  };
  const done = <T extends { ok: boolean }>(o: T): T => {
    if (!o.ok) throw new FeatureError((o as unknown as { reason: string }).reason);
    return o;
  };

  // The project's default machine, read once per project for this request (OP #774).
  const defaults = new Map<number, Promise<{ key: string }>>();
  const projectDefaultOf = (projectId: number): Promise<{ key: string }> => {
    if (!defaults.has(projectId)) defaults.set(projectId, getProjectPlacement(projectId).then((p) => p.default, () => ({ key: DEFAULT_MACHINE })));
    return defaults.get(projectId)!;
  };

  const view = async (r: Release, projectName: string, code: string | null, repo: { repoOwner: string; repoName: string }, counts?: { total: number; in: number; notStarted: number }): Promise<FeatureView> => {
    const { repoOwner, repoName } = repo;
    const c = counts ?? (await countReleaseTasks([r.id])).get(r.id) ?? { total: 0, in: 0, notStarted: 0 };
    const owner = r.createdByUserId ? (await loadOwners([r.createdByUserId])).get(r.createdByUserId) ?? null : null;
    return {
      id: r.id, number: r.number, ref: featureRef(code, r.number), projectId: r.projectId, projectName, title: r.title, state: r.state, stage: r.stage, stageLabel: STAGE_WORDS[r.stage]?.label ?? r.stage,
      tasksIn: c.in, tasksTotal: c.total, notStarted: c.notStarted, going: r.state === 'going_out', prodState: r.prodState, createdAt: r.createdAt, boardOverride: r.boardOverride,
      runsMachine: effectiveMachine(r.runsMachine, await projectDefaultOf(r.projectId)).key, runsAgent: r.runsAgent ?? DEFAULT_AGENT, owner,
      prUrl: featurePrUrl({ repoOwner, repoName, branch: r.branch, prNumber: r.prNumber, headSha: r.headSha }),
    };
  };

  const runsWithOf = async (r: Release, tasks: { runActive: boolean }[]): Promise<RunsWith> => {
    const mine = (await loadMachines(r.projectId).catch(() => [])).filter((m) => m.kind === 'local_agent');
    const machines: RunsWith['machines'] = [
      ...mine.map((m) => ({ key: `machine:${m.id}`, label: m.name, sub: 'Local machine', available: true, status: machineStatus(m, Date.now()) as string })),
      { key: 'github', label: 'GitHub', sub: 'Built on GitHub Actions', available: true },
      { key: 'cloud', label: 'Cloud', sub: 'OpenPocket cloud agent, not connected yet', available: false },
    ];
    const def = await projectDefaultOf(r.projectId);
    const { key: machine, inherited } = effectiveMachine(r.runsMachine, def);
    const agent = agentOf(r.runsAgent);
    const chosen = machines.find((m) => m.key === machine);
    const place = previewPlace({ choice: r.previewChoice === 'cloud' || r.previewChoice === 'machine' ? r.previewChoice : null, machineKey: machine, machineLabel: chosen?.label ?? 'GitHub', machineStatus: (chosen?.status as MachineStatus | undefined) ?? null });
    return { previewPlace: place, machine, agent: agent.id, machineLabel: chosen?.label ?? 'GitHub', inherited, agentLabel: agent.label, machines, agents: AGENTS.map((a) => ({ id: a.id, label: a.label, connected: a.connected })), locked: runsWithLock(tasks) };
  };

  /** What GitHub is doing for this feature: the run page and the names of runs still going. Never throws; empty facts when GitHub can not be read. */
  const githubFacts = async (r: Release, project: Project, checksRunning = false): Promise<{ runUrl: string | null; pending: string[]; failure: string | null }> => {
    const failedOut = r.state === 'open' && r.prodState === 'failed' && !!r.deploySha;
    const deploying = r.state === 'going_out' || failedOut;
    const sha = deploying ? r.deploySha : r.prodState === 'checking' || (checksRunning && r.state === 'open') ? r.headSha : null;
    if (!sha) return { runUrl: null, pending: [], failure: null };
    const load = async () => {
      const runs = (await github.runsForSha({ owner: project.repoOwner, name: project.repoName }, sha)) ?? [];
      const active = runs.filter((x) => x.status !== 'completed');
      const shown = active[0] ?? [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      // OP #778: a failed going-live run names its failing job the same way a task run does (`failedJobLabel`, "unit: Run tests failed").
      const bad = r.prodState === 'failed' ? [...runs].filter((x) => x.status === 'completed' && x.conclusion !== 'success').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] : undefined;
      const failLabel = bad?.id ? await github.failedJobLabel({ owner: project.repoOwner, name: project.repoName }, bad.id).catch(() => null) : null;
      // OP #806: while the checks run, "Open run" is the checks run of the head commit (`statuslink.ts`), never the newest run (a skipped Cleanup).
      const runUrl = deploying ? (bad ?? shown)?.url ?? null : checksLinkOf(runs, featurePrUrl({ repoOwner: project.repoOwner, repoName: project.repoName, branch: r.branch, prNumber: r.prNumber, headSha: r.headSha }));
      return { runUrl, pending: active.map((x) => x.name), failure: failLabel ? `${failLabel}.` : null };
    };
    return factsCache.peek(`${project.id}@${sha}@${r.prodState}`, load).value ?? { runUrl: null, pending: [], failure: null }; // never waits on GitHub
  };
  /** OP #806: the two links the Status text can point at, from the same facts as the feature page's Open run button. */
  const statusUrls = async (r: Release, project: Project, prUrl: string | null, checksRunning: boolean): Promise<{ checksUrl: string | null; deployUrl: string | null }> => {
    if (r.state === 'live' || r.state === 'closed') return { checksUrl: null, deployUrl: null };
    const live = await githubFacts(r, project, checksRunning);
    const deploying = r.state === 'going_out' || (r.state === 'open' && r.prodState === 'failed' && !!r.deploySha);
    return { checksUrl: deploying ? (prUrl ? `${prUrl.replace(/\/+$/, '')}/checks` : null) : live.runUrl ?? (prUrl ? `${prUrl.replace(/\/+$/, '')}/checks` : null), deployUrl: deploying ? live.runUrl : null };
  };
  /** The checks of a feature's branch head (OP #740, #744): cached, and a page waits for GitHub at most CHECKS_WAIT_MS. */
  const branchChecks = async (r: Release, project: Project): Promise<FeatureChecksView | null> =>
    showsChecks(r.state) ? checksReader.read({ owner: project.repoOwner, name: project.repoName }, r.headSha, CHECKS_WAIT_MS).catch(() => null) : null;
  /** The runs to stop or re-run for a feature: its head (checks) or its merge commit (deploy). */
  const runsOf = async (r: Release, sha: string | null) => {
    const project = (await getProject(r.projectId))!;
    const repo = { owner: project.repoOwner, name: project.repoName };
    return { repo, runs: sha ? (await github.runsForSha(repo, sha)) ?? [] : [] };
  };

  const detail = async (id: number): Promise<FeatureDetail> => {
    const r = await feature(id);
    const project = (await getProject(r.projectId))!;
    const fs = await engine.featureSettings(r.projectId);
    const rts = await listReleaseTasks(r.id);
    const tasks: FeatureTaskView[] = [];
    // One query for every task of the feature, and one more for what they wait on (no per-task round trips).
    const full = await getTasksByIds(rts.map((x) => x.taskId));
    const byId = new Map(full.map((t) => [t.id, t]));
    const openRts = rts.map((x) => { const t = byId.get(x.taskId); return { ...x, gone: t ? taskIsGone(t) : true }; });
    const need = [...new Set(full.flatMap((t) => [...(t.dependsOn ?? []).map((d) => d.taskId), ...(t.deployAfter?.ids ?? []), ...(t.sendAfter?.ids ?? [])]))].filter((i) => !byId.has(i));
    const waited = attachWaits(full, await getTasksByIds(need));
    const extras = await taskExtras(full);
    const rows = waited.map(({ plan: _plan, ...rest }) => ({ ...rest, ...(extras.get(rest.id) ?? {}) }) as Record<string, unknown>);
    const allEvents = await listReleaseEvents(r.id);
    for (const rt of rts) {
      const t = byId.get(rt.taskId);
      if (!t) continue;
      const open = r.state === 'open';
      tasks.push({
        taskId: t.id, ref: t.ref, title: t.title, state: rt.state, kind: t.kind ?? null, mergeSha: rt.mergeSha, updatedAt: t.updatedAt, runActive: Boolean(t.runActive || t.state === 'working' || t.state === 'queued'),
        actions: featureTaskActions({ featureOpen: open, state: rt.state, statusKey: t.status.key, previewDeploy: t.previewDeploy, checks: t.checks, conflicts: t.conflicts }),
        statusLabel: t.status.label, waitsForOwner: featureTaskWaitsForOwner({ state: rt.state, statusKey: t.status.key, previewDeploy: t.previewDeploy, checks: t.checks, conflicts: t.conflicts }),
        clash: open && taskInFeatureClash({ state: rt.state, conflicts: t.conflicts, fixing: fixingFeatureClash({ state: rt.state, runActive: Boolean(t.runActive), events: allEvents.filter((e) => e.taskId === t.id), now: Date.now(), createdAt: (id) => allEvents.find((e) => e.id === id)?.createdAt ?? '' }) }),
      });
    }
    const rules = { useStaging: fs.useStaging, requireQa: fs.requireQa };
    const ids = stagePath(rules);
    const cur = r.state === 'live' ? 'live' : ids.includes(r.stage) ? r.stage : 'building';
    const at = ids.indexOf(cur);
    const nextId = ids[at + 1];
    const held = r.state === 'open' ? nextHeldBy(openRts) : null;
    const all = await listReleases(r.projectId);
    const busy = all.find((x) => x.state === 'going_out' && x.id !== r.id);
    const queued = r.state === 'open' && r.goOutRequestedAt && busy;
    const ahead = r.state === 'open' && r.goOutRequestedAt && busy ? { id: busy.id, number: busy.number, title: busy.title } : null;
    const live = await githubFacts(r, project);
    const bc = await branchChecks(r, project);
    const box = goingOutBox({ state: r.state, prodState: r.prodState, requested: Boolean(r.goOutRequestedAt), ahead, startedAt: r.goingOutAt, now: Date.now(), failure: live.failure, runUrl: live.runUrl, pendingChecks: live.pending, deployFailed: r.state === 'open' && !!r.deploySha });
    const checksShown = reconcileChecks(bc, box);
    const approval = featureApproval({ state: r.state, prodState: r.prodState, requested: Boolean(r.goOutRequestedAt), box });
    const queue = releaseQueue(all.map((x) => ({ id: x.id, number: x.number, title: x.title, state: x.state, prodState: x.prodState, goingOutAt: x.goingOutAt, goOutRequestedAt: x.goOutRequestedAt, deploySha: x.deploySha, createdAt: x.createdAt })), r.id);
    const myPos = queue.rows.find((m) => m.mine)?.position ?? 0;
    const first = queue.rows.filter((q) => q.position !== null && !q.mine && q.position < myPos);
    let warning: string | null = null;
    if (queue.canGoFirst && first.length) {
      const mine = [...new Set([...(await trackedFiles(rts.map((x) => x.taskId))).values()].flat())];
      const others: { number: number; files: string[] }[] = [];
      for (const q of first) others.push({ number: q.number, files: [...new Set([...(await trackedFiles((await listReleaseTasks(q.id)).map((x) => x.taskId))).values()].flat())] });
      warning = goFirstWarning(r.number, goFirstOverlap(mine, others), first.map((q) => q.number));
    }
    const ov = await overlapOf(r);
    return {
      ...(await view(r, project.name, project.code, project)), checks: checksShown,
      goingOut: box, pill: headerPill(STAGE_WORDS[r.stage]?.label ?? r.stage, box, r.state), queue, goFirstWarning: warning, overlap: ov,
      deleteGate: deleteGate({ state: r.state, taskCount: openRts.filter((x) => !x.gone).length }),
      rules: { ...rules, checksMode: fs.checksMode },
      path: ids.map((s, i) => ({ id: s, label: STAGE_WORDS[s]?.label ?? s, note: stageNote(s, rules), current: i === at, done: i < at })),
      tasks, rows,
      events: allEvents.map((e) => ({ id: e.id, kind: e.kind, taskId: e.taskId, actorUserId: e.actorUserId, reason: e.reason, body: e.body, createdAt: e.createdAt })),
      next: r.state === 'open' && nextId ? { label: nextLabel(nextId, rules), held, approvable: approval.approvable, stateText: approval.stateText, ...(nextId === 'live' && approval.approvable ? { button: approveButton({ label: nextLabel(nextId, rules), held, checks: checksShown && checksShown.state !== 'unknown' ? checksShown.state : 'none', checksUrl: checksShown?.url ?? null }) } : {}) } : null,
      canBack: false, // Back needs staging (part 2): from Building there is nothing earlier.
      canRevert: r.state === 'live' || (r.state === 'going_out' && r.prodState === 'live'),
      previewUrl: null,
      runsWith: await runsWithOf(r, tasks),
      branch: r.branch, prNumber: r.prNumber,
      queueNote: (queued && busy ? `Feature ${await label(busy)} is going out first. This one starts when it is live.` : null) ?? ((r.state === 'open' || r.state === 'going_out') ? featureWaitingLine(r.prodState) : null),
    };
  };

  const overlapOf = async (r: Release): Promise<FeatureDetail['overlap']> => {
    const v = verdictCache.peek(String(r.projectId), () => projectFeatureVerdicts(r.projectId)).value?.verdicts.get(r.id); // stored result, refreshed in the background
    if (!v) return null;
    return { verdict: v.kind, reason: v.reason, files: 'files' in v ? v.files : [], target: v.kind === 'merge_first' ? (v.target === 'main' ? 'main' : v.target.ref) : null, warning: warningLine(v.warnings) };
  };

  const label = async (r: { projectId?: number; number: number }): Promise<string> => featureRef(r.projectId ? (await getProject(r.projectId))?.code : null, r.number);
  // A feature as a person says it ("OP-F31") or as an old link or tool call carried it (the internal id) into the internal id.
  const resolve = async (input: unknown): Promise<number> => {
    const p = parseFeatureRef(input);
    if (!p) return bad(`"${String(input)}" is not a feature. Say a ref like OP-F31.`);
    if (p.kind === 'id') return p.id;
    for (const pr of await listProjects(userId, orgId)) {
      if (pr.code.toUpperCase() !== p.code) continue;
      const hit = (await listReleases(pr.id)).find((r) => r.number === p.number);
      if (hit) return hit.id;
    }
    return bad(`There's no feature ${featureRef(p.code, p.number)}.`);
  };

  return {
    resolve,
    /** Features of one project, or of all the user's projects. Every feature is listed. */
    list: async (projectId?: number): Promise<FeatureView[]> => {
      const projects = projectId ? [await sc.requireProject(projectId)] : await listProjects(userId, orgId);
      const out: FeatureView[] = [];
      for (const p of projects) {
        const rs = await listReleases(p.id);
        const counts = await countReleaseTasks(rs.map((r) => r.id)); // one grouped query per project, not one per feature
        const openIds = rs.filter((r) => r.state === 'open' || r.state === 'going_out').map((r) => r.id);
        const places = await releaseTaskPlaces(openIds);
        const taskById = new Map((await getTasksByIds([...new Set([...places.values()].flat().map((x) => x.taskId))])).map((t) => [t.id, t]));
        const taskFacts = (id: number): FeatureView["statusTasks"] => (places.get(id) ?? []).flatMap((x) => {
          const t = taskById.get(x.taskId);
          return t ? [{ ref: t.ref, place: x.state, statusKey: t.status.key, activityKey: t.status.activity?.key ?? null, waiting: t.status.waiting, checks: t.checks ?? null, conflicts: Boolean(t.conflicts), previewDeploy: t.previewDeploy ?? null, href: taskHref(t), runUrl: t.runUrl ?? null, prUrl: t.prUrl ?? null }] : [];
        });
        const rows = await Promise.all(rs.map(async (r) => {
          const v = await view(r, p.name, p.code, p, counts.get(r.id) ?? { total: 0, in: 0, notStarted: 0 });
          const checks = await branchChecks(r, p);
          return { ...v, checks, statusTasks: taskFacts(r.id), ...(await statusUrls(r, p, v.prUrl, checks?.state === 'running')) };
        }));
        out.push(...rows);
      }
      return out;
    },
    get: detail,
    /** The tasks of a project that could join a feature: active, not live, in a feature with no other task. */
    candidates: async (projectId: number): Promise<{ taskId: number; ref: string; title: string }[]> => {
      await sc.requireProject(projectId);
      const out: { taskId: number; ref: string; title: string }[] = [];
      for (const t of await listTasks({ projectId, activeOnly: true, userId, orgId })) {
        const cur = await releaseOfTask(t.id);
        if (cur && cur.state === 'open' && (await listReleaseTasks(cur.id)).length > 1) continue;
        if (cannotJoin({ id: t.id, projectId: t.projectId, state: t.state, prodState: t.prodState, runActive: t.runActive, followups: t.followups.length, releaseId: cur?.id ?? null }, { id: 0, projectId, state: 'open' })) continue;
        out.push({ taskId: t.id, ref: t.ref, title: t.title });
      }
      return out;
    },
    /** The feature a task is in (every task has one), for the task drawer. */
    ofTask: async (taskId: number) => {
      const t = await sc.requireTask(taskId);
      const r = await releaseOfTask(taskId);
      const rt = r ? await getReleaseTask(taskId) : null;
      const live = t.prodState === 'live';
      return { feature: r ? { id: r.id, number: r.number, ref: featureRef((await getProject(r.projectId))?.code, r.number), title: r.title, state: rt?.state ?? null } : null, live, locked: live ? 'This task is already live, so it can no longer join a feature.' : null };
    },
    create: async (projectId: number, title: string, taskIds: number[] = []): Promise<FeatureView> => {
      const role = await need(projectId, 'feature.manage', 'make a feature');
      const project = await sc.requireProject(projectId);
      for (const id of taskIds) await sc.requireTask(id);
      try {
        const r = await engine.createFeature(projectId, title, await actor(projectId, role), taskIds);
        return view(r, project.name, project.code, project);
      } catch (err) {
        return bad((err as Error).message);
      }
    },
    addTask: async (featureId: number, taskId: number) => {
      const r = await feature(featureId);
      await sc.requireTask(taskId);
      done(await engine.addTask(r.id, taskId, await actor(r.projectId, await need(r.projectId, 'feature.manage', 'add a task to a feature')), await realDeps()));
      return `Added to feature ${await label(r)}.`;
    },
    /**
     * A task leaves its feature (OP #707). Never makes one: a closed or archived task ends with no feature, nothing deploys; an open
     * task needs an existing feature to move to (`toFeatureId`). Not for merged tasks: that is Take out.
     */
    leave: async (taskId: number, toFeatureId?: number | null) => {
      const { task, release } = await taskFeature(taskId);
      const role = await need(release.projectId, 'feature.manage', 'move a task out of a feature');
      if (toFeatureId) { const dest = await feature(toFeatureId); if (dest.projectId !== release.projectId) bad('A feature belongs to one project, and this task is in another.'); }
      done(await engine.removeTask(taskId, await actor(release.projectId, role), await realDeps(), toFeatureId ?? null));
      return taskIsGone(task) ? 'It is out of the feature and has no feature now. It is closed, so nothing deploys.' : 'Moved to the feature you picked. It waits there for approval.';
    },
    approve: async (taskId: number, reason?: unknown) => {
      const { task, rt, release } = await taskFeature(taskId);
      const role = await need(release.projectId, 'feature.approve', 'approve a task into a feature');
      needOwn(role, await taskOwnerId(taskId));
      if (rt.state === 'waiting' && !readyForFeatureReview({ statusKey: task.status.key, previewDeploy: task.previewDeploy, checks: task.checks, conflicts: task.conflicts })) bad('This task is not ready for review yet.');
      const o = await engine.approveIntoFeature(taskId, await actor(release.projectId, role), await realDeps(), reason);
      // OP #762: nothing merged but work was started (conflict resolver, branch update): a result, not an error, so no screen keeps an Approve button live.
      if (!o.ok && o.conflict) return { merged: false, text: o.reason };
      done(o);
      return { merged: true, text: `Approved into feature ${await label(release)}: its branch is merged into the feature.` };
    },
    reject: async (taskId: number, reason?: unknown) => {
      const { task, rt, release } = await taskFeature(taskId);
      const role = await need(release.projectId, 'feature.approve', 'reject a task from a feature');
      needOwn(role, await taskOwnerId(taskId));
      if (rt.state === 'waiting' && !readyForFeatureReview({ statusKey: task.status.key, previewDeploy: task.previewDeploy, checks: task.checks, conflicts: task.conflicts })) bad('This task is not ready for review yet.');
      done(await engine.rejectFromFeature(taskId, await actor(release.projectId, role), reason));
      return `Rejected. It stays listed in feature ${await label(release)}, greyed out, and can be put back in.`;
    },
    putBack: async (taskId: number) => {
      const { release } = await taskFeature(taskId);
      done(await engine.putBackIn(taskId, await actor(release.projectId, await need(release.projectId, 'feature.manage', 'put a task back in'))));
      return 'Put back in: it is waiting for a decision again.';
    },
    takeOut: async (taskId: number, reason?: unknown) => {
      const { release } = await taskFeature(taskId);
      const role = await need(release.projectId, 'feature.approve', 'take a task out of a feature');
      needOwn(role, await taskOwnerId(taskId));
      done(await engine.takeOut(taskId, await actor(release.projectId, role), await realDeps(), reason));
      return `Taken out of feature ${await label(release)}: its merge is reverted and the checks run again.`;
    },
    /** Move a task to another open feature or a new one (OP #680). A merged task has its merge reverted first. */
    moveTask: async (taskId: number, target: { featureId?: unknown; newTitle?: unknown }) => {
      const { release } = await taskFeature(taskId);
      const role = await need(release.projectId, 'feature.approve', 'move a task to another feature');
      const fid = target.featureId;
      const to = typeof fid === 'number' ? { featureId: fid } : typeof target.newTitle === 'string' ? { newTitle: target.newTitle } : null;
      if (!to) return bad('Pick a feature or name a new one.');
      if (typeof fid === 'number') { const dest = await feature(fid); if (dest.projectId !== release.projectId) return bad('A feature belongs to one project, and this task is in another.'); }
      const res = done(await engine.moveTask(taskId, to, await actor(release.projectId, role), await realDeps()));
      return 'revertedMerge' in res && res.revertedMerge ? 'Moved: its merge was reverted from the old feature, and it now waits for approval in the new one.' : 'Moved: it now waits for approval in the new feature.';
    },
    /** Next: the feature goes out. Back: nothing earlier than Building until staging exists. */
    move: async (featureId: number, direction: 'next' | 'back', reason?: unknown) => {
      const r = await feature(featureId);
      const role = await need(r.projectId, 'feature.approve', 'send a feature on');
      if (direction === 'back') return bad(r.state === 'open' ? 'This feature is still Building, there is nothing earlier.' : 'A feature that is going out or live can not go back. Use Revert feature.');
      const o = done(await engine.goOut(r.id, await actor(r.projectId, role), await realDeps(), reason));
      return 'queued' in o && o.queued ? 'Queued: another feature is going out. This one starts when it is live.' : `Feature ${await label(r)} is going out. One deploy for every task in it.`;
    },
    /** Delete feature: only an empty open feature. Any task (even rejected or taken out) blocks it; the gate is one rule shared with the screen. */
    remove: async (featureId: number) => {
      const r = await feature(featureId);
      needOwn(await need(r.projectId, 'feature.manage', 'delete a feature'), r.createdByUserId);
      const rows = await engine.markGone(await listReleaseTasks(r.id));
      const g = deleteGate({ state: r.state, taskCount: rows.filter((x) => !x.gone).length });
      if (!g.allowed) bad(g.why);
      // Closed and archived tasks never hold a feature: they leave it (ending with no feature) and the empty feature goes.
      for (const x of rows.filter((y) => y.gone)) await removeTaskFromRelease(x.taskId);
      if (!(await deleteRelease(r.id))) bad('The feature has an open task now. Move it to another feature first.');
      return `Feature #${r.number} is deleted.`;
    },
    /** OP #757 "Bring in main now": merges main (and a feature that is going out) into the feature branch when they changed files it also changes. Its checks then run once, on the merged result. */
    bringInMain: async (featureId: number) => {
      const r = await feature(featureId);
      const role = await need(r.projectId, 'feature.approve', 'bring main into a feature');
      const o = done(await engine.bringInNow(r.id, await actor(r.projectId, role), await realDeps()));
      return 'line' in o ? o.line : 'Done.';
    },
    /** Stop checks: cancels the runs on the feature branch and takes the go-out request back. The feature stays Building. */
    stopChecks: async (featureId: number) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.approve', 'stop the checks of a feature');
      if (r.state !== 'open' || r.prodState !== 'checking') bad('The checks of this feature are not running.');
      const { repo, runs } = await runsOf(r, r.headSha);
      for (const x of runs.filter((y) => y.status !== 'completed')) await github.cancelRun(repo, x.id).catch(() => false);
      await updateRelease(r.id, { goOutRequestedAt: null, prodState: null });
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'stopped', actorUserId: userId, body: 'Stopped the checks. The feature is not going out.' });
      return 'Checks stopped. The feature stays open; approve it again when you want it to go out.';
    },
    /** Stop deploy: cancels the active production runs of the merge commit. The feature shows Deploy failed with Retry deploy. */
    stopDeploy: async (featureId: number) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.approve', 'stop the deploy of a feature');
      if (r.state !== 'going_out' || r.prodState === 'live' || r.prodState === 'failed') bad('This feature is not deploying.');
      const { repo, runs } = await runsOf(r, r.deploySha);
      let n = 0;
      for (const x of runs.filter((y) => y.status !== 'completed')) if (await github.cancelRun(repo, x.id).catch(() => false)) n++;
      await updateRelease(r.id, { prodState: 'failed' });
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'stopped', actorUserId: userId, body: n ? 'Stopped the production deploy.' : 'Marked the deploy stopped (no run was active).' });
      return 'Deploy stopped. Production keeps the previous version. Retry deploy runs it again.';
    },
    retryDeploy: async (featureId: number) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.approve', 'retry the deploy of a feature');
      if (r.state !== 'going_out' || r.prodState !== 'failed') bad('This feature has no failed deploy.');
      const { repo, runs } = await runsOf(r, r.deploySha);
      const plan = github.planRerun(runs);
      if (plan.action !== 'rerun') return bad(plan.reason === 'running' ? 'A run is still active.' : 'There is no failed run to run again.');
      if (!(await github.rerunFailedJobs(repo, plan.run.id))) bad('GitHub did not accept the re-run.');
      await updateRelease(r.id, { prodState: 'deploying' });
      return 'Deploy running again.';
    },
    /** Go first: this feature's request moves ahead of every feature already waiting (an open feature that has not been asked is asked now). */
    goFirst: async (featureId: number, reason?: unknown) => {
      const r = await feature(featureId);
      const role = await need(r.projectId, 'feature.approve', 'send a feature out first');
      if (r.state !== 'open') bad('Only an open feature can go first.');
      const asked = (await listReleases(r.projectId)).filter((x) => x.id !== r.id && x.state === 'open' && x.goOutRequestedAt).map((x) => x.goOutRequestedAt);
      if (!r.goOutRequestedAt) done(await engine.goOut(r.id, await actor(r.projectId, role), await realDeps(), reason));
      const cur = await getRelease(r.id);
      if (cur?.state === 'open') await updateRelease(r.id, { goOutRequestedAt: frontOfQueue(asked, Date.now()) });
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'went_first', actorUserId: userId, body: 'Moved to the front of the release queue.' });
      return `Feature #${r.number} goes first.`;
    },
    revert: async (featureId: number, reason?: unknown) => {
      const r = await feature(featureId);
      const role = await need(r.projectId, 'feature.approve', 'revert a feature');
      done(await engine.revertFeature(r.id, await actor(r.projectId, role), await realDeps(), reason));
      return `Feature ${await label(r)} is reverted and open again as Building. The previous state deploys through the normal pipeline.`;
    },
    /** OP #702: change the feature's title. The ref, number and branch stay; one History row says what it was. */
    rename: async (featureId: number, raw: unknown) => {
      const r = await feature(featureId);
      await need(r.projectId, 'rename', 'rename a feature');
      const checked = checkTitle(raw);
      if (!checked.ok) return bad(checked.error);
      const ref = await label(r);
      if (r.title === checked.title) return `${ref} is already called "${r.title}".`;
      await updateRelease(r.id, { title: checked.title });
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'renamed', actorUserId: userId, body: renamedLine(r.title, checked.title) });
      return `Renamed ${ref} to "${checked.title}". The branch keeps its name.`;
    },
    /** OP #805: Move to Active, Backlog or Archive. Nothing else about the feature changes; the one rule set is featuremove.ts. */
    moveTo: async (featureId: number, raw: unknown) => {
      const r = await feature(featureId);
      needOwn(await need(r.projectId, 'feature.manage', 'move a feature'), r.createdByUserId);
      const to = parsePlace(raw);
      if (!to) return bad('Pick Active, Backlog or Archive.');
      const deploying = !!r.prodState && ['checking', 'deploying', 'approval', 'schema'].includes(r.prodState);
      const why = whyNotMove({ state: r.state, going: r.state === 'going_out', deploying }, to);
      if (why) return bad(why);
      const ref = await label(r);
      await updateRelease(r.id, { boardOverride: overrideFor(to) });
      await addReleaseEvent({ releaseId: r.id, projectId: r.projectId, kind: 'board_moved', actorUserId: userId, body: movedLine(to) });
      return `${ref} ${movedLine(to).replace(/^Moved/, 'moved')}`;
    },
    comment: async (featureId: number, text: unknown) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.comment', 'comment on a feature');
      try {
        done(await engine.commentOnFeature(r.id, { userId }, text, await realDeps()));
      } catch (err) {
        if (err instanceof FeatureError) throw err;
        return bad((err as Error).message);
      }
      return 'Comment added. The team hears about it by their own notification settings.';
    },
    /** One machine and one agent for the whole feature. Locked while any of its tasks is running; changing the agent never moves the machine. */
    setRunsWith: async (featureId: number, patch: { machine?: unknown; agent?: unknown }) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.manage', 'change where a feature runs');
      const why = checkRunsWith(patch);
      if (why) bad(why);
      const detailed = await detail(r.id);
      if (detailed.runsWith.locked) bad(detailed.runsWith.locked);
      if (typeof patch.machine === 'string' && patch.machine.startsWith('machine:') && !detailed.runsWith.machines.some((m) => m.key === patch.machine)) bad('That machine is not on this project.');
      await updateRelease(r.id, { ...(patch.machine !== undefined ? { runsMachine: patch.machine as string } : {}), ...(patch.agent !== undefined ? { runsAgent: patch.agent as string } : {}) });
      return (await detail(r.id)).runsWith;
    },
    /** OP #763: where this feature's preview lives. Cloud puts the labels on the feature's pull request, which builds its cloud preview; machine takes the cloud choice off. */
    setPreviewChoice: async (featureId: number, choice: unknown) => {
      const r = await feature(featureId);
      await need(r.projectId, 'feature.manage', 'change where a feature preview lives');
      if (choice !== 'cloud' && choice !== 'machine') bad('Pick the cloud or the machine.');
      await updateRelease(r.id, { previewChoice: choice as string });
      const project = await getProject(r.projectId);
      if (project && r.prNumber && !config.isPreview) {
        const repo = { owner: project.repoOwner, name: project.repoName };
        if (choice === 'cloud') {
          await github.addPullLabel(repo, r.prNumber, GITHUB_PREVIEW_LABEL).catch(() => false);
          await github.removePullLabel(repo, r.prNumber, PREVIEW_ON_LABEL).catch(() => false);
          await github.addPullLabel(repo, r.prNumber, PREVIEW_ON_LABEL).catch(() => false);
        } else {
          await github.removePullLabel(repo, r.prNumber, GITHUB_PREVIEW_LABEL).catch(() => false);
        }
      }
      return (await detail(r.id)).runsWith.previewPlace;
    },
    /** The project rules: staging and QA (turning staging off turns QA off) and the checks mode. */
    setRules: async (projectId: number, patch: { useStaging?: boolean; requireQa?: boolean; checksMode?: ChecksMode; train?: boolean }) => {
      await need(projectId, 'change_project_settings', 'change the project rules');
      await sc.requireProject(projectId);
      const cur = await engine.featureSettings(projectId);
      const useStaging = patch.useStaging ?? cur.useStaging;
      const requireQa = useStaging && (patch.requireQa ?? cur.requireQa);
      const out: Record<string, boolean | string> = { use_staging: useStaging, require_qa: requireQa };
      if (patch.checksMode) {
        if (!['full', 'cheap', 'none'].includes(patch.checksMode)) bad('Checks mode is full, cheap or none.');
        out.checks_mode = patch.checksMode;
      }
      if (patch.train !== undefined) out.train_enabled = patch.train;
      await setSettings(projectId, out, String(userId));
      return { ...(await engine.featureSettings(projectId)) };
    },
  };
}

function stageNote(id: string, r: { useStaging: boolean; requireQa: boolean }): string {
  if (id === 'live') return r.useStaging ? STAGE_WORDS.live!.note : 'Straight to prod, staging is not updated.';
  if (id === 'building' && r.requireQa) return 'Tasks are approved into the feature. QA tests it on staging next.';
  return STAGE_WORDS[id]?.note ?? '';
}
function nextLabel(next: string, r: { useStaging: boolean; requireQa: boolean }): string {
  if (next === 'ready_for_qa') return 'Ready for QA';
  if (next === 'on_staging') return 'Deploy to staging';
  return 'Approve';
}
export type FeaturesApi = ReturnType<typeof featuresFor>;
