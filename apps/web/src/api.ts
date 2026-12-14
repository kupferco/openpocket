import { rememberRef } from '../../api/src/taskref';
import { STUCK_ACTION, RUN_ON_GITHUB_ACTION } from '../../api/src/taskrules';
export interface Project {
  id: number;
  /** The task code: tasks are shown as CODE-n. */
  code: string;
  slug: string;
  name: string;
  repoOwner: string;
  repoName: string;
  previousRepos?: string[];
  defaultBranch: string;
  stagingUrl: string | null;
  enabled: boolean;
  hasPreview: boolean;
  // Detected from the repo's workflows, read-only.
  hasDeployPipeline?: boolean;
  webSearch: boolean;
  previewKind?: 'cloudrun' | 'firebase' | 'static' | 'cad' | 'vercel';
  appPaths?: string[];
  extraSecrets?: string[];
  workflowDropped?: string[];
  prodApproval: 'github_approval' | 'voice_confirm';
  enhancedSecurity: boolean;
  autoDeploy?: boolean;
  autopilot?: AutopilotSettings;
  autopilotWarnings?: string[];
}

export const AUTOPILOT_CATEGORIES = ['docs', 'plans', 'review', 'tests', 'visual', 'database', 'workflow'] as const;
export type AutopilotCategory = (typeof AUTOPILOT_CATEGORIES)[number];
export interface AutopilotSettings {
  enabled: boolean;
  riskThreshold: number;
  categories: Record<AutopilotCategory, boolean>;
  goLive: boolean;
}
export interface AutopilotTemplate { id: number; name: string; settings: AutopilotSettings; warnings: string[] }

export type Kind = 'planning' | 'diagnosis' | 'design' | 'preview' | 'review' | 'database' | 'workflow';

export interface TaskStatus {
  key: 'working' | 'ready' | 'fixing' | 'nothing' | 'findings' | 'done' | 'staging' | 'live' | 'paused' | 'closed' | 'manual' | 'queued_prod' | 'deploying' | 'awaiting' | 'blocked' | 'diagnose' | 'redeploy' | 'nopreview' | 'backlog' | 'plan' | 'push' | 'diagnosis';
  activity: { key: string; label: string } | null;
  label: string;
  reason: string | null;
  next: string;
  stage: 'In progress' | 'Preview' | 'Review' | 'Staging' | 'Live' | 'Failed' | 'Needs you' | 'Paused' | 'Closed' | 'Queued to go live' | 'Going live' | 'Awaiting' | 'Backlog';
  waiting: string | null;
  link: string | null;
  steps?: ('find_out' | 'send_back' | 'retry_deploy' | 'deploy_after' | 'retry_checks')[];
}

export interface SketchCard {
  id: string; projectId: number; projectName: string; kind: 'cad' | 'ui' | 'copy'; title: string; state: 'open' | 'kept';
  version: number; versions: number; keptVersion: number | null; link: string; thumb: string | null; lastActivityAt: string;
}
export interface TaskSketch { id: string; title: string; kind: 'cad' | 'ui' | 'copy'; version: number | null; thumb: string | null; link: string }

import type { UntrackedRow as UntrackedPr } from '../../api/src/untrackedrows';
export type { UntrackedPr };

