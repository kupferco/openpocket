// Features UI (OP #558, plan #554 part 4): the Features tab, the feature screen, the reason sheet, New feature, Add task, and the
// feature picker and selector used by New task and the task drawer. The UI says Feature; the code and tables say release.
// Built only from ui/ui.tsx. The sketch wins over the plan's written UI section (feature screen sketch N7FaN1zgCbVq).
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type FeatureDetail, type FeatureTaskView, type FeatureView, type Project, type TaskFeature } from './api';
import { Btn, Chip, Empty, Icon, Modal, Setting, Toggle } from './ui/ui';
import { IN_FEATURE_LABEL } from './tasks';
import './features.css';

export const NEW_FEATURE = -1;

/** The reason sheet: every approve, reject, take out, Next and revert opens it. The reason is optional but always offered. */
export function ReasonSheet({ title, intro, confirm, danger, onConfirm, onClose }: {
  title: string; intro?: ReactNode; confirm: string; danger?: boolean; onConfirm: (reason: string) => Promise<void>; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try { await onConfirm(reason.trim()); onClose(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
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

function TaskRow({ t, onAct }: { t: FeatureTaskView; onAct: (t: FeatureTaskView, a: 'approve' | 'reject' | 'take_out' | 'put_back') => void }) {
  const grey = t.state === 'rejected' || t.state === 'taken_out';
  return (
    <li className={`ft-task${grey ? ' grey' : ''}`}>
      <div className="ft-task-l">
        <b>{t.ref}</b> <span>{t.title}</span>
        <div className="ft-chips">
          <Chip>{t.state === 'waiting' && !t.waitsForOwner ? t.statusLabel : STATE_TEXT[t.state]}</Chip>
          {t.kind && <Chip>{t.kind}</Chip>}
        </div>
      </div>
      <div className="ft-task-a">
        {t.actions.includes('approve') && <Btn primary onClick={() => onAct(t, 'approve')}>Approve into feature</Btn>}
        {t.actions.includes('reject') && <Btn onClick={() => onAct(t, 'reject')}>Reject</Btn>}
        {t.actions.includes('take_out') && <Btn danger onClick={() => onAct(t, 'take_out')}>Take out</Btn>}
        {t.actions.includes('put_back') && <Btn onClick={() => onAct(t, 'put_back')}>Put back in</Btn>}
      </div>
    </li>
  );
}

const EVENT_TEXT: Record<string, string> = {
  task_approved: 'approved a task into the feature', task_rejected: 'rejected a task', task_taken_out: 'took a task out', task_put_back: 'put a task back in',
  task_added: 'added a task', task_removed: 'removed a task', merge_conflict: 'a merge conflict was sent to the resolver', qa_approved: 'QA approved',
  qa_sent_back: 'QA sent it back', moved: 'moved the feature', to_staging: 'put it on staging', deployed: 'sent it to prod', live: 'went live',
  reverted: 'reverted the feature', reopened: 'reopened as Building', comment: 'commented',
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
            <span>{EVENT_TEXT[e.kind] ?? e.kind}{titleOf(e.taskId) ? ` (${titleOf(e.taskId)})` : ''}</span>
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
      <Modal title="Add task" eyebrow={`Feature #${f.number}`} onClose={onClose}>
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

type Ask = { kind: 'approve' | 'reject' | 'take_out' | 'next' | 'revert'; task?: FeatureTaskView };

export function FeatureScreen({ id, onBack, onMessage }: { id: number; onBack: () => void; onMessage: (m: string) => void }) {
  const [f, setF] = useState<FeatureDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => { void api.feature(id).then((d) => { setF(d); setErr(null); }, (e: Error) => setErr(e.message)); }, [id]);
  useEffect(load, [load]);
  if (err && !f) return <div className="ft"><button type="button" className="tm-backbtn" onClick={onBack}><Icon n="back" size={20} />Features</button><p className="ft-err" role="alert">{err}</p></div>;
  if (!f) return <div className="ft"><p className="ft-note">Loading…</p></div>;

  const waiting = f.tasks.filter((t) => t.waitsForOwner).length;
  const run = async (fn: () => Promise<{ text: string }>) => { const r = await fn(); onMessage(r.text); load(); };
  const act = (t: FeatureTaskView, a: 'approve' | 'reject' | 'take_out' | 'put_back') => {
    if (a === 'put_back') void run(() => api.featureTaskAction(t.taskId, 'put-back')).catch((e: Error) => setErr(e.message));
    else setAsk({ kind: a, task: t });
  };
  const rules = (patch: { useStaging?: boolean; requireQa?: boolean }) => void api.setFeatureRules(f.projectId, patch).then(() => load(), (e: Error) => setErr(e.message));
  const open = f.state === 'open';

  return (
    <div className="ft">
      <button type="button" className="tm-backbtn" onClick={onBack}><Icon n="back" size={20} />Features</button>
      <header className="ft-head">
        <div><span className="ft-eyebrow">#{f.number} · {f.projectName}</span><h1 className="tm-large">{f.title}</h1></div>
        <div className="ft-chips"><Chip>{f.stageLabel}</Chip>{f.previewUrl ? <a href={f.previewUrl} target="_blank" rel="noreferrer"><Chip icon="link">Preview whole feature</Chip></a> : <Chip icon="link" tip="The whole feature gets a preview once more than one task is merged and the preview machine is up.">Preview whole feature</Chip>}</div>
      </header>
      {err && <p className="ft-err" role="alert">{err}</p>}
      {f.queueNote && <p className="ft-note">{f.queueNote}</p>}
      <div className="ft-cols">
        <div className="ft-main">
          <section className="ft-box" aria-label="Progress">
            <h3>Progress</h3>
            <ol className="ft-path">
              {f.path.map((s) => <li key={s.id} className={s.current ? 'cur' : s.done ? 'done' : ''} aria-current={s.current ? 'step' : undefined}><b>{s.label}</b><span>{s.note}</span></li>)}
            </ol>
            <div className="ft-actions">
              <Btn disabled={!f.canBack} onClick={() => void run(() => api.featureMove(f.id, 'back')).catch((e: Error) => setErr(e.message))}>Back</Btn>
              {f.next && <Btn primary disabled={!!f.next.held} onClick={() => setAsk({ kind: 'next' })}>{f.next.label}</Btn>}
              {f.canRevert && <Btn danger onClick={() => setAsk({ kind: 'revert' })}>Revert feature</Btn>}
            </div>
            {f.next?.held && <p className="ft-note">{f.next.held}</p>}
            {f.canRevert && <p className="ft-note">Revert adds a commit that undoes the feature and deploys the previous state. The feature reopens as Building.</p>}
          </section>
          <section className="ft-box" aria-label="Tasks in this feature">
            <div className="ft-row"><h3>Tasks in this feature</h3>{waiting > 0 && <Chip>{waiting} waiting</Chip>}{open && <Btn icon="plus" onClick={() => setAdding(true)}>Add task</Btn>}</div>
            {f.tasks.length === 0 ? <Empty icon="board" title="No tasks yet" text="Add tasks, or start a new task in this feature." /> : <ul className="ft-tasks">{f.tasks.map((t) => <TaskRow key={t.taskId} t={t} onAct={act} />)}</ul>}
          </section>
          <History f={f} onChanged={load} />
        </div>
        <aside className="ft-side">
          <section className="ft-box" aria-label="Project rules">
            <h3>Project rules</h3>
            <Setting label="Use staging" help="Features go to staging first, then to prod."><Toggle label="Use staging" on={f.rules.useStaging} onChange={(v) => rules({ useStaging: v })} /></Setting>
            <Setting label="Require QA approval" help="Prod stays locked until QA approves."><Toggle label="Require QA approval" on={f.rules.requireQa} onChange={(v) => rules({ requireQa: v, useStaging: v ? true : undefined })} /></Setting>
            <p className="ft-note">Solo? Turn both off and Next goes straight to prod. With customers, turn them on. Prod stays locked until QA approves.</p>
          </section>
          <section className="ft-box" aria-label="Checks">
            <h3>Checks</h3>
            <p className="ft-note">{f.rules.checksMode === 'full' ? 'Every round runs the full checks.' : f.rules.checksMode === 'cheap' ? 'Fast mode: cheap checks per task (typecheck, lint, tests of changed files).' : 'Fast mode: no checks between rounds.'} The full run on the feature comes before staging or prod.</p>
            {f.rules.checksMode === 'none' && <Chip>no checks</Chip>}
          </section>
        </aside>
      </div>
      {ask?.kind === 'approve' && ask.task && <ReasonSheet title={`Approve ${ask.task.ref} into the feature`} intro="Its branch is merged into the feature branch with a merge commit." confirm="Approve into feature" onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureTaskAction(ask.task!.taskId, 'approve', r))} />}
      {ask?.kind === 'reject' && ask.task && <ReasonSheet title={`Reject ${ask.task.ref}`} intro="Nothing merges. It stays listed here, greyed out, and can be put back in." confirm="Reject" onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureTaskAction(ask.task!.taskId, 'reject', r))} />}
      {ask?.kind === 'take_out' && ask.task && <ReasonSheet title={`Take ${ask.task.ref} out`} intro="This reverts its merge and re-runs the checks." confirm="Take out" danger onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureTaskAction(ask.task!.taskId, 'take-out', r))} />}
      {ask?.kind === 'next' && f.next && <ReasonSheet title={f.next.label} intro={f.rules.useStaging ? 'The feature moves on one stage.' : 'The feature goes to prod for everyone, as one deploy.'} confirm={f.next.label} onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureMove(f.id, 'next', r))} />}
      {ask?.kind === 'revert' && <ReasonSheet title="Revert feature" intro="This adds a commit that undoes the feature and deploys the previous state. It reopens as Building." confirm="Revert feature" danger onClose={() => setAsk(null)} onConfirm={(r) => run(() => api.featureRevert(f.id, r))} />}
      {adding && <AddTaskSheet f={f} onClose={() => setAdding(false)} onDone={(m) => { onMessage(m); load(); }} />}
    </div>
  );
}

