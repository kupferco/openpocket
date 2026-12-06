import { formatRef, rememberRef, showRefs, type RefCandidate, type RefLookup } from '../taskref.js';
import { whyItWaits } from '../prodlock.js';
import { partsOf, substateOf, type Parts } from '../parts.js';
import { resolveTaskApprovers } from './approvals.js';
import { defaultEngine } from '../engine.js';
import { isCoder, type Coder } from '../coder.js';
import type { Kind, KindSource } from '../kind.js';
import { withPreviewPath, cacheBust } from '../deeplink.js';
import { pool } from '../db.js';
import { ASLEEP_MS, OFFLINE_MS } from '../placement.js';
import { visibleProjects } from './projects.js';
import { publish } from '../hub.js';
import type { Failure } from '../failure.js';
import type { PendingDispatch } from '../dispatchwatch.js';
import type { ResumeDeploy } from '../resume.js';
import type { DeployAfter, SendAfter } from '../deployafter.js';
import { buildGuide, type Manual, type ManualGuide } from '../manual.js';
import type { ProdState } from '../proddeploy.js';
import type { Dep } from '../deps.js';
import { shotLinks, type ShotLink } from '../shots.js';
import { mediaLinks, type MediaFiles, type MediaLink } from '../media.js';
import { config } from '../config.js';
import { knownNoPipeline } from '../pipeline.js';
import { planPathFor, type TaskType } from '../plan.js';
import { diagnosisPathFor } from '../diagnosis.js';
import type { StuckRecord } from '../stuck.js';
import { judge, TransitionRejected } from '../transition.js';
import { resolveKey } from './settings.js';
import { transitionsFor, DEFAULT_ACTOR, DEFAULT_CAUSE, type Stage, type TransitionRow, type TransitionWhy } from '../transitions.js';
import { isSharedPreview, previewGone, taskStatus, type TaskStatus } from '../status.js';

export type TaskState =
  | 'backlog'
  | 'awaiting'
  | 'awaiting_push'
  | 'queued'
  | 'working'
  | 'pr_open'
  | 'preview_ready'
  | 'on_staging'
  | 'prod_queued'
  | 'prod_skipped'
  | 'merged'
  | 'closed'
  | 'failed'
  | 'no_changes'
  | 'stopped';

export interface ProdQueueInfo {
  phase: 'window' | 'waiting' | 'running';
  closesAt: string | null;
  /** One plain line for why it is not deploying yet (OP #647), never a countdown that reads 0 s. */
  why: string;
  mates: { id: number; title: string }[];
}

// The queue view of a task, read from its train rows (same answer on every instance).
function queueOf(r: { train_view: { status: string; closesAt: string | null; waitingChecks?: boolean; mates: { id: number; title: string }[] } | null; queued_after: string | number | null; going_out_feature?: string | number | null }): ProdQueueInfo | null {
  const v = r.train_view;
  if (!v) return null;
  const closes = v.status === 'open' && v.closesAt ? Date.parse(v.closesAt) : null;
  const window = closes !== null && closes > Date.now();
  const blockedByTask = v.status === 'open' && r.queued_after ? Number(r.queued_after) : null;
  const blockedByFeature = null; // a feature going out no longer holds the train (OP #669)
  const why = whyItWaits({ batchStatus: v.status, windowClosesAt: closes, now: Date.now(), waitingForChecks: !!v.waitingChecks, blockedByTask, blockedByFeature });
  const phase = v.status !== 'open' ? 'running' : window && blockedByTask === null && blockedByFeature === null ? 'window' : 'waiting';
  return { phase, closesAt: window ? new Date(closes!).toISOString() : null, why: v.status !== 'open' ? 'Its batch is merging now' : why, mates: v.mates };
}

export interface Followup {
  text: string;
  // "after" waits for the run to finish; "now" interrupted it (steering).
  mode: 'after' | 'now';
  at: string;
  // The task_requests row recording it.
  rid?: number;
  // Started by the system (conflict send-back, scheduled release). Missing means the owner asked for it.
  origin?: 'owner' | 'auto';
}

// OP #771: a run queued on a machine that has not been seen for ASLEEP_MS is "Waiting: <machine> is offline", and after OFFLINE_MS it offers GitHub.
export function machineOfflineOf(r: { queued_machine?: string | null; queued_machine_idle_ms?: string | number | null }): { name: string; long: boolean } | null {
  if (!r.queued_machine || r.queued_machine_idle_ms == null) return null;
  const idle = Number(r.queued_machine_idle_ms);
  return idle > ASLEEP_MS ? { name: r.queued_machine, long: idle > OFFLINE_MS } : null;
}

