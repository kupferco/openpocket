// The task rules, in one place (OP #366 T2). Pure and import-free (types only), so the API and the web app both
// import this file and neither keeps a copy. Two layers:
//  - facts: what a task IS, as flags (chips Database / Code / Workflow, risk level, visual, blocking steps).
//    Nothing here is "the riskiest wins"; a task can be several things.
//  - rules: what the owner is asked, from the facts (the needs group and its order).
// The words for each ask are T3; the groups below keep today's names so the golden tests pin the behaviour.

export type Kind = 'planning' | 'diagnosis' | 'design' | 'preview' | 'review' | 'database' | 'workflow';
// The asks (plan #366, owner decision 1): Preview, Review and approve, Do it; plus Answer for plan questions.
// Database and workflow are chips and a risk level, not asks of their own.
export type NeedsGroup = 'answer' | 'preview' | 'review' | 'computer';
export type RiskLevel = 'low' | 'medium' | 'high';
export type Chip = 'database' | 'code' | 'workflow';

export const NEEDS_ORDER: NeedsGroup[] = ['answer', 'preview', 'review', 'computer'];
export const NEEDS_LABEL: Record<NeedsGroup, string> = { answer: 'Answer', preview: 'Preview', review: 'Review and approve', computer: 'Do it' };
export const NEEDS_HINT: Record<NeedsGroup, string> = {
  answer: 'Plan questions to answer',
  preview: 'Something to look at in the preview, then Approve',
  review: 'Read a short note of what changed, then Approve',
  computer: 'A step only you can do',
};
// The stuck safety net's one button (stuck.ts, status.ts): a marked task that is not closed or parked shows "Retry",
// which posts to /tasks/:id/retry-stuck. Label and path live here so the web app and the API agree.
export const STUCK_ACTION = { key: 'retry_stuck', label: 'Retry', path: 'retry-stuck' } as const;
// A task whose run is queued on a machine that has not been seen for a while (OP #771). The one label, used by the board, the feature page and the notes.
export const machineWaitLabel = (name: string): string => `Waiting: ${name} is offline`;
// Its one action: move this run to GitHub, without changing the project's or the feature's machine setting.
export const RUN_ON_GITHUB_ACTION = { key: 'run_on_github', label: 'Run it on GitHub instead', path: 'run-on-github' } as const;
export const isStuck = (t: { state: string; stuck?: { marked?: boolean } | null }): boolean => !!t.stuck?.marked && !['closed', 'backlog'].includes(t.state);

// A task is never "in the Backlog": the task state `backlog` means "not started"; it is not in Needs action until started (OP #775). The FEATURE is what is
// Backlog: it has at least one task and every one of them has not started (OP #733). Empty features are not Backlog. One rule, API and web.
export const featureIsBacklog = (f: { tasksTotal: number; notStarted: number }): boolean => f.tasksTotal > 0 && f.notStarted === f.tasksTotal;

export const CHIP_LABEL: Record<Chip, string> = { database: 'Database', code: 'Code', workflow: 'Workflow' };

// What both the API row and the web task have in common, as plain fields.
export interface FactsInput {
  kind: Kind | null;
  kindAlso?: Kind[] | null;
  changeType?: string | null;
  schemaWait?: unknown;
  statusKey: string;
  manual?: unknown;
  agentSteps?: string[] | null;
  models?: unknown[] | null;
  previewUrl?: string | null;
  needsPreview?: boolean | null;
}
export type NeedsInput = FactsInput;

export interface TaskFacts {
  chips: Chip[];
  database: boolean;
  workflow: boolean;
  code: boolean;
  planning: boolean;
  visual: boolean;
  risk: RiskLevel;
  // Database and workflow tasks run one at a time and always wait for the owner.
  heavy: boolean;
  // Steps only the owner can do. Today every step blocks; T5 separates the ones that do not.
  blockingSteps: string[];
  blocked: boolean;
}

