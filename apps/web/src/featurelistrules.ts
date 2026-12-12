// The Features list rules (OP #711, part 1 of plan #700). Pure: no screen reads these yet.
// Chips are Building, Deploying and Live; the Active / Backlog / Archive switch is `FeatureScope`.
// A feature is in exactly one chip, so the counts add up. A one-task feature is not special-cased: it is
// a feature with `tasksTotal = 1`. Needs action and Awaiting are not feature chips.
import { featureHasWork, featureIsBacklog, readyForFeatureReview } from '../../api/src/taskrules';
import { chipCounts, rowsFor, type TableChip } from './tasktablerules';
import type { StatusTarget } from '../../api/src/statuslink';
import { movesFor, type BoardPlace, type MoveInput } from '../../api/src/featuremove';

export type FeatureListStage = 'building' | 'deploying' | 'live';

export const FEATURE_LIST_CHIPS: TableChip[] = [
  { key: 'building', label: 'Building' }, { key: 'deploying', label: 'Deploying' }, { key: 'live', label: 'Live' },
];

/** The Features table's switch (OP #738): Active, Backlog, Archive. Stale is a category of tasks only. */
export type FeatureScope = 'active' | 'backlog' | 'archive';
export const FEATURE_LIST_SCOPES: { key: FeatureScope; label: string }[] = [
  { key: 'active', label: 'Active' }, { key: 'backlog', label: 'Backlog' }, { key: 'archive', label: 'Archive' },
];

/** What the list reads from a feature (`FeatureView` fits). `updatedAt` and `archiveOverride` are optional until the API sends them. */
export interface FeatureListInput {
  state: string; stage: string; going?: boolean; prodState?: string | null;
  tasksTotal?: number; notStarted?: number;
  createdAt: string; updatedAt?: string | null; archiveOverride?: 'archived' | 'active' | null;
  /** OP #805: where the owner put it (Move to Active / Backlog / Archive); null = derived. */ boardOverride?: 'active' | 'backlog' | 'archived' | null;
}

export const FEATURE_ARCHIVE_MS = 7 * 86_400_000;
export const FEATURE_ARCHIVE_NOTE = 'Features move here 7 days after going live, or at once when closed without going live. Each row says Live or Closed.';

/** Stages past Building: on staging, waiting for or past QA. They are on their way out, so Deploying. */
const DEPLOY_STAGES = ['on_staging', 'ready_for_qa', 'qa_approved'];
const DEPLOY_PROD = ['checking', 'deploying', 'approval', 'schema'];

/**
 * By hand when chosen; otherwise a Live or Closed feature untouched for more than 7 days (same rule as tasks).
 * A closed feature with no recent time is archived too: closed is finished.
 */
export function featureArchived(f: FeatureListInput, now = Date.now()): boolean {
  // OP #805: archived by hand, for any feature that is not going out. Moved to Active or Backlog by hand: never archived.
  if (f.state === 'closed') return f.boardOverride !== 'active' && f.boardOverride !== 'backlog';
  if (f.boardOverride === 'archived') return f.state !== 'going_out' && !f.going;
  if (f.boardOverride === 'active' || f.boardOverride === 'backlog') return false;
  // OP #775: only a finished feature (Live or Closed) is ever in the Archive; an open one is never labelled Closed.
  if (f.state !== 'live' && f.state !== 'closed') return false;
  if (f.archiveOverride === 'archived') return true;
  if (f.archiveOverride === 'active') return false;
  if (f.state === 'closed') return true; // OP #764: closed without going live goes to the Archive at once, labelled Closed
  if (f.state !== 'live') return false;
  const at = Date.parse(f.updatedAt ?? f.createdAt);
  return Number.isNaN(at) ? false : now - at > FEATURE_ARCHIVE_MS;
}

/**
 * The one chip a non-archived feature sits in, or null for a closed feature (it is only ever in Archive).
 * Deploying holds the feature going out and every feature waiting to go out (checks on the branch, staging, QA).
 */
export function featureListStage(f: FeatureListInput, now = Date.now()): FeatureListStage | null {
  if (featureArchived(f, now)) return null;
  if (f.state === 'closed') return null;
  if (f.state === 'live') return 'live';
  if (f.state === 'going_out' || f.going) return 'deploying';
  if (f.prodState && DEPLOY_PROD.includes(f.prodState)) return 'deploying';
  if (DEPLOY_STAGES.includes(f.stage)) return 'deploying';
  return 'building';
}

/** Backlog: a feature with at least one task, all not started (`featureIsBacklog`, OP #733). Empty features are not Backlog. */
export const featureInBacklog = (f: FeatureListInput): boolean => featureIsBacklog({ tasksTotal: f.tasksTotal ?? 0, notStarted: f.notStarted ?? 0 });

