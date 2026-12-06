// The one task table (OP #684): the main Tasks list and a feature page's tasks both render it. Rows, columns and filter chips are
// parameters from the caller (tasktable.ts has the defaults); the cells read the same chip engine, status words and times in both places.
import type { Owner } from '../../api/src/owners';
import { RenameTitle, renameApi } from './RenameTitle';
import { createContext, type ReactNode, type MouseEvent } from 'react';
import type { CardChip } from '../../api/src/status';
import type { Task } from './api';
import { chipsOf, hasLiveRun, stageName, statusDetail, updatedLine } from './tasks';
import { COLUMN_HEAD, type FeatureRowData, featureCellOf, featureChipUnderTitle, rowKeyOpens, rowTapOpens, type ColumnKey, type TableChip } from './tasktablerules';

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

/** True when several people own things on this instance; the owner shows on pages only then (OP #750). */
export const ShowOwners = createContext(false);

/** Who owns a task or feature: a small avatar and the name (OP #750). */
export function OwnerChip({ owner, plain }: { owner?: Owner | null; plain?: boolean }) {
  if (!owner) return plain ? null : <span className="muted">-</span>;
  const initials = owner.name.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';
  return (
    <span className="own" title={`Owner: ${owner.name}`}>
      {owner.avatarUrl ? <img className="own-av" src={owner.avatarUrl} alt="" width={18} height={18} /> : <span className="own-av ini" aria-hidden="true">{initials}</span>}
      <span className="own-n">{owner.name}</span>
    </span>
  );
}

export interface TableRow {
  task: Task;
  /** Filled by the caller when a cell differs from the default: the status sentence, the stage word, extra text after the title, buttons under it. */
  status?: ReactNode; stage?: string; titleExtra?: ReactNode; actions?: ReactNode; select?: ReactNode;
  grey?: boolean; flash?: boolean; busy?: boolean; first?: boolean;
}

/** A row of the feature type: same table, same tap and key rules, its own cells. */
export interface FeatureTableRow { feature: FeatureRowData; grey?: boolean; flash?: boolean; first?: boolean }
const isFeatureRow = (r: TableRow | FeatureTableRow): r is FeatureTableRow => 'feature' in r;

export function TaskTable({ columns, rows, onOpen, now = Date.now(), before, titleOf, onOpenFeature, onOpenFeatureRow }: {
  columns: ColumnKey[]; rows: (TableRow | FeatureTableRow)[]; /** A table holds one row type. Feature rows open through `onOpenFeatureRow`. */
  onOpenFeatureRow?: (featureId: number) => void; /** Called for a tap or Enter/Space on a row (the table decides what counts, `rowTapOpens`): the same on every page. */
  onOpen: (t: Task) => void; now?: number;
  /** Rows the caller renders itself, before the task rows (untracked pull requests). */
  before?: ReactNode;
  titleOf?: (t: Task) => ReactNode;
  /** Makes the Feature column's name tappable. */
  onOpenFeature?: (featureId: number) => void;
}) {
  const cell = (t: Task, keys: CardChip['key'][]) => chipsOf(t, now).filter((c) => keys.includes(c.key)).map((c) => <ChipEl key={c.key} c={c} running={hasLiveRun(t, now)} />);
  const title = titleOf ?? ((t: Task) => <RenameTitle value={t.title} what={t.ref} save={renameApi.task(t.id)}><button type="button" className="tm-tt ttitle" aria-label={`Show details for ${t.ref} ${t.title}`}>{t.title}</button></RenameTitle>);
  const chipUnder = (t: Task): ReactNode => {
    const f = featureChipUnderTitle(columns) ? featureCellOf(t) : null;
    return f ? <span className="tm-featchip">{f.label}</span> : null;
  };
  const featureBody = (f: FeatureRowData, k: ColumnKey): ReactNode => {
    switch (k) {
      case 'featureTitle': return <><span className="ref tnum">{f.ref}</span> <button type="button" className="tm-tt ttitle" aria-label={`Show details for ${f.ref} ${f.title}`}>{f.title}</button></>;
      case 'project': return f.projectName;
      case 'owner': return <OwnerChip owner={f.owner} />;
      case 'stage': return f.stageLabel;
      case 'progress': return f.progress;
      case 'checks': {
        if (!f.checks) return null;
        const c = f.checks;
        const dot = <span className={`ft-dot ${c.state}`} aria-hidden />;
        const label = `Checks: ${c.text}`;
        return c.url
          ? <a className="ft-chk" href={c.url} target="_blank" rel="noreferrer" title={c.detail} aria-label={`${label}. ${c.detail}`} onClick={(e) => e.stopPropagation()}>{dot}<span className="ft-chk-t">{c.text}</span></a>
          : <span className="ft-chk" title={c.detail} aria-label={`${label}. ${c.detail}`}>{dot}<span className="ft-chk-t">{c.text}</span></span>;
      }
      case 'updated': return updatedLine({ updatedAt: f.updatedAt } as Task);
      case 'links': return f.links?.map((l) => <a key={l.href} className="bd-chip link" href={l.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{l.label}</a>);
      default: return null;
    }
  };
  const body = (r: TableRow, k: ColumnKey): ReactNode => {
    const t = r.task;
    switch (k) {
      case 'select': return r.select;
      case 'task': return <><span className="ref tnum">{t.ref}</span> {title(t)} {r.titleExtra}{chipUnder(t)}{r.actions && <div className="bd-rowact" onClick={(e) => e.stopPropagation()}>{r.actions}</div>}</>;
      case 'project': return t.projectName;
      case 'owner': return <OwnerChip owner={t.owner} />;
      case 'feature': {
        const f = featureCellOf(t);
        if (!f) return null;
        return onOpenFeature
          ? <button type="button" className="tm-feat link" onClick={(e) => { e.stopPropagation(); onOpenFeature(f.id); }}>{f.label}</button>
          : f.label;
      }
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
    <div className="bd-tablewrap">
    <table className="bd-table">
      <thead><tr>{columns.map((k) => <th key={k} className={COLUMN_HEAD[k].cls} {...(k === 'select' ? { 'aria-label': 'Select' } : {})}>{COLUMN_HEAD[k].label}</th>)}</tr></thead>
      <tbody>
        {before}
        {rows.map((r) => isFeatureRow(r) ? (
          <tr key={`f${r.feature.id}`} id={`feature-${r.feature.id}`} data-tour={r.first ? 'feature' : undefined} className={`click${r.flash ? ' flash' : ''}${r.grey ? ' grey' : ''}`} tabIndex={0}
            onClick={(e) => { if (rowTapOpens(e.target as HTMLElement)) onOpenFeatureRow?.(r.feature.id); }}
            onKeyDown={(e) => { if (e.target === e.currentTarget && rowKeyOpens(e.key)) { e.preventDefault(); onOpenFeatureRow?.(r.feature.id); } }}>
            {columns.map((k) => <td key={k} className={cls(k)}>{featureBody(r.feature, k)}</td>)}
          </tr>
        ) : (
          <tr key={r.task.id} id={`task-${r.task.id}`} data-tour={r.first ? 'task' : undefined} className={`click${r.flash ? ' flash' : ''}${r.grey ? ' grey' : ''}`} aria-busy={r.busy || undefined} tabIndex={0}
            onClick={(e) => { if (rowTapOpens(e.target as HTMLElement)) onOpen(r.task); }}
            onKeyDown={(e) => { if (e.target === e.currentTarget && rowKeyOpens(e.key)) { e.preventDefault(); onOpen(r.task); } }}>
            {columns.map((k) => <td key={k} className={cls(k)}>{body(r, k)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}
