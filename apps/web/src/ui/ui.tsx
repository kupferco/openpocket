import { useEffect, useRef, useState, type ReactNode } from 'react';
import { guardAction } from './action';
// People are looked up through a resolver the host registers (the mock registers its fake people).
export type Who = { name: string; color: string };
let resolvePerson: (id: string) => Who = (id) => ({ name: id, color: '#6d6b66' });
export function setPersonResolver(fn: (id: string) => Who) { resolvePerson = fn; }

export function useMobile(): boolean { return useMaxWidth(700); }
// True while the window is at most `px` wide (the layouts that cannot squeeze further flip at their own width).
export function useMaxWidth(px: number): boolean {
  const q = `(max-width: ${px}px)`;
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return m;
}

// The small design system (tasks 472, 499). Every screen uses only these.

const PATHS: Record<string, string> = {
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20a8 8 0 0 1 16 0',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  swap: 'M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  out: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  back: 'M15 5l-7 7 7 7',
  x: 'M6 6l12 12M18 6L6 18',
  alert: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5v5M12 16h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13a7.5 7.5 0 0 0 0-2l2-1.5-2-3.5-2.3 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4L10.6 6a7.5 7.5 0 0 0-1.7 1l-2.3-1-2 3.5 2 1.5a7.5 7.5 0 0 0 0 2l-2 1.5 2 3.5 2.3-1a7.5 7.5 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 1.7-1l2.3 1 2-3.5z',
  board: 'M4 5h5v14H4zM10.5 5h4v9h-4zM16 5h4v6h-4z',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  chev: 'M9 5l7 7-7 7',
  down: 'M6 9l6 6 6-6',
  send: 'M4 12l16-8-6 16-3-7z',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0',
  chart: 'M5 20V10M12 20V4M19 20v-7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  cog: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
  folder: 'M3 6h6l2 2h10v11H3z',
  upload: 'M12 16V5M7 9l5-5 5 5M5 20h14',
  archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4',
  restore: 'M4 12a8 8 0 1 0 3-6.2M4 4v4h4',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  link: 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
  pr: 'M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 8v8M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 16V9a3 3 0 0 0-3-3h-3',
  log: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3',
  github: 'M9 19c-4 1.5-4-2-6-2m12 4v-3.5a3 3 0 0 0-.8-2.3c2.700-.3 5.500-1.300 5.500-6a4.600 4.600 0 0 0-1.300-3.200 4.300 4.300 0 0 0-.1-3.200s-1-.3-3.300 1.300a11.400 11.400 0 0 0-6 0C6.700 2.700 5.700 3 5.700 3a4.300 4.300 0 0 0-.1 3.200A4.600 4.600 0 0 0 4.300 9.500c0 4.600 2.800 5.700 5.500 6A3 3 0 0 0 9 17.800V21',
};
export function Icon({ n, size = 16 }: { n: string; size?: number }) {
  return <svg className="tm-ic" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[n]} /></svg>;
}

export function IconBtn({ n, tip, onClick, danger, on, tour }: { n: string; tip: string; onClick?: () => void; danger?: boolean; on?: boolean; tour?: string }) {
  return (
    <button type="button" className={`tm-ib${danger ? ' bad' : ''}${on ? ' on' : ''}`} aria-label={tip} data-tip={tip} data-tour={tour} onClick={(e) => { e.stopPropagation(); onClick?.(); }}>
      <Icon n={n} />
    </button>
  );
}

