// The shared task table's parameters (OP #684). Whoever renders the table passes its filter chips, its columns and its rows;
// nothing about them is fixed inside the component. The defaults are the main Tasks list's. Pure, so tests can read them.
import { STAGE_CHIPS } from './tasks';

export interface TableChip { key: string; label: string }
export type ColumnKey = 'select' | 'task' | 'project' | 'feature' | 'stage' | 'status' | 'updated' | 'where' | 'type' | 'links';

/** Header text and class of every column the table can show. */
export const COLUMN_HEAD: Record<ColumnKey, { label: string; cls?: string }> = {
  select: { label: '' }, task: { label: 'Task' }, project: { label: 'Project', cls: 'c-proj' }, feature: { label: 'Feature', cls: 'c-feat' }, stage: { label: 'Stage' }, status: { label: 'Status' },
  updated: { label: 'Updated' }, where: { label: 'Where' }, type: { label: 'Type', cls: 'c-type' }, links: { label: 'Links' },
};

/**
 * The squeeze engine's one rule set. `priority`: the higher it is, the longer the column stays (unique per column; `Infinity`-like 1000 = never dropped).
 * `min`: the width in px the column needs, cell padding included. `chip`: a dropped column shows as a chip under the title instead of vanishing.
 */
export const COLUMN_RULES: Record<ColumnKey, { priority: number; min: number; chip?: boolean }> = {
  select: { priority: 1000, min: 40 }, task: { priority: 900, min: 230 }, status: { priority: 800, min: 220 }, links: { priority: 700, min: 190 },
  where: { priority: 600, min: 110 }, feature: { priority: 500, min: 170, chip: true }, updated: { priority: 400, min: 100 },
  project: { priority: 300, min: 110 }, stage: { priority: 200, min: 110 }, type: { priority: 100, min: 90 },
};

/** Which columns fit in `width` px: the lowest-priority ones are dropped one at a time until the rest fit. No width yet = all of them. */
export function fitColumns(columns: ColumnKey[], width: number | null | undefined): { shown: ColumnKey[]; dropped: ColumnKey[] } {
  if (!width || width <= 0) return { shown: columns, dropped: [] };
  const shown = [...columns];
  const dropped: ColumnKey[] = [];
  const total = () => shown.reduce((n, k) => n + COLUMN_RULES[k].min, 0);
  while (total() > width && shown.length > 1) {
    const lowest = shown.reduce((a, b) => (COLUMN_RULES[b].priority < COLUMN_RULES[a].priority ? b : a));
    if (COLUMN_RULES[lowest].priority >= 1000) break;
    shown.splice(shown.indexOf(lowest), 1);
    dropped.push(lowest);
  }
  return { shown, dropped };
}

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
