// The one task table (OP #684): the main Tasks list and a feature page's tasks both render it. Rows, columns and filter chips are
// parameters from the caller (tasktable.ts has the defaults); the cells read the same chip engine, status words and times in both places.
import { useEffect, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import type { CardChip } from '../../api/src/status';
import type { Task } from './api';
import { chipsOf, hasLiveRun, stageName, statusDetail, updatedLine } from './tasks';
import { COLUMN_HEAD, COLUMN_RULES, featureCellOf, fitColumns, type ColumnKey, type TableChip } from './tasktablerules';

/** One chip of a card or list row, from the chip engine (chipsOf). A link opens in a new tab; the agent log is OpenPocket's own page. */
export function ChipEl({ c, running }: { c: CardChip; running?: boolean }) {
  const cls = `bd-chip bd-${c.key}${c.href ? ' link' : ''}`;
  const dot = running && c.key === 'where' ? <span className="bd-live" role="img" aria-label="Running now" /> : null;
  return c.href
    ? <a className={cls} href={c.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={c.key === 'where' ? 'Open the live log' : undefined}>{dot}{c.label}</a>
    : <span className={cls} onClick={running && c.key === 'where' ? (e) => e.stopPropagation() : undefined}>{dot}{c.label}</span>;
}

/** The filter chips above the table. The caller says which chips exist, which is on and what each one counts. */
export function TableChips({ chips, active, onPick, label = 'Filter by stage', tourKey }: {
  chips: (TableChip & { count: number })[]; active: string; onPick: (key: string) => void; label?: string; tourKey?: string;
}) {
  return (
    <div className="bd-filters" role="group" aria-label={label}>
      {chips.map((c) => (
        <button key={c.key} type="button" data-tour={c.key === tourKey ? `tab-${c.key}` : undefined} className={`bd-f${active === c.key ? ' on' : ''}`} aria-pressed={active === c.key} onClick={() => onPick(c.key)}>{c.label} <span className="tm-cnt">{c.count}</span></button>
      ))}
    </div>
  );
}

export interface TableRow {
  task: Task;
  /** Filled by the caller when a cell differs from the default: the status sentence, the stage word, extra text after the title, buttons under it. */
  status?: ReactNode; stage?: string; titleExtra?: ReactNode; actions?: ReactNode; select?: ReactNode;
  grey?: boolean; flash?: boolean; busy?: boolean; first?: boolean;
}

export function TaskTable({ columns: wanted, rows, onOpen, now = Date.now(), before, titleOf, onOpenFeature }: {
  columns: ColumnKey[]; rows: TableRow[]; onOpen: (e: MouseEvent, t: Task) => void; now?: number;
  /** Rows the caller renders itself, before the task rows (untracked pull requests). */
  before?: ReactNode;
  titleOf?: (t: Task) => ReactNode;
  /** Makes the Feature column's name tappable. */
  onOpenFeature?: (featureId: number) => void;
}) {
  // The squeeze engine: measure the room, drop the lowest-priority columns until the rest fit (tasktablerules.ts COLUMN_RULES).
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { shown: columns, dropped } = fitColumns(wanted, width);
  const cell = (t: Task, keys: CardChip['key'][]) => chipsOf(t, now).filter((c) => keys.includes(c.key)).map((c) => <ChipEl key={c.key} c={c} running={hasLiveRun(t, now)} />);
  const title = titleOf ?? ((t: Task) => <button type="button" className="tm-tt ttitle" aria-label={`Show details for ${t.ref} ${t.title}`}>{t.title}</button>);
  const featureEl = (t: Task): ReactNode => {
    const f = featureCellOf(t);
    if (!f) return null;
    return onOpenFeature
      ? <button type="button" className="tm-feat link" onClick={(e) => { e.stopPropagation(); onOpenFeature(f.id); }}>{f.label}</button>
      : f.label;
  };
  // A dropped column that is a chip (Feature) moves under the title, so it never disappears.
  const droppedFeature = (t: Task): ReactNode => {
    if (!dropped.some((k) => COLUMN_RULES[k].chip && k === 'feature')) return null;
    const f = featureEl(t);
    return f ? <div className="tm-feat-chip">{f}</div> : null;
  };
  const body = (r: TableRow, k: ColumnKey): ReactNode => {
    const t = r.task;
    switch (k) {
      case 'select': return r.select;
      case 'task': return <><span className="ref tnum">{t.ref}</span> {title(t)} {r.titleExtra}{droppedFeature(t)}{r.actions && <div className="bd-rowact" onClick={(e) => e.stopPropagation()}>{r.actions}</div>}</>;
      case 'project': return t.projectName;
      case 'feature': return featureEl(t);
      case 'stage': return r.stage ?? stageName(t, now);
      case 'status': return r.status ?? <span>{statusDetail(t, now)}</span>;
      case 'updated': return updatedLine(t);
      case 'where': return cell(t, ['where']);
      case 'type': return cell(t, ['type']);
      case 'links': return cell(t, ['flag', 'preview', 'review', 'risk']);
    }
  };
  const cls = (k: ColumnKey): string | undefined => (k === 'updated' ? 'muted' : COLUMN_HEAD[k].cls);
  return (
    <div ref={box} className="bd-tablebox">
    <table className="bd-table">
      <thead><tr>{columns.map((k) => <th key={k} className={COLUMN_HEAD[k].cls} {...(k === 'select' ? { 'aria-label': 'Select' } : {})}>{COLUMN_HEAD[k].label}</th>)}</tr></thead>
      <tbody>
        {before}
        {rows.map((r) => (
          <tr key={r.task.id} id={`task-${r.task.id}`} data-tour={r.first ? 'task' : undefined} className={`click${r.flash ? ' flash' : ''}${r.grey ? ' grey' : ''}`} aria-busy={r.busy || undefined} onClick={(e) => onOpen(e, r.task)}>
            {columns.map((k) => <td key={k} className={cls(k)}>{body(r, k)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}
