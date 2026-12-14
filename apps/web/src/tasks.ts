import { idRef } from '../../api/src/taskref';
import type { Kind, Round, Task } from './api';
import { featureStageOf, type FeatureStageKey } from '../../api/src/featureruns';
import { cardChips, type BoardStage, type CardChip } from '../../api/src/status';
import { CHIP_LABEL, NEEDS_ORDER, NEEDS_LABEL, STUCK_ACTION, RUN_ON_GITHUB_ACTION, isStuck, NEEDS_HINT, taskFacts, hasVisual as rulesHasVisual, needsGroup as rulesNeedsGroup, groupRank, kindRank as rulesKindRank, featureStage, featureStripRows, approveDecision, APPROVE_INTO_FEATURE_LABEL, isStale, STALE_LABEL, OUTCOME_CLOSED, type FactsInput, type NeedsGroup, type TaskFacts } from '../../api/src/taskrules';
export type { NeedsGroup } from '../../api/src/taskrules';
// OP #679: the words for a missing preview database live in status.ts; screens show them as they are.
export { previewDatabaseReason, type PreviewDatabaseReasonInput } from '../../api/src/status';

// The board's columns, in order (task 540). Live is a stage chip. The Tasks table switch is Active / Stale (OP #738): Archive belongs to
// features, Backlog is a feature-only state (OP #733). 'all' is not a view: it is the unfiltered state a link to a task uses.
export type View = 'waiting' | 'infeature' | 'coding' | 'checking' | 'previewing' | 'staging' | 'deploying' | 'awaiting' | 'paused' | 'live' | 'all' | 'stale';
/** The Tasks table's switch (OP #738). Features have their own (`FeatureScope`). */
export type Scope = 'active' | 'stale';

// The one definition of the "In feature" chip: the board stage, the Tasks table chip and the feature screen's task state (OP #634) all read it.
export const IN_FEATURE_LABEL = 'In feature';

export const BOARD_STAGES: { key: View; label: string; hint: string }[] = [
  { key: 'waiting', label: 'Needs action', hint: 'Waiting for you' },
  { key: 'infeature', label: IN_FEATURE_LABEL, hint: 'Approved into its feature, the feature goes out later' },
  { key: 'coding', label: 'Coding', hint: 'The agent is writing the change' },
  { key: 'checking', label: 'Checking', hint: 'Checks and tests are running' },
  { key: 'previewing', label: 'Previewing', hint: 'The preview is being built' },
  { key: 'staging', label: 'To staging', hint: 'Going to staging' },
  { key: 'deploying', label: 'Going live', hint: 'The deploy to production is running' },
  { key: 'awaiting', label: 'Awaiting', hint: 'Waiting for other tasks' },
  { key: 'paused', label: 'Paused', hint: 'Stopped by you' },
];
export const VIEWS: { key: View; label: string }[] = [
  ...BOARD_STAGES.map(({ key, label }) => ({ key, label })),
  { key: 'live', label: 'Live' },
];
// The Features table has the full switch (Backlog is a feature's status, `featureIsBacklog`); the Tasks board has no Backlog (OP #733).
export const SCOPES: { key: Scope; label: string }[] = [
  { key: 'active', label: 'Active' }, { key: 'stale', label: STALE_LABEL },
];
// The view a scope shows; Active is every board column.
export const scopeView = (s: Scope): View | null => (s === 'stale' ? 'stale' : null);
// The stage chips of the Active list: every board column, then Live (a stage, not a scope), then All.
export const STAGE_CHIPS: { key: View; label: string }[] = [...BOARD_STAGES.map(({ key, label }) => ({ key, label })), { key: 'live', label: 'Live' }];
export const isBoardStage = (v: View): boolean => BOARD_STAGES.some((s) => s.key === v);

export const titleCase = (v: string): string => v.replace(/[_-]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());
export const viewLabel = (key: string): string => VIEWS.find((v) => v.key === key)?.label ?? (key === 'all' ? 'All tasks' : titleCase(key));
// Machine-run steps (OP #528); an unknown one reads as its own name, title-cased.
export const PHASE_LABEL: Record<string, string> = { wait: 'Wait for the machine', prepare: 'Get the code', install: 'Install dependencies', session: 'Run Claude Code', sync: 'Sync with main', push: 'Push the branch', preview: 'Build the preview', done: 'Finished' };
export const phaseLabel = (phase: string): string => PHASE_LABEL[phase] ?? titleCase(phase);
export const kindLabel = (k: string): string => (KIND_LABEL as Record<string, string>)[k] ?? titleCase(k);

export const STALE_NOTE = `${STALE_LABEL}: closed without ever being merged. Nothing happens to these. Open one to revive it (Reopen, or send a follow-up), or leave it here.`;
const ARCHIVE_MS = 7 * 86_400_000;

// By hand when chosen; otherwise Closed at once, Live or Nothing changed for more than a week. Paused tasks stay until continued, closed or archived.
export function archived(t: Task, now = Date.now()): boolean {
  if (t.archiveOverride === 'archived') return true;
  if (t.archiveOverride === 'active') return false;
  const k = t.status.key;
  // A closed PR is a known, finished state: archived at once (the API records the reason).
  return k === 'done' || k === 'closed' || ((k === 'live' || k === 'nothing') && now - Date.parse(t.updatedAt) > ARCHIVE_MS);
}

// Deploying with nothing for the owner to do. An approval wait (GitHub, database) is real action and stays in Needs action.
const isDeploying = (t: Task): boolean => (t.status.key === 'queued_prod' || t.status.key === 'deploying') && t.status.waiting === null;

// The one stage a non-archived task sits in. Closed and Done leave the board; anything
// unrecognised falls into Needs action so a task can never vanish.
export function viewOf(t: Task, now = Date.now()): View | null {
  if (archived(t, now)) return null;
  const k = t.status.key;
  // Approved into a feature: the feature carries it from here. Needs action comes back only when the feature owes the owner something (its go-live approval).
  if (t.inFeature && !t.inFeature.owes && !t.runActive && k !== 'closed' && k !== 'done' && k !== 'live' && k !== 'paused') return 'infeature';
  switch (k) {
    case 'closed': case 'done': return null;
    case 'awaiting': return 'awaiting';
    case 'backlog': return null; // not started (OP #775): it sits in its feature's Backlog, never in Needs action; started, it comes back
    case 'working': {
      if (t.status.waiting !== null) return 'waiting';
      // The stage comes from the activity the status already carries (status.ts), no second engine.
      const a = t.status.activity?.key;
      return a === 'checks' ? 'checking' : a === 'preview' ? 'previewing' : 'coding';
    }
    case 'paused': return 'paused';
    case 'staging': return t.status.waiting !== null ? 'waiting' : 'staging';
    case 'live': return t.status.waiting !== null ? 'waiting' : 'live';
    case 'queued_prod': case 'deploying':
      if (k === 'queued_prod' && t.status.activity?.key === 'checks' && t.status.waiting === null) return 'checking';
      return isDeploying(t) ? 'deploying' : 'waiting';
    default: return 'waiting';
  }
}

// Where a running task's work is (OP #528, task 540): the owner's machine by name, else GitHub. Null for a stage with no run.
export function runsOnLabel(t: Task, now = Date.now()): string | null {
  const v = viewOf(t, now);
  if (v !== 'coding') return null;
  return t.runsOn || 'GitHub';
}

// Something is actively running for the task: agent coding, checks, preview build, going to staging, deploying to prod.
export function hasLiveRun(t: Task, now = Date.now()): boolean {
  const v = viewOf(t, now);
  return v === 'coding' || v === 'checking' || v === 'previewing' || v === 'staging' || v === 'deploying';
}