export interface Task {
  id: number;
  /** The number the owner sees as "#n": their own sequence in multi mode, the id in single mode. */
  number: number;
  /** Jira-style reference, the project's code and its own counter: OP-12. */
  ref: string;
  userId: number;
  projectId: number;
  projectSlug: string;
  projectName: string;
  title: string;
  plan: string;
  branch: string;
  state: TaskState;
  runUrl: string | null;
  summary: string | null;
  // 1-2 sentences on what was asked for (summary is the run's result).
  requestSummary: string | null;
  description: string | null;
  prNumber: number | null;
  prUrl: string | null;
  previewUrl: string | null;
  // No preview deploy: the pull request's files view, where the change can be read.
  reviewUrl: string | null;
  previewKind?: string | null;
  lastNote: string | null;
  notifiedAt: string | null;
  runActive: boolean;
  // The engine that runs this task, copied from the project when it was created (engine.ts).
  engine: string | null;
  // The coding agent chosen for this task (OP #535, coder.ts); null = the project's rule.
  coder: Coder | null;
  followups: Followup[];
  deploySha: string | null;
  prodState: ProdState | null;
  // A database change the deploy stopped for, waiting for approval (prod: merged task; staging: task on staging).
  schemaWait: 'prod' | 'staging' | null;
  prodRunUrl: string | null;
  prodStateAt: string | null;
  checks: string | null;
  checksDetail: string | null;
  conflicts: boolean;
  previewDeploy: string | null;
  codeChanged: boolean | null;
  // Something visual changed (previewrule.ts); null = not known.
  needsPreview: boolean | null;
  // The owner's preview switch (OP #534): true / false, null = the automatic guess.
  previewChoice: boolean | null;
  // OP #557: how many checks run between rounds, chosen for this task (null = the project's checks_mode), and the offline-host prompt.
  checksChoice: 'full' | 'cheap' | 'none' | null;
  hostOfflineChoice: 'github' | 'wait' | null;
  /** OP #763: the owner's choice of where this task's preview lives: 'cloud' or 'machine'; null follows the machine that serves it. */
  previewPlaceChoice: 'cloud' | 'machine' | null;
  startFailureChoice: 'github' | 'machine' | null;
  startFailureRound: number | null;
  /** OP #666: the owner chose to approve this round without a preview. */
  approveWithoutPreview: boolean;
  hostOfflineRound: number | null;
  hostOfflineAskedAt: string | null;
  // What the automatic guess says, shown next to the switch.
  previewGuess: boolean | null;
  // The PR's head commit when last read, and the commit the current preview was built from.
  headSha: string | null;
  previewSha: string | null;
  // The preview label last put on the PR (op-preview / op-no-preview), so it is only set when it changes.
  previewLabel: string | null;
  // database, app, pipeline or repo; what else changed besides it.
  changeType: 'database' | 'app' | 'pipeline' | 'repo' | null;
  changeAlso: string[];
  // What the owner is asked to do (kind.ts); null until known.
  kind: Kind | null;
  kindSource: KindSource | null;
  kindAlso: Kind[];
  kindChangedFrom: Kind | null;
  kindReason: string | null;
  // Risk of the change, 0..1 (risk.ts); null until known.
  riskScore: number | null;
  riskReasons: string[];
  // change (code and a preview) or planning (a plan document and open questions).
  taskType: TaskType;
  // Stored kind flags and where inside the stage the task is (parts.ts). Old kind / taskType stay one release.
  parts: Parts | null;
  substate: string | null;
  planPath: string | null;
  planAnswered: number | null;
  planTotal: number | null;
  diagnosisConfidence: 'confirmed' | 'likely' | 'guess' | null;
  diagnosisFixes: number | null;
  planSpawned: number[] | null;
  // Task sizing (#424): the plan this task was made from, its effort score (estimate, then actual), and on a planning task the chosen size.
  planTaskId: number | null;
  effortEstimate: number | null;
  effortActual: { score: number; level: string; files: number; lines: number; minutes: number; tokens: number } | null;
  offerChoice: string | null;
  offerRecommended: string | null;
  // #446: a task built on the owner's computer (state awaiting_push until the branch is pushed), its steps, and a big task's steps with the automatic send-backs used per step.
  isComputer: boolean;
  computerItems: { n: number; title: string; brief: string }[] | null;
  bigSteps: { n: number; title: string }[] | null;
  bigSendbacks: Record<string, number> | null;
  previewShared: boolean;
  // 'archived' / 'active' = chosen by hand; null = automatic (7 days after Live, Closed or Stopped).
  archiveOverride: 'archived' | 'active' | null;
  archiveReason: string | null;
  roundCount: number;
  manual: Manual | null;
  failure: Failure | null;
  stuck: StuckRecord | null;
  // OP #771: the run is queued on a machine that is offline ('long' = long enough to offer GitHub).
  machineOffline: { name: string; long: boolean } | null;
  resumeDeploy: ResumeDeploy | null;
  deployAfter: DeployAfter | null;
  sendAfter: SendAfter | null;
  transientRetries: number;
  transientRetryAt: Date | null;
  // The fixing task this merged task goes live with (its prod deploy failed); see goeslive.ts.
  goesLiveWith: number | null;
  pendingDispatch: PendingDispatch | null;
  prodQueuedAt: string | null;
  prodForce: boolean;
  prodApprovedSha: string | null;
  autoQueued: boolean;
  // When autopilot approved the change in place of the owner; null if it did not.
  autopilotApprovedAt: string | null;
  // OP #479: what the latest round's pipeline runs: in_between (targeted checks, no preview) or final (null).
  roundMode: 'in_between' | 'final' | null;
  prodMergeSha: string | null;
  // Tasks this one waits for, the branch it builds on, and why it can't go on (null = nothing wrong).
  dependsOn: Dep[];
  baseBranch: string | null;
  // Set when the task was made from kept sketches: the first one (all of them have sketches.task_id).
  sketchId: string | null;
  depBlock: string | null;
  // Set when an existing task was scheduled after others: the state it comes back to, and the custom follow-up.
  schedulePrevState: string | null;
  scheduleInstruction: string | null;
  backlogPrevState: string | null;
  backlogReason: string | null;
  // Warning: another active task changes some of the same files.
  overlap: string | null;
  overlapWith: number[];
  conflictWith: string | null;
  // Runs alone (big rename or move), and why the task waits (one-at-a-time rules).
  exclusive: boolean;
  exclusiveOff: boolean;
  settlePush: boolean;
  waitReason: string | null;
  autoWait: string | null;
  // While waiting for a prod batch: who is in it and when the window closes.
  prodQueue?: ProdQueueInfo | null;
  // Ready to paste into Claude Code; set with manual.
  manualPrompt: string | null;
  // The same request in parts: workspace, branch, prerequisites, prompt.
  manualGuide: ManualGuide | null;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  agentNote: string | null;
  syncNote: string | null;
  // Set while a new run is held by a usage limit, e.g. "Paused: monthly usage limit reached".
  usagePause: string | null;
  // The provider whose revoked connection holds this task (account.ts); null = not held.
  connectionPause: string | null;
  // The issue handed to Copilot (engine copilot); null for other engines.
  issueNumber: number | null;
  agentSteps: string[];
  agentSafe: string | null;
  previewPath: string | null;
  vercelSha: string | null;
  // 3D models and PNG renders the PR changes, with OpenPocket-hosted viewer / file links.
  models: MediaLink[];
  images: MediaLink[];
  // Screenshots of the changed screens (bucket, see shots.ts).
  shots: ShotLink[];
}

interface Row {
  id: string;
  user_seq: number | null;
  project_id: string;
  user_id: string;
  project_slug: string;
  project_code: string | null;
  project_number: string | null;
  project_name: string;
  project_repo: string;
  project_staging_first: boolean;
  project_preview_kind: string | null;
  project_has_preview: boolean;
  title: string;
  plan: string;
  branch: string;
  state: TaskState;
  run_url: string | null;
  summary: string | null;
  request_summary: string | null;
  description: string | null;
  pr_number: number | null;
  pr_url: string | null;
  preview_url: string | null;
  preview_path: string | null;
  link_rev: string | null;
  vercel_sha: string | null;
  preview_choice: boolean | null;
  checks_choice: 'full' | 'cheap' | 'none' | null;
  host_offline_choice: 'github' | 'wait' | null;
  preview_place_choice: 'cloud' | 'machine' | null;
  start_failure_choice: 'github' | 'machine' | null;
  start_failure_round: number | null;
  approve_without_preview_round: number | null;
  host_offline_round: number | null;
  host_offline_asked_at: Date | null;
  preview_guess: boolean | null;
  head_sha: string | null;
  preview_sha: string | null;
  preview_label: string | null;
  agent_note: string | null;
  sync_note: string | null;
  preview_host_note: string | null;
  usage_pause: string | null;
  connection_pause: string | null;
  issue_number: number | null;
  agent_steps: string | null;
  agent_safe: string | null;
  review_url: string | null;
  media: MediaFiles | null;
  shots: string[] | null;
  last_note: string | null;
  notified_at: Date | null;
  run_active: boolean;
  engine: string | null;
  coder: string | null;
  followups: Followup[] | null;
  deploy_sha: string | null;
  prod_state: ProdState | null;
  prod_run_url: string | null;
  prod_state_at: Date | null;
  checks: string | null;
  checks_detail: string | null;
  conflicts: boolean;
  preview_deploy: string | null;
  code_changed: boolean | null;
  needs_preview: boolean | null;
  change_type: 'database' | 'app' | 'pipeline' | 'repo' | null;
  change_also: string[] | null;
  kind: Kind | null;
  kind_source: KindSource | null;
  kind_also: Kind[] | null;
  kind_changed_from: Kind | null;
  kind_reason: string | null;
  risk_score: number | null;
  risk_reasons: string[] | null;
  task_type: TaskType;
  parts: Parts | null;
  substate: string | null;
  plan_path: string | null;
  plan_answered: number | null;
  plan_total: number | null;
  diagnosis_confidence: string | null;
  diagnosis_fixes: number | null;
  plan_spawned: number[] | null;
  plan_task_id: number | null;
  effort_estimate: number | null;
  effort_actual: Task['effortActual'];
  offer_choice: string | null;
  offer_recommended: string | null;
  is_computer: boolean;
  computer_items: Task['computerItems'];
  big_steps: Task['bigSteps'];
  big_sendbacks: Task['bigSendbacks'];
  archive_override: 'archived' | 'active' | null;
  archive_reason: string | null;
  manual: Manual | null;
  failure: Failure | null;
  stuck: StuckRecord | null;
  resume_deploy: ResumeDeploy | null;
  deploy_after: DeployAfter | null;
  send_after: SendAfter | null;
  transient_retries: number | null;
  transient_retry_at: Date | null;
  goes_live_with: number | null;
  pending_dispatch: PendingDispatch | null;
  prod_queued_at: Date | null;
  prod_force: boolean;
  prod_approved_sha: string | null;
  auto_queued: boolean;
  autopilot_approved_at: Date | null;
  round_mode: string | null;
  prod_merge_sha: string | null;
  depends_on: Dep[] | null;
  base_branch: string | null;
  sketch_id: string | null;
  dep_block: string | null;
  schedule_prev_state: string | null;
  schedule_instruction: string | null;
  backlog_prev_state: string | null;
  backlog_reason: string | null;
  overlap: string | null;
  overlap_with: number[] | null;
  conflict_with: string | null;
  exclusive: boolean;
  exclusive_off: boolean;
  settle_push: boolean;
  wait_reason: string | null;
  auto_wait: string | null;
  round_count: string | number;
  job_open?: boolean;
  queued_machine?: string | null;
  queued_machine_idle_ms?: string | number | null;
  train_view: { status: string; closesAt: string | null; waitingChecks?: boolean; mates: { id: number; title: string }[] } | null;
  schema_wait: 'prod' | 'staging' | null;
  queued_after: string | number | null;
  created_at: Date;
  updated_at: Date;
}

