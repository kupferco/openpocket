// Task events: what moves a task, who tells OpenPocket, and what the state change is.
// Plan #366 part E1 (task #395). The catalogue is data (and the docs table is written from it);
// `routeGithubEvent` is the pure part of the GitHub webhook: payload in, what to re-read out.
//
// This file is LAYER 1 (events) of the framework in plan #366: a closed union of typed events
// (`TaskEvent`), the pure normalisers that turn each source into them, and the catalogue. The one
// function that takes them in is `recordEvent` (eventintake.ts); what it does with them is
// `handlers` (eventhandlers.ts). THE SEAM: later the rules table / XState machine replaces the
// handlers; this file and the intake stay as they are.
//
// Rule: every event writes state when it arrives (Postgres, any instance). A refresh of one task
// is never the only way a task moves; the sweep is the net underneath, not the mechanism.

import { LEGACY_WORKFLOW_FILE } from './legacy.js';

export type EventSource = 'github-webhook' | 'workflow-callback' | 'sweep' | 'openpocket';

export interface EventDoc {
  id: string;
  what: string;
  source: EventSource[];
  /** The state change it causes, in the words of the task stages. */
  moves: string;
  /** Where it is handled. */
  handler: string;
  /** What was missing in the code before E1 (empty: nothing). */
  gap?: string;
}

export const TASK_EVENTS: EventDoc[] = [
  { id: 'agent.started', what: 'Agent run started (first run, follow-up, steer)', source: ['openpocket'], moves: 'queued/working, run_active', handler: 'service.dispatchRun' },
  { id: 'agent.finished', what: 'Agent run finished and reported', source: ['workflow-callback', 'github-webhook'], moves: 'working → pr_open (opens PR) / failed', handler: 'POST /hooks/run → runFinished; webhook workflow_run → reconcileRun + refresh',
    gap: 'Only the last workflow step reported. A cancelled or timed-out job, or a runner that died, never reported, so the card stayed In progress until the sweep.' },
  { id: 'agent.failed', what: 'Agent run failed, was cancelled or timed out', source: ['github-webhook', 'workflow-callback', 'sweep'], moves: 'working → failed / paused (stopped); run_active cleared', handler: 'webhook workflow_run → reconcileRun; /hooks/run with outcome',
    gap: 'No source for jobs that never got to the callback step (cancel, timeout, startup failure).' },
  { id: 'followup.finished', what: 'Follow-up run finished', source: ['workflow-callback', 'github-webhook'], moves: 'working → pr_open; queued follow-ups start', handler: 'same as agent.finished', gap: 'Same as agent.finished.' },
  { id: 'pr.opened', what: 'Pull request opened', source: ['openpocket', 'github-webhook'], moves: '→ pr_open', handler: 'runFinished creates it; webhook pull_request → refresh' },
  { id: 'pr.merged', what: 'Pull request merged (by the train or by hand on GitHub)', source: ['github-webhook', 'openpocket', 'sweep'], moves: 'any open stage → merged / Going live (prod_state deploying, deploy_sha = merge commit)', handler: 'webhook pull_request closed+merged → markMerged; train: afterBatchMerged / onTrainEvents',
    gap: 'A merge by hand, or by the durable train, only showed on the next refresh: the card said Queued to go live (#382) until someone read the task.' },
  { id: 'pr.closed', what: 'Pull request closed without merge', source: ['github-webhook', 'sweep'], moves: '→ closed', handler: 'webhook pull_request → refresh', gap: 'Only found by refresh.' },
  { id: 'checks.completed', what: 'Check run / suite / workflow run on the PR head finished (including a re-run)', source: ['github-webhook', 'sweep'], moves: 'checks running → passed/failed; stage Ready / Send back to fix', handler: 'webhook workflow_run, check_suite → refresh',
    gap: 'A re-run keeps the run id and created_at; checks were picked by created_at, so the older attempt could still win (#380). Now by start of the latest attempt, per workflow.' },
  { id: 'preview.ready', what: 'Preview deployed', source: ['workflow-callback'], moves: '→ preview_ready', handler: 'POST /hooks/preview → previewReady' },
  { id: 'deploy.started', what: 'Production deploy run started or waiting for approval', source: ['github-webhook', 'sweep'], moves: 'prod_state deploying / approval', handler: 'webhook workflow_run, deployment_status → reconcileProd',
    gap: 'Only the sweep (reconcileProd) read it.' },
  { id: 'deploy.succeeded', what: 'Production deploy succeeded for the merge sha or a descendant', source: ['workflow-callback', 'github-webhook', 'sweep'], moves: 'prod_state → live', handler: 'POST /hooks/deploy → deployReported; webhook → reconcileProd' },
  { id: 'deploy.failed', what: 'Production deploy failed', source: ['workflow-callback', 'github-webhook', 'sweep'], moves: 'prod_state → failed / Do it', handler: 'POST /hooks/deploy; webhook → reconcileProd' },
  { id: 'deploy.skipped', what: 'Merge produced no deploy (deploy job skipped, docs/plan-only)', source: ['github-webhook', 'sweep'], moves: 'prod_state → live at once', handler: 'stageOfRun (skipped = live), stageWithoutRun (codeChanged false = live)',
    gap: 'A skipped run counted as failed and a docs-only merge waited 30 minutes for a report that never comes (#391).' },
  { id: 'staging.done', what: 'Staging deploy finished', source: ['workflow-callback'], moves: 'on_staging', handler: 'POST /hooks/deploy env staging' },
  { id: 'task.live', what: 'A task became Live (any path: train, webhook, sweep, Mark as live, merge with no pipeline)', source: ['openpocket'], moves: 'Awaiting tasks whose dependencies are all Live start; approved "deploy after" and "send after" waits go ahead', handler: 'service.setProdState → recordEvent → chain manager (chains.ts, task.live)',
    gap: 'Nothing reacted to Live. Dependents only moved when the sweep next ran its awaiting step, behind a serial refresh of every active task (#397).' },
  { id: 'rerun', what: 'Failed jobs re-run (in GitHub or from OpenPocket)', source: ['github-webhook', 'sweep'], moves: 'checks/prod_state back to running, then the new result', handler: 'webhook workflow_run → refresh / reconcileProd; runs are read by sha and workflow, never by a stored run id',
    gap: 'Re-runs were only seen when something re-read the task (#380).' },
];