// How long since an ISO time, short: "<1 min", "12 min", "3 h", "2 d".
export function sinceShort(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  if (m < 1) return '<1 min';
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h`;
  return `${Math.floor(m / 1440)} d`;
}

// The stage bucket only: "Needs action", "Coding", "Checking", ... (no detail).
export function stageName(t: Task, now = Date.now()): string {
  const v = viewOf(t, now);
  return featureStage(t.feature, stale(t) ? OUTCOME_CLOSED : v ? stageLabelOf(t, v) : OUTCOME_CLOSED);
}

// OP #762: a task whose conflict with its feature is being fixed shows that, not a bare "Coding".
export const FIXING_CONFLICT_LABEL = 'Fixing a conflict';
const stageLabelOf = (t: Task, v: string): string => (v === 'coding' && t.feature?.fixingConflict ? FIXING_CONFLICT_LABEL : viewLabel(v));

/**
 * OP #762: THE handler for the result of approving a task into a feature, on every screen (feature page sheet, Tasks list, task window).
 * `merged: false` means nothing was merged but work was started (conflict resolver, branch update): the screen shows the text as a
 * notice with a single OK and never offers Approve again; the task's own row shows the new state.
 */
export interface ApproveResult { text?: string; merged?: boolean }
export function approveOutcome(r: ApproveResult | null | undefined): { merged: boolean; text: string } {
  return { merged: r?.merged !== false, text: r?.text ?? 'Approved into the feature.' };
}

// The status detail, without the stage word: what the owner must do, or what runs and for how long
// ("Preview", "Fix merge conflict", "Coding · 34 min", "Going live · 13 min").
export function statusDetail(t: Task, now = Date.now()): string {
  const st = t.status;
  const v = viewOf(t, now);
  const dur = sinceShort(t.updatedAt, now);
  if ((v === 'staging' || v === 'deploying' || v === 'live') && t.feature) return featureStage(t.feature, viewLabel(v)); // the feature owns these stages
  if (v === 'coding' || v === 'checking' || v === 'previewing' || v === 'staging' || v === 'deploying') return `${stageLabelOf(t, v)} · ${dur}`;
  if (v === 'waiting') {
    if (st.waiting) return /merge conflict/i.test(st.waiting) ? 'Fix merge conflict' : st.waiting.replace(/^send back to fix:\s*/i, '').replace(/^./, (c) => c.toUpperCase());
    if (st.key === 'ready') return t.previewUrl && hasVisual(t) ? 'Preview' : 'Review and approve';
    if (st.key === 'nopreview' || st.key === 'findings') return 'Review and approve';
    if (st.key === 'manual') return 'Do it';
    return st.reason ? `${st.label}: ${st.reason}` : st.label;
  }
  if (v === 'awaiting') return t.waitsLine || t.waits?.reason || 'Starts soon';
  return stageName(t, now);
}

// "3 h ago" for the last update.
export const updatedLine = (t: Task): string => ago(t.updatedAt);

// The run log link: OpenPocket's live log for a machine run, else the GitHub Actions run. Null when no run exists.
// What is running now: our run log while the agent codes (a machine) or its GitHub run; the prod deploy run while deploying; the PR's
// checks page (the Actions runs of checks, preview and staging) otherwise. Never the earlier coding run's log.
export function currentRunUrl(t: Task, now = Date.now()): string | null {
  const v = viewOf(t, now);
  if (v === 'coding') return t.runUrl || null;
  if (v === 'deploying') return t.status.link || (t.prUrl ? `${t.prUrl}/checks` : null);
  if (v === 'checking' || v === 'previewing' || v === 'staging') return t.prUrl ? `${t.prUrl}/checks` : null;
  return t.runUrl || t.failure?.runUrl || null;
}

// The chips of a card or list row, from the one chip engine in the status file (apps/api/src/status.ts).
const RISK_MIN = 0.35;
const RISK_WORD = { low: 'Low', medium: 'Medium', high: 'High' } as const;
export function chipsOf(t: Task, now = Date.now()): CardChip[] {
  const v = viewOf(t, now);
  const stage: BoardStage | null = v && v !== 'all' && v !== 'stale' ? v : t.state === 'merged' || archived(t, now) ? 'live' : null;
  const f = facts(t);
  // Preview only when it is clickable: an app preview that is up for a visual task (never the PR's files, that is Review).
  const real = !!t.previewUrl && stage !== 'live';
  // A machine run always has our live log, even before the run URL is known.
  const run = currentRunUrl(t, now) ?? (stage === 'coding' && t.runsOn && t.runsOn !== 'GitHub' ? `/run-log?task=${encodeURIComponent(t.ref || String(t.id))}` : null);
  const risk = stage === 'waiting' && t.status.key === 'ready' && typeof t.riskScore === 'number' && t.riskScore >= RISK_MIN
    ? `Risk ${t.riskScore.toFixed(2)} ${t.riskScore >= 0.7 ? 'high' : 'medium'}` : null;
  return cardChips({
    stage, runsOn: t.runsOn ?? null, runsOnWaiting: t.runsOnWaiting ?? null,
    agentLogUrl: run && run.startsWith('/run-log') ? run : null,
    actionsUrl: run && !run.startsWith('/run-log') ? run : null,
    kindLabel: typeLabel(t),
    previewUrl: real ? t.previewUrl : null, prUrl: t.prUrl, reviewUrl: t.reviewUrl ?? null, risk,
    flags: f.chips.map((c) => CHIP_LABEL[c]),
    riskLevel: `${RISK_WORD[typeof t.riskScore === 'number' ? (t.riskScore >= 0.7 ? 'high' : t.riskScore >= RISK_MIN ? 'medium' : 'low') : f.risk]} risk`,
  });
}

// What approving says while checks or tests still run (never a ready-looking button).
export const approveWhileRunning = (t: Task): string | null => (t.status.activity?.key === 'checks' ? 'Tests running, deploy waits' : null);

// OP #730 / #738: Stale (closed, never merged) is the place a closed task has in the table; its label is Closed: the rule is taskrules.ts `isStale`.
// A task in a feature shows with its feature; Archive is a category of features only.
export const stale = (t: Task): boolean => isStale(t);
export function matchesView(t: Task, view: View, now = Date.now()): boolean {
  if (view === 'stale') return stale(t);
  if (archived(t, now)) return false;
  if (view === 'all') return true;
  return viewOf(t, now) === view;
}

export function matchesSearch(t: Task, q: string): boolean {
  const needle = q.trim().toLowerCase().replace(/^#/, '');
  if (!needle) return true;
  // "OP-12", "op12" and "op 12" all find OP-12; a bare number finds the global id or that number in any project.
  const squash = (x: string) => x.replace(/[\s-]+/g, '');
  const byRef = /^\d+$/.test(needle) ? !!t.ref && t.ref.endsWith(`-${needle}`) : !!t.ref && squash(t.ref.toLowerCase()).includes(squash(needle));
  return String(t.id) === needle || byRef || t.title.toLowerCase().includes(needle) || t.branch.toLowerCase().includes(needle);
}

// Stable order: the task number, never activity. Reading or updating a task can't move it.
export function sortStable(tasks: Task[], dir: 'desc' | 'asc'): Task[] {
  const sign = dir === 'desc' ? -1 : 1;
  return [...tasks].sort((a, b) => sign * (a.id - b.id));
}

// Which group a task sits in; a change of group is what moves a card.
export function groupKey(t: Task, now = Date.now()): string {
  if (archived(t, now)) return 'stale';
  return VIEWS.find((v) => matchesView(t, v.key, now))?.key ?? 'other';
}

// Merges a fresh list into the one on screen without moving cards: a task
// whose group changed (and new or removed tasks) keeps its old place while
// `hold` is set or the task is open (`pinned`). Everything else updates in place.
export function holdGroups(shown: Task[] | null, next: Task[], hold: boolean, pinned: number | null, now = Date.now(), free: readonly number[] = []): { list: Task[]; held: number } {
  if (!shown) return { list: next, held: 0 };
  const prev = new Map(shown.map((t) => [t.id, t]));
  const ids = new Set(next.map((t) => t.id));
  const list: Task[] = [];
  let held = 0;
  for (const t of next) {
    const p = prev.get(t.id);
    if (!p) {
      if (hold) held++; else list.push(t);
    } else if ((hold || t.id === pinned) && !free.includes(t.id) && groupKey(p, now) !== groupKey(t, now)) {
      list.push(p); held++;
    } else list.push(t);
  }
  for (const p of shown) if (!ids.has(p.id)) { if ((hold || p.id === pinned) && !free.includes(p.id)) { list.push(p); held++; } }
  return { list, held };
}

// Needs action is split by what the owner must do. Display order: Answer, Preview, Review, Database change,
// Workflow change, Do it. A task is in one group, its riskiest (database, workflow, computer,
// answer, preview, review); the other kinds show as "Also …" tags.
// The rules live in apps/api/src/taskrules.ts, shared with the API; this only adapts a web task to them.
export const NEEDS_GROUPS: { key: NeedsGroup; label: string; hint: string }[] = NEEDS_ORDER.map((key) => ({ key, label: NEEDS_LABEL[key], hint: NEEDS_HINT[key] }));
const factsOf = (t: Task): FactsInput => ({ kind: taskKind(t), kindAlso: kindAlso(t), changeType: t.changeType, schemaWait: t.schemaWait, statusKey: t.status.key, manual: t.manual, agentSteps: t.agentSteps, models: t.models, previewUrl: t.previewUrl, needsPreview: t.needsPreview });
export const hasVisual = (t: Task): boolean => rulesHasVisual(factsOf(t));
export const needsGroup = (t: Task): NeedsGroup => rulesNeedsGroup(factsOf(t));
export const facts = (t: Task): TaskFacts => taskFacts(factsOf(t));
// One short line saying what to check, from the session's note (its final answer), else the first sentence of the summary.
export function checkLine(t: Task): string | null {
  const first = (x: string | null | undefined) => { const m = (x ?? '').trim().match(/^.*?[.!?](?=\s|$)/); return (m ? m[0] : (x ?? '').trim()).slice(0, 160); };
  return first(t.agentNote) || first(t.summary) || null;
}

export const kindRank = (t: Task): number => rulesKindRank(taskKind(t));

// Tasks that need the owner come first, by group (Answer, Preview, Review, Database change, Workflow change, Do it), then the heavier kinds
// (stable: the order inside each is kept, so newest-first or oldest-first still applies).
export function sortNeedsActionFirst(tasks: Task[]): Task[] {
  const need = (t: Task) => (viewOf(t) === 'waiting' ? 0 : 1);
  const rank = (t: Task) => (need(t) === 0 ? groupRank(needsGroup(t)) * 10 + kindRank(t) : 0);
  return tasks.map((t, i) => ({ t, i })).sort((a, b) => need(a.t) - need(b.t) || rank(a.t) - rank(b.t) || a.i - b.i).map((x) => x.t);
}

// One line per project and set of missing secrets: "P previews blocked: add X, affects 135, 288".
export function blockerLines(tasks: Task[]): string[] {
  const by = new Map<string, { project: string; pid: number; secrets: string[]; ids: number[] }>();
  for (const t of tasks) {
    const secrets = [...(t.manual?.secrets ?? [])].sort();
    if (!secrets.length) continue;
    const key = `${t.projectId}:${secrets.join(',')}`;
    const b = by.get(key) ?? { project: t.projectName, pid: t.projectId, secrets, ids: [] };
    b.ids.push(t.id);
    by.set(key, b);
  }
  for (const b of by.values()) for (const t of tasks) if (t.projectId === b.pid && t.status.key === 'nopreview' && !t.manual && !b.ids.includes(t.id)) b.ids.push(t.id);
  return [...by.values()].map((b) => `${b.project} previews blocked: add ${b.secrets.join(', ')}, affects ${b.ids.sort((x, y) => x - y).join(', ')}`);
}

export type ActionKey = 'deploy_prod' | 'deploy_staging' | 'promote' | 'fix' | 'continue' | 'close' | 'stop' | 'archive' | 'unarchive' | 'mark_live' | 'mark_live_anyway' | 'stop_deploy' | 'manual_done' | 'rerun_preview' | 'start_now' | 'edit_deps' | 'start_backlog' | 'edit_backlog' | 'approve_schema' | 'run_after' | 'unschedule' | 'cancel_deploy_after' | 'cancel_send_after' | 'retry_stuck' | 'run_on_github' | 'find_out' | 'retry_deploy' | 'deploy_after_fix' | 'retry_checks' | 'fix_task' | 'approve_feature';

export const ACTION_LABEL: Record<ActionKey, string> = {
  deploy_prod: 'Approve',
  deploy_staging: 'Put on staging',
  promote: 'Approve: go live',
  fix: 'Send back to fix',
  continue: 'Continue',
  close: 'Close',
  stop: 'Pause task',
  archive: 'Close',
  unarchive: 'Reopen',
  mark_live: 'Mark as live',
  mark_live_anyway: 'Mark as live anyway…',
  stop_deploy: 'Stop the deploy',
  manual_done: 'Done',
  rerun_preview: 'Re-run preview',
  start_now: 'Start now',
  edit_deps: 'Change what it waits for',
  start_backlog: 'Start',
  edit_backlog: 'Edit',
  approve_schema: 'Approve database change',
  run_after: 'Run after…',
  unschedule: 'Remove schedule',
  cancel_deploy_after: 'Cancel going live',
  cancel_send_after: 'Cancel follow-up',
  retry_stuck: STUCK_ACTION.label,
  run_on_github: RUN_ON_GITHUB_ACTION.label,
  find_out: 'Find out what failed',
  retry_deploy: 'Retry deploy',
  deploy_after_fix: 'Deploy after another task',
  retry_checks: 'Re-run the failed checks',
  fix_task: 'Turn into fix task',
  approve_feature: APPROVE_INTO_FEATURE_LABEL,
};

// The kind chip: what the owner is asked to do. Falls back to the older change type for
// tasks the API has not given a kind yet.
export const KIND_LIST: Kind[] = ['planning', 'diagnosis', 'design', 'preview', 'review', 'database', 'workflow'];
export const KIND_LABEL: Record<Kind, string> = { planning: 'Planning', diagnosis: 'Diagnosis', design: 'Design', preview: 'Preview', review: 'Review', database: 'Database', workflow: 'Workflow' };
const FROM_CHANGE: Record<string, Kind> = { app: 'preview', repo: 'review', database: 'database', pipeline: 'workflow' };
export const taskKind = (t: Task): Kind | null => (t.taskType === 'diagnosis' ? 'diagnosis' : null) ?? t.kind ?? (t.taskType === 'planning' ? 'planning' : t.taskType === 'diagnosis' ? 'diagnosis' : t.changeType ? FROM_CHANGE[t.changeType] ?? null : null);
export const kindAlso = (t: Task): Kind[] => {
  const k = taskKind(t);
  const list = t.kind ? t.kindAlso ?? [] : (t.changeAlso ?? []).map((x) => FROM_CHANGE[x]).filter((x): x is Kind => !!x);
  return [...new Set(list)].filter((x) => x !== k);
};
// The one type label, used by the list's Type column, the board cards and the task modal chip.
export const typeLabel = (t: Task): string => { const k = taskKind(t); return k ? kindLabel(k) : 'Code change'; };
// "Preview (guessed)" when only predicted from the brief.
export const kindText = (t: Task): string => { const k = taskKind(t); return k ? kindLabel(k) + (t.kindSource === 'predicted' ? ' (guessed)' : '') : ''; };
// The link label follows the kind: preview and database open the app, the rest open the changes.
// A preview-kind task with no preview link: the plain reason, so the Preview button can show disabled instead of vanishing.
export const previewMissingReason = (t: Task): string | null => {
  if (taskKind(t) !== 'preview' || t.previewUrl || t.models?.length) return null;
  const k = t.status.key;
  if (t.status.stage === 'Failed') return "The run failed, so there's no preview yet";
  if (k === 'working' || k === 'awaiting' || k === 'backlog') return "The coding run hasn't finished, so there's no preview yet";
  if (k === 'paused') return "The task is paused, so there's no preview yet";
  if (k === 'closed' || k === 'live') return null;
  return 'Preview is still deploying';
};
export const linkLabel = (t: Task): string => { const k = taskKind(t); return k === 'review' || k === 'workflow' ? 'Review changes' : 'Preview'; };
export const matchesKind = (t: Task, kinds: Kind[]): boolean => {
  if (!kinds.length) return true;
  const k = taskKind(t);
  return !!k && (kinds.includes(k) || kindAlso(t).some((a) => kinds.includes(a)));
};

// OpenPocket sorts every change into one of four types; the words follow the type.
export type ChangeType = 'database' | 'app' | 'pipeline' | 'repo';
export const changeType = (t: Task): ChangeType | null => t.changeType ?? null;
// Repo-only and pipeline changes have nothing to run: they are reviewed and merged, never "deployed".
export const isPlanning = (t: Task): boolean => t.taskType === 'planning';
/** Symptom and since go to the API only for a diagnosis, trimmed, empty ones left out. */
export const diagnosisFields = (kind: Kind | '', symptom: string, since: string): { symptom?: string; since?: string } =>
  kind === 'diagnosis' ? { symptom: symptom.trim() || undefined, since: since.trim() || undefined } : {};
export const kindOptionLabel = (k: Kind): string => KIND_LABEL[k];
export const isDiagnosis = (t: Task): boolean => t.taskType === 'diagnosis';
export const mergeOnly = (t: Task): boolean => t.taskType === 'planning' || t.taskType === 'diagnosis' || t.changeType === 'repo' || t.changeType === 'pipeline';
export const TYPE_LABEL: Record<ChangeType, string> = {
  app: 'App change',
  database: 'Database change',
  repo: 'Repo-only change',
  pipeline: 'Pipeline change',
};
const ALSO: Record<string, string> = { repo: 'the README and docs', pipeline: 'the release setup', app: 'the app', database: 'the database' };
const alsoLine = (t: Task): string => {
  const a = (t.changeAlso ?? []).map((x) => ALSO[x]).filter(Boolean);
  return a.length ? ` Also updated ${a.join(' and ')}.` : '';
};
// The stuck button says what it does: "Run again" for a run lost with its machine (OP #532), otherwise Retry.
// OP #660: Close on a finished plan or diagnosis merges its document PR into main (service.closeTask); every other task closes without merging.
export const mergesOnClose = (t: Task): boolean =>
  (isPlanning(t) || isDiagnosis(t)) && !!t.prUrl && !t.runActive && !['backlog', 'awaiting', 'merged', 'closed', 'failed'].includes(t.state) && !isFailed(t) && t.status.activity?.key !== 'checks';
export const actionLabel = (a: ActionKey, t: Task): string => (a === 'close' && mergesOnClose(t) ? 'Merge and close' : isDiagnosis(t) && a === 'deploy_prod' ? 'Approve findings' : a === 'retry_stuck' && t.stuck?.button === 'Run again' ? 'Run again' : a === 'deploy_prod' && approveWhileRunning(t) ? `Approve: ${approveWhileRunning(t)!.toLowerCase()}` : ACTION_LABEL[a]);

// What Pause / Stop does mid-way (service.ts stopTask, closeTask): said in the task view.
// The agent run (a machine or the GitHub coding workflow) is cancelled and the work so far stays on the branch;
// checks, preview and deploy runs are the app's own pipeline: OpenPocket cannot cancel those.
export const stopNote = (t: Task): string | null => {
  const v = viewOf(t);
  if (v === 'coding') return `${t.runsOn ? `Pause stops the agent on ${t.runsOn}` : 'Pause cancels the coding run on GitHub'} mid-way. Work already pushed stays on the branch; continue picks it up again.`;
  if (v === 'checking' || v === 'previewing' || v === 'staging' || v === 'deploying') return 'Checks, previews and deploys run in your GitHub Actions and cannot be cancelled from here; they finish by themselves. Only the agent can be paused.';
  return null;
};
export const PIPELINE_WARNING = 'This changes how deploys run, so it affects future deploys.';

// A task that failed can be sent back with no note; any other needs one.
export const isFailed = (t: Task): boolean => t.status.key === 'fixing';
export const isFailedAny = (t: Task): boolean => ['fixing', 'diagnose', 'redeploy'].includes(t.status.key);
// "Find out what failed" is running: an investigate-only agent run that changes no code (#527).
export const isInvestigating = (t: Task): boolean => !!t.failure?.investigating && t.status.key === 'working';
// A failure whose cause is not known says so once, after where it stopped.
const unknownYet = (reason: string): string => /isn't known yet/.test(reason) ? reason : `${reason.replace(/[.!?…]$/, '')}. What failed isn't known yet.`;
// The failed run's log, for the quiet "Log ↗" link (never its raw lines).
export const failedRunUrl = (t: Task): string | undefined => t.failure?.runUrl || t.status.link || t.runUrl || undefined;
export const noteOptional = (t: Task): boolean => isFailed(t) || t.status.key === 'paused';
export const sendBackLabel = (t: Task): string => (t.status.key === 'paused' ? 'Continue' : isFailed(t) ? 'Send back to fix' : isDiagnosis(t) && t.status.key === 'diagnosis' ? 'Ask more' : 'Request changes');

export const planOpenQuestions = (t: Task): number => Math.max(0, (t.planTotal ?? 0) - (t.planAnswered ?? 0));

// The one next action, in words, for the top of the card on desktop and mobile.
// Planning tasks say it from the questions answered; the rest from the status.
export function nextAction(t: Task): string {
  const k = t.status.key;
  if (k === 'plan') {
    const open = planOpenQuestions(t);
    if (t.planTotal === null || t.planTotal === undefined) return 'Read the plan, then approve it or ask for changes';
    if (t.planTotal === 0) return 'Read the plan, then approve it or turn it into change tasks';
    if (open > 0) return `Answer the questions below (${t.planAnswered ?? 0} of ${t.planTotal} answered)`;
    return 'Turn the plan into change tasks, or add the plan as is';
  }
  return capitalise(t.status.next).replace(/\.$/, '');
}

// Real actions that make sense right now, the primary one first. The primary
// matches the "Awaiting approval: …" pill.
// OP #705: a task in an open feature never gets a button that merges to main: its approve is the shared into-feature label (merges into the
// feature branch only, `approveDecision` in taskrules.ts), or nothing when it is already in, rejected or taken out.
const APPROVE_KEYS: ActionKey[] = ['deploy_prod', 'promote', 'deploy_staging'];
export const approveFor = (t: Task) => approveDecision(t.feature, ACTION_LABEL.deploy_prod);
function approveRewritten(t: Task, keys: ActionKey[]): ActionKey[] {
  const d = approveFor(t);
  if (d.target === 'main') return keys;
  const out: ActionKey[] = [];
  for (const k of keys) {
    if (!APPROVE_KEYS.includes(k)) out.push(k);
    else if (d.show && !out.includes('approve_feature')) out.push('approve_feature');
  }
  return out;
}
export function actionsFor(t: Task): ActionKey[] {
  const keys = approveRewritten(t, workActions(t));
  // Scheduled after others: it can be released or taken out of the chain, and goes back to where it was.
  if (t.state === 'awaiting' && t.schedulePrevState) keys.splice(keys.indexOf('edit_deps') + 1, 0, 'unschedule');
  else if (canSchedule(t)) keys.push('run_after');
  // OP #612: a card whose production run is going keeps a stop control and the three-dots menu. Mark as live is refused while a
  // run is active; the separate "anyway" is for a deploy that is genuinely stuck and asks for confirmation.
  const running = t.state === 'merged' && (t.prodState === 'deploying' || t.prodState === 'checking' || !t.prodState)
    && (t.status.key === 'deploying' || t.status.key === 'working') && !t.status.waiting && !isStuck(t) && !t.schemaWait;
  if (running && !archived(t)) keys.unshift('stop_deploy');
  if (mergedNotLive(t) && !archived(t) && !keys.includes('mark_live')) keys.push('mark_live');
  if (running && !archived(t)) keys.push('mark_live_anyway');
  if (archived(t)) return [...keys, 'unarchive'];
  // Any stage can be filed away (failed ones too) while nothing is running or queued.
  return canArchive(t) ? [...keys, 'archive'] : keys;
}

// Nothing is running on it and it has a branch: it can be told to run after other tasks (mirrors schedule.ts).
const SCHEDULABLE = ['pr_open', 'preview_ready', 'on_staging', 'prod_skipped', 'failed', 'stopped', 'no_changes'];
export const canSchedule = (t: Task): boolean => SCHEDULABLE.includes(t.state) && !t.runActive && !t.followups?.length && !archived(t);

export const CRIT_WORD = { after_ready: 'ready', after_merged: 'merged', after_in_feature: 'in the feature', after_live: 'live' } as const;
// "after #124 is live", "after #124 is live and #125 is ready"
export function chainText(deps: NonNullable<Task['dependsOn']>): string {
  const parts = deps.map((d) => `${idRef(d.taskId)} is ${CRIT_WORD[d.criterion]}`);
  return 'after ' + (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] ?? '');
}