/** OP #742: an open feature that has nothing to do: no task, or only not-started ones. Live features are never idle. */
export const featureIsIdle = (f: FeatureListInput): boolean => f.state !== 'live' && !featureHasWork({ tasksTotal: f.tasksTotal ?? 0, notStarted: f.notStarted ?? 0 });

/**
 * OP #805: Backlog by the owner's choice (never while it is going out or deploying) or Active by it; otherwise derived from its tasks.
 * The one place that says whether an open feature is in the Backlog tab.
 */
export function featureInBacklogScope(f: FeatureListInput, now = Date.now()): boolean {
  if (f.boardOverride === 'active') return false;
  if (f.boardOverride === 'backlog') return f.state === 'open' && !f.going && featureListStage(f, now) === 'building';
  return featureIsIdle(f);
}

/** The tab a feature is in now: the one place that answers it (rows, row menu, feature page). */
export function featurePlace(f: FeatureListInput, now = Date.now()): FeatureScope {
  if (featureArchived(f, now)) return 'archive';
  return featureInBacklogScope(f, now) ? 'backlog' : 'active';
}

/** Rows in a scope: Active = non-archived features with real work (and Live ones), Backlog = open features with nothing started or nothing in them, Archive = archived ones. */
export function featuresInScope<F extends FeatureListInput>(scope: FeatureScope, rows: F[], now = Date.now()): F[] {
  if (scope === 'archive') return rows.filter((f) => featureArchived(f, now));
  const open = rows.filter((f) => featureListStage(f, now) !== null);
  return open.filter((f) => featureInBacklogScope(f, now) === (scope === 'backlog'));
}

const keyOf = (now: number) => (f: FeatureListInput): string => featureListStage(f, now) ?? '';

/** Chip counts over the Active scope. */
export const featureChipCounts = <F extends FeatureListInput>(rows: F[], now = Date.now()) =>
  chipCounts(FEATURE_LIST_CHIPS, featuresInScope('active', rows, now), keyOf(now));

/** Rows one chip shows (Active scope). */
export const featureRowsFor = <F extends FeatureListInput>(chip: string, rows: F[], now = Date.now()): F[] =>
  rowsFor(chip, featuresInScope('active', rows, now), keyOf(now));

/** Counts for the switch. */
export const featureScopeCounts = (rows: FeatureListInput[], now = Date.now()): Record<FeatureScope, number> =>
  ({ active: featuresInScope('active', rows, now).length, backlog: featuresInScope('backlog', rows, now).length, archive: featuresInScope('archive', rows, now).length });

/** The chip the list opens on: the first chip with something in it, else the first chip. */
export const defaultFeatureChip = (rows: FeatureListInput[], now = Date.now()): string =>
  featureChipCounts(rows, now).find((c) => c.count > 0)?.key ?? 'building';

/** Progress words: "N of M tasks", "1 task", "No tasks yet". */
export function featureProgressLabel(tasksIn: number, tasksTotal: number): string {
  if (tasksTotal === 0) return 'No tasks yet';
  if (tasksTotal === 1) return '1 task';
  return `${tasksIn} of ${tasksTotal} tasks`;
}

/** What the Status column reads about one task of a feature (OP #791). All of it comes from the task's own status (status.ts). */
export interface FeatureStatusTask {
  ref: string; /** Place in the feature: waiting for review, in, rejected, taken out. */ place: 'waiting' | 'in_feature' | 'rejected' | 'taken_out';
  statusKey: string; activityKey: string | null; waiting: string | null; checks: string | null; conflicts: boolean; previewDeploy?: string | null;
}
export interface FeatureStatusInput extends FeatureListInput {
  checks?: { state: string; failedJob?: string | null } | null;
  statusTasks?: FeatureStatusTask[];
}
export type FeatureStatusTone = 'act' | 'run' | 'wait' | 'done' | 'idle';
export interface FeatureStatus { text: string; tone: FeatureStatusTone; /** OP #806: what the text is about, for `statusLink`. */ target?: StatusTarget }

const task = (t: { ref: string }): StatusTarget => ({ kind: 'task', ref: t.ref });
const CODING_ACTIVITY = ['agent', 'followup', 'fix'];

/**
 * OP #791: the one thing that matters now for a feature, for the Features list's Status column. One rule, no screen logic.
 * Order: what the owner must act on first (failed deploy, clash with main, failed checks, awaiting approval), then what is
 * running (deploying, checks, an agent coding), then what it waits for, else a plain "not started". Task words are the task list's
 * (`Fix merge conflict`, `Coding`, the task's own waiting line).
 */