const select = `
  SELECT t.*, p.slug AS project_slug, p.code AS project_code, p.name AS project_name, p.repo_owner || '/' || p.repo_name AS project_repo, p.staging_first AS project_staging_first, p.preview_kind AS project_preview_kind, p.has_preview AS project_has_preview,
         (SELECT json_build_object('status', b.status, 'closesAt', b.window_closes_at, 'waitingChecks', (m.state = 'waiting_checks'),
                 'mates', (SELECT coalesce(json_agg(json_build_object('id', m2.task_id, 'title', t2.title)), '[]'::json) FROM prod_batch_members m2 JOIN tasks t2 ON t2.id = m2.task_id
                            WHERE m2.batch_id = b.id AND m2.task_id <> t.id AND m2.state IN ('boarding', 'waiting_checks', 'ready')))
            FROM prod_batch_members m JOIN prod_batches b ON b.id = m.batch_id
           WHERE m.task_id = t.id AND m.state IN ('boarding', 'waiting_checks', 'ready') LIMIT 1) AS train_view,
         (SELECT count(*) FROM task_rounds r WHERE r.task_id = t.id) AS round_count,
         EXISTS (SELECT 1 FROM runner_jobs rj WHERE rj.task_id = t.id AND rj.status IN ('queued', 'leased')) AS job_open,
         (SELECT rr.name FROM runner_jobs rj JOIN runners rr ON rr.id = rj.runner_id WHERE rj.task_id = t.id AND rj.status = 'queued' AND rr.kind = 'local_agent' ORDER BY rj.id DESC LIMIT 1) AS queued_machine,
         (SELECT COALESCE(EXTRACT(EPOCH FROM (now() - rr.last_seen_at)) * 1000, 1e12) FROM runner_jobs rj JOIN runners rr ON rr.id = rj.runner_id WHERE rj.task_id = t.id AND rj.status = 'queued' AND rr.kind = 'local_agent' ORDER BY rj.id DESC LIMIT 1) AS queued_machine_idle_ms,
         (SELECT d.id FROM tasks d WHERE t.state = 'prod_queued' AND d.project_id = t.project_id AND d.id <> t.id AND d.state = 'merged' AND d.prod_state IN ('deploying', 'approval', 'schema') ORDER BY d.id LIMIT 1) AS queued_after,
         CASE WHEN t.state = 'merged' AND t.prod_state = 'schema' THEN 'prod'
              WHEN t.state = 'on_staging' AND EXISTS (SELECT 1 FROM schema_waits w WHERE w.project_id = t.project_id AND w.env = 'prod' AND w.sha = t.deploy_sha AND w.resolved_at IS NULL AND w.approved_at IS NULL) THEN 'prod'
              WHEN t.state = 'on_staging' AND EXISTS (SELECT 1 FROM schema_waits w WHERE w.project_id = t.project_id AND w.env = 'staging' AND w.resolved_at IS NULL AND w.approved_at IS NULL) THEN 'staging'
         END AS schema_wait
  FROM tasks t JOIN projects p ON p.id = t.project_id`;