// ---- The typed events (closed union) ----------------------------------------------------------

export type EventSourceName = EventSource;
export interface GhRepoRef { owner: string; name: string }

export interface AgentRunSeen { id: number; url: string; status: string; conclusion: string | null; startedAt: string; createdAt: string }

interface Base {
  source: EventSource;
  /** When it happened (the source's time if known, else when we got it). */
  at: string;
  repo: GhRepoRef;
  /** Set when the source knows the task (workflow callbacks); otherwise the intake resolves it from repo + branch. */
  taskId?: number | null;
  branch?: string;
  sha?: string;
  runId?: number | null;
  /** Dedupe key of the delivery (GitHub's delivery id); null = never deduped. */
  key?: string | null;
}

/** The workflow's own last step: the coding run reported (`/hooks/run`). `report` is the validated body. */
export type AgentFinished = Base & { type: 'agent.finished'; report: Record<string, unknown> };
/** GitHub says the task workflow's run is over (success, failure, cancelled, timed out, startup failure). */
export type AgentRunEnded = Base & { type: 'agent.run_ended'; run: AgentRunSeen };
export type PrMerged = Base & { type: 'pr.merged'; prNumber: number; mergeSha: string | null };
export type PrChanged = Base & { type: 'pr.changed'; prNumber: number; action: string; closed: boolean };
/** A workflow run / check suite on a task branch changed: started, finished, re-run, new commit. */
export type ChecksChanged = Base & { type: 'checks.changed'; status: string; conclusion: string | null };
// sha: the commit the preview was built from (OP #534), when the pipeline says.
export type PreviewReady = Base & { type: 'preview.ready'; url: string; sha?: string | null };
/** An app's deploy pipeline reported (`/hooks/deploy`). `report` is the validated body. */
export type DeployReported = Base & { type: 'deploy.reported'; report: Record<string, unknown> };
/** Something happened on the default branch (push run, check suite, deployment_status): re-judge the merged tasks by sha. */
export type DeployObserved = Base & { type: 'deploy.observed' };

