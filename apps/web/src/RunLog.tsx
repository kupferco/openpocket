import { idRef, rememberRef } from '../../api/src/taskref';
import { useEffect, useRef, useState } from 'react';
import { phaseLabel } from './tasks';
import { Btn } from './ui/ui';
import { api, type MachineLog, type MachineRun } from './api';
import { redirectToRefs, resolveTaskParam } from './links';

// The live log of a run on one of the owner's machines (OP #528): what a GitHub Actions run page is for a GitHub run.
// /run-log?task=521&job=77 (job left out: the task's newest machine run). Polls every 2 s while the run goes; the
// log stays readable after it ends. The same log is on the machine: ~/.openpocket/runs/<job>/run.log.

const KEEP_CHARS = 2 * 1024 * 1024;
const STATUS: Record<MachineRun['status'], string> = { queued: 'Waiting for the machine', running: 'Running', done: 'Ended', cancelled: 'Stopped', lost: 'The machine stopped answering' };
const live = (r: MachineRun | null) => !!r && (r.status === 'queued' || r.status === 'running');
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : '');

export function runLine(r: MachineRun): string {
  if (r.status === 'queued') return `Waiting for ${r.machineName} to pick it up (queued ${time(r.queuedAt)})`;
  const started = r.startedAt ? `started ${time(r.startedAt)}` : '';
  if (r.status === 'running') return [`Running on ${r.machineName}`, started, r.phase ? `now: ${phaseLabel(r.phase)}` : ''].filter(Boolean).join(' · ');
  const how = r.outcome === 'success' ? 'finished' : r.outcome === 'cancelled' || r.status === 'cancelled' ? 'stopped' : r.status === 'lost' ? 'lost' : 'failed';
  return [`Ran on ${r.machineName}`, started, `${how}${r.finishedAt ? ` ${time(r.finishedAt)}` : ''}`].filter(Boolean).join(' · ');
}

export function RunLogPage() {
  const q = new URLSearchParams(location.search);
  // ?task= is a ref (OP-644) or an old internal id; the address is rewritten to the ref (links.ts).
  const [taskId, setTaskId] = useState(0);
  useEffect(() => { void resolveTaskParam(q.get('task')).then((r) => { if (r) { if (r.ref) rememberRef(r.id, r.ref); setTaskId(r.id); if (r.ref) redirectToRefs({ task: { ref: r.ref } }); } else setTaskId(-1); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [job, setJob] = useState<number | undefined>(q.get('job') ? Number(q.get('job')) : undefined);
  const [info, setInfo] = useState<MachineLog | null>(null);
  const [text, setText] = useState('');
  const [runs, setRuns] = useState<MachineRun[]>([]);
  const [follow, setFollow] = useState(true);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const upTo = useRef<number | undefined>(undefined);
  const box = useRef<HTMLPreElement>(null);

  useEffect(() => { if (taskId <= 0) return; void api.machineRuns(taskId).then(setRuns, () => undefined); }, [taskId, info?.run.status]);

  useEffect(() => {
    if (taskId <= 0) return;
    let stop = false;
    upTo.current = undefined;
    setText('');
    setInfo(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const r = await api.machineLog(taskId, job, upTo.current);
        if (stop) return;
        upTo.current = r.to;
        setInfo(r);
        if (r.text) setText((prev) => (prev + (r.cut && prev ? '\n… (earlier lines are no longer kept)\n' : '') + r.text).slice(-KEEP_CHARS));
        setErr('');
        if (live(r.run)) timer = setTimeout(() => void poll(), document.hidden ? 10_000 : 2000);
      } catch (e) {
        if (stop) return;
        setErr((e as Error).message);
        timer = setTimeout(() => void poll(), 10_000);
      }
    };
    void poll();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [taskId, job]);

  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight; }, [text, follow]);

  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => setErr('Could not copy the log.'));
  };

  if (taskId === 0) return <p className="muted">Loading…</p>;
  if (!Number.isInteger(taskId) || taskId < 0) return <p className="muted">No task chosen.</p>;
  const r = info?.run ?? null;
  const localCmd = r ? `node ~/.openpocket/agent.mjs logs ${r.jobId}${live(r) ? ' --follow' : ''}` : '';
  return (
    <div className="runlog">
      <p><a href={`/?task=${encodeURIComponent(idRef(taskId))}`}>← Back to the task</a></p>
      <h1>{info ? `${idRef(taskId)} ${info.title}` : `Task ${idRef(taskId)}`}</h1>
      {err && <p className="error" role="alert">{err}</p>}
      {info && <p className="runlog-model" data-run-model>Model: {info.model || 'unknown'}</p>}
      {r && (
        <p className="runlog-meta" data-run-status={r.status} role="status">
          <span className={`pill mstatus-${live(r) ? 'busy' : r.outcome === 'success' ? 'online' : 'offline'}`}>{STATUS[r.status]}</span>{' '}
          {runLine(r)}{info?.projectName ? ` · ${info.projectName}` : ''}
        </p>
      )}
      <div className="row runlog-tools">
        {runs.length > 1 && (
          <label>Run{' '}
            <select value={r?.jobId ?? ''} onChange={(e) => setJob(Number(e.target.value))}>
              {runs.map((x) => <option key={x.jobId} value={x.jobId}>{`${new Date(x.queuedAt).toLocaleString()} · ${x.machineName} · ${STATUS[x.status]}`}</option>)}
            </select>
          </label>
        )}
        <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow the end</label>
        <Btn icon="link" onClick={copy} disabled={!text}>{copied ? 'Copied' : 'Copy'}</Btn>
        <span className="sr-only" role="status" aria-live="polite">{copied ? 'Log copied' : ''}</span>
      </div>
      <pre ref={box} className="runlog-text" aria-label="Run log" aria-live="off" tabIndex={0}>
        {text || (r ? (live(r) ? 'Waiting for the first lines from the machine…' : 'This run left no log (it ran before logs were kept, or the agent is older than 1.1.0).') : 'Loading…')}
      </pre>
      {r && (
        <p className="muted small">
          On {r.machineName} itself: <code>{localCmd}</code>, or open <code>~/.openpocket/runs/{r.jobId}/run.log</code>. <code>node ~/.openpocket/agent.mjs status</code> lists what runs now.
        </p>
      )}
    </div>
  );
}

// On the task: where its newest machine run is (or was), with the link to its log. Polls while the task runs.
export function MachineRunLine({ taskId, rev, running }: { taskId: number; rev: string; running: boolean }) {
  const [run, setRun] = useState<MachineRun | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () => api.machineRuns(taskId).then((r) => { if (!stop) setRun(r[0] ?? null); }, () => undefined);
    void load();
    const t = running ? setInterval(() => { if (!document.hidden) void load(); }, 5000) : undefined;
    return () => { stop = true; if (t) clearInterval(t); };
  }, [taskId, rev, running]);
  if (!run) return null;
  return (
    <p className="small machine-run" data-machine-run={run.status}>
      {live(run) && <span className="pill mstatus-busy">{STATUS[run.status]}</span>}{live(run) ? ' ' : ''}
      <span className="muted">{runLine(run)}</span>{' · '}
      <a href={`/run-log?task=${encodeURIComponent(idRef(taskId))}&job=${run.jobId}`}>{live(run) ? 'Live log' : 'Run log'}</a>
    </p>
  );
}