function map(raw: Row): Task {
  // A cleaned-up preview is never offered, even if an older row still stores it.
  const r: Row = previewGone(raw.state) ? { ...raw, preview_url: null } : raw;
  const followups = r.followups ?? [];
  const manualGuide = r.manual
    ? buildGuide({ id: Number(r.id), title: r.title, branch: r.branch, prUrl: r.pr_url, projectName: r.project_name, repo: r.project_repo }, r.manual)
    : null;
  const ref = formatRef(r.project_code, r.project_number ?? r.id);
  rememberRef(Number(r.id), ref);
  return {
    id: Number(r.id),
    number: config.mode === 'single' ? Number(r.id) : (r.user_seq ?? Number(r.id)),
    ref,
    userId: Number(r.user_id),
    projectId: Number(r.project_id),
    projectSlug: r.project_slug,
    projectName: r.project_name,
    title: r.title,
    plan: r.plan,
    branch: r.branch,
    state: r.state,
    runUrl: r.run_url,
    summary: r.summary,
    requestSummary: r.request_summary,
    description: r.description,
    prNumber: r.pr_number,
    prUrl: r.pr_url,
    previewUrl: cacheBust(withPreviewPath(r.preview_url, r.preview_path), r.link_rev ?? String(r.updated_at.getTime())),
    reviewUrl: !r.preview_url && r.pr_url && !previewGone(r.state) ? cacheBust(r.review_url ?? `${r.pr_url}/files`, r.link_rev ?? String(r.updated_at.getTime())) : null,
    agentNote: r.agent_note,
    syncNote: r.sync_note,
    usagePause: r.usage_pause,
    connectionPause: r.connection_pause ?? null,
    issueNumber: r.issue_number ?? null,
    agentSteps: r.agent_steps ? (JSON.parse(r.agent_steps) as string[]) : [],
    agentSafe: r.agent_safe,
    previewPath: r.preview_path,
    vercelSha: r.vercel_sha,
    ...mediaLinks(Number(r.id), r.media, config.publicUrl, r.link_rev ?? String(r.updated_at.getTime())),
    shots: shotLinks(Number(r.id), r.shots, config.publicUrl, r.link_rev ?? String(r.updated_at.getTime())),
    lastNote: r.last_note,
    notifiedAt: r.notified_at?.toISOString() ?? null,
    runActive: r.run_active,
    engine: r.engine ?? null,
    coder: isCoder(r.coder) ? r.coder : null,
    followups,
    deploySha: r.deploy_sha,
    prodState: r.prod_state,
    prodRunUrl: r.prod_run_url,
    prodStateAt: r.prod_state_at?.toISOString() ?? null,
    checks: r.checks,
    checksDetail: r.checks_detail,
    conflicts: r.conflicts,
    previewDeploy: r.preview_deploy,
    codeChanged: r.code_changed,
    needsPreview: r.needs_preview,
    previewChoice: r.preview_choice ?? null,
    checksChoice: r.checks_choice ?? null,
    hostOfflineChoice: r.host_offline_choice ?? null,
    previewPlaceChoice: r.preview_place_choice ?? null,
    startFailureChoice: r.start_failure_choice ?? null,
    startFailureRound: r.start_failure_round ?? null,
    approveWithoutPreview: r.approve_without_preview_round != null && r.approve_without_preview_round === followups.length,
    hostOfflineRound: r.host_offline_round ?? null,
    hostOfflineAskedAt: r.host_offline_asked_at ? r.host_offline_asked_at.toISOString() : null,
    previewGuess: r.preview_guess ?? null,
    headSha: r.head_sha ?? null,
    previewSha: r.preview_sha ?? null,
    previewLabel: r.preview_label ?? null,
    changeType: r.change_type,
    changeAlso: r.change_also ?? [],
    kind: r.kind,
    kindSource: r.kind_source,
    kindAlso: r.kind_also ?? [],
    kindChangedFrom: r.kind_changed_from,
    kindReason: r.kind_reason,
    riskScore: r.risk_score,
    riskReasons: r.risk_reasons ?? [],
    taskType: r.task_type ?? 'change',
    parts: r.parts ?? null,
    substate: r.substate ?? null,
    planPath: r.plan_path,
    planAnswered: r.plan_answered,
    planTotal: r.plan_total,
    diagnosisConfidence: (['confirmed', 'likely', 'guess'] as const).find((c) => c === r.diagnosis_confidence) ?? null,
    diagnosisFixes: r.diagnosis_fixes,
    planSpawned: r.plan_spawned,
    planTaskId: r.plan_task_id,
    effortEstimate: r.effort_estimate,
    effortActual: r.effort_actual,
    offerChoice: r.offer_choice,
    offerRecommended: r.offer_recommended,
    isComputer: r.is_computer ?? false,
    computerItems: r.computer_items ?? null,
    bigSteps: r.big_steps ?? null,
    bigSendbacks: r.big_sendbacks ?? null,
    previewShared: isSharedPreview(r.preview_url),
    previewKind: r.project_preview_kind,
    archiveOverride: r.archive_override,
    archiveReason: r.archive_reason,
    roundCount: Number(r.round_count),
    schemaWait: r.schema_wait,
    manual: r.manual,
    failure: r.failure,
    stuck: r.stuck ?? null,
    machineOffline: machineOfflineOf(r),
    resumeDeploy: r.resume_deploy,
    deployAfter: r.deploy_after,
    sendAfter: r.send_after,
    transientRetries: r.transient_retries ?? 0,
    transientRetryAt: r.transient_retry_at,
    goesLiveWith: r.goes_live_with,
    pendingDispatch: r.pending_dispatch,
    prodQueuedAt: r.prod_queued_at?.toISOString() ?? null,
    prodForce: r.prod_force,
    prodApprovedSha: r.prod_approved_sha ?? null,
    autoQueued: r.auto_queued,
    autopilotApprovedAt: r.autopilot_approved_at?.toISOString() ?? null,
    roundMode: r.round_mode === 'in_between' ? 'in_between' : r.round_mode === 'final' ? 'final' : null,
    prodMergeSha: r.prod_merge_sha,
    dependsOn: r.depends_on ?? [],
    baseBranch: r.base_branch,
    sketchId: r.sketch_id,
    depBlock: r.dep_block,
    schedulePrevState: r.schedule_prev_state,
    scheduleInstruction: r.schedule_instruction,
    backlogPrevState: r.backlog_prev_state,
    backlogReason: r.backlog_reason,
    overlap: showRefs(r.overlap),
    overlapWith: r.overlap_with ?? [],
    conflictWith: showRefs(r.conflict_with),
    exclusive: r.exclusive,
    exclusiveOff: r.exclusive_off,
    settlePush: r.settle_push,
    waitReason: r.wait_reason,
    autoWait: r.auto_wait,
    prodQueue: r.state === 'prod_queued' ? queueOf(r) : null,
    manualGuide,
    manualPrompt: manualGuide?.prompt ?? null,
    status: taskStatus({
      state: r.state, runActive: r.run_active, jobOpen: !!r.job_open, machineOffline: machineOfflineOf(r), lastNote: r.last_note, summary: r.summary, followups: followups.length,
      previewUrl: r.preview_url, checks: r.checks, checksDetail: r.checks_detail, conflicts: r.conflicts,
      previewDeploy: r.preview_deploy, codeChanged: r.code_changed, needsPreview: r.needs_preview, headSha: r.head_sha ?? null, previewSha: r.preview_sha ?? null, changeType: r.change_type, stagingFirst: r.project_staging_first, previewKind: r.project_preview_kind, hostNote: r.preview_host_note ?? null, approveWithoutPreview: r.approve_without_preview_round != null && r.approve_without_preview_round === followups.length, noPreviewHost: !r.project_has_preview || knownNoPipeline(r.project_repo), noPipeline: knownNoPipeline(r.project_repo), hasModels: !!r.media && r.media.models.length > 0, hasImages: !!r.media && r.media.images.length > 0,
      manual: r.manual ? r.manual.reason : null,
      parked: !!r.backlog_prev_state, backlogReason: r.backlog_reason,
      failure: r.failure,
      stuck: r.stuck?.marked ? r.stuck.what : null, stuckButton: r.stuck?.marked ? r.stuck.button : null,
      prodState: r.prod_state, prodRunUrl: r.prod_run_url,
      dependsOn: r.depends_on ?? [], depBlock: r.dep_block, scheduled: !!r.schedule_prev_state, deployAfter: r.deploy_after?.ids ?? null, sendAfter: r.send_after?.ids ?? null, afterMerged: (r.deploy_after ?? r.send_after)?.criterion === 'after_merged', goesLiveWith: r.goes_live_with, schemaWait: r.schema_wait,
      autoWait: r.auto_wait, queuedAfter: r.queued_after == null ? null : Number(r.queued_after),
      taskType: r.task_type ?? 'change', planAnswered: r.plan_answered, planTotal: r.plan_total,
      diagnosisConfidence: (['confirmed', 'likely', 'guess'] as const).find((c) => c === r.diagnosis_confidence) ?? null, diagnosisFixes: r.diagnosis_fixes,
    }),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

// The one place a transition is recorded (plan #366 E2). Every write of a task's state or prod_state ends here.
// Logging never fails the write it describes.
type Q = { query: (sql: string, values?: unknown[]) => Promise<unknown> };
async function logTransitions(db: Q, id: number, rows: TransitionRow[], why: TransitionWhy = {}): Promise<void> {
  for (const r of rows) {
    try {
      await db.query(
        'INSERT INTO task_transitions (task_id, field, from_state, to_state, cause, actor, actor_user_id, layer) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [id, r.field, r.from, r.to, why.cause ?? DEFAULT_CAUSE, why.actor ?? DEFAULT_ACTOR, why.actorUserId ?? null, why.layer ?? null],
      );
    } catch (err) { console.error('logTransitions failed', err); }
  }
}

export interface TransitionLogRow { field: string; from: string | null; to: string | null; cause: string; actor: string; at: Date }
export async function listTransitions(taskId: number): Promise<TransitionLogRow[]> {
  const { rows } = await pool.query<{ field: string; from_state: string | null; to_state: string | null; cause: string; actor: string; at: Date }>(
    'SELECT field, from_state, to_state, cause, actor, at FROM task_transitions WHERE task_id = $1 ORDER BY id', [taskId]);
  return rows.map((r) => ({ field: r.field, from: r.from_state, to: r.to_state, cause: r.cause, actor: r.actor, at: r.at }));
}

// Only the title: the ref, branch and PR stay. Tells open pages at once.
export async function setTaskTitle(id: number, title: string): Promise<void> {
  await pool.query('UPDATE tasks SET title = $2, updated_at = now() WHERE id = $1', [id, title]);
  publishTask(id);
}

// Tells open web pages this task changed. Never fails the caller.
function publishTask(id: number): void {
  void getTask(id)
    .then(async (t) => {
      if (!t) return;
      const { plan: _plan, ...rest } = t;
      // Same extra fields as GET /tasks, so a push never drops them (imported late: it reads this module).
      const { taskExtras } = await import('../taskextras.js');
      const extra = (await taskExtras([t]).catch(() => null))?.get(t.id) ?? {};
      publish({ type: 'task', task: { ...rest, ...extra } });
    })
    .catch((err) => console.error('publishTask failed', err));
}

export async function createTask(projectId: number, title: string, plan: string, branch: string, deps: Dep[] = [], backlog = false, taskType: TaskType = 'change', kind: Kind | null = null): Promise<Task> {
  // The task keeps the engine its project had when it was created, so changing the project later moves no running task.
  // Rules 1 and 2 of routing.ts: the project's engine, else (hosted) the engine its owner chose, else the instance default.
  const ev = (await pool.query<{ engine: string | null; user_engine: string | null }>('SELECT p.engine, u.engine_default AS user_engine FROM projects p JOIN users u ON u.id = p.user_id WHERE p.id = $1', [projectId])).rows[0];
  const engine = ev?.engine ?? (config.mode === 'multi' ? ev?.user_engine : null) ?? defaultEngine();
  // The user's own number: one statement bumps their counter, so two creates never share one.
  const { rows } = await pool.query<{ id: string }>(
    `WITH owner AS (UPDATE users SET task_seq = task_seq + 1 WHERE id = (SELECT user_id FROM projects WHERE id = $1) RETURNING id, task_seq)
     INSERT INTO tasks (project_id, title, plan, branch, state, depends_on, task_type, plan_path, kind, kind_source, engine, user_id, user_seq)
     SELECT $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, owner.id, owner.task_seq FROM owner RETURNING id`,
    [projectId, title, plan, branch, backlog ? 'backlog' : deps.length ? 'awaiting' : 'queued', JSON.stringify(deps), taskType, null, kind, kind ? 'chosen' : null, engine],
  );
  const initial = backlog ? 'backlog' : deps.length ? 'awaiting' : 'queued';
  await logTransitions(pool, Number(rows[0]!.id), transitionsFor(null, { state: initial }), { cause: 'task.created' });
  // The plan's folder carries the task number, known only now.
  if (taskType === 'planning') await pool.query('UPDATE tasks SET plan_path = $2 WHERE id = $1', [rows[0]!.id, planPathFor(Number(rows[0]!.id), branch)]);
  // A diagnosis keeps its findings path in the same column (plan_path).
  if (taskType === 'diagnosis') await pool.query('UPDATE tasks SET plan_path = $2 WHERE id = $1', [rows[0]!.id, diagnosisPathFor(Number(rows[0]!.id), branch)]);
  await syncParts(Number(rows[0]!.id));
  await resolveTaskApprovers(Number(rows[0]!.id)); // every task knows its approvers from the start (#439)
  const created = (await getTask(Number(rows[0]!.id)))!;
  publishTask(created.id);
  return created;
}

export async function getTask(id: number, userId?: number, orgId?: number): Promise<Task | null> {
  if (orgId !== undefined) {
    const r = await pool.query<Row>(
      `${select} WHERE t.id = $1 AND EXISTS (SELECT 1 FROM projects pv WHERE pv.id = t.project_id AND ${visibleProjects('$2', '$3', 'pv')})`,
      [id, userId ?? null, orgId],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  const { rows } = await pool.query<Row>(`${select} WHERE t.id = $1 AND ($2::bigint IS NULL OR t.user_id = $2)`, [id, userId ?? null]);
  return rows[0] ? map(rows[0]) : null;
}

/** Several tasks in one query (no per-task round trip), in the order of `ids`. Missing ones are left out. */
export async function getTasksByIds(ids: number[]): Promise<Task[]> {
  if (!ids.length) return [];
  const { rows } = await pool.query<Row>(`${select} WHERE t.id = ANY($1::bigint[])`, [ids]);
  const by = new Map(rows.map((r) => [Number(r.id), map(r)]));
  return ids.flatMap((id) => { const t = by.get(id); return t ? [t] : []; });
}

export async function findTaskByBranch(owner: string, repo: string, branch: string): Promise<Task | null> {
  const { rows } = await pool.query<Row>(
    `${select} WHERE p.repo_owner = $1 AND p.repo_name = $2 AND t.branch = $3
     ORDER BY t.created_at DESC LIMIT 1`,
    [owner, repo, branch],
  );
  return rows[0] ? map(rows[0]) : null;
}

export async function findTaskByDeploySha(projectId: number, sha: string): Promise<Task | null> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.project_id = $1 AND t.deploy_sha = $2 LIMIT 1`, [projectId, sha]);
  return rows[0] ? map(rows[0]) : null;
}

// Tasks of a project whose merge is in main and whose prod deploy has not succeeded yet.
export async function tasksAwaitingProd(projectId: number): Promise<Task[]> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.project_id = $1 AND t.state = 'merged' AND t.prod_state IS DISTINCT FROM 'live' AND t.deploy_sha IS NOT NULL ORDER BY t.id`, [projectId]);
  return rows.map(map);
}

export async function tasksQueuedForProd(): Promise<Task[]> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.state = 'prod_queued' ORDER BY t.prod_queued_at, t.id`);
  return rows.map(map);
}

// Tasks parked on dependencies, oldest first.
// Merged tasks whose failed prod deploy waits for a fixing task (goeslive.ts).
export async function goesLiveTasks(): Promise<Task[]> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.goes_live_with IS NOT NULL AND t.state = 'merged' ORDER BY t.id`);
  return rows.map(map);
}