// A floating notice (OP #577): a compact rounded bar, full width minus margins on phones, centred and at most 520px on desktop.
// The text wraps; the close button dismisses it. `error` uses role alert, everything else role status.
export function Toast({ children, tone = 'info', onClose, action }: { children: ReactNode; tone?: 'info' | 'error'; onClose?: () => void; action?: ReactNode }) {
  return (
    <div className={`tm-toast${tone === 'error' ? ' bad' : ''}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon n={tone === 'error' ? 'alert' : 'info'} size={16} />
      <span className="tm-toast-t">{children}</span>
      {action}
      {onClose && <IconBtn n="x" tip="Dismiss" onClick={onClose} />}
    </div>
  );
}

export function Btn({ children, primary, danger, small, icon, onClick, disabled, tour, title }: { children: ReactNode; primary?: boolean; danger?: boolean; small?: boolean; icon?: string; onClick?: () => unknown; disabled?: boolean; tour?: string; title?: string }) {
  const { busy, error, click } = useAction(onClick);
  return (
    <>
      <button type="button" className={`tm-btn${primary ? ' p' : ''}${danger ? ' bad' : ''}${small ? ' sm' : ''}${busy ? ' busy' : ''}`} disabled={disabled || busy} aria-busy={busy || undefined} onClick={click} data-tour={tour} title={title}>
        {busy ? <span className="tm-spin" aria-hidden="true" /> : icon && <Icon n={icon} />}{children}
      </button>
      {error && <span className="tm-btn-err" role="alert">{error}</span>}
    </>
  );
}

/** The shared click behaviour: busy while a returned promise runs, ignores clicks meanwhile, keeps a plain error. */
export function useAction(fn: (() => unknown) | undefined) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef(fn);
  ref.current = fn;
  const guard = useRef<(() => void) | null>(null);
  if (!guard.current) guard.current = guardAction(() => ref.current?.(), { busy: setBusy, error: setError });
  return { busy, error, click: guard.current };
}

// A small read-only label chip (OP #528): an optional icon, the text, a tooltip. `live` adds the pulsing "running" dot.
export function Chip({ children, icon, tip, live, className = '' }: { children: ReactNode; icon?: string; tip?: string; live?: boolean; className?: string }) {
  return (
    <span className={`tm-chip-s${live ? ' live' : ''}${className ? ` ${className}` : ''}`} title={tip}>
      {live && <span className="dot" aria-hidden="true" />}{icon && <Icon n={icon} size={12} />}{children}
    </span>
  );
}

export function Avatar({ id, size = 'm', tip }: { id: string; size?: 's' | 'm' | 'l'; tip?: string }) {
  const p = resolvePerson(id);
  return <span className={`tm-av ${size}`} style={{ background: p.color }} data-tip={tip ?? p.name} aria-label={tip ?? p.name}>{id === 'AG' ? '✦' : id}</span>;
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => unknown; label: string; disabled?: boolean }) {
  const { busy, error, click } = useAction(() => onChange(!on));
  return <><button type="button" role="switch" aria-checked={on} aria-busy={busy || undefined} aria-label={label} disabled={disabled || busy} className={`tm-sw${on ? ' on' : ''}${busy ? ' busy' : ''}`} onClick={click}><i />{busy && <span className="tm-spin" aria-hidden="true" />}</button>{error && <span className="tm-btn-err" role="alert">{error}</span>}</>;
}

export function Check({ checked, onChange, label, partial }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; partial?: boolean }) {
  return (
    <label className="tm-cb">
      <input type="checkbox" checked={checked} ref={(el) => { if (el) el.indeterminate = !!partial && !checked; }} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Radio({ checked, onChange, label, name }: { checked: boolean; onChange: () => void; label: ReactNode; name: string }) {
  // onClick as well as onChange, so choosing the option that is already selected can still act (open its dialog).
  return (
    <label className="tm-rd">
      <input type="radio" name={name} checked={checked} onChange={onChange} onClick={() => { if (checked) onChange(); }} />
      <span>{label}</span>
    </label>
  );
}

export function Lock({ children }: { children: ReactNode }) {
  return <span className="tm-lockline"><Icon n="lock" size={13} />{children}</span>;
}

// Click a value to edit it, Enter or leaving the field saves, Escape undoes. No buttons. The saved check has reserved room, so nothing moves.
export function Inline({ value, onSave, placeholder, label, type = 'text', mono, area }: { value: string; onSave: (v: string) => void; placeholder?: string; label: string; type?: string; mono?: boolean; area?: boolean }) {
  const [edit, setEdit] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    setEdit(false);
    if (draft.trim() !== value) {
      onSave(draft.trim());
      setSaved(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaved(false), 1500);
    }
  };
  const cls = `tm-inl${mono ? ' mono' : ''}${area ? ' area' : ''}`;
  return (
    <span className={cls}>
      {edit ? (
        area ? (
          <textarea autoFocus aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Escape') { setDraft(value); setEdit(false); } }} />
        ) : (
          <input autoFocus aria-label={label} type={type} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
            onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setDraft(value); setEdit(false); } }} />
        )
      ) : (
        <button type="button" className="tm-inl-v" aria-label={`Edit ${label}`} onClick={() => setEdit(true)}>
          {value || <span className="ph">{placeholder ?? 'Add'}</span>}
        </button>
      )}
      <span className={`tm-saved${saved ? ' on' : ''}`} aria-live="polite"><Icon n="check" size={13} />{saved ? 'Saved' : ''}</span>
    </span>
  );
}

export function Tabs({ tabs, tab, onTab }: { tabs: string[]; tab: string; onTab: (t: string) => void }) {
  return (
    <div className="tm-tabs" role="tablist">
      {tabs.map((t) => <button key={t} type="button" role="tab" aria-selected={t === tab} className={t === tab ? 'on' : ''} onClick={() => onTab(t)}>{t}</button>)}
    </div>
  );
}

// A row of a setting: label and help on the left, the control on the right, in a fixed grid.
export function Setting({ label, help, children, locked }: { label: string; help?: ReactNode; children: ReactNode; locked?: string }) {
  return (
    <div className="tm-setting">
      <div className="tm-st-l"><b>{label}</b>{help && <span>{help}</span>}{locked && <Lock>{locked}</Lock>}</div>
      <div className="tm-st-c">{children}</div>
    </div>
  );
}

export type Col<T> = { label: string; render: (r: T) => ReactNode; w?: string; primary?: boolean; act?: boolean; hideLabel?: boolean };
// Desktop: a fixed-layout table. 375 px: every row is a stacked card with its own labels.
export function Table<T>({ cols, rows, id, onRow, selected }: { cols: Col<T>[]; rows: T[]; id: (r: T) => string; onRow?: (r: T) => void; selected?: string }) {
  return (
    <table className="tm-table">
      <colgroup>{cols.map((c, i) => <col key={i} style={{ width: c.w }} />)}</colgroup>
      <thead><tr>{cols.map((c, i) => <th key={i} className={c.act ? 'act' : ''}>{c.act ? <span className="sr">{c.label}</span> : c.label}</th>)}</tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={id(r)} className={`${onRow ? 'click' : ''}${selected === id(r) ? ' sel' : ''}`} onClick={() => onRow?.(r)}>
            {cols.map((c, i) => <td key={i} data-label={c.hideLabel || c.primary || c.act ? '' : c.label} className={`${c.primary ? 'pri' : ''}${c.act ? ' act' : ''}`}>{c.render(r)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text: string; action?: ReactNode }) {
  return <div className="tm-empty"><span><Icon n={icon} size={20} /></span><b>{title}</b><p>{text}</p>{action}</div>;
}

// One modal for everything: same width, title and X, optional tabs, fixed height from the top, the body scrolls. No footer.
export function Modal({ title, titleNode, eyebrow, onClose, tabs, tab, onTab, children }: { title: string; /** Replaces the plain title text, e.g. an inline rename. */ titleNode?: ReactNode; eyebrow?: ReactNode; onClose: () => void; tabs?: string[]; tab?: string; onTab?: (t: string) => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const mobile = useMobile();
  if (mobile) {
    return (
      <div className="tm-scrim full">
        <div className="tm-modal" role="dialog" aria-modal="true" aria-label={title}>
          <button type="button" className="tm-backbtn" onClick={onClose}><Icon n="back" size={20} />Back</button>
          <div className="tm-heading">{eyebrow && <small className="tm-eyebrow">{eyebrow}</small>}<h1 className="tm-large">{titleNode ?? title}</h1></div>
          {tabs && tab && onTab && <Tabs tabs={tabs} tab={tab} onTab={onTab} />}
          <div className="tm-mbody">{children}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="tm-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="tm-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header><div className="tm-heading">{eyebrow && <small className="tm-eyebrow">{eyebrow}</small>}<h2>{titleNode ?? title}</h2></div><IconBtn n="x" tip="Close" onClick={onClose} /></header>
        {tabs && tab && onTab && <Tabs tabs={tabs} tab={tab} onTab={onTab} />}
        <div className="tm-mbody">{children}</div>
      </div>
    </div>
  );
}

// A popover or, on a phone, a bottom sheet: the same content. Closes on outside click and Escape.
export function Pop({ onClose, children, className = '', sheet }: { onClose: () => void; children: ReactNode; className?: string; sheet?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <>
      <div className={`tm-back${sheet ? ' sheet' : ''}`} onMouseDown={onClose} />
      <div className={`tm-pop${sheet ? ' sheet' : ''} ${className}`} role="menu">{sheet && <i className="tm-grab" />}{children}</div>
    </>
  );
}
// Height + fade animation; content stays mounted so it can animate both ways.
export function Slide({ open, children }: { open: boolean; children: ReactNode }) {
  return <div className={`tm-collapse${open ? ' open' : ''}`} aria-hidden={!open} {...(open ? {} : { inert: '' as never })}><div>{children}</div></div>;
}

export function MenuItem({ icon, children, onClick, danger, trail, tour }: { icon?: string; children: ReactNode; onClick?: () => void; danger?: boolean; trail?: ReactNode; tour?: string }) {
  return <button type="button" role="menuitem" className={`tm-mi${danger ? ' bad' : ''}`} onClick={onClick} data-tour={tour}>{icon && <Icon n={icon} />}<span>{children}</span>{trail}</button>;
}

// `filters` sit next to the crumb and `action` before the theme switch (task 540: Project and Type filters, New task).
export function TopBar({ crumb, dark, onTheme, onHome, avatar, filters, action, usage, wide }: { crumb: ReactNode; usage?: ReactNode; dark: boolean; onTheme: () => void; onHome: () => void; avatar: ReactNode; filters?: ReactNode; action?: ReactNode; wide?: boolean }) {
  return (
    <div className="tm-top">
      <div className={`tm-wrap tm-top-in${wide ? ' bwide' : ''}`}>
        <button type="button" className="tm-crumb" onClick={onHome}><b>OpenPocket</b><span className="sep">·</span><span className="org">{crumb}</span></button>
        {filters && <div className="tm-top-f">{filters}</div>}
        <div className="tm-top-r">
          {action}
          {usage}
          <IconBtn n={dark ? 'sun' : 'moon'} tip={dark ? 'Switch to light' : 'Switch to dark'} onClick={onTheme} />
          {avatar}
        </div>
      </div>
    </div>
  );
}

// iPhone-Settings style lists (also used on desktop in the design system): a grey header, a rounded inset group, a grey hint below.
export function Group({ title, hint, children }: { title?: string; hint?: ReactNode; children: ReactNode }) {
  return <section className="tm-group">{title && <h3>{title}</h3>}<div className="tm-gl">{children}</div>{hint && <p className="tm-hint">{hint}</p>}</section>;
}
export function Row({ icon, label, sub, value, onClick, chevron = true, trail, danger }: { icon?: string; label: ReactNode; sub?: ReactNode; value?: ReactNode; onClick?: () => void; chevron?: boolean; trail?: ReactNode; danger?: boolean }) {
  const inner = (
    <>
      {icon && <span className="tm-rico"><Icon n={icon} size={16} /></span>}
      <span className="tm-rl"><b>{label}</b>{sub && <small>{sub}</small>}</span>
      {value !== undefined && <span className="tm-rv">{value}</span>}
      {trail}
      {onClick && chevron && <Icon n="chev" size={16} />}
    </>
  );
  return onClick
    ? <button type="button" className={`tm-row${danger ? ' bad' : ''}`} onClick={onClick}>{inner}</button>
    : <div className={`tm-row static${danger ? ' bad' : ''}`}>{inner}</div>;
}
// A bottom drawer with a grab handle, for small settings.
export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <>
      <div className="tm-back sheet" onMouseDown={onClose} />
      <div className="tm-pop sheet tm-drawer" role="dialog" aria-label={title}><i className="tm-grab" /><h2>{title}</h2><div className="tm-dbody">{children}</div></div>
    </>
  );
}
// Danger zone: a red-outlined group at the bottom of a settings page or modal. Each row is a title, a sentence and one button.
export function DangerZone({ title = 'Danger zone', children }: { title?: string; children: ReactNode }) {
  return <section className="tm-dz" aria-label={title}><h3>{title}</h3><div>{children}</div></section>;
}
export function DangerRow({ title, text, action }: { title: string; text: ReactNode; action: ReactNode }) {
  return <div className="tm-dzr"><span><b>{title}</b><small>{text}</small></span>{action}</div>;
}
// A page that pushes in sideways: back chevron top left, large title.
export function Page({ title, onBack, children, backLabel = 'Back', narrow }: { title: string; onBack?: () => void; children: ReactNode; backLabel?: string; narrow?: boolean }) {
  return (
    <div className={`tm-page${narrow ? ' tm-narrow' : ''}`}>
      {onBack && <button type="button" className="tm-backbtn" onClick={onBack}><Icon n="back" size={20} />{backLabel}</button>}
      <h1 className="tm-large">{title}</h1>
      {children}
    </div>
  );
}

export type Item = { id: string; label: string; sub?: string; icon?: string; value?: string; toggle?: { on: boolean; set: (v: boolean) => void }; control?: ReactNode; drawer?: ReactNode; locked?: string };
// One list of settings, two looks: desktop rows with the control in place, phone rows that open a drawer (toggles stay in the row).
export function SettingsList({ groups }: { groups: { title?: string; hint?: ReactNode; items: Item[] }[] }) {
  const mobile = useMobile();
  const [open, setOpen] = useState<string | null>(null);
  const cur = groups.flatMap((g) => g.items).find((i) => i.id === open);
  return (
    <>
      {groups.map((g, i) => (
        <Group key={i} title={g.title} hint={g.hint}>
          {g.items.map((it) => mobile ? (
            <Row key={it.id} icon={it.icon} label={it.label} sub={it.locked ?? it.sub} value={it.toggle ? undefined : it.value}
              trail={it.toggle ? <Toggle on={it.toggle.on} onChange={it.toggle.set} label={it.label} /> : undefined}
              chevron={!it.toggle} onClick={it.toggle ? undefined : () => setOpen(it.id)} />
          ) : (
            <Setting key={it.id} label={it.label} help={it.sub} locked={it.locked}>
              {it.toggle ? <Toggle on={it.toggle.on} onChange={it.toggle.set} label={it.label} /> : it.control}
            </Setting>
          ))}
        </Group>
      ))}
      {cur && <Drawer title={cur.label} onClose={() => setOpen(null)}>{cur.drawer ?? cur.control}</Drawer>}
    </>
  );
}

// A section that is closed until opened: for long, secondary content.
export function Collapse({ title, meta, children }: { title: string; meta?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const toggle = () => {
    // Hold the scroll container still while the height animates, so no scrollbar flashes.
    const sc = ref.current?.closest<HTMLElement>('.tm-mbody');
    if (sc) { sc.style.overflowY = 'hidden'; window.setTimeout(() => { sc.style.overflowY = ''; }, 260); }
    setOpen(!open);
  };
  return (
    <section ref={ref} className={`tm-col${open ? ' open' : ''}`}>
      <button type="button" className="tm-col-h" aria-expanded={open} onClick={toggle}><Icon n="chev" size={14} /><b>{title}</b>{meta && <small>{meta}</small>}</button>
      <div className="tm-col-w"><div className="tm-col-i"><div className="tm-col-b">{children}</div></div></div>
    </section>
  );
}

// A page that slides in from the right on a phone and slides back out to the right.
export function Push({ children, onClosed }: { children: (back: () => void) => ReactNode; onClosed: () => void }) {
  const [out, setOut] = useState(false);
  const back = () => { setOut(true); window.setTimeout(onClosed, 260); };
  return <div className={`tm-push${out ? ' out' : ''}`}>{children(back)}</div>;
}

// Tooltips show after a hover delay (CSS); once one has shown, a neighbour shows at once (class tip-warm).
export function useTipWarm(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current; if (!el) return;
    let timer: number | undefined; let shown: number | undefined;
    const over = (e: MouseEvent) => {
      const t = (e.target as HTMLElement).closest('[data-tip]');
      window.clearTimeout(shown);
      if (t) { shown = window.setTimeout(() => { el.classList.add('tip-warm'); }, 500); window.clearTimeout(timer); }
      else { window.clearTimeout(timer); timer = window.setTimeout(() => el.classList.remove('tip-warm'), 300); }
    };
    el.addEventListener('mouseover', over);
    return () => { el.removeEventListener('mouseover', over); window.clearTimeout(timer); window.clearTimeout(shown); };
  }, [ref]);
}
