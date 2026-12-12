// The shared task table's parameters (OP #684). Whoever renders the table passes its filter chips, its columns and its rows;
// nothing about them is fixed inside the component. The defaults are the main Tasks list's. Pure, so tests can read them.
import type { Owner } from '../../api/src/owners';
import { STAGE_CHIPS } from './tasks';
import { FEATURE_LIST_CHIPS } from './featurelistrules';

export interface TableChip { key: string; label: string }
export type ColumnKey = 'select' | 'task' | 'owner' | 'project' | 'feature' | 'stage' | 'status' | 'updated' | 'where' | 'type' | 'links'
  | 'featureTitle' | 'progress';

/** Header text and class of every column the table can show. */
export const COLUMN_HEAD: Record<ColumnKey, { label: string; cls?: string }> = {
  select: { label: '' }, task: { label: 'Task' }, owner: { label: 'Owner', cls: 'c-own' }, project: { label: 'Project', cls: 'c-proj' }, feature: { label: 'Feature', cls: 'c-feat' }, stage: { label: 'Stage' }, status: { label: 'Status' },
  updated: { label: 'Updated' }, where: { label: 'Where' }, type: { label: 'Type', cls: 'c-type' }, links: { label: 'Links' },
  featureTitle: { label: 'Feature' }, progress: { label: 'Progress' },
};

/** OP #750: the Owner column sits after Project, and only when several people own things (one person: the table is as it was). */
export const withOwnerColumn = (columns: ColumnKey[], show: boolean): ColumnKey[] => {
  if (!show || columns.includes('owner')) return columns;
  const i = columns.indexOf('project');
  return i < 0 ? columns : [...columns.slice(0, i + 1), 'owner', ...columns.slice(i + 1)];
};

/** The main Tasks list: the stage chips (every board column, then Live). */
export const LIST_CHIPS: TableChip[] = STAGE_CHIPS.map(({ key, label }) => ({ key, label }));

/** The main Tasks list's columns: a tick column while selecting, Stage only when every stage shows together. */
export const listColumns = (o: { selecting: boolean; showStage: boolean }): ColumnKey[] =>
  [...(o.selecting ? ['select' as const] : []), 'task', 'project', 'feature', ...(o.showStage ? ['stage' as const] : []), 'status', 'updated', 'where', 'type', 'links'];

/** What the Feature column shows for a task: the feature's number and name, or null for a task that goes to prod on its own. */
export const featureCellOf = (t: { feature?: { id: number; number: number; title: string } | null }): { id: number; label: string } | null =>
  t.feature ? { id: t.feature.id, label: `#${t.feature.number} ${t.feature.title}` } : null;

/** Columns per chip: a chip with its own list uses it, every other chip uses the table's base columns. */
export type ChipColumns = Record<string, ColumnKey[]>;
export const columnsForChip = (base: ColumnKey[], perChip: ChipColumns | undefined, chip: string): ColumnKey[] => perChip?.[chip] ?? base;

/** The feature page's columns: the task (with its decision buttons), its status, when it changed and where it runs. */
export const FEATURE_COLUMNS: ColumnKey[] = ['task', 'status', 'updated', 'where'];

/** Each chip with how many rows it holds. `keyOf` names the chip a row belongs to; the chip `all` counts every row. */
export function chipCounts<R>(chips: TableChip[], rows: R[], keyOf: (r: R) => string): (TableChip & { count: number })[] {
  return chips.map((c) => ({ ...c, count: c.key === 'all' ? rows.length : rows.filter((r) => keyOf(r) === c.key).length }));
}

/** Rows a chip shows: `all` keeps everything. */
export const rowsFor = <R,>(chip: string, rows: R[], keyOf: (r: R) => string): R[] => (chip === 'all' ? rows : rows.filter((r) => keyOf(r) === chip));

/** Squeeze order (the CSS in board.css reads these class names): Type and Feature drop first, then Project. The Feature name stays
 *  visible as a chip under the title once its column is dropped (`featureChipUnderTitle`). */
export const SQUEEZE = { low: ['c-type', 'c-feat'], mid: ['c-proj'] } as const;

/** The row's own tap: anything with its own job (a link, a field, a label, the row's decision buttons) keeps it; the rest of the row,
 *  title and ID included, opens the task window. One rule for every page that shows the table. */
export const ROW_OWN_CONTROLS = 'a, input, select, textarea, label, .bd-rowact, .tm-feat';
export const rowTapOpens = (target: { closest: (sel: string) => unknown } | null): boolean => !target || !target.closest(ROW_OWN_CONTROLS);

/** Keys that open a focused row, as a tap does. */
export const rowKeyOpens = (key: string): boolean => key === 'Enter' || key === ' ';

/** The chip under the title shows only when the table has a Feature column (CSS hides it while the column itself is visible). */
export const featureChipUnderTitle = (columns: ColumnKey[]): boolean => columns.includes('feature');

/** OP #784: where a title can be renamed. Only inside the task or feature window (the pencil sits next to the title there);
 *  list rows, table rows and board cards show the title only. The screens read this, none decides for itself. */
export type TitlePlace = 'window' | 'list';
export const titleEditableIn = (place: TitlePlace): boolean => place === 'window';

/** Row types (OP #712, part 2 of plan #700). The table holds one type at a time. Each type declares its own chips, columns and squeeze
 *  order here; the chip bar, click, touch and keyboard rules above are shared and written once. */
export type RowType = 'task' | 'feature';

/** The Features list's columns (owner's answer Q8): Feature, Project, Stage, Progress, Status, Updated, Links. */
export const FEATURE_LIST_COLUMNS: ColumnKey[] = ['featureTitle', 'project', 'stage', 'progress', 'status', 'updated', 'links'];

export const ROW_TYPES: Record<RowType, { chips: TableChip[]; columns: ColumnKey[]; squeeze: { low: readonly string[]; mid: readonly string[] } }> = {
  task: { chips: LIST_CHIPS, columns: listColumns({ selecting: false, showStage: false }), squeeze: SQUEEZE },
  // A getter: featurelistrules imports this file too, so its chips must be read when asked, not while this module loads.
  feature: { get chips() { return FEATURE_LIST_CHIPS; }, columns: FEATURE_LIST_COLUMNS, squeeze: { low: [], mid: ['c-proj'] } },
};

/** A feature row as the table reads it. */
export interface FeatureRowData { id: number; ref: string; owner?: Owner | null; title: string; projectName: string; stageLabel: string; progress: string; /** OP #791: the one thing that matters now, from `featureStatus` (featurelistrules.ts). */ status?: { text: string; tone: string; /** OP #806: where the text really happens (`statusLink`); plain text without one. */ href?: string | null }; updatedAt: string; links?: { label: string; href: string }[] }