export async function awaitingPushTasks(): Promise<Task[]> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.state = 'awaiting_push' ORDER BY t.id`);
  return rows.map(map);
}

export async function awaitingTasks(): Promise<Task[]> {
  const { rows } = await pool.query<Row>(`${select} WHERE t.state = 'awaiting' ORDER BY t.id`);
  return rows.map(map);
}

// Moves an awaiting task to queued in one statement, so two checks can never
// both start it. False = someone else already did (or it isn't awaiting).
export async function claimAwaiting(id: number, baseBranch: string | null): Promise<boolean> {
  const why0: TransitionWhy = { cause: 'claim.awaiting' };
  const layer = await guardIf(id, 'awaiting', 'queued', why0);
  const { rowCount } = await pool.query(
    `UPDATE tasks SET state = 'queued', base_branch = COALESCE($2, base_branch), dep_block = NULL, updated_at = now() WHERE id = $1 AND state = 'awaiting'`,
    [id, baseBranch],
  );
  if ((rowCount ?? 0) > 0) {
    await logTransitions(pool, id, [{ field: 'state', from: 'awaiting', to: 'queued' }], { ...why0, layer });
    publishTask(id);
  }
  return (rowCount ?? 0) > 0;
}

// Takes a scheduled task out of Awaiting in one statement: back to the state it was in, schedule cleared.
// Returns what it was scheduled with, or null when someone else already did (so a follow-up fires once).
export async function claimScheduled(id: number): Promise<{ prevState: string; instruction: string | null } | null> {
  const layer = await guardTarget(id, `SELECT schedule_prev_state AS to_state FROM tasks WHERE id = $1 AND state = 'awaiting' AND schedule_prev_state IS NOT NULL`, 'claim.scheduled');
  const { rows } = await pool.query<{ prev: string; instr: string | null }>(
    `UPDATE tasks t SET state = o.schedule_prev_state, schedule_prev_state = NULL, schedule_instruction = NULL, depends_on = '[]'::jsonb, dep_block = NULL, wait_reason = NULL, updated_at = now()
       FROM (SELECT id, schedule_prev_state, schedule_instruction FROM tasks WHERE id = $1 AND state = 'awaiting' AND schedule_prev_state IS NOT NULL FOR UPDATE) o
      WHERE t.id = o.id RETURNING o.schedule_prev_state AS prev, o.schedule_instruction AS instr`,
    [id],
  );
  if (!rows[0]) return null;
  await logTransitions(pool, id, transitionsFor({ state: 'awaiting', prod_state: null }, { state: rows[0].prev }), { cause: 'claim.scheduled', layer });
  publishTask(id);
  return { prevState: rows[0].prev, instruction: rows[0].instr };
}

// Takes a task out of "Deploy after" in one statement: back to the state it was in. Returns what it was
// waiting with, or null when someone else already did (so the deploy fires, or is cancelled, once).
export async function claimDeployAfter(id: number): Promise<DeployAfter | null> {
  const layer = await guardTarget(id, `SELECT COALESCE(deploy_after->>'prevState', 'pr_open') AS to_state FROM tasks WHERE id = $1 AND state = 'awaiting' AND deploy_after IS NOT NULL`, 'claim.deploy_after');
  const { rows } = await pool.query<{ da: DeployAfter; to_state: string }>(
    `UPDATE tasks t SET state = COALESCE(o.deploy_after->>'prevState', 'pr_open'), deploy_after = NULL, updated_at = now()
       FROM (SELECT id, deploy_after FROM tasks WHERE id = $1 AND state = 'awaiting' AND deploy_after IS NOT NULL FOR UPDATE) o
      WHERE t.id = o.id RETURNING o.deploy_after AS da, t.state AS to_state`,
    [id],
  );
  if (!rows[0]) return null;
  await logTransitions(pool, id, transitionsFor({ state: 'awaiting', prod_state: null }, { state: rows[0].to_state }), { cause: 'claim.deploy_after', layer });
  publishTask(id);
  return rows[0].da;
}

// Takes a task out of "Send back after" in one statement: back to the state it was in. Returns what it was
// waiting with, or null when someone else already did (so the follow-up goes, or is cancelled, once).
export async function claimSendAfter(id: number): Promise<SendAfter | null> {
  const layer = await guardTarget(id, `SELECT COALESCE(send_after->>'prevState', 'pr_open') AS to_state FROM tasks WHERE id = $1 AND state = 'awaiting' AND send_after IS NOT NULL`, 'claim.send_after');
  const { rows } = await pool.query<{ sa: SendAfter; to_state: string }>(
    `UPDATE tasks t SET state = COALESCE(o.send_after->>'prevState', 'pr_open'), send_after = NULL, updated_at = now()
       FROM (SELECT id, send_after FROM tasks WHERE id = $1 AND state = 'awaiting' AND send_after IS NOT NULL FOR UPDATE) o
      WHERE t.id = o.id RETURNING o.send_after AS sa, t.state AS to_state`,
    [id],
  );
  if (!rows[0]) return null;
  await logTransitions(pool, id, transitionsFor({ state: 'awaiting', prod_state: null }, { state: rows[0].to_state }), { cause: 'claim.send_after', layer });
  publishTask(id);
  return rows[0].sa;
}

// Moves a backlog task to `to` in one statement, so it can only be started once.
export async function claimBacklog(id: number, to: 'queued' | 'awaiting'): Promise<boolean> {
  const layer = await guardIf(id, 'backlog', to, { cause: 'claim.backlog', actor: 'owner' });
  const { rowCount } = await pool.query(`UPDATE tasks SET state = $2, dep_block = NULL, backlog_reason = NULL, updated_at = now() WHERE id = $1 AND state = 'backlog' AND backlog_prev_state IS NULL`, [id, to]);
  if ((rowCount ?? 0) > 0) {
    await logTransitions(pool, id, [{ field: 'state', from: 'backlog', to }], { cause: 'claim.backlog', actor: 'owner', layer });
    publishTask(id);
  }
  return (rowCount ?? 0) > 0;
}

// Takes a task that was parked by hand out of the Backlog, back to the state it was in (one statement, so once).
// Returns that state, or null when it wasn't parked or someone else already did.
export async function claimParked(id: number): Promise<string | null> {
  const layer = await guardTarget(id, `SELECT backlog_prev_state AS to_state FROM tasks WHERE id = $1 AND state = 'backlog' AND backlog_prev_state IS NOT NULL`, 'claim.parked', 'owner');
  const { rows } = await pool.query<{ prev: string }>(
    `UPDATE tasks t SET state = o.backlog_prev_state, backlog_prev_state = NULL, backlog_reason = NULL, updated_at = now()
       FROM (SELECT id, backlog_prev_state FROM tasks WHERE id = $1 AND state = 'backlog' AND backlog_prev_state IS NOT NULL FOR UPDATE) o
      WHERE t.id = o.id RETURNING o.backlog_prev_state AS prev`,
    [id],
  );
  if (!rows[0]) return null;
  await logTransitions(pool, id, transitionsFor({ state: 'backlog', prod_state: null }, { state: rows[0].prev }), { cause: 'claim.parked', actor: 'owner', layer });
  publishTask(id);
  return rows[0].prev;
}

// Edits a task that is still in the backlog (and only then).
export async function editBacklog(id: number, e: { projectId: number; title: string; plan: string; branch: string; deps: Dep[] }): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE tasks SET project_id = $2, title = $3, plan = $4, branch = $5, depends_on = $6::jsonb, updated_at = now() WHERE id = $1 AND state = 'backlog'`,
    [id, e.projectId, e.title, e.plan, e.branch, JSON.stringify(e.deps)],
  );
  if ((rowCount ?? 0) > 0) publishTask(id);
  return (rowCount ?? 0) > 0;
}