/** The task is Live, whichever path made it so (train, webhook, sweep, mark as live, merge with no pipeline). Releases what waits on it. */
export type TaskLive = Base & { type: 'task.live' };
export type TaskEvent = AgentFinished | AgentRunEnded | PrMerged | PrChanged | ChecksChanged | PreviewReady | DeployReported | DeployObserved | TaskLive;
export type EventType = TaskEvent['type'];
export const EVENT_TYPES: EventType[] = ['agent.finished', 'agent.run_ended', 'pr.merged', 'pr.changed', 'checks.changed', 'preview.ready', 'deploy.reported', 'deploy.observed', 'task.live'];

// ---- Normalising GitHub webhooks into events (pure) -------------------------------------------

const TASK_WORKFLOWS = ['openpocket.yml', LEGACY_WORKFLOW_FILE];
const file = (p: string | undefined | null) => (p ?? '').split('/').pop()?.split('@')[0] ?? '';

type Payload = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** One webhook delivery in, zero or one event out. `now` and `delivery` are given so it stays pure. */
export function normaliseGithub(name: string, p: Payload, delivery: string | null, now: string): TaskEvent | null {
  const full = String(p?.repository?.full_name ?? '');
  const [owner, repoName] = full.split('/');
  if (!owner || !repoName) return null;
  const repo = { owner, name: repoName };
  const dflt = String(p.repository?.default_branch ?? 'main');
  const key = delivery ? `gh:${delivery}` : null;
  const base = { source: 'github-webhook' as const, repo, key };

  if (name === 'pull_request') {
    const pr = p.pull_request;
    if (!pr?.head?.ref) return null;
    const branch = String(pr.head.ref);
    const at = String(pr.merged_at ?? pr.updated_at ?? now);
    // Merged into a feature's release branch (not the default branch): the task is In feature, never merged or Live (OP #730).
    if (p.action === 'closed' && pr.merged === true && (!pr.base?.ref || String(pr.base.ref) === dflt)) {
      return { ...base, type: 'pr.merged', at, branch, sha: pr.merge_commit_sha ?? undefined, prNumber: Number(pr.number), mergeSha: pr.merge_commit_sha ?? null };
    }
    return { ...base, type: 'pr.changed', at, branch, sha: pr.head?.sha, prNumber: Number(pr.number), action: String(p.action ?? ''), closed: p.action === 'closed' };
  }
  if (name === 'workflow_run') {
    const r = p.workflow_run;
    if (!r) return null;
    const branch = String(r.head_branch ?? '');
    const sha = String(r.head_sha ?? '');
    const at = String(r.updated_at ?? now);
    if (TASK_WORKFLOWS.includes(file(r.path))) {
      // Only an ended run says anything; its start is OpenPocket's own dispatch.
      if (r.status !== 'completed') return null;
      return { ...base, type: 'agent.run_ended', at, branch, sha, runId: Number(r.id), run: { id: Number(r.id), url: String(r.html_url ?? ''), status: String(r.status), conclusion: r.conclusion ?? null, startedAt: String(r.run_started_at ?? r.created_at ?? ''), createdAt: String(r.created_at ?? '') } };
    }
    if (branch === dflt && (r.event === 'push' || r.event === 'workflow_dispatch')) return { ...base, type: 'deploy.observed', at, branch, sha, runId: Number(r.id) };
    return { ...base, type: 'checks.changed', at, branch, sha, runId: Number(r.id), status: String(r.status ?? ''), conclusion: r.conclusion ?? null };
  }
  if (name === 'check_suite') {
    const s = p.check_suite;
    if (!s) return null;
    const at = String(s.updated_at ?? now);
    if (s.head_branch === dflt) return { ...base, type: 'deploy.observed', at, branch: dflt, sha: String(s.head_sha) };
    return { ...base, type: 'checks.changed', at, branch: String(s.head_branch ?? ''), sha: String(s.head_sha ?? ''), status: String(s.status ?? ''), conclusion: s.conclusion ?? null };
  }
  if (name === 'workflow_job') {
    const j = p.workflow_job;
    if (!j) return null;
    const branch = String(j.head_branch ?? '');
    if (!branch || branch === dflt) return null;
    return { ...base, type: 'checks.changed', at: String(j.completed_at ?? j.started_at ?? now), branch, sha: String(j.head_sha ?? ''), status: String(j.status ?? ''), conclusion: j.conclusion ?? null };
  }
  if (name === 'deployment_status') {
    const sha = p.deployment?.sha;
    return sha ? { ...base, type: 'deploy.observed', at: String(p.deployment_status?.updated_at ?? now), sha: String(sha) } : null;
  }
  return null;
}
