// One inline rename for tasks and features (OP #702). Same engine everywhere: the task window, the feature page and both tables.
// Click the title or the pencil in the window (lists show no pencil, OP #784), type, Enter saves, Escape cancels.
// The rule (trim, not empty, 120 characters) is the server's `checkTitle`, shared so the box says no before the call does.
import { useRef, useState, type ReactNode } from 'react';
import { checkTitle, MAX_TITLE } from '../../api/src/rename';
import { api } from './api';
import { Icon } from './ui/ui';
import { titleEditableIn, type TitlePlace } from './tasktablerules';

export const renameApi = {
  task: (id: number) => (title: string) => api.renameTask(id, title),
  feature: (id: number) => (title: string) => api.renameFeature(id, title),
};

export function RenameTitle({ place, value, what, save, children, clickToEdit, onSaved, className }: {
  /** Where the title is shown; `titleEditableIn(place)` decides whether it can be renamed (OP #784). */
  place: TitlePlace;
  value: string;
  /** Names the thing for screen readers: "OP-12" or "OP-F31". */
  what: string;
  save: (title: string) => Promise<{ text: string }>;
  /** The title as shown when not editing. */
  children: ReactNode;
  /** Click on the title itself starts editing (task window, feature page). In tables the click opens the row, so only the pencil edits. */
  clickToEdit?: boolean;
  onSaved?: (message: string) => void;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const done = useRef(false);

  const start = (e: { stopPropagation: () => void }) => { e.stopPropagation(); done.current = false; setDraft(value); setErr(null); setEditing(true); };
  const cancel = () => { done.current = true; setEditing(false); setErr(null); };
  const commit = async () => {
    if (done.current || busy) return;
    const c = checkTitle(draft);
    if (!c.ok) return setErr(c.error);
    if (c.title === value) return cancel();
    setBusy(true);
    try {
      const r = await save(c.title);
      done.current = true;
      setEditing(false);
      onSaved?.(r.text);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!titleEditableIn(place)) return <>{children}</>;
  if (editing) {
    return (
      <span className={`rn-edit${className ? ` ${className}` : ''}`} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="rn-input"
          autoFocus
          value={draft}
          maxLength={MAX_TITLE + 40}
          disabled={busy}
          aria-label={`New name for ${what}`}
          aria-invalid={err ? true : undefined}
          onChange={(e) => { setDraft(e.target.value); setErr(null); }}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => { if (!busy) cancel(); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); void commit(); }
            else if (e.key === 'Escape') { e.preventDefault(); e.nativeEvent.stopPropagation(); cancel(); }
          }}
        />
        {err && <small className="rn-err" role="alert">{err}</small>}
      </span>
    );
  }
  return (
    <span className={`rn${className ? ` ${className}` : ''}`}>
      {clickToEdit
        ? <span className="rn-click" role="button" tabIndex={0} title="Click to rename" onClick={start} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(e); } }}>{children}</span>
        : children}
      <button type="button" className="rn-pen" aria-label={`Rename ${what}`} title="Rename" onMouseDown={(e) => e.preventDefault()} onClick={start}><Icon n="edit" size={14} /></button>
    </span>
  );
}