export async function branchTaken(projectId: number, branch: string): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM tasks WHERE project_id = $1 AND branch = $2', [projectId, branch]);
  return (rowCount ?? 0) > 0;
}

export async function listTasks(opts: { projectId?: number; activeOnly?: boolean; kinds?: Kind[]; limit?: number; userId?: number; orgId?: number } = {}): Promise<Task[]> {
  const where: string[] = [];
  const values: unknown[] = [];
  if (opts.projectId) {
    values.push(opts.projectId);
    where.push(`t.project_id = $${values.length}`);
  }
  if (opts.userId !== undefined && opts.orgId !== undefined) {
    values.push(opts.userId, opts.orgId);
    where.push(`EXISTS (SELECT 1 FROM projects pv WHERE pv.id = t.project_id AND ${visibleProjects(`$${values.length - 1}`, `$${values.length}`, 'pv')})`);
  } else if (opts.userId !== undefined) {
    values.push(opts.userId);
    where.push(`t.user_id = $${values.length}`);
  }
  if (opts.activeOnly) where.push(`(t.state NOT IN ('merged', 'closed', 'failed', 'no_changes') OR t.manual IS NOT NULL OR (t.state = 'merged' AND t.prod_state IS DISTINCT FROM 'live'))`);
  if (opts.kinds?.length) {
    values.push(opts.kinds);
    where.push(`t.kind = ANY($${values.length}::text[])`);
  }
  values.push(opts.limit ?? 20);
  const { rows } = await pool.query<Row>(
    `${select} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY t.created_at DESC LIMIT $${values.length}`,
    values,
  );
  return rows.map(map);
}

export interface TaskPatch {
  state?: TaskState;
  // Copilot's own branch (copilot/...) once its draft PR is linked.
  branch?: string;
  runUrl?: string;
  summary?: string;
  prNumber?: number;
  prUrl?: string;
  previewUrl?: string | null;
  previewPath?: string | null;
  linkRev?: string | null;
  vercelSha?: string | null;
  previewChoice?: boolean | null;
  checksChoice?: 'full' | 'cheap' | 'none' | null;
  hostOfflineChoice?: 'github' | 'wait' | null;
  previewPlaceChoice?: 'cloud' | 'machine' | null;
  startFailureChoice?: 'github' | 'machine' | null;
  startFailureRound?: number | null;
  approveWithoutPreviewRound?: number | null;
  hostOfflineRound?: number | null;
  hostOfflineAskedAt?: string | null;
  previewGuessed?: boolean | null;
  headSha?: string | null;
  previewSha?: string | null;
  previewLabel?: string | null;
  agentNote?: string | null;
  syncNote?: string | null;
  previewHostNote?: string | null;
  usagePause?: string | null;
  connectionPause?: string | null;
  issueNumber?: number | null;
  agentSteps?: string | null;
  agentSafe?: string | null;
  reviewUrl?: string | null;
  media?: MediaFiles | null;
  shotNames?: string[] | null;
  lastNote?: string;
  notifiedAt?: Date;
  runActive?: boolean;
  deploySha?: string | null;
  prodState?: ProdState | null;
  prodRunUrl?: string | null;
  prodStateAt?: Date | null;
  checks?: string | null;
  checksDetail?: string | null;
  conflicts?: boolean;
  previewDeploy?: string | null;
  codeChanged?: boolean | null;
  needsPreview?: boolean | null;
  changeType?: Task['changeType'];
  changeAlso?: string[];
  kind?: Kind | null;
  kindSource?: KindSource | null;
  kindAlso?: Kind[];
  kindChangedFrom?: Kind | null;
  kindReason?: string | null;
  riskScore?: number | null;
  riskReasons?: string[];
  planPath?: string | null;
  planAnswered?: number | null;
  planTotal?: number | null;
  diagnosisConfidence?: string | null;
  diagnosisFixes?: number | null;
  planSpawned?: number[] | null;
  planTaskId?: number | null;
  effortEstimate?: number | null;
  effortActual?: Task['effortActual'];
  offerChoice?: string | null;
  offerRecommended?: string | null;
  isComputer?: boolean;
  computerItems?: Task['computerItems'];
  bigSteps?: Task['bigSteps'];
  bigSendbacks?: Task['bigSendbacks'];
  manual?: Manual | null;
  failure?: Failure | null;
  stuck?: StuckRecord | null;
  resumeDeploy?: ResumeDeploy | null;
  deployAfter?: DeployAfter | null;
  sendAfter?: SendAfter | null;
  transientRetries?: number;
  transientRetryAt?: Date | null;
  goesLiveWith?: number | null;
  pendingDispatch?: PendingDispatch | null;
  prodQueuedAt?: Date | null;
  prodForce?: boolean;
  prodApprovedSha?: string | null;
  autoQueued?: boolean;
  autopilotApprovedAt?: string | null;
  roundMode?: 'in_between' | 'final' | null;
  prodMergeSha?: string | null;
  dependsOn?: Dep[];
  baseBranch?: string | null;
  sketchId?: string | null;
  depBlock?: string | null;
  schedulePrevState?: string | null;
  scheduleInstruction?: string | null;
  backlogPrevState?: string | null;
  backlogReason?: string | null;
  overlap?: string | null;
  overlapWith?: number[];
  conflictWith?: string | null;
  exclusive?: boolean;
  exclusiveOff?: boolean;
  settlePush?: boolean;
  coder?: Coder | null;
  waitReason?: string | null;
  autoWait?: string | null;
}