// Something a person can look at: a 3D model or render, or an app change with a preview link. The app part decides,
// not the riskiest part: a database change that also changes the app has something to look at. Never docs,
// pipeline or database-only work (those get no preview build).
export function hasVisual(t: FactsInput): boolean {
  if (t.models?.length) return true;
  const code = [t.kind, ...(t.kindAlso ?? [])].includes('preview');
  return code && t.needsPreview !== false && !!t.previewUrl && t.changeType !== 'repo' && t.changeType !== 'pipeline';
}

export function taskFacts(t: FactsInput): TaskFacts {
  const kinds = [t.kind, ...(t.kindAlso ?? [])];
  const database = !!t.schemaWait || kinds.includes('database');
  const workflow = kinds.includes('workflow');
  const code = kinds.includes('preview');
  const planning = kinds.includes('planning') || t.statusKey === 'plan';
  const blockingSteps = t.agentSteps ?? [];
  const chips: Chip[] = [database && 'database', code && 'code', workflow && 'workflow'].filter((c): c is Chip => !!c);
  return {
    chips, database, workflow, code, planning, visual: hasVisual(t),
    risk: database || workflow ? 'high' : code ? 'medium' : 'low',
    heavy: database || workflow,
    blockingSteps,
    blocked: t.statusKey === 'manual' || t.statusKey === 'push' || !!t.manual || blockingSteps.length > 0,
  };
}

// What the owner is asked, from the facts: a step only they can do, plan questions, then something to look at,
// else a note to read and approve.
export function needsGroup(t: FactsInput): NeedsGroup {
  const f = taskFacts(t);
  if (f.blocked) return 'computer';
  if (f.planning) return 'answer';
  return f.visual ? 'preview' : 'review';
}

// What the autopilot (and the auto-deploy gate) may do per kind: data, not code (plan #366 R-I). One row per kind.
//  category: the autopilot setting that must allow it. A preview-kind change is refined by autopilot.ts (docs, tests or visual).
//  autoDeploy: may go live by itself (task 196); planning and heavy kinds never.
//  goLive: autopilot-approved work of this kind may be queued for prod without a deploy approval (only when the project's
//  goLive setting is on); `repoOnly` means only when the change is repo-only (docs, licence), not an app change.
export type AutopilotCategory = 'docs' | 'plans' | 'review' | 'tests' | 'visual' | 'database' | 'workflow';
export interface KindRule { category: AutopilotCategory; autoDeploy: boolean; goLive: boolean; repoOnly?: boolean }
export const KIND_RULES: Record<Kind, KindRule> = {
  planning: { category: 'plans', autoDeploy: false, goLive: true },
  // Findings are read, never shipped, and autopilot never acts on one (plan #510 Q5).
  diagnosis: { category: 'review', autoDeploy: false, goLive: false },
  // Mocks are reviewed, not shipped: never deployed by itself, never queued for prod by autopilot.
  design: { category: 'visual', autoDeploy: false, goLive: false },
  review: { category: 'review', autoDeploy: true, goLive: true },
  preview: { category: 'visual', autoDeploy: true, goLive: true, repoOnly: true },
  database: { category: 'database', autoDeploy: false, goLive: false },
  workflow: { category: 'workflow', autoDeploy: false, goLive: false },
};
export const kindsWhere = (key: 'autoDeploy' | 'goLive'): Kind[] => (Object.keys(KIND_RULES) as Kind[]).filter((k) => KIND_RULES[k][key]);

const GROUP_RANK: Record<NeedsGroup, number> = { answer: 0, preview: 1, review: 2, computer: 3 };
export const groupRank = (g: NeedsGroup): number => GROUP_RANK[g];

// Heavier kinds first inside a group: database, workflow, planning, preview, review, then no kind yet.
const KIND_RANK: Record<Kind, number> = { database: 0, workflow: 1, planning: 2, diagnosis: 2, design: 3, preview: 3, review: 4 };
export const kindRank = (k: Kind | null): number => (k ? KIND_RANK[k] : 5);

