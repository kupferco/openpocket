// Features UI (OP #558, plan #554 part 4): the Features tab, the feature screen, the reason sheet, New feature, Add task, and the
// feature picker and selector used by New task and the task drawer. The UI says Feature; the code and tables say release.
// Built only from ui/ui.tsx. The sketch wins over the plan's written UI section (feature screen sketch N7FaN1zgCbVq).
import { useGithubSync } from './githubsync';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ownerMatches, showOwners, ownersIn, type Owner, type OwnerFilter } from '../../api/src/owners';
import { api, type FeatureDetail, type FeatureTaskView, type FeatureView, type Project, type Task, type TaskFeature } from './api';
import type { GoingOutAction, GoingOutBox } from '../../api/src/featurepage';
import { OwnerChip, ShowOwners, TableChips, TaskTable, type TableRow, type FeatureTableRow } from './TaskTable';
import { featureOutcome } from '../../api/src/taskrules';
import { statusLink } from '../../api/src/statuslink';
import { FEATURE_ARCHIVE_NOTE, FEATURE_LIST_SCOPES, type FeatureScope, defaultFeatureChip, featureChipCounts, featureProgressLabel, featureRowsFor, featureScopeCounts, featureStatus, featuresInScope, featureClashNotice } from './featurelistrules';
import { FEATURE_COLUMNS, ROW_TYPES, withOwnerColumn, chipCounts, rowsFor, type TableChip } from './tasktablerules';
import { FEATURE_STAGES, type FeatureStageKey } from '../../api/src/featureruns';
import { ago, featureStageKey, approveOutcome, type ApproveResult } from './tasks';
import { POLL_BUSY_MS, updatedAgo, useLive, useTick, useVisiblePoll } from './live';
import { moveTargets, moveNote, APPROVE_INTO_FEATURE_LABEL, PREVIEW_TOGGLE_LABEL, previewToggleSub, type TaskFeatureInfo } from '../../api/src/taskrules';
import { Btn, Chip, Empty, Icon, MenuItem, Modal, Pop, Setting, Toggle } from './ui/ui';
import { moveLabel, overrideFor, type BoardPlace } from '../../api/src/featuremove';
import { featureMoves } from './featurelistrules';
import { IN_FEATURE_LABEL } from './tasks';
import { RenameTitle, renameApi } from './RenameTitle';
import { useViewParams } from './viewstate';
import './features.css';

export const NEW_FEATURE = -1;

/** Where the feature page and the task window send you: the one task window lives on the Tasks tab, a feature page on the Features tab. */
export const FeatureNav = createContext<{ openTask: (id: number) => void; openFeature: (id: number) => void }>({ openTask: () => undefined, openFeature: () => undefined });