/** The Features tab: a row per feature with a stage pill and "N of M tasks done". */
export function FeaturesList({ project, projects, onOpen, newFeature, onMessage }: { project: number; projects: Project[]; onOpen: (id: number) => void; newFeature: number; onMessage: (m: string) => void }) {
  const [items, setItems] = useState<FeatureView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const load = useCallback(() => { void api.features(project || undefined).then((l) => { setItems(l); setErr(null); }, (e: Error) => setErr(e.message)); }, [project]);
  useEffect(load, [load]);
  useEffect(() => { if (newFeature > 0) setSheet(true); }, [newFeature]);
  return (
    <div className="ft">
      <h1 className="tm-large">Features</h1>
      {err && <p className="ft-err" role="alert">{err}</p>}
      {items && items.length === 0 && <Empty icon="board" title="No features yet" text="A feature groups tasks that go to prod together. Start one and put tasks in it." action={<Btn primary icon="plus" onClick={() => setSheet(true)}>New feature</Btn>} />}
      <ul className="ft-list">
        {(items ?? []).map((f) => (
          <li key={f.id}>
            <button type="button" className="ft-li" onClick={() => onOpen(f.id)}>
              <span className="ft-li-n"><b>{f.title}</b><span>{f.projectName}</span></span>
              <Chip>{f.stageLabel}</Chip>
              <span className="ft-li-c">{f.tasksTotal === 0 ? 'No tasks yet' : `${f.tasksIn} of ${f.tasksTotal} tasks done`}</span>
              <Icon n="chev" size={16} />
            </button>
          </li>
        ))}
      </ul>
      {sheet && <NewFeatureSheet projects={projects} projectId={project} onClose={() => setSheet(false)} onDone={(m, id) => { onMessage(m); load(); onOpen(id); }} />}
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
          <option value={0}>None (goes to prod on its own)</option>
          {items.map((f) => <option key={f.id} value={f.id}>#{f.number} {f.title}</option>)}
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
  if (!tf || (items.length === 0 && !tf.feature && !tf.solo)) return null; // no feature to show: the task has none and the project has no open one to join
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
          <option value={0}>None (goes to prod on its own)</option>
          {inFeature && !items.some((i) => i.id === inFeature.id) && <option value={inFeature.id}>#{inFeature.number} {inFeature.title}</option>}
          {items.map((f) => <option key={f.id} value={f.id}>#{f.number} {f.title}</option>)}
        </select>
      </label>
      <p className="ft-note">
        {tf.live ? tf.locked : inFeature ? 'Prod now happens through the feature. This task only merges into it.' : 'Not in a feature: it goes to prod on its own, recorded as a one-task feature deploy.'}
      </p>
      {err && <p className="ft-err" role="alert">{err}</p>}
    </div>
  );
}