export interface Task {
  id: number;
  /** The per-project ref people see and say (OP-625). */
  ref: string;
  /** The "#n" the user sees: their own numbering. */
  number: number;
  projectId: number;
  projectName: string;
  /** OP #750: who created it. */
  owner?: import('../../api/src/owners').Owner | null;
  /** The machine its open run is on or waits for (OP #528); null = GitHub Actions, or nothing running. */
  runsOn?: string | null;
  /** OP #774: "Waiting: <machine> offline" when the machine of the open run cannot work now. */
  runsOnWaiting?: string | null;
  title: string;
  plan?: string;
  branch: string;
  state: string;
  runActive: boolean;
  followups?: unknown[];
  prodState?: string | null;
  schemaWait?: 'prod' | 'staging' | null;
  dependsOn?: { taskId: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live'; auto?: boolean; project?: string }[];
  backlogPrevState?: string | null;
  backlogReason?: string | null;
  waitReason?: string | null;
  // What it still waits for (never a live task), the same data and sentence the chat tools use (api/src/waits.ts).
  waits?: { kind: 'deps' | 'deploy_after' | 'send_after'; items: { id: number; number: number; ref?: string | null; title: string; state: string }[]; total: number; reason: string | null; merged?: boolean } | null;
  waitsLine?: string | null;
  autoWait?: string | null;
  exclusive?: boolean;
  depBlock?: string | null;
  schedulePrevState?: string | null;
  deployAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_in_feature' | 'after_live'; force?: boolean; auto?: boolean } | null;
  sendAfter?: { ids: number[]; criterion?: 'after_merged' | 'after_in_feature' | 'after_live'; text?: string } | null;
  goesLiveWith?: number | null;
  scheduleInstruction?: string | null;
  overlap?: string | null;
  /** Approved into a feature: which one, and whether the feature itself owes the owner something (go-live approval). */
  inFeature?: { id: number; number: number; title: string; owes: boolean } | null;
  overlapWith?: number[];
  conflictWith?: string | null;
  runUrl: string | null;
  summary: string | null;
  requestSummary?: string | null;
  description?: string | null;
  prUrl: string | null;
  previewUrl: string | null;
  reviewUrl?: string | null;
  // Set when the task was made from a kept sketch.
  sketch?: TaskSketch | null;
  // 3D models (viewer link in `url`) and PNG renders the PR changes.
  models?: { path: string; name: string; url: string; fileUrl: string }[];
  images?: { path: string; name: string; url: string; fileUrl: string }[];
  agentNote?: string | null;
  // What the last sync with main did before Ready, e.g. "Synced with main, fixed a conflict in App.tsx".
  syncNote?: string | null;
  // OP #479: in_between = last round ran the checks for what changed only; final or null = full checks.
  roundMode?: 'in_between' | 'final' | null;
  // OP #534: is it a preview task? needsPreview is what applies, previewGuess the automatic guess,
  // previewChoice the owner's switch (null = follow the guess).
  previewGuess?: boolean | null;
  previewChoice?: boolean | null;
  // OP #557 (fast mode): the task's own choice, the mode that applies and its chip ("cheap checks", "no checks"), and the offline-machine prompt.
  // OP #673: the real feature this task is part of (every task has one), read by the task window's strip and stage word.
  feature?: import('../../api/src/taskrules').TaskFeatureInfo | null;
  checksChoice?: 'full' | 'cheap' | 'none' | null;
  checksMode?: 'full' | 'cheap' | 'none';
  checksChip?: string | null;
  previewPlaceChoice?: 'cloud' | 'machine' | null;
  previewPlace?: import('../../api/src/previewplace').PreviewPlace | null;
  hostOffline?: { prompt: string; options: { id: 'github' | 'wait'; label: string }[]; choice: 'github' | 'wait' | null } | null;
  // OP #596: a version failed to start on the preview machine; the person chooses, nothing moves to GitHub without a yes.
  startFailure?: { title: string; why: string; log?: string; note: string; options: { id: 'github' | 'machine' | 'approve'; label: string }[] } | null;
  // Why a new run is held by a usage limit ("Paused: monthly usage limit reached"), else null.
  usagePause?: string | null;
  stuck?: { what: string; marked: boolean; button: string } | null;
  machineOffline?: { name: string; long: boolean } | null;
  agentSteps?: string[];
  agentSafe?: string | null;
  // #446: built on the owner's computer (state awaiting_push), the plan field then holds the Claude Code prompt.
  isComputer?: boolean;
  bigSteps?: { n: number; title: string }[] | null;
  effortEstimate?: number | null;
  effortActual?: { score: number; level: string; files: number; lines: number; minutes: number; tokens: number } | null;
  previewShared?: boolean;
  codeChanged?: boolean | null;
  needsPreview?: boolean | null;
  changeType?: 'database' | 'app' | 'pipeline' | 'repo' | null;
  changeAlso?: string[];
  // change (code and a preview) or planning (a plan document with open questions, no preview).
  taskType?: 'change' | 'planning' | 'diagnosis';
  // A diagnosis: read from the findings document (a cache).
  diagnosisConfidence?: 'confirmed' | 'likely' | 'guess' | null;
  diagnosisFixes?: number | null;
  shots?: { name: string; page: string; state: string | null; viewport: string; theme: string; url: string; viewerUrl: string }[];
  // What the owner is asked to do. kindSource says how sure it is; kindChangedFrom is set when the diff changed it.
  kind?: Kind | null;
  kindSource?: 'chosen' | 'predicted' | 'detected' | null;
  kindAlso?: Kind[];
  kindChangedFrom?: Kind | null;
  kindReason?: string | null;
  // Risk of the change, 0..1, and why (risk.ts).
  riskScore?: number | null;
  riskReasons?: string[];
  planPath?: string | null;
  planAnswered?: number | null;
  planTotal?: number | null;
  archiveOverride?: 'archived' | 'active' | null;
  archiveReason?: string | null;
  roundCount?: number;
  failure?: { category: 'code' | 'owner' | 'conflict' | 'infra' | 'unknown'; step: string; error: string; runUrl: string; repeat: boolean; diagnosed?: boolean; cause?: string; investigating?: { from: string; at: string } | null } | null;
  manual?: { reason: string; action: string; commands: string[]; verify: string; env: string; runUrl: string; steps?: string[]; secrets?: string[] } | null;
  // While queued for prod: the batch it is in and when its window closes.
  prodQueue?: { phase: 'window' | 'waiting' | 'running'; closesAt: string | null; why?: string; mates: { id: number; title: string }[] } | null;
  manualPrompt?: string | null;
  manualGuide?: {
    summary: string;
    workspace: { name: string; repo: string; text: string };
    branch: { name: string; commands: string[]; text: string };
    prerequisites: { items: string[]; text: string };
    prompt: string;
    verify: string;
  } | null;
  lastNote: string | null;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PlanQuestion { id: string; text: string; context: string; assumed: string | null; kind?: 'technical' | 'business' | null; answer: string | null }
export interface PlanView {
  path: string | null;
  text: string | null;
  questions: PlanQuestion[];
  answered: number;
  total: number;
  suggested: { title: string; brief: string; after: number | null }[];
  spawned?: number[];
  held?: number;
}

export interface DiagnosisFix { n: number; title: string; size: string | null; risk: string | null; kind: string | null; text: string }
export interface DiagnosisView {
  path: string | null;
  text: string | null;
  summary: string;
  confidence: 'confirmed' | 'likely' | 'guess' | null;
  fixes: DiagnosisFix[];
  missing: string[];
  spawned: number[];
}

export interface TaskRequestInfo {
  summary: string | null;
  description: string | null;
  brief: string | null;
  followups: {
    id: number; kind: 'followup' | 'steer'; text: string; status: 'queued' | 'starting' | 'ran' | 'not_started' | 'dropped';
    createdAt: string; ranAt: string | null; roundN: number | null; runUrl: string | null; reason?: string | null;
  }[];
}

export interface RunProgress {
  kind: 'coding' | 'checks' | 'preview' | 'prod' | 'deploy';
  run: string;
  step: number;
  total: number;
  done: number;
  label: string;
  indeterminate: boolean;
  latest: string | null;
  etaSeconds: number | null;
  steps: { name: string; state: 'done' | 'running' | 'failed' | 'skipped' | 'todo'; seconds: number | null; job: string; coding: boolean }[];
  text: string;
  speech: string;
  // The run is on one of the owner's machines (OP #528); logUrl is the live log in OpenPocket.
  machine?: { name: string; jobId: number; status: string; startedAt: string | null; logUrl: string };
}

// A run on one of the owner's machines and its log (OP #528).
export type MachineRunStatus = 'queued' | 'running' | 'done' | 'cancelled' | 'lost';
export interface MachineRun {
  jobId: number; taskId: number; machineId: number; machineName: string; status: MachineRunStatus; queuedAt: string; startedAt: string | null; finishedAt: string | null;
  phase: string | null; outcome: string | null; logBytes: number; logAt: string | null; url: string;
}
export interface MachineLog { run: MachineRun; text: string; from: number; to: number; cut: boolean; model?: string | null; title: string; number: number; projectName: string }
export interface CurrentRun { jobId: number; taskId: number; number: number; ref: string | null; title: string; projectName: string; status: MachineRunStatus; startedAt: string | null; queuedAt: string; phase: string | null; url: string }

export interface TaskEvent {
  id: number;
  at: string;
  kind: 'start' | 'tool' | 'stop';
  tool: string;
  description: string;
  success: boolean;
  output: string;
}

export interface Activity {
  id: number;
  at: string;
  kind: string;
  title: string;
  body: string;
  pushed: boolean;
  projectId: number;
  projectName: string;
  taskId: number | null;
  taskTitle: string | null;
  taskState: string | null;
  link: string | null;
  prUrl: string | null;
  runUrl: string | null;
  previewUrl: string | null;
}

export interface Round {
  id: number;
  taskId: number;
  taskRef: string;
  taskTitle: string;
  projectId: number;
  projectName: string;
  n: number;
  kind: 'start' | 'followup' | 'steer' | 'staging' | 'prod' | 'stop' | 'close' | 'archive' | 'unarchive' | 'backlog' | 'kind' | 'conflict' | 'autopilot' | 'machine';
  brief: string;
  summary: string | null;
  outcome: 'running' | 'done' | 'failed' | 'stopped' | 'deployed';
  detail: string | null;
  checks: string | null;
  previewUrl: string | null;
  files: { path: string; add: number; del: number }[] | null;
  runUrl: string | null;
  prUrl: string | null;
  conflict: { files: string[]; type: string; resolution: 'open' | 'mechanical' | 'ai' | 'dani'; ai?: { hunks: string; tokens: number; round: number } } | null;
  // Where the run happened ("Ran on"), null for rounds that are not runs.
  machineName: string | null;
  // The Claude model of the run (reported by the run, else the one asked for), null for rounds that are not runs.
  model?: string | null;
  // What the tests of the round cost (inputs to the task flow efficiency score); null when not reported.
  testSeconds?: number | null;
  testsSelected?: number | null;
  testsTotal?: number | null;
  startedAt: string;
  endedAt: string | null;
}

export interface CodingKey { available: boolean; set: boolean; last4: string | null }
export interface NotifyChannels { topic: string | null; email: string | null; whatsapp: string | null; enhancedSecurity?: boolean; emailReady?: boolean; rotatable: boolean }

export interface Setup {
  connectorUrl: string | null;
  previewHookUrl: string | null;
  tokenSettingsUrl: string;
  notifications: { push: boolean; email: boolean };
  ntfyTopic: string | null;
  mode?: 'single' | 'multi';
  github?: { kind: 'pat'; createUrl: string; permissions: Array<{ name: string; access: string }>; repoAccess: string } | null;
  engine?: { name: string; claudeToken: boolean; apiKey: boolean; subscriptionNotice: string | null };
  neonKeysUrl?: string;
}

export interface DoctorCheck { id: string; level: 'ok' | 'warn' | 'fail' | 'skip'; title: string; detail: string; fix?: string }

export interface TaskComment { id: number; taskId: number; author: string; text: string; createdAt: string }

export type MachineStatus = 'online' | 'busy' | 'asleep' | 'offline' | 'disabled';
export interface Machine {
  id: number; name: string; kind: 'github_actions' | 'local_agent'; status: MachineStatus; disabled: boolean; capacity: number; running: number;
  authMode: 'subscription' | 'api_key'; allowApp: boolean; allowSimulator: boolean; allowBrowser: boolean; keepAvailable: boolean; autoRestart: boolean; allowedProjects: number[]; servesPreviews: boolean; previewProjects: number[]; previewMaxSlots: number;
  // Warm slots (OP #720): the limits it keeps and what it holds per project (owner/name).
  slots?: { perProject: number; diskGb: number; idleDays: number }; warm?: Record<string, { slots: number; usedAt: number | null; depsOk: boolean; bytes: number }>;
  // Claude model for runs on it (OP #536); null follows the project (Sonnet unless the project picked Opus).
  model?: 'sonnet' | 'opus' | null;
  // What the agent last reported about staying awake: on / off, and why not if it can't.
  awake: { state: 'on' | 'off' | 'unsupported'; reason: string | null; warning?: string | null; onBattery?: boolean | null; lidClosed?: boolean | null } | null;
  power: { state: string; reason: string | null } | null;
  lastRestart: { bootAt: string | null; agentStartedAt: string | null; service: string | null } | null;
  ownerName: string | null; paired: boolean; lastSeenAt: string | null; agentVersion: string | null;
  // The Cloudflare Tunnel the agent reports (live preview); null before the first report.
  tunnel: { state: 'off' | 'starting' | 'up' | 'down'; hostname: string | null; mode: 'named' | 'quick' | null; reason: string | null } | null;
  // What runs on it now (OP #528).
  currentRuns: CurrentRun[];
  defaultFor?: { id: number; name: string }[];
  // Preview host (OP #553): the versions kept running here and the fixed address of each served project.
  previewSlots?: PreviewSlot[];
  previewAddresses?: { projectId: number; url: string }[];
}
export interface PreviewSlot { taskId: number; projectId: number; state: 'cold' | 'starting' | 'warm' | 'failed' | 'evicted'; reason: string | null; sha: string | null; number: number; title: string; projectName: string; lastRequestAt: number | null; stopped: boolean }
export interface LivePreview { available: boolean; state: 'up' | 'down'; reason: string | null; url: string | null }
export interface Pairing { machine: Machine; code: string; expiresAt: string; command: string }
export type Preset = 'always_github' | 'cheapest_first' | 'fastest_finish';
export type AsleepChoice = 'wait' | 'fall_through' | 'wait_then_fall';
export interface Placement { preset: Preset; list: number[] | null; asleep: AsleepChoice; presets: { id: Preset; label: string; text: string }[]; asleepChoices: { id: AsleepChoice; label: string }[]; default: { machineId: number | null; key: string; fallback: boolean; label: string } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `Error ${res.status}`);
  return body as T;
}

export interface SchemaApproval {
  taskId: number;
  project: string;
  env: 'prod' | 'staging';
  envLabel: string;
  lines: string[];
  destructive: string[];
  loosesData: boolean;
  prUrl: string | null;
  filesUrl: string | null;
  runUrl: string | null;
  enhancedSecurity: boolean;
}
export interface SchemaCode { ok: true; code: string | null; sent: boolean; expiresInMinutes: number; text: string }

export interface UsageLimits {
  money: { usedUsd: number; limitUsd: number; percent: number; level: 'ok' | 'warn80' | 'over' };
  actions: { usedUsd: number; budgetUsd: number; percent: number; level: string; runsOutOn: string | null } | null;
  pause: { kind: 'monthly' | 'actions'; text: string; hint: string } | null;
  raiseActionsUrl: string;
}

export interface UsageRow { runs: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number; durationMs: number }
export interface UsageReport {
  today: UsageRow; week: UsageRow; month: UsageRow;
  limit: { usd: number; usedUsd: number; percent: number; level: 'ok' | 'warn80' | 'over' };
  days: { day: string; total: number; byProject: Record<number, number> }[];
  projects: (UsageRow & { id: number; name: string })[];
  tasks: (UsageRow & { id: number; title: string })[];
  actions: null | {
    cycle: { start: string; end: string; resetsOn?: string; daysLeft: number };
    source: 'github' | 'github_minutes' | 'estimate'; sourceNote: string | null;
    budget: { usedUsd: number; budgetUsd: number; percent: number; projectedUsd: number; runsOutOn: string | null; level: string; budgetSource: 'github' | 'default' };
    recorded: { recordedMinutes: number; byKind: { kind: string; runs: number; minutes: number; usd: number }[]; byProject: { projectId: number; name: string; runs: number; minutes: number; usd: number }[] };
    alternatives: { title: string; saves: string; detail: string }[];
    hosting: { provider: string; projectId: number; amountUsd: number | null; source: string; note: string | null }[];
  };
  machines?: (UsageRow & { machineId: number | null; billing: 'subscription' | 'api_key' | null; name: string })[];
  // Coding sessions per Claude model this month (OP #536).
  models?: (UsageRow & { model: string | null; label: string })[];
  note: string;
}
export interface UsageSide { tokens: number; costUsd: number }
export interface UsageCombined { openpocket: UsageSide; outside: UsageSide; total: UsageSide; outsideShare: number | null }
export interface UsageTagRow { key: string; runs: number; tokens: number; costUsd: number }
export interface UsageLedger {
  since: string; jobs: number; minutes: number; wastedMinutes: number;
  byWorkflowJob: { workflow: string; job: string; jobs: number; minutes: number; wastedMinutes: number }[];
  byWhy: { why: string; jobs: number; minutes: number }[];
  byTask: { taskId: number; jobs: number; minutes: number }[];
  byFeature: { releaseId: number; jobs: number; minutes: number }[];
}
export interface UsageLine { runs: number; tokens: number; costUsd: number; minutes?: number }

// What /api/firstrun reports (apps/api/src/firstrun.ts FirstRunState).
export interface FirstRunState {
  signedIn: boolean; login: string | null; signInUrl: string | null; installed: boolean; installUrl: string; preview: boolean;
  ai: { copilot: boolean; key: boolean; last4: string | null };
  repos: { fullName: string; installationId: number }[];
  vercel: boolean; hasProject: boolean; canCreateRepo: boolean;
}

export interface MyOrg { id: number; name: string; slug: string; role: string; current: boolean }
export interface OrgMember { userId: number; name: string; login: string; email: string | null; role: string; status: string; joinedAt: string }
export interface WorkspaceRow { id: number; name: string; isDefault: boolean; projects: { id: number; name: string }[] }
export interface Profile { id: number; name: string; login: string; email: string | null; avatarUrl: string | null }

export interface PolicyState { key: string; label: string; help: string; choice: 'project' | 'on' | 'off'; locked: boolean; blocked: string | null }
export interface WeekCount { week: string; created: number; live: number }
export interface HistoryItem { at: string; kind: 'transition' | 'comment' | 'audit'; text: string; actor: string; taskRef: string | null }

export type { FeatureView, FeatureDetail, FeatureTaskView, RunsWith } from '../../api/src/featureapi';
export interface TaskFeature { feature: { id: number; number: number; ref: string; title: string; state: string | null } | null; live: boolean; locked: string | null }
export type FeatureRules = { useStaging?: boolean; requireQa?: boolean; checksMode?: 'full' | 'cheap' | 'none' };
type Txt = { text: string };
const post = (path: string, body: Record<string, unknown> = {}) => call<Txt>(path, { method: 'POST', body: JSON.stringify(body) });

export const api = {
  // Features (OP #558).
  features: (projectId?: number) => call<import('../../api/src/featureapi').FeatureView[]>(`/features${projectId ? `?projectId=${projectId}` : ''}`),
  feature: async (id: number) => { const d = await call<import('../../api/src/featureapi').FeatureDetail>(`/features/${id}`); for (const t of d.rows as unknown as Task[]) rememberRef(t.id, t.ref); return d; },
  featureCandidates: (projectId: number) => call<{ taskId: number; ref: string; title: string }[]>(`/features/candidates?projectId=${projectId}`),
  createFeature: (projectId: number, title: string, taskIds: number[] = []) => call<Txt & { id: number }>('/features', { method: 'POST', body: JSON.stringify({ projectId, title, taskIds }) }),
  featureAddTask: (id: number, taskId: number) => post(`/features/${id}/tasks`, { taskId }),
  featureMove: (id: number, direction: 'next' | 'back', reason?: string) => post(`/features/${id}/move`, { direction, reason }),
  featureDelete: (id: number) => call<Txt>(`/features/${id}`, { method: 'DELETE' }),
  featureStopChecks: (id: number) => post(`/features/${id}/stop-checks`),
  featureStopDeploy: (id: number) => post(`/features/${id}/stop-deploy`),
  featureRetryDeploy: (id: number) => post(`/features/${id}/retry-deploy`),
  featureGoFirst: (id: number, reason?: string) => post(`/features/${id}/go-first`, { reason }),
  featureRevert: (id: number, reason?: string) => post(`/features/${id}/revert`, { reason }),
  featureBoard: (id: number, to: 'active' | 'backlog' | 'archive') => post(`/features/${id}/board`, { to }),
  renameFeature: (id: number, title: string) => post(`/features/${id}/rename`, { title }),
  renameTask: (id: number, title: string) => post(`/tasks/${id}/rename`, { title }),
  featureComment: (id: number, text: string) => post(`/features/${id}/comments`, { text }),
  taskFeature: (taskId: number) => call<TaskFeature>(`/tasks/${taskId}/feature`),
  featureTaskAction: (taskId: number, action: 'approve' | 'reject' | 'take-out' | 'put-back' | 'leave', reason?: string) => post(`/tasks/${taskId}/feature/${action}`, { reason }),
  featureMoveTask: (taskId: number, target: { featureId: number } | { newTitle: string }) => post(`/tasks/${taskId}/feature/move`, target),
  setFeaturePreviewChoice: (id: number, choice: 'cloud' | 'machine') => call<import('../../api/src/previewplace').PreviewPlace>(`/features/${id}/preview-choice`, { method: 'PUT', body: JSON.stringify({ choice }) }),
  setRunsWith: (id: number, patch: { machine?: string; agent?: string }) => call<import('../../api/src/featureapi').RunsWith>(`/features/${id}/runs-with`, { method: 'PUT', body: JSON.stringify(patch) }),
  setFeatureRules: (projectId: number, rules: FeatureRules) => call<{ rules: { useStaging: boolean; requireQa: boolean; checksMode: string } }>(`/projects/${projectId}/feature-rules`, { method: 'PUT', body: JSON.stringify(rules) }),
  orgPolicies: () => call<PolicyState[]>('/orgs/current/policies'),
  setOrgPolicy: (key: string, choice: string) => call(`/orgs/current/policies/${key}`, { method: 'PUT', body: JSON.stringify({ choice }) }),
  setMemberRole: (userId: number, role: string) => call(`/orgs/current/members/${userId}/role`, { method: 'PUT', body: JSON.stringify({ role }) }),
  removeMember: (userId: number) => call(`/orgs/current/members/${userId}`, { method: 'DELETE' }),
  weeklyCounts: () => call<WeekCount[]>('/orgs/current/weekly'),
  webhookHealth: () => call<{ projectId: number; project: string; text: string }[]>('/orgs/current/webhook-health'),
  orgHistory: () => call<HistoryItem[]>('/orgs/current/history'),
  renameProjectCode: (id: number, code: string) => call<{ code: string; previous: string }>(`/projects/${id}/code`, { method: 'PUT', body: JSON.stringify({ code }) }),
  setProjectArchived: (id: number, archived: boolean) => call(`/projects/${id}/archived`, { method: 'PUT', body: JSON.stringify({ archived }) }),
  myOrgs: () => call<MyOrg[]>('/orgs'),
  createOrg: (name: string) => call<MyOrg>('/orgs', { method: 'POST', body: JSON.stringify({ name }) }),
  switchOrg: (orgId: number) => call('/orgs/current', { method: 'POST', body: JSON.stringify({ orgId }) }),
  renameOrg: (name: string) => call<{ id: number; name: string }>('/orgs/current', { method: 'PATCH', body: JSON.stringify({ name }) }),
  orgMembers: () => call<OrgMember[]>('/orgs/current/members'),
  workspaces: () => call<WorkspaceRow[]>('/orgs/current/workspaces'),
  createWorkspace: (name: string) => call<{ id: number; name: string }>('/orgs/current/workspaces', { method: 'POST', body: JSON.stringify({ name }) }),
  renameWorkspace: (id: number, name: string) => call<{ id: number; name: string }>(`/workspaces/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  profile: () => call<Profile>('/profile'),
  codingKey: () => call<CodingKey>('/profile/coding-key'),
  saveCodingKey: (key: string) => call<CodingKey & { projects: { name: string; prUrl: string | null }[] }>('/profile/coding-key', { method: 'PUT', body: JSON.stringify({ key }) }),
  removeCodingKey: () => call<CodingKey>('/profile/coding-key', { method: 'DELETE' }),
  setNotifyTopic: (topic: string) => call<NotifyChannels>('/notify-channels', { method: 'PUT', body: JSON.stringify({ topic }) }),
  setProfileName: (name: string) => call<{ name: string }>('/profile', { method: 'PUT', body: JSON.stringify({ name }) }),
  usageLimits: () => call<UsageLimits>('/usage/limits'),
  raiseUsageLimit: (monthlyUsd: number) => call<{ state: UsageLimits; resumed: number }>('/usage/limit', { method: 'POST', body: JSON.stringify({ monthlyUsd }) }),
  usage: () => call<UsageReport>('/usage'),
  usageCombined: (days = 7) => call<UsageCombined>(`/usage/combined?days=${days}`),
  usageByTag: (by: 'purpose' | 'provider' | 'task_type' | 'release_id', days = 30) => call<UsageTagRow[]>(`/usage/by-tag?by=${by}&days=${days}`),
  usageLedger: (days = 7) => call<UsageLedger>(`/usage/ledger?days=${days}`),
  machines: () => call<Machine[]>('/machines'),
  livePreview: (taskId: number) => call<LivePreview>(`/tasks/${taskId}/live-preview`),
  addMachine: (name: string) => call<Pairing>('/machines', { method: 'POST', body: JSON.stringify({ name }) }),
  pairMachine: (id: number) => call<Pairing>(`/machines/${id}/pair`, { method: 'POST' }),
  retryPreviewSlot: (machineId: number, taskId: number) => call<{ ok: boolean }>(`/machines/${machineId}/preview-slots/${taskId}/retry`, { method: 'POST' }),
  stopPreviewSlot: (machineId: number, taskId: number) => call<{ ok: boolean }>(`/machines/${machineId}/preview-slots/${taskId}/stop`, { method: 'POST' }),
  projectMemory: (projectId: number) => call<ProjectMemory>(`/projects/${projectId}/memory`),
  refreshProjectMemory: (projectId: number) => call<{ id: number }>(`/projects/${projectId}/memory/refresh`, { method: 'POST' }),
  resetPreviewData: (projectId: number) => call<{ ok: boolean; note: string }>(`/projects/${projectId}/reset-preview-data`, { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  updateMachine: (id: number, patch: Partial<Pick<Machine, 'name' | 'disabled' | 'capacity' | 'authMode' | 'allowApp' | 'allowSimulator' | 'allowBrowser' | 'keepAvailable' | 'autoRestart' | 'allowedProjects' | 'model' | 'servesPreviews' | 'previewProjects' | 'previewMaxSlots'>> & { slotsPerProject?: number; slotDiskGb?: number; slotIdleDays?: number } & { confirmSeesCode?: boolean }) => call<Machine>(`/machines/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
  removeMachine: (id: number) => call<{ ok: true }>(`/machines/${id}`, { method: 'DELETE' }),
  placement: (projectId: number) => call<Placement>(`/projects/${projectId}/placement`),
  setDefaultMachine: (projectId: number, machineId: number | null, fallback: boolean) => call<Placement>(`/projects/${projectId}/default-machine`, { method: 'PUT', body: JSON.stringify({ machineId, fallback }) }),
  setPlacement: (projectId: number, p: { preset?: Preset; asleep?: AsleepChoice }) => call<Placement>(`/projects/${projectId}/placement`, { method: 'PUT', body: JSON.stringify(p) }),
  taskUsage: () => call<Record<number, UsageLine>>('/usage/tasks'),
  projectUsage: () => call<Record<number, UsageLine>>('/usage/projects'),
  me: () => call<{ signedIn: boolean; mode?: 'single' | 'multi'; user?: { login: string; name: string | null } | null; needsSetup?: boolean; userId?: number | null; projectOwner?: boolean }>('/me'),
  // The first-run journey (/welcome, FirstRun.tsx).
  firstRun: () => call<FirstRunState>('/firstrun'),
  guide: (id: string) => call<{ id: string; title: string; summary: string; body: string; provider: string | null; more: string | null }>(`/guides/${id}`),
  firstRunAi: (b: { copilot?: boolean; key?: string }) => call<FirstRunState['ai']>('/firstrun/ai', { method: 'POST', body: JSON.stringify(b) }),
  firstRunCopilot: () => call<{ found: boolean; reason: string | null }>('/firstrun/copilot'),
  firstRunCopilotConnect: () => call<{ found: boolean }>('/firstrun/copilot/connect', { method: 'POST' }),
  firstRunVercel: (token: string) => call<{ ok: true }>('/firstrun/vercel', { method: 'POST', body: JSON.stringify({ token }) }),
  firstRunProject: (b: { mode: 'new'; name: string; types: ('website' | 'mobile')[]; slug: string; code: string } | { mode: 'existing'; repo: string; installationId: number }) =>
    call<{ projectId: number | null; prUrl: string | null; note: string | null; link: string | null }>('/firstrun/project', { method: 'POST', body: JSON.stringify(b) }),
  firstRunLinkVercel: (projectId: number) => call<{ ok: true }>(`/firstrun/project/${projectId}/vercel`, { method: 'POST' }),
  loginOptions: () => call<{ mode?: 'single' | 'multi'; signIn?: string[]; testLogin: { label: string; password: string } | null; freshTestLogin?: boolean }>('/login-options'),
  freshTestLogin: () => call<{ ok: boolean; next: string }>('/preview/fresh-user', { method: 'POST' }),
  login: (password: string) => call('/login', { method: 'POST', body: JSON.stringify({ password }) }),
  logout: () => call('/logout', { method: 'POST' }),
  setup: () => call<Setup>('/setup'),
  doctor: () => call<{ checks: DoctorCheck[] }>('/doctor'),
  projects: () => call<Project[]>('/projects'),
  addProject: (p: Record<string, unknown>) =>
    call<{ project: Project; steps: string[] }>('/projects', { method: 'POST', body: JSON.stringify(p) }),
  moveProject: (id: number, repo: string) => call<{ text: string; steps: string[] }>(`/projects/${id}/move`, { method: 'POST', body: JSON.stringify({ repo, confirm: true }) }),
  resyncProject: (id: number) => call<{ steps: string[] }>(`/projects/${id}/resync`, { method: 'POST' }),
  patchProject: (id: number, p: Record<string, unknown>) =>
    call<Project>(`/projects/${id}`, { method: 'PATCH', body: JSON.stringify(p) }),
  projectApprovals: (id: number) => call<ProjectApprovals>(`/projects/${id}/approvals`),
  saveProjectApprovals: (id: number, p: { environment: 'staging' | 'prod'; legs: { label: string; userIds: number[] }[]; fourEyes?: boolean }) =>
    call<ProjectApprovals>(`/projects/${id}/approvals`, { method: 'PUT', body: JSON.stringify(p) }),
  saveApprovalTemplate: (id: number, name: string) => call<ProjectApprovals>(`/projects/${id}/approvals/templates`, { method: 'POST', body: JSON.stringify({ name }) }),
  projectInvites: (id: number) => call<InviteRow[]>(`/projects/${id}/invites`),
  inviteToProject: (id: number, email: string, role: string) => call<{ id: number; emailed: boolean; link: string }>(`/projects/${id}/invites`, { method: 'POST', body: JSON.stringify({ email, role }) }),
  revokeInvite: (id: number) => call(`/invites/${id}`, { method: 'DELETE' }),
  acceptInvite: (token: string) => call<{ projectId: number; guest: boolean }>('/invites/accept', { method: 'POST', body: JSON.stringify({ token }) }),
  projectSettings: (id: number) => call<ProjectSettings>(`/projects/${id}/settings`),
  saveProjectSettings: (id: number, p: Record<string, number | boolean | string>) =>
    call<ProjectSettings>(`/projects/${id}/settings`, { method: 'PUT', body: JSON.stringify(p) }),
  stagingStatus: (id: number) => call<StagingStatus>(`/projects/${id}/staging`),
  syncStagingNow: (id: number) => call<{ ok: boolean; text: string; status: StagingStatus }>(`/projects/${id}/staging/sync`, { method: 'POST' }),
  projectSecrets: (id: number) => call<{ missing: string[] | null }>(`/projects/${id}/secrets`),
  dismissDropped: (id: number) => call<Project>(`/projects/${id}/dismiss-dropped`, { method: 'POST' }),
  autopilotTemplates: () => call<{ templates: AutopilotTemplate[]; defaults: { standard: AutopilotSettings; owner: AutopilotSettings } }>('/autopilot/templates'),
  saveAutopilotTemplate: (name: string, settings: AutopilotSettings) => call<AutopilotTemplate>('/autopilot/templates', { method: 'POST', body: JSON.stringify({ name, settings }) }),
  deleteAutopilotTemplate: (id: number) => call(`/autopilot/templates/${id}`, { method: 'DELETE' }),
  applyAutopilotTemplate: (id: number, projectIds: number[] | 'all') => call<{ template: string; projects: string[] }>(`/autopilot/templates/${id}/apply`, { method: 'POST', body: JSON.stringify({ projectIds }) }),
  removeProject: (id: number) => call(`/projects/${id}`, { method: 'DELETE' }),
  notificationSettings: () => call<NotificationSettings>('/notification-settings'),
  saveNotificationSettings: (patch: Partial<NotificationSettings>) => call<NotificationSettings>('/notification-settings', { method: 'PUT', body: JSON.stringify(patch) }),
  notifyChannels: () => call<NotifyChannels>('/notify-channels'),
  rotateNotifyTopic: () => call<NotifyChannels>('/notify-channels/rotate', { method: 'POST' }),
  saveNotifyChannels: (p: { email?: string | null; whatsapp?: string | null; enhancedSecurity?: boolean }) => call<NotifyChannels>('/notify-channels', { method: 'PUT', body: JSON.stringify(p) }),
  notifyTest: () => call('/notify-test', { method: 'POST' }),
  reconcile: (items: { taskIds?: number[]; featureIds?: number[] }) => call<{ read: number; changed: number; timedOut: boolean }>('/reconcile', { method: 'POST', body: JSON.stringify(items) }),
  tasks: async () => { const list = await call<Task[]>('/tasks'); for (const t of list) rememberRef(t.id, t.ref); return list; },
  resolveRef: (ref: string) => call<{ taskId: number; ref: string | null }>(`/refs/${encodeURIComponent(ref)}`),
  resolveFeatureRef: (ref: string) => call<{ featureId: number; ref: string }>(`/feature-refs/${encodeURIComponent(ref)}`),
  // Pull requests opened outside OpenPocket (OP #582).
  untracked: () => call<UntrackedPr[]>('/untracked'),
  trackUntracked: (id: number, note?: string) => call<{ text: string; id: number }>(`/untracked/${id}/track`, { method: 'POST', body: JSON.stringify({ note }) }),
  untrackedPreview: (id: number) => call<{ url: string | null; reason: string | null }>(`/untracked/${id}/preview`),
  closeUntracked: (id: number, comment?: string) => call<{ text: string }>(`/untracked/${id}/close`, { method: 'POST', body: JSON.stringify({ comment }) }),
  sketches: () => call<SketchCard[]>('/sketches'),
  keepSketch: (id: string) => call<{ text: string }>(`/sketches/${id}/keep`, { method: 'POST' }),
  makeSketchReal: (id: string) => call<{ text: string }>(`/sketches/${id}/make-real`, { method: 'POST' }),
  discardSketch: (id: string) => call<{ text: string }>(`/sketches/${id}/discard`, { method: 'POST' }),
  taskProgress: (id: number) => call<RunProgress | null>(`/tasks/${id}/progress`),
  machineRuns: (id: number) => call<MachineRun[]>(`/tasks/${id}/machine-runs`),
  machineLog: (id: number, job?: number, after?: number) => call<MachineLog>(`/tasks/${id}/machine-log?${new URLSearchParams({ ...(job !== undefined ? { job: String(job) } : {}), ...(after !== undefined ? { after: String(after) } : {}) })}`),
  taskComments: (id: number) => call<{ comments: TaskComment[] }>(`/tasks/${id}/comments`).then((r) => r.comments),
  addTaskComment: (id: number, text: string) => call<{ comment: TaskComment }>(`/tasks/${id}/comments`, { method: 'POST', body: JSON.stringify({ text }) }).then((r) => r.comment),
  deleteTaskComment: (id: number, commentId: number) => call<{ ok: boolean }>(`/tasks/${id}/comments/${commentId}`, { method: 'DELETE' }),
  taskEvents: (id: number, after?: number) =>
    call<TaskEvent[]>(`/tasks/${id}/events${after !== undefined ? `?after=${after}` : ''}`),
  taskFiles: (id: number) => call<TaskFileView>(`/tasks/${id}/files`),
  fileMeasures: (project?: number) => call<{ lines: string[] }>(`/file-measures${project ? `?project=${project}` : ''}`),
  conflicts: (project?: number) => call<{ total: number; line: string }>(`/conflicts${project ? `?project=${project}` : ''}`),
  rounds: (o: { project?: number; task?: number; q?: string; before?: number } = {}) => {
    const q = new URLSearchParams();
    if (o.project) q.set('project', String(o.project));
    if (o.task) q.set('task', String(o.task));
    if (o.q?.trim()) q.set('q', o.q.trim());
    if (o.before) q.set('before', String(o.before));
    return call<Round[]>(`/rounds?${q}`);
  },
  archiveTask: (id: number, reason?: string) => call<{ text: string }>(`/tasks/${id}/archive`, { method: 'POST', body: JSON.stringify({ reason: reason?.trim() || undefined }) }),
  taskModels: (id: number) => call<{ task: Pick<Task, 'models'> }>(`/tasks/${id}`),
  requestFullCheck: (id: number) => call<{ text: string }>(`/tasks/${id}/full-check`, { method: 'POST' }),
  setChecksMode: (id: number, mode: 'full' | 'cheap' | 'none' | null) => call<{ text: string }>(`/tasks/${id}/checks-mode`, { method: 'POST', body: JSON.stringify({ mode }) }),
  answerStartFailure: (id: number, choice: 'github' | 'machine' | 'approve') => call<{ text: string }>(`/tasks/${id}/start-failure`, { method: 'POST', body: JSON.stringify({ choice }) }),
  answerHostOffline: (id: number, choice: 'github' | 'wait') => call<{ text: string }>(`/tasks/${id}/host-offline`, { method: 'POST', body: JSON.stringify({ choice }) }),
  setTaskPreviewPlace: (id: number, choice: 'cloud' | 'machine') => call<{ text: string }>(`/tasks/${id}/preview-place`, { method: 'POST', body: JSON.stringify({ choice }) }),
  setPreviewChoice: (id: number, preview: boolean | null) => call<{ text: string }>(`/tasks/${id}/preview-choice`, { method: 'POST', body: JSON.stringify({ preview }) }),
  rerunPreview: (id: number) => call<{ text: string }>(`/tasks/${id}/rerun-preview`, { method: 'POST' }),
  runOnGithub: (id: number) => call<{ text: string }>(`/tasks/${id}/${RUN_ON_GITHUB_ACTION.path}`, { method: 'POST' }),
  retryStuck: (id: number) => call<{ text: string }>(`/tasks/${id}/${STUCK_ACTION.path}`, { method: 'POST' }),
  manualDone: (id: number) => call<{ text: string }>(`/tasks/${id}/manual-done`, { method: 'POST' }),
  schemaApproval: (id: number) => call<SchemaApproval>(`/tasks/${id}/schema`),
  schemaCode: (id: number) => call<SchemaCode>(`/tasks/${id}/schema/code`, { method: 'POST' }),
  approveSchema: (id: number, code: string) => call<{ text: string }>(`/tasks/${id}/schema/approve`, { method: 'POST', body: JSON.stringify({ code }) }),
  markLive: (id: number, override = false) => call<{ text: string }>(`/tasks/${id}/mark-live`, { method: 'POST', body: JSON.stringify({ override }) }),
  stopDeploy: (id: number) => call<{ text: string }>(`/tasks/${id}/stop-deploy`, { method: 'POST' }),
  bulk: (what: 'deploy' | 'send-back' | 'archive', ids: number[]) => call<{ text: string; ids?: number[]; skipped?: { id: number; reason: string }[]; seconds?: number }>(`/bulk/${what}`, { method: 'POST', body: JSON.stringify({ ids }) }),
  unarchiveTask: (id: number) => call<{ text: string }>(`/tasks/${id}/unarchive`, { method: 'POST' }),
  task: (id: number) => call<{ task: Task; request: TaskRequestInfo; activity: Activity[] }>(`/tasks/${id}`),
  taskDetails: (id: number) => call<{ text: string }>(`/tasks/${id}/details`),
  stopTask: (id: number) => call<{ text: string }>(`/tasks/${id}/stop`, { method: 'POST' }),
  schedule: (id: number, dependsOn: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[], instruction?: string) =>
    call<{ text: string }>(`/tasks/${id}/schedule`, { method: 'POST', body: JSON.stringify({ dependsOn, instruction: instruction || undefined }) }),
  findOutWhatFailed: (id: number) => call<{ text: string; investigating: boolean }>(`/tasks/${id}/find-out`, { method: 'POST' }),
  rerunFailed: (id: number) => call<{ text: string }>(`/tasks/${id}/rerun-failed`, { method: 'POST' }),
  goesLiveWith: (id: number, fixId: number) => call<{ text: string }>(`/tasks/${id}/goes-live`, { method: 'POST', body: JSON.stringify({ fixId }) }),
  cancelDeployAfter: (id: number) => call<{ text: string }>(`/tasks/${id}/cancel-deploy-after`, { method: 'POST' }),
  unschedule: (id: number) => call<{ text: string }>(`/tasks/${id}/unschedule`, { method: 'POST' }),
  chain: (ids: number[], instruction?: string) => call<{ text: string }>('/tasks/chain', { method: 'POST', body: JSON.stringify({ ids, instruction: instruction || undefined }) }),
  startNow: (id: number) => call<{ text: string }>(`/tasks/${id}/start-now`, { method: 'POST' }),
  setDependencies: (id: number, dependsOn: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[]) =>
    call<{ text: string }>(`/tasks/${id}/dependencies`, { method: 'POST', body: JSON.stringify({ dependsOn }) }),
  createTask: (b: { projectId: number; plan: string; title?: string; dependsOn?: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[]; backlog: boolean; type?: 'change' | 'planning'; kind?: Kind; symptom?: string; since?: string; featureId?: number | null }) =>
    call<{ text: string; id: number }>('/tasks', { method: 'POST', body: JSON.stringify(b) }),
  editBacklog: (id: number, b: { projectId: number; plan: string; title?: string; kind?: Kind; dependsOn: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[] }) =>
    call<{ text: string }>(`/tasks/${id}/edit`, { method: 'POST', body: JSON.stringify(b) }),
  startBacklog: (id: number) => call<{ text: string }>(`/tasks/${id}/start-backlog`, { method: 'POST' }),
  plan: (id: number) => call<PlanView>(`/tasks/${id}/plan`),
  diagnosis: (id: number) => call<DiagnosisView>(`/tasks/${id}/diagnosis`),
  turnDiagnosis: (id: number, fixes: number[], start = false) =>
    call<{ text: string; id: number | null }>(`/tasks/${id}/diagnosis/fix-task`, { method: 'POST', body: JSON.stringify({ fixes, start }) }),
  donePlanAnswers: (id: number) =>
    call<{ text: string; answered: number; total: number; held: number }>(`/tasks/${id}/plan/done`, { method: 'POST', body: '{}' }),
  answerPlan: (id: number, question: string, answer: string) =>
    call<{ text: string; answered: number; total: number }>(`/tasks/${id}/plan/answer`, { method: 'POST', body: JSON.stringify({ question, answer }) }),
  spawnFromPlan: (id: number, tasks: { title: string; brief: string; after: number | null }[], mode?: SizeMode, groups?: Milestone[]) =>
    call<SpawnReply>(`/tasks/${id}/plan/spawn`, { method: 'POST', body: JSON.stringify({ tasks, ...(mode ? { mode } : {}), ...(groups ? { groups } : {}) }) }),
  computerPushed: (id: number) => call<{ text: string }>(`/tasks/${id}/computer-pushed`, { method: 'POST' }),
  sizingDefaults: () => call<ProjectSettings>('/settings/defaults'),
  saveSizingDefaults: (p: Record<string, number | boolean>) => call<ProjectSettings>('/settings/defaults', { method: 'PUT', body: JSON.stringify(p) }),
  closeTask: (id: number, confirmOpen = false) => call<{ text: string }>(`/tasks/${id}/close`, { method: 'POST', body: JSON.stringify({ confirmOpen }) }),
  fixTask: (id: number, text = '', after: number[] = [], afterCriterion: 'after_merged' | 'after_in_feature' | 'after_live' = 'after_live') => call<{ text: string }>(`/tasks/${id}/fix`, { method: 'POST', body: JSON.stringify({ text, ...(after.length ? { after, afterCriterion } : {}) }) }),
  cancelSendAfter: (id: number) => call<{ text: string }>(`/tasks/${id}/cancel-send-after`, { method: 'POST' }),
  releaseProdLock: (projectId: number) => call<{ text: string }>(`/projects/${projectId}/release-prod-lock`, { method: 'POST' }),
  unqueueTask: (id: number) => call<{ text: string }>(`/tasks/${id}/unqueue`, { method: 'POST' }),
  deployTask: (id: number, body: { target: 'staging' | 'prod'; after?: number[]; afterCriterion?: 'after_merged' | 'after_in_feature' | 'after_live' }) =>
    call<{ text: string }>(`/tasks/${id}/deploy`, { method: 'POST', body: JSON.stringify(body) }),
};

export interface NotificationSettings { live: boolean; risky_kind: boolean; draft_deleted: boolean; strict: boolean }

export interface SettingDef { key: string; type: 'minutes' | 'number01' | 'boolean' | 'count' | 'choice'; default: number | boolean | string; label: string; group: string; min?: number; max?: number }
export type SizeMode = 'chain' | 'one_task' | 'milestones' | 'computer';
export interface Milestone { title: string; steps: number[] }
export interface SpawnReply { text: string; ids: number[]; offer?: { recommended: SizeMode; reasons: string[]; milestones: number; groups: Milestone[] } }
export interface ProjectSettings { definitions: SettingDef[]; values: Record<string, number | boolean | string>; warning?: string }
// OP #538: staging sync switch and how far staging is behind the default branch.
export interface StagingStatus { on: boolean; state: 'in_sync' | 'behind' | 'no_branch' | 'unknown'; behindBy: number | null; githubMatches: boolean | null; text: string }

export interface ApprovalCandidate { userId: number; name: string; login: string; kind: 'member' | 'owner' }
export interface ApprovalLeg { leg: number; label: string; userIds: number[] }
export interface ProjectApprovals {
  environments: { environment: 'staging' | 'prod'; legs: ApprovalLeg[]; summary: string }[];
  candidates: ApprovalCandidate[];
  fourEyes: boolean;
  noSelf: boolean;
  templates: { name: string; legs: { label: string; userIds: number[] }[] }[];
  canEdit: boolean;
}
export interface InviteRow { id: number; email: string; projectRole: string; state: 'pending' | 'accepted' | 'revoked' | 'expired'; invitedBy: string; expiresAt: string; createdAt: string }

// Files a task declared and edited, and the other open tasks that share them (OP #635).
export interface TaskFileView {
  from: 'reported' | 'pr' | 'none';
  files: { path: string; source: 'declared' | 'edit' | 'pr'; declaredFirst: boolean; at: string | null }[];
  workingOn: string;
  overlaps: { taskId: number; shared: string[] }[];
}

/** Project memory (OP #722): `.openpocket/memory.md` on the default branch. */
export interface ProjectMemory { exists: boolean; bytes: number; tokens: number; overBudget: boolean; ageDays: number | null; sources: string[]; open: boolean; lastRefreshAt: string | null }
