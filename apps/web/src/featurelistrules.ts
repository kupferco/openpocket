// The Features list rules (OP #711, part 1 of plan #700). Pure: no screen reads these yet.
// Chips are Building, Deploying and Live; the Active / Backlog / Archive switch is `FeatureScope`.
// A feature is in exactly one chip, so the counts add up. A one-task feature is not special-cased: it is
// a feature with `tasksTotal = 1`. Needs action and Awaiting are not feature chips.
import { featureHasWork, featureIsBacklog } from '../../api/src/taskrules';
import { chipCounts, rowsFor, type TableChip } from './tasktablerules';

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

/** Rows in a scope: Active = non-archived features with real work (and Live ones), Backlog = open features with nothing started or nothing in them, Archive = archived ones. */
export function featuresInScope<F extends FeatureListInput>(scope: FeatureScope, rows: F[], now = Date.now()): F[] {
  if (scope === 'archive') return rows.filter((f) => featureArchived(f, now));
  const open = rows.filter((f) => featureListStage(f, now) !== null);
  return open.filter((f) => featureIsIdle(f) === (scope === 'backlog'));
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