// ---- The task window's feature strip and per-task checks (OP #673) -----------------------------------------------
// A task in a feature (every task is, OP #696): the window shows "Part of feature" with its status and "Runs with" (machine and
// agent, set by the feature, not the task). The window only reads these helpers.
export type TaskFeatureState = 'waiting' | 'in_feature' | 'rejected' | 'taken_out';
export interface TaskFeatureInfo {
  id: number; number: number; title: string;
  ref?: string;                  // the customer-facing id, OP-F31 (OP #686); `id` stays internal
  stageLabel: string;            // the feature's own stage word ("Building", "On staging", "Live")
  taskState: TaskFeatureState;   // this task's place in it
  tasksIn: number; tasksTotal: number;
  fixingConflict?: boolean;      // OP #762: the conflict resolver is running for this task; it shows "Fixing a conflict", not "Coding"
  machine: string; agent: string;
}
export const IN_FEATURE_STAGE = 'In feature';
/** Stage words a task in a feature never shows: the feature owns staging and going live. */
export const FEATURE_OWNED_STAGES = ['Live', 'To staging', 'Going live'] as const;
export const isMergedIntoFeature = (f: Pick<TaskFeatureInfo, 'taskState'> | null | undefined): boolean => f?.taskState === 'in_feature';
/** The stage word for a task that is part of a feature, or null when it has none: "In feature" once merged into it, and never a stage the feature owns. */
export function featureStage(f: Pick<TaskFeatureInfo, 'taskState'> | null | undefined, stage: string): string {
  if (isMergedIntoFeature(f)) return IN_FEATURE_STAGE;
  return f && (FEATURE_OWNED_STAGES as readonly string[]).includes(stage) ? IN_FEATURE_STAGE : stage;
}
export const featureStripRows = (f: TaskFeatureInfo | null | undefined): { partOf: { label: string; status: string }; runsWith: { machine: string; agent: string } } | null =>
  f ? { partOf: { label: `${f.ref ?? `#${f.number}`} ${f.title}`, status: `${f.stageLabel} · ${f.tasksIn} of ${f.tasksTotal} in` }, runsWith: { machine: f.machine, agent: f.agent } } : null;

// ---- Move a task to another feature (OP #680) -------------------------------------------------------------------------
// The picker in the task window lists the other open features of the project (still Building) plus "New feature". The note and the
// warning come from here: a task already merged into its feature has that merge reverted first. The window only reads these.
export interface MoveCandidate { id: number; number: number; title: string; state: string; stage: string; projectId: number; tasksIn: number; tasksTotal: number }
export interface MoveOption { id: number; label: string; status: string }
export function moveTargets(current: Pick<TaskFeatureInfo, 'id'> | null | undefined, projectId: number, all: MoveCandidate[]): MoveOption[] {
  return all
    .filter((f) => f.projectId === projectId && f.state === 'open' && f.stage === 'building' && f.id !== current?.id)
    .map((f) => ({ id: f.id, label: `#${f.number} ${f.title}`, status: `Building · ${f.tasksIn} of ${f.tasksTotal} tasks done` }));
}
export interface MoveNote { kind: 'nothing_undone' | 'revert_first'; tone: 'note' | 'warning'; text: string }
export function moveNote(ref: string, current: Pick<TaskFeatureInfo, 'taskState' | 'title'> | null | undefined, target: string): MoveNote {
  const from = current?.title ?? 'its feature';
  if (isMergedIntoFeature(current)) {
    return { kind: 'revert_first', tone: 'warning', text: `${ref} is already merged into ${from}. Moving it takes it out of there first (its merge is reverted and that feature's checks run again). It then joins ${target}, waiting for your approval.` };
  }
  return { kind: 'nothing_undone', tone: 'note', text: `${ref} is not merged into ${from} yet, so nothing is undone. It joins ${target}, waiting for your approval.` };
}
/** Tapping the feature name opens the picker only while the task's own feature is open and building. */
export const canMoveToAnotherFeature = (f: Pick<TaskFeatureInfo, 'stageLabel'> | null | undefined): boolean => Boolean(f) && f!.stageLabel === 'Building';

export type ChecksChoiceId = 'full' | 'cheap' | 'none';
export const CHECKS_CHOICES: { id: ChecksChoiceId; label: string; hint: string }[] = [
  { id: 'full', label: 'Full', hint: 'Typecheck, tests and build every round.' },
  { id: 'cheap', label: 'Cheap', hint: 'Only what changed between rounds; the full run still happens before the feature goes out.' },
  { id: 'none', label: 'None', hint: 'No checks between rounds; the full run before staging or prod still happens.' },
];

// ---- A task inside a feature (OP #678): when the owner is asked to decide on it ----------------------------------------
// "Approve into feature" and "Reject" are offered only when the task has finished building and waits for the owner's review: the
// existing `ready` status. Being built, queued behind another task or failed (fixing, manual, ...) is not that, so no button and
// no "Waiting for you". Screens and the server read these two; nothing else decides it.
// Plans and diagnoses have no preview or checks to wait for: their own review stages (OP #714) count as ready for review.
// OP #728: a preview is something to look at, never a gate. `nopreview` (off, missing, stale, host not up) is reviewable from the PR's files, and a
// preview deploy that failed or was cancelled with passing checks and no conflict is too; the task shows why and offers a rebuild instead.
export function readyForFeatureReview(t: { statusKey: string; previewDeploy?: string | null; checks?: string | null; conflicts?: boolean }): boolean {
  if (t.statusKey === 'ready' || t.statusKey === 'plan' || t.statusKey === 'diagnosis' || t.statusKey === 'nopreview') return true;
  return t.statusKey === 'fixing' && (t.previewDeploy === 'failed' || t.previewDeploy === 'cancelled') && t.checks === 'passed' && !t.conflicts;
}

export type FeatureTaskAction = 'approve' | 'reject' | 'take_out' | 'put_back';
export function featureTaskActions(i: { featureOpen: boolean; state: 'waiting' | 'in_feature' | 'rejected' | 'taken_out'; statusKey: string; previewDeploy?: string | null; checks?: string | null; conflicts?: boolean }): FeatureTaskAction[] {
  if (!i.featureOpen) return [];
  if (i.state === 'waiting') return readyForFeatureReview(i) ? ['approve', 'reject'] : [];
  return i.state === 'in_feature' ? ['take_out'] : ['put_back'];
}
// OP #705: THE rule for a task's main approve button on every screen (task window, Tasks table, feature page). A task in an open feature
// can only be approved INTO that feature (target 'feature': its branch merges into the feature branch, never main); only the feature's own
// Approve takes the feature to main. Screens read this for label, line and target; no screen writes "Approve" for such a task itself.
export const APPROVE_INTO_FEATURE_LABEL = 'Approve into feature';
export type ApproveTarget = 'feature' | 'main';
/** The feature a task lives in is still open (not Live): the task's own button cannot ship anything to main. */
export const inOpenFeature = (f: Pick<TaskFeatureInfo, 'stageLabel'> | null | undefined): boolean => Boolean(f) && f!.stageLabel !== 'Live';
export const approveIntoFeatureLine = (f: Pick<TaskFeatureInfo, 'ref' | 'number'>): string => `Merges into feature ${f.ref ?? `#${f.number}`}, goes live when the feature does`;
export interface ApproveDecision { show: boolean; target: ApproveTarget; label: string | null; line: string | null }
/** `legacyLabel` is the task's real label when it has no feature (a legacy task). `ownerState` is the task's place in the feature. */
export function approveDecision(f: Pick<TaskFeatureInfo, 'stageLabel' | 'taskState' | 'ref' | 'number'> | null | undefined, legacyLabel: string): ApproveDecision {
  if (!f || !inOpenFeature(f)) return { show: true, target: 'main', label: legacyLabel, line: null };
  // Already merged into the feature, rejected or taken out: nothing to approve from the task's own button.
  if (f.taskState !== 'waiting') return { show: false, target: 'feature', label: null, line: null };
  return { show: true, target: 'feature', label: APPROVE_INTO_FEATURE_LABEL, line: approveIntoFeatureLine(f) };
}
/** OP #785: a task is in a clash with its feature right now: still waiting for approval and either GitHub reports conflicts or the resolver is running after a recent merge conflict. THE rule; the feature page shows nothing else. */
export const taskInFeatureClash = (i: { state: string; conflicts?: boolean; fixing?: boolean }): boolean => i.state === 'waiting' && (i.conflicts === true || i.fixing === true);
/** The resolver is working on a task's conflict with its feature: a merge conflict was recorded in the last hour, nothing decided since, and a run is active. */
export function fixingFeatureClash(i: { state: string; runActive: boolean; events: { id: number; kind: string }[]; now?: number; createdAt?: (id: number) => string }): boolean {
  if (i.state !== 'waiting' || !i.runActive) return false;
  const last = [...i.events].sort((a, b) => b.id - a.id).find((e) => e.kind === 'merge_conflict' || e.kind === 'task_approved' || e.kind === 'task_rejected' || e.kind === 'task_put_back');
  if (last?.kind !== 'merge_conflict') return false;
  if (!i.createdAt || i.now === undefined) return true;
  return i.now - Date.parse(i.createdAt(last.id)) < 3_600_000;
}
// The chip on the feature screen. A waiting task that is not ready yet has no "Waiting for you": it shows its own status.
export const featureTaskWaitsForOwner = (i: { state: string; statusKey: string; previewDeploy?: string | null; checks?: string | null; conflicts?: boolean }): boolean => i.state === 'waiting' && readyForFeatureReview(i);

// OP #679 (plan #675): where a version's preview database comes from. THE rule: nothing else picks a source (a test fails
// when another file reads these facts to decide). First that applies wins: none (the project says it needs no database),
// neon (connected for the project), server (PREVIEW_DATABASE_URL on the instance), local (the machine's own Postgres).
export type PreviewDatabaseSource = 'none' | 'neon' | 'server' | 'local';
export interface PreviewDatabaseProject {
  /** `.openpocket/project.json` "database": `false` = none; an object or `true` = declared; unknown (not read) = null/undefined. */
  database?: boolean | object | null;
  /** db/schema.sql exists on the default branch; null = not known (the machine looks at the version itself). */
  schemaFile?: boolean | null;
  /** Neon is connected for this project (a seed branch exists). */
  neonConnected: boolean;
}
export interface PreviewDatabaseTask { needsDatabase?: boolean | null; kind?: string | null; changeType?: string | null }
export interface PreviewDatabaseEnv { previewDatabaseUrl: boolean }
export function previewDatabaseSource(project: PreviewDatabaseProject, task: PreviewDatabaseTask, env: PreviewDatabaseEnv): PreviewDatabaseSource {
  const declared = project.database !== undefined && project.database !== null && project.database !== false;
  if (project.database === false) return 'none';
  const wants = declared || project.schemaFile === true || project.schemaFile == null || !!task.needsDatabase || needsOwnDatabase(task);
  if (!wants) return 'none';
  if (project.neonConnected) return 'neon';
  if (env.previewDatabaseUrl) return 'server';
  return 'local';
}
// Does this task need its own copy (a database task), not the shared one? Kind database or change type database.
export const needsOwnDatabase = (t: { kind?: string | null; changeType?: string | null }): boolean => t.kind === 'database' || t.changeType === 'database';

// ---- One customer-facing id per kind of thing (OP #686) ----
// People, links, notifications, tool replies and logs use ONE id per kind of thing: a task is `OP-644` (its project code and per-project
// number), a feature is `OP-F31` (the project code, `F`, the feature number shown in the app). The global `tasks.id` and `releases.id`
// stay inside the database and code. These pure rules are the only place that writes or reads those forms (API and web import them).
// Old links that carry an internal id keep working: `canonicalSearch` says what the address bar should be rewritten to.

export const featureRef = (code: string | null | undefined, number: number | string): string => `${code ?? 'PRJ'}-F${number}`;

export type FeatureRefInput = { kind: 'id'; id: number } | { kind: 'ref'; code: string; number: number };
/** "OP-F31", "op f31", "op-f-31" into code and number; a bare number ("56", "#56") is the internal id (an old link). */
export function parseFeatureRef(input: unknown): FeatureRefInput | null {
  if (typeof input === 'number') return Number.isSafeInteger(input) && input > 0 ? { kind: 'id', id: input } : null;
  if (typeof input !== 'string') return null;
  const s = input.trim();
  const bare = /^#?(\d{1,15})$/.exec(s);
  if (bare) return Number(bare[1]) > 0 ? { kind: 'id', id: Number(bare[1]) } : null;
  const m = /^([A-Za-z][A-Za-z0-9]{1,7})\s*-\s*[Ff]\s*-?\s*(\d{1,15})$/.exec(s);
  if (!m) return null;
  const number = Number(m[2]);
  return number > 0 ? { kind: 'ref', code: m[1]!.toUpperCase(), number } : null;
}

/** The value of `?task=` for a task: its ref, else the id (only while no ref is known). */
export const taskParam = (t: { id: number; ref?: string | null }): string => t.ref || String(t.id);
/** The value of `?feature=` for a feature: its ref, else the id. */
export const featureParam = (f: { id: number; ref?: string | null }): string => f.ref || String(f.id);
export const taskHref = (t: { id: number; ref?: string | null }): string => `/?task=${encodeURIComponent(taskParam(t))}`;
export const featureHref = (f: { id: number; ref?: string | null }): string => `/?feature=${encodeURIComponent(featureParam(f))}`;

const isInternalParam = (v: string | null): boolean => v !== null && /^#?\d+$/.test(v.trim());

/** Does this address carry an internal id in `task` or `feature`? Then it must be resolved and redirected. */
export const needsRedirect = (search: string): boolean => {
  const q = new URLSearchParams(search);
  return isInternalParam(q.get('task')) || isInternalParam(q.get('feature'));
};

/** The address query with internal ids replaced by the refs of the things they resolved to; null when nothing changes.
 *  Other parameters keep their order and values. A param that is already a ref is left as typed. */
export function canonicalSearch(search: string, known: { task?: { ref: string } | null; feature?: { ref: string } | null }): string | null {
  const q = new URLSearchParams(search);
  let changed = false;
  for (const [key, hit] of [['task', known.task], ['feature', known.feature]] as const) {
    if (hit && isInternalParam(q.get(key)) && q.get(key) !== hit.ref) { q.set(key, hit.ref); changed = true; }
  }
  return changed ? `?${q.toString()}` : null;
}

// ---- Stale, and what "merged" means (OP #730) ---------------------------------------------------------------------------
/** The one name of the category (the owner may rename it here). */
export const STALE_LABEL = 'Stale';
export const STALE_HINT = 'Closed without ever being merged';
/** OP #764: the two words for what happened to the work. "Archived" is never one of them. */
export const OUTCOME_LIVE = 'Live';
export const OUTCOME_CLOSED = 'Closed';
/** The two places a thing has on the board: Active while it needs the owner, Archive once finished and tidied away (tasks: Stale). */
export const PLACE_ACTIVE = 'Active';
export const PLACE_ARCHIVE = 'Archive';
/**
 * A stale task: closed (or put away by hand), never merged. It is not Live, not Done, and nothing happens to it. Whether a leftover
 * feature row exists does not matter: a leftover row can never hide a task. Web and API both read this one rule.
 */
export const isStale = (t: { state: string; archiveOverride?: string | null; feature?: unknown | null }): boolean =>
  (t.state === 'closed' || t.archiveOverride === 'archived') && t.state !== 'merged';
/** The one outcome of a task: Live when it shipped, Closed when it never merged and was closed, else null (still going). */
export const taskOutcome = (t: { state: string; archiveOverride?: string | null; status?: { key?: string } | null }): string | null =>
  t.state === 'merged' || t.status?.key === 'live' ? OUTCOME_LIVE : isStale(t) || t.status?.key === 'closed' ? OUTCOME_CLOSED : null;
/** The one outcome of a feature: Live or Closed once finished, else null. */
export const featureOutcome = (state: string): string | null => (state === 'live' ? OUTCOME_LIVE : state === 'closed' ? OUTCOME_CLOSED : null);
/** The one place of a feature or task given whether it is finished and tidied away. */
export const placeOf = (archived: boolean): string => (archived ? PLACE_ARCHIVE : PLACE_ACTIVE);

/**
 * Live means merged into the default branch (and deployed). A pull request merged into anything else (a feature's release branch)
 * only puts the task In feature. An unknown base reads as the default branch, as before.
 */
export const mergedIntoDefault = (pr: { merged: boolean; base?: string | null }, defaultBranch: string): boolean =>
  pr.merged && (!pr.base || pr.base === defaultBranch);
export const mergedIntoOtherBranch = (pr: { merged: boolean; base?: string | null }, defaultBranch: string): boolean =>
  pr.merged && !!pr.base && pr.base !== defaultBranch;

/**
 * OP #742: Active means work is happening. A feature with no task (closed or archived ones do not count) is not Active, and neither is
 * one whose tasks have all not started (that is Backlog). A Live feature keeps its place until it is archived.
 */
export const featureHasWork = (f: { tasksTotal: number; notStarted: number }): boolean => f.tasksTotal > 0 && f.notStarted < f.tasksTotal;

/** Days after which an untouched one-task feature counts as abandoned (OP #743). */
export const ABANDONED_DAYS = 3;
/**
 * OP #743: an abandoned old planning or idea container: the feature's only task never started (no pull request, nothing merged) and
 * was last updated more than 3 days ago. It counts as "not started", so its feature stays Backlog and never Active. Mirrors the SQL
 * in `countReleaseTasks`.
 */
export const taskAbandoned = (t: { state: string; prNumber: number | null; updatedAt: string }, tasksInFeature: number, now = Date.now()): boolean =>
  tasksInFeature === 1 && t.prNumber === null && ['backlog', 'awaiting', 'no_changes', 'failed', 'stopped'].includes(t.state)
  && now - Date.parse(t.updatedAt) > ABANDONED_DAYS * 86_400_000;

/** A task recorded as merged although its pull request only merged into an open feature's branch: it is In feature, not Live. */
export const wronglyMergedIntoFeature = (t: { state: string }, release: { state: string } | null, merged: { base: string; merged: boolean }[], defaultBranch: string, releaseBranch: string): boolean =>
  t.state === 'merged' && release?.state === 'open' && merged.some((p) => p.merged && p.base === releaseBranch) && !merged.some((p) => mergedIntoDefault(p, defaultBranch));

// One way to name a task in a sentence a person reads (OP #745): its ref, never the internal id. See taskref.ts.
export { refOf, taskLabel, missingTask, showRefs, DELETED_TASK } from './taskref.js';

// ---- Where a preview lives (OP #763): the words, in one place. previewplace.ts decides, screens only show these. ----
export const PREVIEW_PLACE_CLOUD_TEXT = 'In the cloud';
export const PREVIEW_PLACE_OFFER = 'Show it in the cloud instead';
export const previewPlaceOnMachine = (label: string): string => `On ${label}`;
export const previewPlaceUnavailable = (label: string, why: string): string => `${label} is ${why}. Switch Preview to cloud in Runs with to see it now.`;
/** The Preview switch in "Runs with" (OP #767): the one place to choose where a preview lives. On = cloud. */
export const PREVIEW_TOGGLE_LABEL = 'Preview';
export const PREVIEW_TOGGLE_MACHINE = 'on this machine';
export const PREVIEW_TOGGLE_CLOUD = 'in the cloud';
export const previewToggleSub = (where: 'machine' | 'cloud'): string => (where === 'cloud' ? PREVIEW_TOGGLE_CLOUD : PREVIEW_TOGGLE_MACHINE);
export const previewPlaceBack = (label: string): string => `Move it back to ${label}`;
export const PREVIEW_PLACE_NOT_READY = 'Not ready yet. It updates each time a change is built.';
