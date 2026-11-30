// Pull requests opened outside OpenPocket (OP #582): shown in Needs action next to the tasks, never a tab of their own.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type UntrackedPr } from './api';
import { ago } from './tasks';
import { useVisiblePoll } from './live';
import { Btn, Modal } from './ui/ui';
import { untrackedChips, cannotTrack } from '../../api/src/untrackedrows';

export const UNTRACKED_LABEL = 'Taskless PR';

/** The list, kept current: read on mount, on focus and by the poll; `reload` after an action. */
export function useUntracked(): { rows: UntrackedPr[]; reload: () => Promise<void>; error: string | null } {
  const [rows, setRows] = useState<UntrackedPr[]>([]);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const reload = useCallback(async () => {
    try {
      const r = await api.untracked();
      if (alive.current) { setRows(r); setError(null); }
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    }
  }, []);
  useEffect(() => void reload(), [reload]);
  useVisiblePoll(() => void reload(), 30_000);
  return { rows, reload, error };
}

export const matchesUntrackedSearch = (r: UntrackedPr, q: string): boolean => {
  const s = q.trim().toLowerCase().replace(/^#/, '');
  if (!s) return true;
  return [String(r.number), r.title, r.projectName, r.branch, r.author].some((x) => x.toLowerCase().includes(s));
};

type Handlers = { onChanged: (text: string) => void; onError: (m: string) => void };

function meta(r: UntrackedPr): string {
  return [r.branch, `opened ${ago(r.openedAt)}`, r.files != null ? `${r.files} file${r.files === 1 ? '' : 's'} changed` : null].filter(Boolean).join(' · ');
}

function Tags({ r }: { r: UntrackedPr }) {
  const chips = untrackedChips(r);
  if (!chips.length) return null;
  return <span className="bd-chips">{chips.map((c) => <span key={c} className="bd-chip">{c}</span>)}</span>;
}

const GitHubLink = ({ r }: { r: UntrackedPr }) => (
  <a className="bd-chip link bd-review" href={r.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>Open on GitHub</a>
);

const checksLine = (r: UntrackedPr): string => {
  const c = r.checks === 'passing' ? 'Checks passed' : r.checks === 'failing' ? 'Checks failed' : r.checks === 'running' ? 'Checks running' : 'Checks: not reported by GitHub';
  return r.conflicts ? `${c} · Merge conflict with main` : r.conflicts === false ? `${c} · No merge conflict` : c;
};

/** The modal: what the PR is, Create task (with an optional first instruction) and, quietly, Close PR (the note is posted on the pull request). */
function PrModal({ r, onClose, onChanged, onError }: { r: UntrackedPr; onClose: () => void } & Handlers) {
  const [busy, setBusy] = useState<'track' | 'close' | null>(null);
  const [note, setNote] = useState('');
  const [previewMsg, setPreviewMsg] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const blocked = cannotTrack(r);
  const run = async (what: 'track' | 'close') => {
    setBusy(what);
    try {
      const out = what === 'track' ? await api.trackUntracked(r.id, note.trim() || undefined) : await api.closeUntracked(r.id, note.trim() || undefined);
      onClose();
      onChanged(out.text);
    } catch (e) {
      onError(`PR #${r.number}: ${(e as Error).message}`);
      setBusy(null);
    }
  };
  // Quick preview opens the PR's preview if one is known; otherwise says why, right here.
  const quickPreview = async () => {
    setLooking(true);
    setPreviewMsg(null);
    try {
      const p = await api.untrackedPreview(r.id);
      if (p.url) window.open(p.url, '_blank', 'noopener,noreferrer');
      else setPreviewMsg(p.reason ?? 'This pull request has no preview.');
    } catch (e) {
      setPreviewMsg((e as Error).message);
    } finally {
      setLooking(false);
    }
  };
  return (
    <Modal title={r.title} eyebrow={`${UNTRACKED_LABEL} · PR #${r.number}`} onClose={onClose}>
      <div className="untracked-modal" data-untracked-modal={r.number}>
        <dl className="untracked-facts">
          <dt>Pull request</dt><dd>#{r.number} {r.title}</dd>
          <dt>Project</dt><dd>{r.projectName}</dd>
          <dt>Branch</dt><dd>{r.branch}</dd>
          <dt>Opened</dt><dd>{ago(r.openedAt)}{r.author ? ` by ${r.author}` : ''}</dd>
          <dt>Files changed</dt><dd>{r.files != null ? r.files : 'Not known yet'}</dd>
        </dl>
        <Tags r={r} />
        <p className="untracked-checks" data-untracked-checks={r.checks ?? 'unknown'}>{checksLine(r)}</p>
        <label className="untracked-note">
          <span>Note (optional)</span>
          <textarea aria-label="Note (optional)" value={note} placeholder="Create task: the first instruction for the task. Close PR: posted on the pull request." onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="untracked-actions">
          <Btn primary disabled={busy !== null || blocked !== null} title={blocked ?? undefined} onClick={() => void run('track')}>{busy === 'track' ? 'Creating…' : 'Create task'}</Btn>
          <Btn disabled={busy !== null} onClick={() => void run('close')}>{busy === 'close' ? 'Closing…' : 'Close PR'}</Btn>
        </div>
        {blocked && <p className="muted">{blocked}</p>}
        <div className="untracked-actions">
          <Btn small disabled={looking} onClick={() => void quickPreview()}>{looking ? 'Looking…' : 'Quick preview'}</Btn>
          <GitHubLink r={r} />
        </div>
        {previewMsg && <p className="muted" role="status" data-quick-preview-reason>{previewMsg}</p>}
      </div>
    </Modal>
  );
}

const keyOpen = (open: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };

/** Card (board column) or compact row (phone list). The whole thing opens the modal. */
function Item({ r, variant, onChanged, onError }: { r: UntrackedPr; variant: 'card' | 'row' } & Handlers) {
  const [open, setOpen] = useState(false);
  const show = () => setOpen(true);
  return (
    <>
      <article className={`${variant === 'card' ? 'bd-card' : 'bd-row'} untracked`} data-untracked={r.number} role="button" tabIndex={0} aria-label={`Open taskless pull request #${r.number}`} onClick={show} onKeyDown={keyOpen(show)}>
        <div className="bd-t">
          <span className="ref tnum">PR #{r.number}</span>
          <span className="ttitle">{r.title}</span>
        </div>
        <div className="bd-status"><span className="bd-sline">{r.projectName} · {meta(r)}</span></div>
        <div className="bd-chips">
          <span className="bd-chip bd-type">{UNTRACKED_LABEL}</span>
          {untrackedChips(r).map((c) => <span key={c} className="bd-chip">{c}</span>)}
          <GitHubLink r={r} />
        </div>
      </article>
      {open && <PrModal r={r} onClose={() => setOpen(false)} onChanged={onChanged} onError={onError} />}
    </>
  );
}

/** One row of the desktop table, in the same columns as the tasks. */
function TableRow({ r, selecting, showStage, onChanged, onError }: { r: UntrackedPr; selecting: boolean; showStage: boolean } & Handlers) {
  const [open, setOpen] = useState(false);
  const show = () => setOpen(true);
  return (
    <>
      <tr className="untracked" data-untracked={r.number} tabIndex={0} aria-label={`Open taskless pull request #${r.number}`} onClick={show} onKeyDown={keyOpen(show)}>
        {selecting && <td />}
        <td><span className="ref tnum">PR #{r.number}</span> <span className="ttitle">{r.title}</span></td>
        <td className="c-proj">{r.projectName}</td>
        {showStage && <td>Needs action</td>}
        <td><Tags r={r} /><span className="bd-sline muted">{meta(r)}</span></td>
        <td className="muted">{ago(r.openedAt)}</td>
        <td />
        <td className="c-type"><span className="bd-chip bd-type">{UNTRACKED_LABEL}</span></td>
        <td><GitHubLink r={r} /></td>
      </tr>
      {open && <PrModal r={r} onClose={() => setOpen(false)} onChanged={onChanged} onError={onError} />}
    </>
  );
}

export function UntrackedTableRows({ rows, selecting, showStage, onChanged, onError }: { rows: UntrackedPr[]; selecting: boolean; showStage: boolean } & Handlers) {
  return <>{rows.map((r) => <TableRow key={r.id} r={r} selecting={selecting} showStage={showStage} onChanged={onChanged} onError={onError} />)}</>;
}

/** Taskless pull requests, as cards (board column) or rows (phone list). */
export function UntrackedItems({ rows, variant, onChanged, onError }: { rows: UntrackedPr[]; variant: 'card' | 'row' } & Handlers) {
  if (!rows.length) return null;
  return <div className="untracked-list" aria-label="Taskless pull requests">{rows.map((r) => <Item key={r.id} r={r} variant={variant} onChanged={onChanged} onError={onError} />)}</div>;
}