export function featureStatus(f: FeatureStatusInput): FeatureStatus {
  const tasks = (f.statusTasks ?? []).filter((t) => t.place === 'waiting' || t.place === 'in_feature');
  if (f.state === 'live') return { text: 'Live', tone: 'done' };
  if (f.state === 'closed') return { text: 'Closed', tone: 'idle' };
  const checks = f.checks?.state;
  // 1. The owner must act.
  if (f.prodState === 'failed') return { text: 'Deploy failed: retry the deploy', tone: 'act', target: { kind: 'deploy' } };
  const clash = tasks.find((t) => t.conflicts || /merge conflict/i.test(t.waiting ?? ''));
  if (clash) return { text: `${clash.ref}: Fix merge conflict (clash with main)`, tone: 'act', target: task(clash) };
  if (checks === 'failed') return { text: `Checks failed${f.checks?.failedJob ? `: ${f.checks.failedJob}` : ''}`, tone: 'act', target: { kind: 'checks' } };
  const badTask = tasks.find((t) => t.checks === 'failed');
  if (badTask) return { text: `${badTask.ref}: checks failed`, tone: 'act', target: { kind: 'checks', ref: badTask.ref } };
  if (f.prodState === 'approval') return { text: 'Deploy waits for your approval on GitHub', tone: 'act', target: { kind: 'deploy' } };
  const review = tasks.find((t) => t.place === 'waiting' && readyForFeatureReview({ statusKey: t.statusKey, previewDeploy: t.previewDeploy, checks: t.checks, conflicts: t.conflicts }));
  if (review) return { text: `${review.ref}: awaiting approval`, tone: 'act', target: task(review) };
  const allIn = tasks.length > 0 && tasks.length === (f.tasksTotal ?? 0) && tasks.every((t) => t.place === 'in_feature' && !CODING_ACTIVITY.includes(t.activityKey ?? '') && t.statusKey !== 'working' && t.statusKey !== 'awaiting' && !t.waiting);
  if (f.state === 'open' && !f.going && allIn && (checks === undefined || checks === 'passed' || checks === 'none' || checks === 'unknown') && !f.prodState) return { text: 'Ready to approve', tone: 'act' };
  // 2. Something is running.
  if (f.prodState === 'deploying' || f.prodState === 'schema') return { text: 'Deploying', tone: 'run', target: { kind: 'deploy' } };
  if (f.prodState === 'checking' || checks === 'running') return { text: 'Checks running', tone: 'run', target: { kind: 'checks' } };
  const checking = tasks.find((t) => t.activityKey === 'checks');
  if (checking) return { text: `${checking.ref}: Checks running`, tone: 'run', target: { kind: 'checks', ref: checking.ref } };
  const coding = tasks.find((t) => CODING_ACTIVITY.includes(t.activityKey ?? '') || (t.statusKey === 'working' && !t.activityKey));
  if (coding) return { text: `${coding.ref}: Coding`, tone: 'run', target: { kind: 'coding', ref: coding.ref } };
  // 3. It waits for something.
  const waits = tasks.find((t) => t.waiting && (t.statusKey === 'awaiting' || t.statusKey === 'blocked' || t.statusKey === 'paused'));
  if (waits) return { text: `${waits.ref}: ${waits.waiting}`, tone: 'wait', target: task(waits) };
  if (f.going) return { text: 'Waiting for its turn to go out', tone: 'wait' };
  const stuck = tasks.find((t) => t.waiting);
  if (stuck) return { text: `${stuck.ref}: ${stuck.waiting}`, tone: 'wait', target: task(stuck) };
  if (!f.tasksTotal) return { text: 'No tasks yet', tone: 'idle' };
  if (featureInBacklog(f)) return { text: 'Not started', tone: 'idle' };
  return { text: f.stage ? f.stage.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Building', tone: 'idle' };
}

/** OP #785: the one rule for the clash notice on a feature page. It reads only THIS feature's tasks that are in a clash right now
 *  (`clash` from the API, taskrules `taskInFeatureClash`), names them, and is null otherwise: nothing stored, so it never shows on another
 *  feature and goes away on its own once the task is merged or the clash is fixed. */
export function featureClashNotice(tasks: { ref: string; clash?: boolean }[]): string | null {
  const refs = tasks.filter((t) => t.clash).map((t) => t.ref);
  if (!refs.length) return null;
  return `Not merged yet: ${refs.join(', ')} ${refs.length === 1 ? 'clashes' : 'clash'} with other work in the feature. OpenPocket is fixing the clash now; approve ${refs.length === 1 ? 'it' : 'them'} again when back to awaiting approval.`;
}

/** OP #805: what the move rules read from a list row or the feature page (`statusTasks` says whether an agent is coding on it). */
export function featureMoveInput(f: FeatureStatusInput & { going?: boolean }, now = Date.now()): MoveInput {
  const place = featurePlace(f, now);
  return {
    state: f.state, place: place === 'archive' ? 'archive' : place, going: f.going,
    deploying: featureListStage(f, now) === 'deploying' && f.state !== 'live',
    busy: !!f.statusTasks?.some((t) => t.activityKey !== null && CODING_ACTIVITY.includes(t.activityKey)),
  };
}
/** The moves to offer one feature, in order. */
export const featureMoves = (f: FeatureStatusInput & { going?: boolean }, now = Date.now()): BoardPlace[] => movesFor(featureMoveInput(f, now));