export async function updateTask(id: number, patch: TaskPatch, why: TransitionWhy = {}): Promise<void> {
  const map: Record<keyof TaskPatch, string> = {
    state: 'state',
    branch: 'branch',
    runUrl: 'run_url',
    summary: 'summary',
    prNumber: 'pr_number',
    prUrl: 'pr_url',
    previewUrl: 'preview_url',
    previewPath: 'preview_path',
    linkRev: 'link_rev',
    vercelSha: 'vercel_sha',
    previewChoice: 'preview_choice',
    checksChoice: 'checks_choice',
    hostOfflineChoice: 'host_offline_choice',
    previewPlaceChoice: 'preview_place_choice',
    startFailureChoice: 'start_failure_choice',
    startFailureRound: 'start_failure_round',
    approveWithoutPreviewRound: 'approve_without_preview_round',
    hostOfflineRound: 'host_offline_round',
    hostOfflineAskedAt: 'host_offline_asked_at',
    previewGuessed: 'preview_guess',
    headSha: 'head_sha',
    previewSha: 'preview_sha',
    previewLabel: 'preview_label',
    agentNote: 'agent_note',
    syncNote: 'sync_note',
    previewHostNote: 'preview_host_note',
    usagePause: 'usage_pause',
    connectionPause: 'connection_pause',
    issueNumber: 'issue_number',
    agentSteps: 'agent_steps',
    agentSafe: 'agent_safe',
    reviewUrl: 'review_url',
    media: 'media',
    shotNames: 'shots',
    lastNote: 'last_note',
    notifiedAt: 'notified_at',
    runActive: 'run_active',
    deploySha: 'deploy_sha',
    prodState: 'prod_state',
    prodRunUrl: 'prod_run_url',
    prodStateAt: 'prod_state_at',
    checks: 'checks',
    checksDetail: 'checks_detail',
    conflicts: 'conflicts',
    previewDeploy: 'preview_deploy',
    codeChanged: 'code_changed',
    needsPreview: 'needs_preview',
    changeType: 'change_type',
    changeAlso: 'change_also',
    kind: 'kind',
    kindSource: 'kind_source',
    kindAlso: 'kind_also',
    kindChangedFrom: 'kind_changed_from',
    kindReason: 'kind_reason',
    riskScore: 'risk_score',
    riskReasons: 'risk_reasons',
    planPath: 'plan_path',
    planAnswered: 'plan_answered',
    planTotal: 'plan_total',
    diagnosisConfidence: 'diagnosis_confidence',
    diagnosisFixes: 'diagnosis_fixes',
    planSpawned: 'plan_spawned',
    planTaskId: 'plan_task_id',
    effortEstimate: 'effort_estimate',
    effortActual: 'effort_actual',
    offerChoice: 'offer_choice',
    offerRecommended: 'offer_recommended',
    isComputer: 'is_computer',
    computerItems: 'computer_items',
    bigSteps: 'big_steps',
    bigSendbacks: 'big_sendbacks',
    manual: 'manual',
    failure: 'failure',
    stuck: 'stuck',
    resumeDeploy: 'resume_deploy',
    deployAfter: 'deploy_after',
    sendAfter: 'send_after',
    transientRetries: 'transient_retries',
    transientRetryAt: 'transient_retry_at',
    goesLiveWith: 'goes_live_with',
    pendingDispatch: 'pending_dispatch',
    prodQueuedAt: 'prod_queued_at',
    prodForce: 'prod_force',
    prodApprovedSha: 'prod_approved_sha',
    autoQueued: 'auto_queued',
    autopilotApprovedAt: 'autopilot_approved_at',
    roundMode: 'round_mode',
    prodMergeSha: 'prod_merge_sha',
    dependsOn: 'depends_on',
    baseBranch: 'base_branch',
    sketchId: 'sketch_id',
    depBlock: 'dep_block',
    schedulePrevState: 'schedule_prev_state',
    scheduleInstruction: 'schedule_instruction',
    backlogPrevState: 'backlog_prev_state',
    backlogReason: 'backlog_reason',
    overlap: 'overlap',
    overlapWith: 'overlap_with',
    conflictWith: 'conflict_with',
    exclusive: 'exclusive',
    exclusiveOff: 'exclusive_off',
    settlePush: 'settle_push',
    coder: 'coder',
    waitReason: 'wait_reason',
    autoWait: 'auto_wait',
  };
  const sets: string[] = [];
  const cols: string[] = [];
  const refs: string[] = [];
  const values: unknown[] = [];
  for (const [k, col] of Object.entries(map) as [keyof TaskPatch, string][]) {
    if (patch[k] !== undefined) {
      values.push((k === 'manual' || k === 'failure' || k === 'stuck' || k === 'resumeDeploy' || k === 'deployAfter' || k === 'sendAfter' || k === 'pendingDispatch' || k === 'dependsOn' || k === 'planSpawned' || k === 'effortActual' || k === 'computerItems' || k === 'bigSteps' || k === 'bigSendbacks' || k === 'media' || k === 'shotNames') && patch[k] ? JSON.stringify(patch[k]) : patch[k]);
      sets.push(`${col} = $${values.length}`);
      cols.push(col);
      refs.push(`$${values.length}`);
    }
  }
  if (sets.length === 0) return;
  values.push(id);
  if (patch.state && previewGone(patch.state) && patch.previewUrl === undefined) sets.push('preview_url = NULL');
  // Since when the checks have been "running": kept while they stay so, cleared when they settle.
  if (patch.checks !== undefined) sets.push(patch.checks === 'running' ? 'checks_running_since = COALESCE(checks_running_since, now())' : 'checks_running_since = NULL');
  // The time moves only when something really changed: a status read that
  // refreshes the task with the same values must not make it look active.
  const changed = `(${cols.join(', ')}) IS DISTINCT FROM (${refs.join(', ')})`;
  const update = `UPDATE tasks SET ${sets.join(', ')}, updated_at = CASE WHEN ${changed} THEN now() ELSE updated_at END WHERE id = $${values.length}`;
  if (patch.state === undefined && patch.prodState === undefined) {
    await pool.query(update, values);
  } else {
    if (patch.state !== undefined) why = { ...why, ...(await guardState(id, patch.state, why)) };
    // One statement: the old stage is read under a row lock in the same snapshot the update starts from,
    // so the logged "from" is exactly what this write replaced.
    const { rows } = await pool.query<Stage>(
      `WITH old AS (SELECT state, prod_state FROM tasks WHERE id = $${values.length} FOR UPDATE), upd AS (${update} RETURNING id) SELECT old.state, old.prod_state FROM old`, values);
    await logTransitions(pool, id, transitionsFor(rows?.[0] ?? null, { state: patch.state, prod_state: patch.prodState }), why);
  }
  if (PARTS_KEYS.some((k) => patch[k] !== undefined)) await syncParts(id);
  publishTask(id);
}