/** The Feature filter above the task table: a multi-select, nothing ticked = every feature (and tasks in none). */
export function FeatureFilter({ project, value, onChange }: { project: number; value: number[]; onChange: (v: number[]) => void }) {
  const [items, setItems] = useState<FeatureView[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { void api.features(project || undefined).then(setItems, () => setItems([])); }, [project]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const picked = items.filter((f) => value.includes(f.id));
  const label = picked.length === 0 ? 'All' : picked.length === 1 ? picked[0]!.title : `${picked.length} selected`;
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="ft-filter" ref={box}>
      <button type="button" className={`ft-fbtn${picked.length ? ' act' : ''}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>Feature: {label} <Icon n="chev" size={12} /></button>
      {open && (
        <div className="ft-panel" role="listbox" aria-label="Feature" aria-multiselectable="true">
          {items.length === 0 && <p className="ft-note">No features yet.</p>}
          {items.map((f) => (
            <label key={f.id} className="ft-po"><input type="checkbox" checked={value.includes(f.id)} onChange={() => toggle(f.id)} /><span><b>{f.title}</b><small>{f.projectName} · {f.runsMachine === 'github' ? 'GitHub' : f.runsMachine === 'cloud' ? 'Cloud' : 'Local machine'}</small></span></label>
          ))}
          <div className="ft-pfoot"><button type="button" className="linkbtn" onClick={() => onChange(value.length ? [] : items.map((f) => f.id))}>{value.length ? 'Clear all' : 'Select all'}</button><button type="button" className="linkbtn" onClick={() => setOpen(false)}>Done</button></div>
        </div>
      )}
    </div>
  );
}

/** The reason sheet: every approve, reject, take out, Next and revert opens it. The reason is optional but always offered. */
export function ReasonSheet({ title, intro, confirm, danger, onConfirm, onClose }: {
  title: string; intro?: ReactNode; confirm: string; danger?: boolean; onConfirm: (reason: string) => Promise<void | string>; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try { const n = await onConfirm(reason.trim()); if (n) { setNotice(n); setBusy(false); } else onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  // OP #762: onConfirm may answer with a notice (nothing was done, work started): only OK is left, never the confirm button.
  if (notice) return (
    <div className="tm tm-layer">
      <Modal title={title} onClose={onClose}>
        <div className="ft-sheet">
          <p className="ft-note" role="status" data-testid="sheet-notice">{notice}</p>
          <div className="ft-actions"><Btn primary onClick={onClose}>OK</Btn></div>
        </div>
      </Modal>
    </div>
  );
  return (
    <div className="tm tm-layer">
      <Modal title={title} onClose={onClose}>
        <div className="ft-sheet">
          {intro && <p className="ft-note">{intro}</p>}
          <label className="ft-field">Reason (optional)
            <textarea rows={3} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} placeholder="Why? It is kept in the feature History." />
          </label>
          {err && <p className="ft-err" role="alert">{err}</p>}
          <div className="ft-actions">
            <Btn primary={!danger} danger={danger} disabled={busy} onClick={() => void go()}>{confirm}</Btn>
            <Btn disabled={busy} onClick={onClose}>Cancel</Btn>
          </div>
        </div>
      </Modal>
    </div>
  );
}

const STATE_TEXT: Record<FeatureTaskView['state'], string> = { waiting: 'Waiting for you', in_feature: IN_FEATURE_LABEL, rejected: 'Rejected', taken_out: 'Taken out' };

const FEATURE_CHIPS: TableChip[] = [{ key: 'all', label: 'All' }, ...FEATURE_STAGES];

/** The feature's tasks in the shared task table: this screen passes its own chips, columns and rows, and the table does the rest. */
function FeatureTasks({ f, tasks, onAct }: { f: FeatureDetail; tasks: Task[]; onAct: (t: FeatureTaskView, a: 'approve' | 'reject' | 'take_out' | 'put_back') => void }) {
  const nav = useContext(FeatureNav);
  const [stage, setStage] = useState<string>('all');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const all = f.tasks.flatMap((rt) => { const task = byId.get(rt.taskId); return task ? [{ rt, task, key: featureStageKey(task, rt.state) as string }] : []; });
  const shown = rowsFor(stage, all, (r) => r.key);
  const rows: TableRow[] = shown.map(({ rt, task }) => {
    const grey = rt.state === 'rejected' || rt.state === 'taken_out';
    return {
      task, grey, status: grey ? <Chip>{STATE_TEXT[rt.state]}</Chip> : undefined,
      actions: <>
        {rt.actions.includes('approve') && <Btn primary small onClick={() => onAct(rt, 'approve')}>{APPROVE_INTO_FEATURE_LABEL}</Btn>}
        {rt.actions.includes('reject') && <Btn small onClick={() => onAct(rt, 'reject')}>Reject</Btn>}
        {rt.actions.includes('take_out') && <Btn small danger onClick={() => onAct(rt, 'take_out')}>Take out</Btn>}
        {rt.actions.includes('put_back') && <Btn small onClick={() => onAct(rt, 'put_back')}>Put back in</Btn>}
      </>,
    };
  });
  return (
    <>
      <TableChips chips={chipCounts(FEATURE_CHIPS, all, (r) => r.key)} active={stage} onPick={setStage} label="Stage" />
      {rows.length === 0 ? <p className="ft-note">No tasks match. Pick another stage.</p> : <TaskTable columns={FEATURE_COLUMNS} rows={rows} onOpen={(t) => nav.openTask(t.id)} />}
    </>
  );
}

/** Runs with: one machine and one agent for the whole feature. Changing the agent never moves the machine. */
function RunsWithBox({ f, onChanged, onError }: { f: FeatureDetail; onChanged: () => void; onError: (m: string) => void }) {
  const r = f.runsWith;
  const set = (patch: { machine?: string; agent?: string }) => void api.setRunsWith(f.id, patch).then(onChanged, (e: Error) => onError(e.message));
  return (
    <section className="ft-box" aria-label="Runs with">
      <h3>Runs with</h3>
      <div className="ft-sec">Machine{r.inherited && <span className="ft-sub" data-inherited> · Project default: {r.machineLabel}</span>}</div>
      <div className="ft-seg" role="radiogroup" aria-label="Machine">
        {r.machines.map((m) => (
          <button key={m.key} type="button" role="radio" aria-checked={r.machine === m.key} className={`ft-opt${r.machine === m.key ? ' on' : ''}`} disabled={!!r.locked || !m.available} onClick={() => r.machine !== m.key && set({ machine: m.key })}>
            <span className="ft-rd" aria-hidden="true" /><span><b>{m.label}</b><small>{m.sub}</small></span>
          </button>
        ))}
      </div>
      <div className="ft-sec">Agent</div>
      <select className="ft-agent" aria-label="Agent" value={r.agent} disabled={!!r.locked} onChange={(e) => set({ agent: e.target.value })}>
        {r.agents.map((a) => <option key={a.id} value={a.id} disabled={!a.connected}>{a.label}{a.connected ? '' : ' (not connected yet)'}</option>)}
      </select>
      <div className="ft-sec">{PREVIEW_TOGGLE_LABEL}</div>
      <div className="ft-prevsw"><span>{previewToggleSub(r.previewPlace.where)}</span><Toggle on={r.previewPlace.where === 'cloud'} disabled={!r.machine.startsWith('machine:')} label="Preview in the cloud" onChange={(v) => api.setFeaturePreviewChoice(f.id, v ? 'cloud' : 'machine').then(onChanged)} /></div>
      <p className="ft-note">One machine and one agent for the whole feature. Every task, its checks and the feature preview run here.{r.locked && <> <b className="ft-lock">{r.locked}</b></>}</p>
    </section>
  );
}

const EVENT_TEXT: Record<string, string> = {
  task_approved: 'approved a task into the feature', task_rejected: 'rejected a task', task_taken_out: 'took a task out', task_put_back: 'put a task back in',
  task_added: 'added a task', task_removed: 'removed a task', merge_conflict: 'a merge conflict was sent to the resolver', qa_approved: 'QA approved',
  qa_sent_back: 'QA sent it back', moved: 'moved the feature', to_staging: 'put it on staging', deployed: 'sent it to prod', live: 'went live',
  reverted: 'reverted the feature', reopened: 'reopened as Building', comment: 'commented', stopped: 'stopped it', went_first: 'sent it first in the release queue', renamed: 'renamed it', board_moved: 'moved it',
};

function History({ f, onChanged }: { f: FeatureDetail; onChanged: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const titleOf = (id: number | null) => f.tasks.find((t) => t.taskId === id)?.ref;
  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try { await api.featureComment(f.id, text.trim()); setText(''); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="ft-box" aria-label="History">
      <h3>History</h3>
      {f.events.length === 0 && <p className="ft-note">Nothing yet.</p>}
      <ol className="ft-hist">
        {[...f.events].reverse().map((e) => (
          <li key={e.id}>
            <span className="ft-when">{new Date(e.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
            <span>{(e.kind === 'renamed' || e.kind === 'board_moved') && e.body ? e.body : EVENT_TEXT[e.kind] ?? e.kind}{titleOf(e.taskId) ? ` (${titleOf(e.taskId)})` : ''}</span>
            {e.kind === 'comment' && e.body && <q>{e.body}</q>}
            {e.kind !== 'comment' && e.reason && <q>Reason: {e.reason}</q>}
          </li>
        ))}
      </ol>
      <label className="ft-field">Comment on this feature
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Everyone on the project can comment" />
      </label>
      {err && <p className="ft-err" role="alert">{err}</p>}
      <div className="ft-actions"><Btn disabled={busy || !text.trim()} onClick={() => void add()}>Comment</Btn></div>
    </section>
  );
}

function AddTaskSheet({ f, onClose, onDone }: { f: FeatureDetail; onClose: () => void; onDone: (m: string) => void }) {
  const [items, setItems] = useState<{ taskId: number; ref: string; title: string }[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api.featureCandidates(f.projectId).then(setItems, (e: Error) => setErr(e.message)); }, [f.projectId]);
  const go = async () => {
    setBusy(true);
    try { for (const id of picked) await api.featureAddTask(f.id, id); onDone(`Added ${picked.length} task${picked.length === 1 ? '' : 's'}.`); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="tm tm-layer">
      <Modal title="Add task" eyebrow={`Feature ${f.ref}`} onClose={onClose}>
        <TaskChecklist items={items} picked={picked} setPicked={setPicked} />
        {err && <p className="ft-err" role="alert">{err}</p>}
        <div className="ft-actions"><Btn primary disabled={busy || !picked.length} onClick={() => void go()}>Add {picked.length || ''} task{picked.length === 1 ? '' : 's'}</Btn><Btn onClick={onClose}>Cancel</Btn></div>
      </Modal>
    </div>
  );
}

function TaskChecklist({ items, picked, setPicked }: { items: { taskId: number; ref: string; title: string }[] | null; picked: number[]; setPicked: (p: number[]) => void }) {
  if (!items) return <p className="ft-note">Loading…</p>;
  if (!items.length) return <p className="ft-note">No unassigned active tasks in this project.</p>;
  return (
    <ul className="ft-pick">
      {items.map((t) => (
        <li key={t.taskId}>
          <label><input type="checkbox" checked={picked.includes(t.taskId)} onChange={() => setPicked(picked.includes(t.taskId) ? picked.filter((x) => x !== t.taskId) : [...picked, t.taskId])} /> <b>{t.ref}</b> {t.title}</label>
        </li>
      ))}
    </ul>
  );
}

/** New feature: a name, a project and unassigned active tasks to include. */
export function NewFeatureSheet({ projects, projectId, onClose, onDone }: { projects: Project[]; projectId: number; onClose: () => void; onDone: (m: string, id: number) => void }) {
  const [pid, setPid] = useState(projectId || projects[0]?.id || 0);
  const [title, setTitle] = useState('');
  const [items, setItems] = useState<{ taskId: number; ref: string; title: string }[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setItems(null); setPicked([]); if (pid) void api.featureCandidates(pid).then(setItems, () => setItems([])); }, [pid]);
  const go = async () => {
    if (!title.trim()) return setErr('Give the feature a name.');
    setBusy(true);
    setErr(null);
    try { const r = await api.createFeature(pid, title.trim(), picked); onDone(r.text, r.id); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="tm tm-layer">
      <Modal title="New feature" onClose={onClose}>
        <div className="ft-sheet">
          <label className="ft-field">Name<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What the feature is called" /></label>
          <label className="ft-field">Project
            <select value={pid} onChange={(e) => setPid(Number(e.target.value))}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </label>
          <div className="ft-field">Include tasks (optional)<TaskChecklist items={items} picked={picked} setPicked={setPicked} /></div>
          {err && <p className="ft-err" role="alert">{err}</p>}
          <div className="ft-actions"><Btn primary disabled={busy} onClick={() => void go()}>Create feature</Btn><Btn disabled={busy} onClick={onClose}>Cancel</Btn></div>
        </div>
      </Modal>
    </div>
  );
}

type Ask = { kind: 'approve' | 'reject' | 'take_out' | 'next' | 'revert' | 'delete' | 'go_first'; task?: FeatureTaskView };

const GOING_OUT_BUTTON: Record<GoingOutAction, string> = { open_run: 'Open run', open_logs: 'Open logs', open_feature: 'Open feature', stop_checks: 'Stop checks', stop_deploy: 'Stop deploy', retry_deploy: 'Retry deploy' };

/** The one GitHub status box inside the Live step. Every word and button comes from featurepage.ts; this only draws it. */
function GoingOutPanel({ box, onAct }: { box: GoingOutBox; onAct: (a: GoingOutAction) => void }) {
  const nav = useContext(FeatureNav);
  return (
    <div className={`ft-go ${box.dot}`} role="status">
      <div className="ft-go-t"><span className={`ft-gdot ${box.dot}`} aria-hidden="true" />{box.title}</div>
      <p>{box.text}</p>
      {box.failure && <p className="ft-fail"><b>Why:</b> {box.failure}</p>}
      <div className="ft-go-a">
        {box.actions.map((a) => (a === 'open_run' || a === 'open_logs')
          ? (box.runUrl ? <a key={a} className="tm-btn sm" href={box.runUrl} target="_blank" rel="noreferrer">{GOING_OUT_BUTTON[a]}</a> : null)
          : <Btn key={a} small primary={a === 'retry_deploy'} danger={a === 'stop_checks' || a === 'stop_deploy'} onClick={() => (a === 'open_feature' && box.blockedBy ? nav.openFeature(box.blockedBy.id) : onAct(a))}>{a === 'open_feature' && box.blockedBy ? `Open #${box.blockedBy.number}` : GOING_OUT_BUTTON[a]}</Btn>)}
      </div>
    </div>
  );
}
/** OP #680: "Move to another feature", opened from the feature name in the task window. Words and rules come from taskrules (moveTargets, moveNote). */
export function MoveFeatureSheet({ task, onClose, onDone }: { task: Pick<Task, 'id' | 'ref' | 'projectId'> & { feature?: TaskFeatureInfo | null }; onClose: () => void; onDone: (m: string) => void }) {
  const cur = task.feature ?? null;
  const [items, setItems] = useState<FeatureView[] | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api.features(task.projectId).then(setItems, () => setItems([])); }, [task.projectId]);
  const options = moveTargets(cur, task.projectId, (items ?? []).map((f) => ({ id: f.id, number: f.number, title: f.title, state: f.state, stage: f.stage, projectId: f.projectId, tasksIn: f.tasksIn, tasksTotal: f.tasksTotal })));
  const targetLabel = pick === NEW_FEATURE ? 'the new feature' : options.find((o) => o.id === pick)?.label ?? 'the other feature';
  const note = pick === null ? null : moveNote(task.ref, cur, targetLabel);
  const go = async () => {
    if (pick === null) return setErr('Pick a feature first.');
    if (pick === NEW_FEATURE && !title.trim()) return setErr('Give the new feature a name.');
    setBusy(true);
    setErr(null);
    try { const r = await api.featureMoveTask(task.id, pick === NEW_FEATURE ? { newTitle: title.trim() } : { featureId: pick }); onDone(r.text); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="tm tm-layer" data-testid="move-feature">
      <Modal title={`Move ${task.ref} to another feature`} onClose={onClose}>
        <div className="ft-sheet">
          {cur && <p className="muted">Now in #{cur.number} {cur.title} · {cur.stageLabel} · {cur.tasksIn} of {cur.tasksTotal} in</p>}
          {items === null ? <p className="muted">Loading…</p> : (
            <div className="ft-field" role="radiogroup" aria-label="Feature">
              {options.map((o) => (
                <label key={o.id} className="ft-opt"><input type="radio" name="move-to" checked={pick === o.id} onChange={() => setPick(o.id)} /> <b>{o.label}</b> <span className="muted">{o.status}</span></label>
              ))}
              <label className="ft-opt"><input type="radio" name="move-to" checked={pick === NEW_FEATURE} onChange={() => setPick(NEW_FEATURE)} /> + New feature…</label>
            </div>
          )}
          {pick === NEW_FEATURE && <label className="ft-field">Name<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What the feature is called" /></label>}
          {note && <p className={note.tone === 'warning' ? 'ft-err' : 'ft-note'} role={note.tone === 'warning' ? 'alert' : 'status'} data-testid={`move-${note.kind}`}>{note.text}</p>}
          {err && <p className="ft-err" role="alert">{err}</p>}
          <div className="ft-actions">
            <Btn primary disabled={busy || pick === null} onClick={() => void go()}>Move task</Btn><Btn disabled={busy} onClick={onClose}>Cancel</Btn>
            {cur && <a href={`/?feature=${cur.id}`}>Open feature page ›</a>}
          </div>
        </div>
      </Modal>
    </div>
  );
}

/** Release queue: features going out one at a time, with Go first on this feature's row. */
function ReleaseQueue({ f, onGoFirst }: { f: FeatureDetail; onGoFirst: () => void }) {
  const nav = useContext(FeatureNav);
  const q = f.queue;
  return (
    <section className="ft-box" aria-label="Release queue">
      <h3>Release queue</h3>
      <p className="ft-note">Features going out, one at a time, in order.</p>
      <ol className="ft-q">
        {q.rows.map((r) => (
          <li key={r.id} className={r.mine ? 'me' : ''}>
            <span className="ft-qn">{r.position ?? '·'}</span>
            <span className="ft-qt"><button type="button" className="linkbtn" disabled={r.mine} onClick={() => nav.openFeature(r.id)}><b>#{r.number} {r.title}</b></button>{r.mine && <span className="ft-sub"> (this feature)</span>}{r.automatic && <span className="ft-sub"> automatic</span>}<span className="ft-sub">{r.note}</span></span>
            {r.pill && <Chip>{r.pill.label}</Chip>}
            {r.mine && q.canGoFirst && <Btn small onClick={onGoFirst}>Go first</Btn>}
          </li>
        ))}
      </ol>
      {q.failedNote && <p className="ft-note">{q.failedNote}</p>}
    </section>
  );
}

export function FeatureScreen({ id, onBack, onMessage }: { id: number; onBack: () => void; onMessage: (m: string) => void }) {
  const [f, setF] = useState<FeatureDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [adding, setAdding] = useState(false);
  const [movingTo, setMovingTo] = useState<BoardPlace | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const now = useTick();
  const fRef = useRef<FeatureDetail | null>(null);
  fRef.current = f;
  const load = useCallback(() => { void api.feature(id).then((d) => { setF(d); setErr(null); setUpdatedAt(Date.now()); }, (e: Error) => setErr(e.message)); }, [id]);
  useEffect(load, [load]);
  // OP #804: this feature and its open tasks follow GitHub while the page is open.
  const gh = useGithubSync(() => ({ featureIds: [id], taskIds: (fRef.current?.tasks ?? []).map((t) => t.taskId) }), load);
  useLive({ task: () => load(), open: () => load() });
  useVisiblePoll(load, POLL_BUSY_MS * 2);
  const reading = f?.checks?.state === 'unknown';
  useEffect(() => { if (!reading) return; const t = setTimeout(load, 3000); return () => clearTimeout(t); }, [reading, f, load]);
  if (err && !f) return <div className="ft"><button type="button" className="tm-backbtn" onClick={onBack}><Icon n="back" size={20} />Features</button><p className="ft-err" role="alert">{err}</p></div>;
  if (!f) return <div className="ft"><p className="ft-note">Loading…</p></div>;

  const waiting = f.tasks.filter((t) => t.waitsForOwner).length;
  const run = async (fn: () => Promise<{ text: string }>) => { const r = await fn(); onMessage(r.text); load(); };
  const act = (t: FeatureTaskView, a: 'approve' | 'reject' | 'take_out' | 'put_back') => {
    if (a === 'put_back') void run(() => api.featureTaskAction(t.taskId, 'put-back')).catch((e: Error) => setErr(e.message));
    else setAsk({ kind: a, task: t });
  };
  const goingOutAct = (a: GoingOutAction) => {
    const call = a === 'stop_checks' ? () => api.featureStopChecks(f.id) : a === 'stop_deploy' ? () => api.featureStopDeploy(f.id) : a === 'retry_deploy' ? () => api.featureRetryDeploy(f.id) : null;
    if (call) void run(call).catch((e: Error) => setErr(e.message));
  };
  const rules = (patch: { useStaging?: boolean; requireQa?: boolean }) => void api.setFeatureRules(f.projectId, patch).then(() => load(), (e: Error) => setErr(e.message));
  const open = f.state === 'open';
  const showOwner = useContext(ShowOwners);

  return (
    <div className="ft">
      <button type="button" className="tm-backbtn" onClick={onBack}><Icon n="back" size={20} />Features</button>
      <header className="ft-head">
        <div><span className="ft-eyebrow">{f.ref} · {f.projectName} · {showOwner && f.owner && <><OwnerChip owner={f.owner} plain /> · </>}<span className="muted updated" aria-live="off">{gh.syncing ? <><span className="spinner" aria-hidden="true" /> Updating from GitHub</> : updatedAgo(updatedAt, now)}</span> <button type="button" className="linkbtn" disabled={gh.syncing} onClick={() => void gh.syncNow().then(load)}>Refresh</button></span><h1 className="tm-large"><RenameTitle place="window" value={f.title} what={f.ref} save={renameApi.feature(f.id)} onSaved={(m) => { onMessage(m); load(); }} clickToEdit>{f.title}</RenameTitle></h1></div>
        <div className="ft-chips"><FeatureMoveMenu moves={featureMoves(f, now)} saving={movingTo !== null} onMove={(to) => { setMovingTo(to); setErr(null); void api.featureBoard(f.id, to).then((r) => { onMessage(r.text); load(); }, (e: Error) => setErr(e.message)).finally(() => setMovingTo(null)); }} label="Move…" /><Chip className={`ft-pill ${f.pill.tone}`}>{f.pill.label}</Chip><Chip>{f.runsWith.machineLabel} · {f.runsWith.agentLabel}</Chip>{f.previewUrl ? <a href={f.previewUrl} target="_blank" rel="noreferrer"><Chip icon="link">Preview whole feature</Chip></a> : <Chip icon="link" tip="The whole feature gets a preview once more than one task is merged and the preview machine is up.">Preview whole feature</Chip>}{f.prUrl && <a href={f.prUrl} target="_blank" rel="noreferrer"><Chip icon="link">Pull request</Chip></a>}</div>
      </header>
      {err && <p className="ft-err" role="alert">{err}</p>}
      {featureClashNotice(f.tasks) && <p className="ft-note" role="status" data-testid="clash-notice">{featureClashNotice(f.tasks)}</p>}
      {f.queueNote && <p className="ft-note">{f.queueNote}</p>}
      <div className="ft-cols">
        <div className="ft-main">
          <section className="ft-box" aria-label="Progress">
            <h3>Progress</h3>
            <ol className="ft-path">
              {f.path.map((s) => <li key={s.id} className={s.current ? 'cur' : s.done ? 'done' : ''} aria-current={s.current ? 'step' : undefined}><b>{s.label}</b><span>{s.note}</span>{s.id === 'live' && f.goingOut && <GoingOutPanel box={f.goingOut} onAct={goingOutAct} />}</li>)}
            </ol>
            <div className="ft-prev"><span className={`ft-dot${f.previewUrl ? ' ok' : ''}`} aria-hidden="true" />
              <div><b>Feature preview <span className="ft-sub">· {f.runsWith.previewPlace.text}</span></b>{f.previewUrl ? <a href={f.previewUrl} target="_blank" rel="noreferrer">{f.previewUrl}</a> : <span className="ft-sub">Not ready yet. It updates each time a task is approved in.</span>}</div>
              {f.previewUrl && <a className="tm-btn sm" href={f.previewUrl} target="_blank" rel="noreferrer">Open preview</a>}
            </div>
            <div className="ft-actions">
              <Btn disabled={!f.canBack} onClick={() => run(() => api.featureMove(f.id, 'back')).catch((e: Error) => setErr(e.message))}>Back</Btn>
              {f.next && f.next.approvable && (f.next.button
                ? <Btn primary={f.next.button.look === 'primary'} disabled={f.next.button.disabled} onClick={() => setAsk({ kind: 'next' })}>{f.next.button.label}</Btn>
                : <Btn primary disabled={!!f.next.held} onClick={() => setAsk({ kind: 'next' })}>{f.next.label}</Btn>)}
              {f.canRevert && <Btn danger onClick={() => setAsk({ kind: 'revert' })}>Revert feature</Btn>}
            </div>
            {f.next && !f.next.approvable && f.next.stateText && <p className="ft-note" role="status" data-testid="feature-state">{f.next.stateText}</p>}
            {f.next?.approvable && f.next.held && <p className="ft-note">{f.next.held}</p>}
            {f.checks && (f.state === 'open' || f.state === 'going_out') && (
              <p className={`ft-note ft-checks ${f.checks.state}`} role="status" aria-live="polite" title={f.checks.detail}>
                <span className={`ft-dot ${f.checks.state}`} aria-hidden />
                <b>Checks: </b>{f.checks.url ? <a href={f.checks.url} target="_blank" rel="noreferrer">{f.checks.text}</a> : f.checks.text}
                <span className="ft-sub"> · {f.checks.failedJob ?? f.checks.detail}</span>
              </p>
            )}
            {f.canRevert && <p className="ft-note">Revert adds a commit that undoes the feature and deploys the previous state. The feature reopens as Building.</p>}
          </section>
          <section className="ft-box" aria-label="Tasks in this feature">
            <div className="ft-row"><h3>Tasks in this feature</h3>{waiting > 0 && <Chip>{waiting} waiting</Chip>}{open && <Btn icon="plus" onClick={() => setAdding(true)}>Add task</Btn>}</div>
            {f.tasks.length === 0 ? <Empty icon="board" title="No tasks yet" text="Add tasks, or start a new task in this feature." /> : <FeatureTasks f={f} tasks={f.rows as unknown as Task[]} onAct={act} />}
          </section>
          <section className="ft-box ft-delete" aria-label="Delete feature">
            <div className="ft-row"><Btn danger disabled={!f.deleteGate.allowed} onClick={() => setAsk({ kind: 'delete' })}>Delete feature</Btn><span className="ft-sub">{f.deleteGate.why}</span></div>
          </section>
          <History f={f} onChanged={load} />
        </div>
        <aside className="ft-side">
          <RunsWithBox f={f} onChanged={load} onError={setErr} />
          <section className="ft-box" aria-label="Project rules">
            <h3>Project rules</h3>
            <Setting label="Use staging" help="Features go to staging first, then to prod."><Toggle label="Use staging" on={f.rules.useStaging} onChange={(v) => rules({ useStaging: v })} /></Setting>
            <Setting label="Require QA approval" help="Prod stays locked until QA approves."><Toggle label="Require QA approval" on={f.rules.requireQa} onChange={(v) => rules({ requireQa: v, useStaging: v ? true : undefined })} /></Setting>
            <p className="ft-note">Solo? Turn both off and Next goes straight to prod. With customers, turn them on. Prod stays locked until QA approves.</p>
            <div className="ft-checks" aria-label="Checks">
              <b>Checks</b>
              <p className="ft-note">{f.rules.checksMode === 'full' ? 'Every round runs the full checks.' : f.rules.checksMode === 'cheap' ? 'Fast mode: cheap checks per task (typecheck, lint, tests of changed files).' : 'Fast mode: no checks between rounds.'} The feature runs one full check when it is ready to go out: main is merged in first, then the checks run once on the result.</p>
              {f.rules.checksMode === 'none' && <Chip>no checks</Chip>}
            </div>
          </section>
          <ReleaseQueue f={f} onGoFirst={() => setAsk({ kind: 'go_first' })} />
        </aside>
      </div>
      {ask?.kind === 'approve' && ask.task && <ReasonSheet title={`Approve ${ask.task.ref} into the feature`} intro="Its branch is merged into the feature branch with a merge commit." confirm={APPROVE_INTO_FEATURE_LABEL} onClose={() => setAsk(null)} onConfirm={async (r) => { const o = approveOutcome(await api.featureTaskAction(ask.task!.taskId, 'approve', r) as ApproveResult); if (o.merged) onMessage(o.text); load(); if (!o.merged) return o.text; }} />}
      {ask?.kind === 'reject' && ask.task && <ReasonSheet title={`Reject ${ask.task.ref}`} intro="Nothing merges. It stays listed here, greyed out, and can be put back in." confirm="Reject" onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureTaskAction(ask.task!.taskId, 'reject', r))} />}
      {ask?.kind === 'take_out' && ask.task && <ReasonSheet title={`Take ${ask.task.ref} out`} intro="This reverts its merge and re-runs the checks." confirm="Take out" danger onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureTaskAction(ask.task!.taskId, 'take-out', r))} />}
      {ask?.kind === 'next' && f.next && <ReasonSheet title={f.next.label} intro={f.rules.useStaging ? 'The feature moves on one stage.' : 'The feature goes to prod for everyone, as one deploy.'} confirm={f.next.label} onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureMove(f.id, 'next', r))} />}
      {ask?.kind === 'revert' && <ReasonSheet title="Revert feature" intro="This adds a commit that undoes the feature and deploys the previous state. It reopens as Building." confirm="Revert feature" danger onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureRevert(f.id, r))} />}
      {ask?.kind === 'delete' && <ReasonSheet title="Delete feature" intro="The feature is removed with its history. It has no tasks, so nothing else changes." confirm="Delete feature" danger onClose={() => setAsk(null)} onConfirm={async () => { const r = await api.featureDelete(f.id); onMessage(r.text); onBack(); }} />}
      {ask?.kind === 'go_first' && <ReasonSheet title="Go first" intro={f.goFirstWarning ?? `Going first puts #${f.number} ahead of the other features in the queue.`} confirm="Go first anyway" onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureGoFirst(f.id, r))} />}
      {adding && <AddTaskSheet f={f} onClose={() => setAdding(false)} onDone={(m) => { onMessage(m); load(); }} />}
    </div>
  );
}