// The line on a scheduled card: when it runs and what it does then.
export const scheduleLine = (t: Task): string | null =>
  t.state === 'awaiting' && t.schedulePrevState ? `Runs ${chainText(t.dependsOn ?? [])}: ${t.scheduleInstruction?.trim() || 'merges the latest main, resolves conflicts keeping both sides, runs the checks and commits'}.` : null;

// Tasks the "Deploy after…" sheet offers: any project, not itself, not closed, failed, empty or archived,
// and not already live (nothing to wait for). Ones whose deploy is in progress first, then the rest.
export function deployAfterChoices(all: Task[], task: Task, q: string, now = Date.now()): Task[] {
  const needle = q.trim().toLowerCase().replace(/^#/, '');
  const deploying = (t: Task) => t.state === 'prod_queued' || (t.state === 'merged' && t.prodState !== 'live');
  const open = all.filter((t) => t.id !== task.id
    && !['closed', 'failed', 'no_changes', 'backlog'].includes(t.state) && t.prodState !== 'live' && t.status.key !== 'live' && !archived(t, now)
    && (!needle || String(t.id).includes(needle) || t.title.toLowerCase().includes(needle)));
  return open.sort((a, b) => Number(a.projectId !== task.projectId) - Number(b.projectId !== task.projectId) || Number(deploying(b)) - Number(deploying(a)) || a.id - b.id);
}

// The pickers list tasks of every project, grouped by project name: the task's own project first.
export function groupByProject(list: Task[], own: number): { projectId: number; projectName: string; tasks: Task[] }[] {
  const groups = new Map<number, { projectId: number; projectName: string; tasks: Task[] }>();
  for (const t of list) {
    const g = groups.get(t.projectId) ?? { projectId: t.projectId, projectName: t.projectName, tasks: [] };
    g.tasks.push(t);
    groups.set(t.projectId, g);
  }
  return [...groups.values()].sort((a, b) => Number(b.projectId === own) - Number(a.projectId === own) || a.projectName.localeCompare(b.projectName));
}

// Deploy to prod opens the Deploy now / Deploy after… sheet for app deploys (not merge-only or plan merges).
// Every approve (and Staging promote) offers "now" or "after"; only the wording differs by type (`approveWords`).
export const deployChoice = (_t: Task): boolean => true;
export const approveWords = (t: Task): { note: string; now: string; after: string; verb: string } =>
  t.taskType === 'diagnosis'
    ? { note: 'The findings are merged to the main branch and kept for history; nothing is deployed.', now: 'Merge now', after: 'Merge after…', verb: 'Merge' }
    : mergeOnly(t)
      ? { note: t.changeType === 'pipeline' ? 'Merges to the main branch. Nothing is deployed to a server. This changes how deploys run.' : 'Merges to the main branch. Nothing is deployed to a server.', now: 'Merge now', after: 'Merge after…', verb: 'Merge' }
      : { note: 'It goes live for everyone.', now: 'Go live now', after: 'Go live after…', verb: 'Go live' };

// Database and workflow deploys run alone: the other same-project tasks of those kinds whose deploy is in progress.
export function deployBlockers(all: Task[], task: Task, now = Date.now()): number[] {
  const heavy = (t: Task) => ['database', 'workflow'].includes(taskKind(t) ?? '') || (t.kindAlso ?? []).some((k) => k === 'database' || k === 'workflow');
  if (!heavy(task)) return [];
  return all
    .filter((t) => t.id !== task.id && t.projectId === task.projectId && heavy(t) && !archived(t, now)
      && (t.state === 'prod_queued' || (t.state === 'merged' && t.prodState !== 'live' && t.prodState !== 'failed')))
    .map((t) => t.id).sort((a, b) => a - b);
}

export function canArchive(t: Task): boolean {
  return !t.runActive && !t.followups?.length && t.status.key !== 'working' && t.status.key !== 'deploying' && t.state !== 'queued' && t.state !== 'working';
}

export const mergedNotLive = (t: Task): boolean => t.state === 'merged' && t.prodState !== 'live';

// The button shows only while a database change is really waiting.
export const schemaWaiting = (t: Task): boolean => !!t.schemaWait && (t.state === 'merged' || t.state === 'on_staging');

function workActions(t: Task): ActionKey[] {
  if (isStuck(t)) return [STUCK_ACTION.key];
  if (t.machineOffline?.long) return [RUN_ON_GITHUB_ACTION.key, 'close'];
  if (schemaWaiting(t)) return ['approve_schema'];
  const open = !!t.prUrl && t.state !== 'merged' && t.state !== 'closed';
  switch (t.status.key) {
    // Checks passed (stage Review): deployable without a preview, same code confirmation.
    // OP #534: the preview is from an older commit: build it for the latest one (the checks are reused).
    case 'nopreview': return !open ? [] : t.status.reason?.includes('older version') ? ['rerun_preview', 'fix', 'close'] : t.status.stage === 'Review' ? ['deploy_prod', 'fix', 'close'] : ['fix', 'close'];
    // A plan can be merged as is once its questions are answered (or it has none).
    // Findings ready: turn them into a fix task, ask more, close, or keep the document on main.
    case 'diagnosis': return !open ? [] : ['fix_task', 'fix', 'close', 'deploy_prod'];
    case 'plan': return !open ? [] : planOpenQuestions(t) > 0 ? ['fix', 'close'] : ['deploy_prod', 'fix', 'close'];
    case 'ready': {
      if (!open) return [];
      const first: ActionKey = t.status.waiting?.endsWith('staging') ? 'deploy_staging' : 'deploy_prod';
      return [first, 'fix', 'close'];
    }
    case 'staging': return open ? ['promote'] : [];
    case 'manual': return ['manual_done'];
    // Buttons follow the rules the API sends (lifecycle.ts failureSteps): no Send back unless the cause is the task's own code or checks.
    case 'diagnose': return ['find_out', ...(open ? ['close' as const] : [])];
    case 'redeploy': return ['retry_deploy', 'deploy_after_fix'];
    case 'fixing': {
      if (t.status.steps?.[0] === 'retry_checks') return ['retry_checks', ...(open ? ['close' as const] : [])];
      if (open && t.status.reason?.startsWith('Cancelled with no newer')) return ['rerun_preview', 'fix', 'close'];
      // Diagnosed but still unknown: send back first, re-running the checks as the other choice.
      const rerun = open && t.status.steps?.includes('retry_checks') ? ['retry_checks' as const] : [];
      return open ? ['fix', ...rerun, 'close'] : ['fix'];
    }
    case 'backlog': return t.backlogPrevState ? ['start_backlog'] : ['start_backlog', 'edit_backlog', 'close'];
    case 'awaiting':
      if (t.sendAfter?.ids?.length) return ['cancel_send_after'];
      if (t.deployAfter?.ids?.length) return ['cancel_deploy_after'];
      return ['start_now', 'edit_deps', 'close'];
    case 'blocked': return ['start_now', 'edit_deps', 'close'];
    case 'findings': return open ? ['close'] : [];
    case 'paused': return t.runActive ? [] : ['continue', ...(t.prUrl ? ['close' as const] : [])];
    // Pause lives in the task view, not on the card. While checks run the task may be approved: it deploys when they pass.
    case 'working': return t.runActive ? ['stop'] : approveWhileRunning(t) && open ? ['deploy_prod'] : [];
    default: return [];
  }
}

// One short line for the History table: the first line, no long comment text.
export function oneLine(s: string, max = 90): string {
  const l = s.split('\n')[0]!.trim();
  return l.length > max ? l.slice(0, max - 1) + '…' : l;
}

// "12 min ago" within a day, a date after that.
export function when(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// "34m", "1h", "5h", "2d": the short form for dense logs.
export function short(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}


// --- History: one row per round of work ---

export function roundLabel(r: Round): string {
  switch (r.kind) {
    case 'start': return 'Started';
    case 'followup': return `Round ${r.n} · follow-up`;
    case 'steer': return `Round ${r.n} · steer`;
    case 'staging': return 'Put on staging';
    case 'prod': return 'Went live';
    case 'stop': return 'Paused';
    case 'close': return 'Closed';
    case 'archive': return 'Closed';
    case 'unarchive': return 'Reopened';
    case 'backlog': return 'Moved to backlog';
    case 'kind': return 'Kind changed';
    case 'conflict': return 'Conflict with main';
    case 'autopilot': return 'Autopilot';
    case 'machine': return 'Machine';
  }
}

export type OutcomeTone = 'ok' | 'bad' | 'run' | 'neutral';

// The outcome pill: "Checks passed", "Failed: <reason>", "Done" (no checks ran), Running, Paused, Deployed.
export function roundOutcome(r: Round): { text: string; tone: OutcomeTone } {
  switch (r.outcome) {
    case 'running': return { text: 'Running', tone: 'run' };
    case 'stopped': return { text: r.kind === 'close' ? 'Closed' : 'Paused', tone: 'neutral' };
    case 'deployed': return { text: 'Deployed', tone: 'ok' };
    case 'failed': return { text: `Failed: ${oneLine(r.detail || 'see the log', 60)}`, tone: 'bad' };
    default:
      if (r.checks === 'passed') return { text: 'Checks passed', tone: 'ok' };
      if (r.checks === 'failed') return { text: 'Failed: checks failing', tone: 'bad' };
      if (r.checks === 'running') return { text: 'Checks running', tone: 'run' };
      return { text: 'Done', tone: 'neutral' };
  }
}

export function duration(r: Round): string | null {
  if (!r.endedAt) return null;
  const s = Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000);
  if (s < 5) return null;
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

// "#47 (live)" for a card.
export const depsLabel = (deps: NonNullable<Task['dependsOn']>): string =>
  deps.map((d) => `${d.project ? `${d.project} ` : ''}${idRef(d.taskId)} (${CRIT_WORD[d.criterion]})`).join(', ');

// The two points a dependency can wait for, as the form words them.
export const CRITERIA = [
  { key: 'after_live', label: 'is live in production' },
  { key: 'after_in_feature', label: 'is merged into the feature' },
  { key: 'after_merged', label: 'is merged into main' },
  { key: 'after_ready', label: 'has a preview ready' },
] as const;

// "47 live, 48 ready" → dependencies; a bare number means live. Null = not understood.
export function parseDeps(input: string): { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[] | null {
  const out: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[] = [];
  // "OpenBlah #138 (live)": the project name in front of the number is allowed.
  for (const part of input.split(/[,;]/).map((p) => p.trim().replace(/^[^#]+(?=#)/, '')).filter(Boolean)) {
    const m = /^#?(\d+)(?:\s*\(?\s*(ready|merged|in the feature|in_feature|live|after_ready|after_merged|after_in_feature|after_live)\s*\)?)?$/i.exec(part);
    if (!m) return null;
    out.push({ task_id: Number(m[1]), criterion: /ready/i.test(m[2] ?? '') ? 'after_ready' : /feature/i.test(m[2] ?? '') ? 'after_in_feature' : /merged/i.test(m[2] ?? '') ? 'after_merged' : 'after_live' });
  }
  return out;
}

// What to show in "Next step" when the task is not waiting for the owner, so the column is never blank.
export function nextHint(t: Task): string {
  switch (t.status.key) {
    case 'backlog': return 'Start when ready';
    case 'awaiting': return 'Starts when what it waits for is done';
    case 'working': return 'Claude is working';
    case 'queued_prod': return 'Waiting for the prod batch';
    case 'deploying': return 'Going live, nothing to do';
    case 'paused': return 'Continue when ready';
    case 'live': case 'done': return 'Nothing to do';
    case 'closed': case 'nothing': return 'Nothing to do';
    default: return '';
  }
}

export interface PlainSummary { did: string; happened: string; todo: string; kind?: string; steps?: StepPart[][]; safe?: string; sync?: string; log?: string }
export type StepPart = { text: string; command?: boolean };

// "On your Pi, run `bash x.sh`" → text and command parts, so each command gets a copy button.
export function stepParts(step: string): StepPart[] {
  const out: StepPart[] = [];
  for (const [i, chunk] of step.split('`').entries()) if (chunk) out.push(i % 2 ? { text: chunk, command: true } : { text: chunk });
  return out;
}

// Whether merging is safe, said plainly before the button: the session's own line, else by change type.
export function mergeSafety(t: Task): string | undefined {
  if (t.agentSafe?.trim()) return t.agentSafe.trim();
  if (!['ready', 'nopreview'].includes(t.status.key)) return undefined;
  if (t.changeType === 'repo') return "Docs or notes only, doesn't touch the app, safe to approve.";
  if (t.changeType === 'pipeline') return 'Changes how deploys run. Read it before you approve.';
  return undefined;
}

const capitalise = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.') : s);

// The status pill says what is pending; the summary says what to do about it.
function imperative(t: Task): string | null {
  const w = t.status.waiting;
  if (!w) return null;
  if (/^Awaiting approval: deploy to (staging|prod)/i.test(w)) return `${t.status.stage === 'Review' ? 'Review the pull request' : 'Check the preview'}, then ${/staging/i.test(w) ? 'put it on staging' : 'approve it to go live'}.`;
  if (/staging\s*(→|->)\s*prod/i.test(w)) return 'Try it on staging, then approve it to go live.';
  if (/^Awaiting approval: merge to main/i.test(w)) return 'Review the changes, then approve it to go live.';
  if (/GitHub approval/i.test(w)) return 'Approve going live in GitHub.';
  if (/database change/i.test(w)) return 'Approve the database change.';
  if (/^Send back to fix/i.test(w)) return 'Send it back to fix, no note needed.';
  return capitalise(w);
}

const words = (s: string): Set<string> => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((x) => x.length > 1));
// True when two lines say (nearly) the same thing: one contains the other, or most words are shared.
export function similar(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.8;
}

const firstSentence = (s: string, max = 140): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(flat);
  const one = m ? m[1]! : flat;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

// Three plain lines for a non-technical reader: what was done, what happened, what to do.
// Built only from fields the task already has; the detailed status stays underneath.
export function plainSummary(t: Task): PlainSummary {
  const p = plainBase(t);
  // "What I did" only shows when it adds something beyond the title or the line under it.
  const seen = [t.title, t.requestSummary ?? ''].filter(Boolean);
  if (t.status.key !== 'backlog' && seen.some((x) => similar(p.did, x) || similar(p.did, firstSentence(x)))) p.did = alsoLine(t).trim();
  // What the session's final answer asked of the person comes first, so it is not lost in the details.
  const note = t.agentNote?.trim();
  if (note && ['ready', 'nopreview', 'plan', 'nothing', 'findings', 'done', 'staging', 'fixing'].includes(t.status.key)) p.todo = `${note} ${p.todo}`;
  if (['ready', 'nopreview', 'nothing', 'findings', 'done'].includes(t.status.key)) {
    if (t.agentSteps?.length) p.steps = t.agentSteps.map(stepParts);
    const safe = mergeSafety(t);
    if (safe) p.safe = safe;
  }
  if (t.syncNote?.trim() && !['backlog', 'awaiting', 'blocked', 'working'].includes(t.status.key)) p.sync = t.syncNote.trim();
  const type = changeType(t);
  if (!type || ['backlog', 'awaiting', 'blocked', 'working'].includes(t.status.key)) return p;
  return { ...p, kind: TYPE_LABEL[type] };
}

function plainBase(t: Task): PlainSummary {
  const k = t.status.key;
  const said = t.summary ?? t.requestSummary ?? null;
  const asked = said ? firstSentence(said) : `Work on "${t.title}".`;
  const pr = t.prUrl ? 'The pull request is open' : 'There is no pull request yet';
  const noPreview = t.codeChanged === false || (k === 'nopreview' && !t.previewUrl);
  const todoWaiting = imperative(t);
  switch (k) {
    case 'backlog':
      return { did: 'Nothing yet.', happened: 'Saved for later. Nothing is running.', todo: 'Start it when you want it done.' };
    case 'awaiting':
      return { did: 'Nothing yet.', happened: `Waiting for another task${t.status.reason ? ` (${t.status.reason})` : ''} before it starts.`, todo: 'Nothing for now, it starts by itself.' };
    case 'working':
      if (isInvestigating(t)) return { did: asked, happened: 'An agent is reading the failed run to say what broke. It changes no code.', todo: 'Nothing for now. What failed shows here when it finishes, then you can send it back to fix.', log: t.failure?.runUrl || undefined };
      return { did: 'Working on it now.', happened: 'Claude is on it. You will hear when it is ready.', todo: 'Nothing for now, Claude is working.' };
    case 'ready':
      if (!t.previewUrl && t.models?.length) return { did: `${asked}${alsoLine(t)}`, happened: `${pr}. It has ${t.models.length === 1 ? 'a 3D model' : `${t.models.length} 3D models`}, shown in OpenPocket's viewer.`, todo: 'Review the 3D model, then approve it.' };
      if (t.status.stage === 'Review' && t.previewUrl) return { did: `${asked}${alsoLine(t)}`, happened: `${pr}. Nothing here changes what the app does, so there is nothing to preview.`, todo: todoWaiting ?? 'Review the pull request, then approve.' };
      if (t.changeType === 'repo') return { did: `${asked}${alsoLine(t)}`, happened: `${pr}. Nothing runs anywhere, so there is no preview.`, todo: 'Read the note of what changed, then approve.' };
      if (t.changeType === 'pipeline') return { did: `${asked}${alsoLine(t)}`, happened: `${pr}. ${PIPELINE_WARNING}`, todo: 'Read the note of what changed, then approve.' };
      if (!t.previewUrl) return { did: `${asked}${alsoLine(t)}`, happened: `${pr}. Nothing to put on a server.`, todo: 'Read the note of what changed, then approve.' };
      return { did: `${asked}${alsoLine(t)}`, happened: `${pr} and there is a preview to look at${t.changeType === 'database' ? '. It also changes the database, which needs your approval when it goes live' : ''}.`, todo: todoWaiting ?? 'Check the preview, then approve or ask for changes.' };
    case 'diagnosis': {
      const n = t.diagnosisFixes ?? 0;
      const sure = t.diagnosisConfidence === 'confirmed' ? 'sure' : t.diagnosisConfidence === 'likely' ? 'fairly sure' : t.diagnosisConfidence === 'guess' ? 'not sure' : null;
      return { did: asked, happened: `The diagnosis is written${sure ? ` and it is ${sure} of the cause` : ''}. It changed nothing in the app. ${n ? `${n} fix${n === 1 ? ' is' : 'es are'} suggested.` : 'No fixes are suggested.'}`, todo: 'Read the findings, then turn them into a fix task, ask more, merge them to keep them, or close.' };
    }
    case 'plan':
      return {
        did: asked,
        happened: `${t.prUrl ? 'The plan is written and the pull request is open' : 'The plan is written'}. A plan has no preview: answer the questions below${t.planTotal ? ` (${t.planAnswered ?? 0} of ${t.planTotal} answered)` : ''}.`,
        todo: `${nextAction(t)}.`,
      };
    case 'nopreview':
      if (t.status.reason?.includes('older version')) return { did: asked, happened: `${pr}, but the preview still shows an older version.`, todo: 'Re-run the preview so it shows the latest commit, then try it.' };
      return { did: asked, happened: noPreview ? `${pr}. There is nothing to preview for this change.` : `${pr}, but no preview link came through.`, todo: noPreview ? 'Read the pull request, then approve.' : 'Open the pull request and check the changes there, then approve or ask for changes.' };
    // #527: what failed is said once, here, with a quiet Log link; the status line above and the buttons don't repeat it.
    case 'diagnose':
      return { did: asked, happened: unknownYet(t.status.reason ?? 'Something went wrong'), todo: 'Find out what failed: an agent reads the run and says what broke. It changes no code.', log: failedRunUrl(t) };
    case 'redeploy':
      return { did: asked, happened: `${(t.status.reason ?? 'The production deploy failed').replace(/([^.!?…])$/, '$1.')} The task's own code and checks are fine.`, todo: 'Retry the deploy, or deploy after the task that fixes the pipeline.', log: failedRunUrl(t) };
    case 'fixing':
      return { did: asked, happened: t.status.reason ?? 'Something went wrong along the way.', todo: t.status.steps?.[0] === 'retry_checks' ? 'Re-run the failed checks; it is probably temporary.' : 'Send it back to fix; what failed goes with it.', log: failedRunUrl(t) };
    case 'push':
      return { did: asked, happened: 'This one is built on your computer, so no run was started here.', todo: 'Run the prompt in Claude Code on your computer and push the branch. OpenPocket opens the pull request when it sees it.' };
    case 'manual':
      return { did: asked, happened: 'A step is left that only you can do on your computer.', todo: 'Follow the steps below, then tap Done.' };
    case 'blocked':
      return { did: 'Not started.', happened: t.depBlock ?? 'The task it waits for did not finish.', todo: 'Choose to start it now or change what it waits for.' };
    case 'queued_prod': case 'deploying':
      return { did: asked, happened: t.status.waiting ?? 'It is going live.', todo: todoWaiting ?? 'Nothing for now, it goes live when it finishes going live.' };
    case 'staging':
      return { did: asked, happened: 'It is on the staging copy of the app.', todo: todoWaiting ?? 'Try it there, then approve it going live.' };
    case 'live':
      return { did: asked, happened: 'It is live.', todo: 'Nothing, you are done.' };
    case 'paused':
      if (t.usagePause) return { did: asked, happened: `${t.usagePause}. It has not started.`, todo: 'Raise the limit on the board banner and it starts by itself.' };
      return { did: asked, happened: 'The task is paused. The work so far is kept.', todo: 'Continue it, or close it.' };
    case 'closed':
      return { did: asked, happened: 'The task was closed without going live.', todo: 'Nothing, you are done.' };
    case 'nothing':
      return { did: 'No changes were needed.', happened: 'The run finished without changing anything.', todo: 'Read the answer below, or ask for changes.' };
    case 'findings': case 'done':
      return { did: 'Looked into it and wrote up what it found.', happened: 'No code was changed.', todo: 'Read the answer below.' };
    default:
      return { did: asked, happened: t.status.label, todo: todoWaiting ?? capitalise(t.status.next) };
  }
}

// Progress of a bulk prod deploy, read from the task list as it refreshes.
export interface BulkProgress {
  tone: 'work' | 'ok' | 'bad';
  headline: string;
  detail: string;
  failed: number[];
}
export function bulkDeployProgress(
  ids: number[],
  tasks: { id: number; state: string; prodState?: string | null }[],
  secs: number,
  skipped: { id: number; reason: string }[] = [],
): BulkProgress {
  const n = ids.length;
  const noun = (k: number) => `${k} task${k === 1 ? '' : 's'}`;
  const of = ids.map((id) => tasks.find((t) => t.id === id));
  const failed = ids.filter((id, i) => of[i]?.prodState === 'failed');
  const live = of.filter((t) => t?.prodState === 'live').length;
  const merged = of.filter((t) => t?.state === 'merged').length;
  const queued = of.filter((t) => t?.state === 'prod_queued').length;
  const out = ids.filter((id, i) => of[i] && !['prod_queued', 'merged'].includes(of[i]!.state) && !failed.includes(id));
  const left = skipped.length ? ` ${noun(skipped.length)} left out.` : '';
  if (failed.length) return { tone: 'bad', headline: `${failed.length === n ? 'Going live failed' : `${failed.length} of ${n} failed`}`, detail: `Failed: ${failed.map((i) => idRef(i)).join(', ')}.${left}`, failed };
  if (out.length && !queued) return { tone: 'bad', headline: `${noun(out.length)} not deployed`, detail: `Left out: ${out.map((i) => idRef(i)).join(', ')}. Open them to send back to fix.`, failed: out };
  if (live === n) return { tone: 'ok', headline: `${noun(n)} live`, detail: `All in production.${left}`, failed };
  if (merged > 0 && queued === 0) return { tone: 'work', headline: `${noun(n)} deploying to prod`, detail: `${merged} of ${n} merged, waiting for production to go live.${left}`, failed };
  if (merged > 0) return { tone: 'work', headline: `${noun(n)} deploying to prod`, detail: `${merged} of ${n} merged.${left}`, failed };
  return { tone: 'work', headline: `${noun(n)} deploying to prod`, detail: `Merging one by one, live in about ${secs}s.${left}`, failed };
}
export interface SpawnResult { ok: boolean; text: string }

// Runs "Create N change tasks" and turns the outcome into the message shown under the button.
export async function runSpawn(call: () => Promise<{ text: string; ids: number[] }>, titles: string[]): Promise<SpawnResult> {
  try {
    const r = await call();
    const list = r.ids.map((id, i) => `${idRef(id)} ${titles[i] ?? ''}`.trim()).join('; ');
    return { ok: true, text: `${r.text}${list ? ` ${list}.` : ''}` };
  } catch (e) {
    return { ok: false, text: `Could not create the tasks: ${(e as Error).message}` };
  }
}

// Tasks the "Run after…" sheet offers: any project, not the task itself, nothing merged, closed or
// archived. Active ones (Ready, Working, Needs action) first, then Awaiting; filtered by number or title.
export function runAfterChoices(all: Task[], task: Task, q: string, now = Date.now()): Task[] {
  const needle = q.trim().toLowerCase().replace(/^#/, '');
  const open = all.filter((t) => t.id !== task.id
    && !['closed', 'merged', 'failed', 'no_changes'].includes(t.state) && t.status.key !== 'live' && !archived(t, now)
    && (!needle || String(t.id).includes(needle) || t.title.toLowerCase().includes(needle)));
  const rank = (t: Task) => (t.status.key === 'awaiting' ? 1 : 0);
  return open.sort((a, b) => Number(a.projectId !== task.projectId) - Number(b.projectId !== task.projectId) || rank(a) - rank(b) || a.id - b.id);
}

// ---- Task sizing offer (#446) ----
export type SizeChoice = 'one_task' | 'milestones' | 'chain' | 'computer';
// Plain words for each way to build a long plan: what you get and what you give up.
export const SIZE_TEXT: Record<SizeChoice, { label: string; line: string }> = {
  one_task: { label: 'One big task', line: 'Fastest and cheapest. One agent builds every step, one feature at a time, and you review one pull request at the end. You do not see anything in between.' },
  milestones: { label: 'Milestones', line: 'A few big tasks, each reviewed and live before the next starts. A middle way: fewer waits than small tasks, and you still look at it along the way.' },
  chain: { label: 'Small tasks', line: 'Slowest, because each step waits for the one before. You see and approve every step, so you stay closest to the code.' },
  computer: { label: 'On my computer', line: 'You get a ready prompt for Claude Code, push the branch, and OpenPocket opens and tracks the pull request. Uses no OpenPocket run time.' },
};
// The order the buttons show: the recommended one first, then the others; the computer option is always last and smaller.
export function offerOrder(recommended: string): SizeChoice[] {
  const main: SizeChoice[] = ['one_task', 'milestones', 'chain'];
  const first = main.includes(recommended as SizeChoice) ? (recommended as SizeChoice) : 'one_task';
  return [first, ...main.filter((m) => m !== first), 'computer'];
}
// Moves the first step of a milestone to the end of the one before it (dir -1), or its last step to the start of the next (dir 1).
// Build order never changes: steps only cross a boundary. Empty milestones are dropped.
export function moveAcross(groups: { title: string; steps: number[] }[], g: number, dir: -1 | 1): { title: string; steps: number[] }[] {
  const next = groups.map((x) => ({ ...x, steps: [...x.steps] }));
  const to = g + dir;
  if (to < 0 || to >= next.length || !next[g]!.steps.length) return groups;
  if (dir === -1) next[to]!.steps.push(next[g]!.steps.shift()!);
  else next[to]!.steps.unshift(next[g]!.steps.pop()!);
  return next.filter((x) => x.steps.length);
}

// OP #534: the task card's preview switch. Shown for change tasks only (planning never has a preview), and not
// once the task is merged or closed. `on` is what applies now; the hint says whether it is the guess or the owner's.
export function previewSwitch(t: Pick<Task, 'taskType' | 'state' | 'needsPreview' | 'previewGuess' | 'previewChoice' | 'changeType'>): { on: boolean; hint: string } | null {
  if (t.taskType === 'planning' || ['merged', 'closed'].includes(t.state)) return null;
  const choice = t.previewChoice ?? null;
  const guess = t.previewGuess ?? null;
  const on = choice ?? t.needsPreview ?? guess ?? false;
  const g = guess === true ? 'preview' : guess === false ? 'no preview' : 'not known yet';
  const hint = choice !== null
    ? `Your choice. The guess was ${g}.`
    : guess === null ? 'Guessed once the files are known.' : !on && t.changeType === 'database' ? "No preview: the preview database can't run this change." : !on ? 'No preview: nothing visual changed.' : `Guessed from the change${on ? ': you can check it visually' : ': nothing to look at'}.`;
  return { on, hint };
}

// Chain order for the Awaiting list: a task comes after the task it waits for (when both are in the list); everything else keeps its order.
export function chainOrder(rows: Task[]): Task[] {
  const byId = new Map(rows.map((t) => [t.id, t]));
  const out: Task[] = [];
  const seen = new Set<number>();
  const visit = (t: Task) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    for (const w of t.waits?.items ?? []) { const d = byId.get(w.id); if (d) visit(d); }
    out.push(t);
  };
  rows.forEach(visit);
  return out;
}
// The first task in the list that this one waits for: "after #555".
export const afterMarker = (t: Task, rows: Task[]): number | null => {
  const w = t.waits?.items.find((i) => rows.some((r) => r.id === i.id));
  return w ? w.number : null;
};

// "Tests: 41 of 1282 selected, 38 s" from what the round reported; nothing when it reported nothing.
export function testCostLine(r: Pick<Round, 'testSeconds' | 'testsSelected' | 'testsTotal'>): string {
  const parts: string[] = [];
  if (r.testsSelected != null) parts.push(r.testsTotal != null ? `${r.testsSelected} of ${r.testsTotal} selected` : `${r.testsSelected} selected`);
  if (r.testSeconds != null) parts.push(`${r.testSeconds} s`);
  return parts.length ? `Tests: ${parts.join(', ')}` : '';
}

// OP #686: the one place addresses are written from; every link to a task or feature goes through these (rules: taskrules.ts).
export { taskHref, featureHref, taskParam, featureParam, featureRef, canonicalSearch, needsRedirect, parseFeatureRef } from '../../api/src/taskrules';

// OP #673: what the task window's feature strip and settings read.
export const featureStrip = (t: Task) => featureStripRows(t.feature);
export const hasTaskSettings = (t: Task): boolean => !!previewSwitch(t) || !!t.feature;
export const showsMachineAgent = (t: Task): boolean => !!t.feature;

// OP #672: the stage chip of a task inside a feature (Needs action ... Awaiting, Paused, In feature). Live, To staging and Going live are the feature's.
export function featureStageKey(t: Task, rtState: string | null, now = Date.now()): FeatureStageKey {
  return featureStageOf(rtState, viewOf(t, now));
}

// OP #682: where a task opens when it is clicked. From a feature page the shared task window opens over that page
// (closing returns to it with its tab and filters); from anywhere else it opens on the Tasks list, as before.
export type TaskOpenPlace = 'over' | 'list';
export const taskOpenPlace = (onFeaturePage: boolean): TaskOpenPlace => (onFeaturePage ? 'over' : 'list');