// R-H: `parts` and `substate` follow what they are derived from, in the same place every write goes through.
const PARTS_KEYS: (keyof TaskPatch)[] = ['state', 'prodState', 'checks', 'previewDeploy', 'conflicts', 'runActive', 'manual', 'kind', 'kindAlso'];
async function syncParts(id: number): Promise<void> {
  try {
    const { rows } = await pool.query(
      'SELECT state, prod_state, checks, preview_deploy, conflicts, run_active, manual, kind, kind_also, task_type FROM tasks WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return;
    const parts = partsOf({ kind: r.kind, kindAlso: r.kind_also, taskType: r.task_type });
    const sub = substateOf({ state: r.state, prodState: r.prod_state, checks: r.checks, previewDeploy: r.preview_deploy, conflicts: !!r.conflicts, runActive: !!r.run_active, manual: !!r.manual });
    // Only when it differs, so a status read never touches updated_at (this does not set it either).
    await pool.query('UPDATE tasks SET parts = $2::jsonb, substate = $3 WHERE id = $1 AND (parts IS DISTINCT FROM $2::jsonb OR substate IS DISTINCT FROM $3)', [id, JSON.stringify(parts), sub]);
  } catch (err) { console.error('parts sync failed', err); }
}

// The atomic claims (awaiting, scheduled, parked and backlog releases) judge their move first, the same way `updateTask` does.
// `guardIf` knows the target; `guardTarget` reads it from the row (the state the task was parked from). Nothing to claim = no judgement.
async function guardIf(id: number, from: string, to: string, why: TransitionWhy): Promise<string | undefined> {
  const { rowCount } = await pool.query('SELECT 1 FROM tasks WHERE id = $1 AND state = $2', [id, from]);
  if (!rowCount) return undefined;
  return (await guardState(id, to, why)).layer;
}
async function guardTarget(id: number, sql: string, cause: string, actor?: string): Promise<string | undefined> {
  const { rows } = await pool.query<{ to_state: string }>(sql, [id]);
  if (!rows[0]) return undefined;
  return (await guardState(id, rows[0].to_state, { cause, actor })).layer;
}

// R-B: the lifecycle table judges a state write before it happens. Unlisted moves are bugs: logged, and refused when the
// project's `transitions_enforce` setting is on (default off, log mode). Returns the settings layer that decided it, for the log.
async function guardState(id: number, to: string, why: TransitionWhy): Promise<TransitionWhy> {
  let cur: { state: string; task_type: TaskType | null; project_id: string } | undefined;
  try {
    cur = (await pool.query<{ state: string; task_type: TaskType | null; project_id: string }>('SELECT state, task_type, project_id FROM tasks WHERE id = $1', [id])).rows[0];
  } catch (err) { console.error('transition guard failed to read', err); return {}; }
  if (!cur || cur.state === to) return {};
  let enforce = false;
  let layer: string | undefined;
  try {
    const r = await resolveKey(Number(cur.project_id), id, 'transitions_enforce');
    enforce = r.value === true;
    layer = r.layer;
  } catch (err) { console.error('transition guard failed to read the setting', err); }
  const j = judge(cur.task_type ?? 'change', cur.state, to, why.cause, enforce);
  if (j.allowed) return { layer };
  console.error(`lifecycle bug: task ${id}: ${j.reason} (cause ${why.cause ?? DEFAULT_CAUSE}${enforce ? ', refused' : ', written anyway: log mode'})`);
  try {
    await pool.query('INSERT INTO lifecycle_bugs (task_id, from_state, to_state, cause, reason, enforced) VALUES ($1, $2, $3, $4, $5, $6)', [id, cur.state, to, why.cause ?? DEFAULT_CAUSE, j.reason, enforce]);
  } catch (err) { console.error('lifecycle_bugs insert failed', err); }
  if (!j.write) throw new TransitionRejected(id, cur.state, to, j.reason!);
  return { layer };
}

// Follow-ups are kept with the task, so a later round and the web app see
// the whole conversation, not just the first brief.
export async function appendToPlan(id: number, instructions: string): Promise<void> {
  await pool.query(
    `UPDATE tasks SET plan = plan || E'\n\n## Follow-up ' || to_char(now(), 'YYYY-MM-DD HH24:MI') || E'\n\n' || $2,
       updated_at = now() WHERE id = $1`,
    [id, instructions],
  );
  publishTask(id);
}

// Adds to the queue only while a run is active, in one statement, so a run
// finishing at the same moment can't strand the message. False means no run
// is active and the caller should dispatch directly.
export async function queueFollowup(id: number, f: Followup): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE tasks SET followups = followups || $2::jsonb, updated_at = now() WHERE id = $1 AND run_active`,
    [id, JSON.stringify([f])],
  );
  if ((rowCount ?? 0) > 0) publishTask(id);
  return (rowCount ?? 0) > 0;
}

// Empties the queue and returns what was in it, atomically, so two reports
// can never start the same follow-up twice.
export async function takeFollowups(id: number): Promise<Followup[]> {
  const { rows } = await pool.query<{ followups: Followup[] }>(
    `UPDATE tasks t SET followups = '[]'::jsonb, updated_at = now()
     FROM (SELECT followups FROM tasks WHERE id = $1 FOR UPDATE) old
     WHERE t.id = $1 RETURNING old.followups`,
    [id],
  );
  publishTask(id);
  return rows[0]?.followups ?? [];
}

// Archives or unarchives by hand. Doesn't touch updated_at: the time shown
// is when the work last changed, not when it was filed away.
export async function setArchive(id: number, value: 'archived' | 'active', reason: string | null = null): Promise<void> {
  await pool.query('UPDATE tasks SET archive_override = $2, archive_reason = $3 WHERE id = $1', [id, value, value === 'archived' ? reason : null]);
  publishTask(id);
}

// Claims the right to create change tasks from a plan: true for the first caller only.
export async function claimPlanSpawn(id: number): Promise<boolean> {
  const { rowCount } = await pool.query(`UPDATE tasks SET plan_spawned = '[]'::jsonb WHERE id = $1 AND plan_spawned IS NULL`, [id]);
  return (rowCount ?? 0) > 0;
}

/** Tasks whose coding run hit a temporary API error and whose retry time has come, and how many retries were used. */
export async function dueTransientRetries(): Promise<{ id: number; used: number }[]> {
  const { rows } = await pool.query(`SELECT id, transient_retries AS used FROM tasks WHERE transient_retry_at IS NOT NULL AND transient_retry_at <= now() AND run_active = false`);
  return rows.map((r) => ({ id: Number(r.id), used: Number(r.used) }));
}

// Tasks whose stored checks say "running" for at least `minAgeMs` (rows from before the column count as old).
// Whatever else the row says (a run flag, an odd stage): the safety net reads GitHub for each.
export async function listStaleChecks(minAgeMs: number): Promise<number[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM tasks WHERE (
         (checks = 'running' AND state NOT IN ('closed', 'merged', 'backlog', 'failed', 'no_changes')
           AND (checks_running_since IS NULL OR checks_running_since <= now() - ($1::int * interval '1 millisecond')))
         -- a stored "failed" in a stage OpenPocket moves branches in: the head may have moved since
         OR (checks = 'failed' AND state IN ('prod_queued', 'waiting_checks'))
         -- a failed check whose cause could not be read (no error line, cancelled): GitHub is asked again until it says
         OR (checks = 'failed' AND state IN ('pr_open', 'preview_ready') AND (failure IS NULL OR COALESCE(failure->>'error', '') = '' OR failure->>'category' IN ('unknown', 'infra'))
           AND updated_at <= now() - ($1::int * interval '1 millisecond'))
       ) ORDER BY id`, [minAgeMs]);
  return rows.map((r) => Number(r.id));
}

// Lookups for `resolveTaskArg` (taskref.ts), limited to the tasks this user may see.
export function refLookupFor(userId: number, orgId?: number): RefLookup {
  const visible = async (ids: { id: string; code: string | null; n: string | null }[]): Promise<RefCandidate[]> => {
    const out: RefCandidate[] = [];
    for (const r of ids) {
      const id = Number(r.id);
      if (await getTask(id, userId, orgId)) out.push({ id, ref: formatRef(r.code, r.n ?? r.id) });
    }
    return out;
  };
  const q = `SELECT t.id, p.code, t.project_number AS n FROM tasks t JOIN projects p ON p.id = t.project_id`;
  return {
    byRef: async (code, number) => visible((await pool.query(`${q} WHERE upper(p.code) = $1 AND t.project_number = $2`, [code, number])).rows),
    byNumber: async (number) => visible((await pool.query(`${q} WHERE t.project_number = $1`, [number])).rows),
    byId: async (id) => (await visible((await pool.query(`${q} WHERE t.id = $1`, [id])).rows))[0] ?? null,
  };
}