/** OP #805: "Move to Active / Backlog / Archive", only the moves that make sense now. Shows a loader while it saves. */
export function FeatureMoveMenu({ moves, saving, onMove, label = 'Move' }: { moves: BoardPlace[]; saving: boolean; onMove: (to: BoardPlace) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  if (moves.length === 0 && !saving) return null;
  return (
    <span className="ft-move">
      <button type="button" className={`tm-btn sm${saving ? ' busy' : ''}`} disabled={saving} aria-busy={saving} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{saving ? 'Saving…' : label}</button>
      {open && !saving && (
        <Pop onClose={() => setOpen(false)} className="tm-menu inline">
          {moves.map((to) => <MenuItem key={to} onClick={() => { setOpen(false); onMove(to); }}>{moveLabel(to)}</MenuItem>)}
        </Pop>
      )}
    </span>
  );
}

/** The Features tab (OP #713, part 3 of plan #700): the shared table with the Features row type. Chips Building, Deploying, Live with counts,
 *  the Tasks page's Active / Backlog / Archive switch, search, refresh, and the project filter from the top bar. */
const FEATURE_LIST_VIEW = { scope: FEATURE_LIST_SCOPES.map((x) => x.key as string), chip: ['', 'building', 'deploying', 'live'], q: 'text' } as const;

export function FeaturesList({ project, projects, owner: ownerFilter, meId, onOwners, onOpen, newFeature, onMessage }: { project: number; projects: Project[]; owner: OwnerFilter; meId: number | null; onOwners: (o: Owner[]) => void; onOpen: (id: number) => void; newFeature: number; onMessage: (m: string) => void }) {
  const [items, setItems] = useState<FeatureView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  // Scope, stage chip and search survive a refresh: address first, then this browser (viewstate.ts).
  const [fl, setFl] = useViewParams('f', FEATURE_LIST_VIEW, { scope: 'active', chip: '', q: '' }, 'openpocket_list:features');
  const scope = fl.scope as FeatureScope;
  const chip = fl.chip || null;
  const search = fl.q;
  const setScope = (v: FeatureScope) => setFl({ scope: v });
  const setChip = (v: string) => setFl({ chip: v });
  const setSearch = (v: string) => setFl({ q: v });
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  // OP #805: a move shows at once (the row leaves one tab and appears in the other) and a loader marks it until it is saved.
  const [moving, setMoving] = useState<Record<number, BoardPlace>>({});
  const tick = useTick();
  const load = useCallback((manual = false) => {
    if (manual) setRefreshing(true);
    return api.features(project || undefined).then((l) => { setItems(l); setErr(null); setUpdatedAt(Date.now()); }, (e: Error) => setErr(e.message)).finally(() => setRefreshing(false));
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  useLive({ task: () => void load(), open: () => void load() });
  useVisiblePoll(() => void load(), POLL_BUSY_MS * 2);
  const reading = !!items?.some((x) => x.checks?.state === 'unknown');
  useEffect(() => { if (!reading) return; const t = setTimeout(() => void load(), 3000); return () => clearTimeout(t); }, [reading, items, load]);
  useEffect(() => { if (newFeature > 0) setSheet(true); }, [newFeature]);
  const now = Date.now();
  const move = (f: FeatureView, to: BoardPlace) => {
    setMoving((m) => ({ ...m, [f.id]: to }));
    api.featureBoard(f.id, to).then((r) => { onMessage(r.text); return load(); }, (e: Error) => setErr(e.message))
      .finally(() => setMoving((m) => { const { [f.id]: _gone, ...rest } = m; return rest; }));
  };
  const placed = (f: FeatureView): FeatureView => (moving[f.id] ? { ...f, boardOverride: overrideFor(moving[f.id]!) } : f);
  const all = (items ?? []).map(placed).filter((f) => ownerMatches(ownerFilter, f.owner?.id, meId));
  const featureOwners = items ? ownersIn(items) : null;
  useEffect(() => { if (featureOwners) onOwners(featureOwners); }, [featureOwners?.map((o) => o.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const showOwner = showOwners((items ?? []).map((f) => f.owner?.id));
  const counts = featureChipCounts(all, now);
  const scopes = featureScopeCounts(all, now);
  const chipKey = chip ?? defaultFeatureChip(all, now);
  const q = search.trim().toLowerCase();
  const matches = (f: FeatureView) => !q || `${f.ref} ${f.title} ${f.projectName}`.toLowerCase().includes(q);
  const inScope = scope === 'active' ? featureRowsFor(chipKey, all, now) : featuresInScope(scope, all, now);
  const shown = inScope.filter(matches);
  const rows: FeatureTableRow[] = shown.map((f, i) => ({
    feature: { id: f.id, ref: f.ref, owner: f.owner, title: f.title, projectName: f.projectName, stageLabel: scope === 'archive' ? featureOutcome(f.state) ?? f.stageLabel : f.stageLabel, progress: featureProgressLabel(f.tasksIn, f.tasksTotal), status: statusWithLink(f), updatedAt: f.createdAt, links: f.prUrl ? [{ label: 'PR', href: f.prUrl }] : undefined },
    grey: f.state === 'closed', first: i === 0, busy: !!moving[f.id],
    menu: <FeatureMoveMenu moves={featureMoves(f, now)} saving={!!moving[f.id]} onMove={(to) => move(f, to)} />,
  }));
  const empty = items && items.length === 0;
  return (
    <div className="ft">
      <h1 className="tm-large">Features</h1>
      {err && <p className="ft-err" role="alert">{err}</p>}
      {empty && <Empty icon="board" title="No features yet" text="A feature groups tasks that go to prod together. Start one and put tasks in it." action={<Btn primary icon="plus" onClick={() => setSheet(true)}>New feature</Btn>} />}
      {items && !empty && (
        <>
          <div className="bd-bar">
            <div className="bd-seg" role="group" aria-label="Show">
              {FEATURE_LIST_SCOPES.map((s) => (
                <button key={s.key} type="button" aria-pressed={scope === s.key} className={scope === s.key ? 'on' : ''} onClick={() => setScope(s.key)}>{s.label} <span className="tm-cnt">{scopes[s.key]}</span></button>
              ))}
            </div>
          </div>
          <div className="tm-filters">
            {scope === 'active' && <TableChips chips={counts} active={chipKey} onPick={setChip} label="Filter by stage" />}
            <label className="tm-search"><Icon n="search" size={14} /><input type="search" placeholder="Search features" aria-label="Search features" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
            <span className="tm-upd muted updated" aria-live="off">{updatedAgo(updatedAt, tick)}</span>
            <button type="button" className={`tm-ib refresh iconbtn${refreshing ? ' busy' : ''}`} disabled={refreshing} onClick={() => void load(true)} aria-label="Refresh now" data-tip="Refresh" aria-busy={refreshing}>
              <svg aria-hidden className="tm-ic refresh-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
            </button>
          </div>
          {scope === 'archive' && <p className="muted archive-note">{FEATURE_ARCHIVE_NOTE}</p>}
          {rows.length === 0
            ? <p className="ft-sub">{scope === 'backlog' ? 'No feature is waiting to start.' : 'No features here.'}</p>
            : <TaskTable columns={withOwnerColumn(ROW_TYPES.feature.columns, showOwner)} rows={rows} onOpen={() => undefined} onOpenFeatureRow={onOpen} />}
        </>
      )}
      {sheet && <NewFeatureSheet projects={projects} projectId={project} onClose={() => setSheet(false)} onDone={(m, id) => { onMessage(m); void load(); onOpen(id); }} />}
    </div>
  );
}

/** New task: the Feature picker. None goes to prod on its own; the project's open features; or a new one. */
export function FeaturePicker({ projectId, value, onChange }: { projectId: number; value: number; onChange: (v: number) => void }) {
  const [items, setItems] = useState<FeatureView[]>([]);
  const [make, setMake] = useState(false);
  useEffect(() => { onChange(0); void api.features(projectId).then((l) => setItems(l.filter((x) => x.state === 'open')), () => setItems([])); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);
  return (
    <>
      <label>Feature
        <select value={value} onChange={(e) => { const v = Number(e.target.value); if (v === NEW_FEATURE) setMake(true); else onChange(v); }}>
          <option value={0}>None (a feature named after the task is made)</option>
          {items.map((f) => <option key={f.id} value={f.id}>{f.ref} {f.title}</option>)}
          <option value={NEW_FEATURE}>+ New feature…</option>
        </select>
      </label>
      {make && <NewFeatureSheet projects={[{ id: projectId, name: 'This project' } as Project]} projectId={projectId} onClose={() => setMake(false)} onDone={(_m, id) => { setItems((l) => [...l, { id, number: 0, title: 'New feature', state: 'open' } as FeatureView]); onChange(id); }} />}
    </>
  );
}

/** The Feature selector in the task drawer. */
export function TaskFeatureSelector({ taskId, projectId, onMessage }: { taskId: number; projectId: number; onMessage: (m: string) => void }) {
  const [tf, setTf] = useState<TaskFeature | null>(null);
  const [items, setItems] = useState<FeatureView[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    void api.taskFeature(taskId).then(setTf, () => setTf(null));
    void api.features(projectId).then((l) => setItems(l.filter((x) => x.state === 'open')), () => setItems([]));
  }, [taskId, projectId]);
  useEffect(load, [load]);
  if (!tf || (items.length === 0 && !tf.feature)) return null; // no feature to show: the task has none and the project has no open one to join
  const inFeature = tf.feature;
  const change = async (v: number) => {
    setErr(null);
    try {
      if (v === 0) onMessage((await api.featureTaskAction(taskId, 'leave')).text);
      else onMessage((await api.featureAddTask(v, taskId)).text);
      load();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="ft-sel">
      <label>Feature
        <select value={inFeature?.id ?? 0} disabled={tf.live || inFeature?.state === 'in_feature'} onChange={(e) => void change(Number(e.target.value))}>
          <option value={0}>No feature (only for a closed task)</option>
          {inFeature && !items.some((i) => i.id === inFeature.id) && <option value={inFeature.id}>{inFeature.ref} {inFeature.title}</option>}
          {items.map((f) => <option key={f.id} value={f.id}>{f.ref} {f.title}</option>)}
        </select>
      </label>
      <p className="ft-note">
        {tf.live ? tf.locked : inFeature ? 'Prod now happens through the feature. This task only merges into it.' : 'Not in a feature. Pick one to move it in.'}
      </p>
      {err && <p className="ft-err" role="alert">{err}</p>}
    </div>
  );
}

/** OP #806: the Status text with its link, from the one `statusLink` rule (a task's own links come with the list). */
function statusWithLink(f: FeatureView) {
  const st = featureStatus(f);
  const tasks = Object.fromEntries((f.statusTasks ?? []).map((t) => [t.ref, { href: t.href, runUrl: t.runUrl, prUrl: t.prUrl }]));
  return { ...st, href: statusLink(st.target, { checksUrl: f.checksUrl ?? null, deployUrl: f.deployUrl ?? null, tasks }) };
}
