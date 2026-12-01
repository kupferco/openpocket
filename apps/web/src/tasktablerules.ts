// The shared task table's parameters (OP #684). Whoever renders the table passes its filter chips, its columns and its rows;
// nothing about them is fixed inside the component. The defaults are the main Tasks list's. Pure, so tests can read them.
import { STAGE_CHIPS } from './tasks';

export interface TableChip { key: string; label: string }
export type ColumnKey = 'select' | 'task' | 'project' | 'stage' | 'status' | 'updated' | 'where' | 'type' | 'links';

/** Header text and class of every column the table can show. */
export const COLUMN_HEAD: Record<ColumnKey, { label: string; cls?: string }> = {
  select: { label: '' }, task: { label: 'Task' }, project: { label: 'Project', cls: 'c-proj' }, stage: { label: 'Stage' }, status: { label: 'Status' },
  updated: { label: 'Updated' }, where: { label: 'Where' }, type: { label: 'Type', cls: 'c-type' }, links: { label: 'Links' },
};

/** The main Tasks list: the stage chips (every board column, then Live). */
export const LIST_CHIPS: TableChip[] = STAGE_CHIPS.map(({ key, label }) => ({ key, label }));

/** The main Tasks list's columns: a tick column while selecting, Stage only when every stage shows together. */
export const listColumns = (o: { selecting: boolean; showStage: boolean }): ColumnKey[] =>
  [...(o.selecting ? ['select' as const] : []), 'task', 'project', ...(o.showStage ? ['stage' as const] : []), 'status', 'updated', 'where', 'type', 'links'];

/** The feature page's columns: the task (with its decision buttons), its status, when it changed and where it runs. */
export const FEATURE_COLUMNS: ColumnKey[] = ['task', 'status', 'updated', 'where'];

/** Each chip with how many rows it holds. `keyOf` names the chip a row belongs to; the chip `all` counts every row. */
export function chipCounts<R>(chips: TableChip[], rows: R[], keyOf: (r: R) => string): (TableChip & { count: number })[] {
  return chips.map((c) => ({ ...c, count: c.key === 'all' ? rows.length : rows.filter((r) => keyOf(r) === c.key).length }));
}

/** Rows a chip shows: `all` keeps everything. */
export const rowsFor = <R,>(chip: string, rows: R[], keyOf: (r: R) => string): R[] => (chip === 'all' ? rows : rows.filter((r) => keyOf(r) === chip));
