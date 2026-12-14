import { idRef } from '../../api/src/taskref';
import { useEffect, useState } from 'react';
import { api, type AsleepChoice, type CurrentRun, type Machine, type Pairing, type PreviewSlot, type Placement, type Preset, type Project } from './api';
import { DefaultMachine } from './defaultmachine';
import { titleCase } from './tasks';

const STATUS: Record<Machine['status'], string> = { online: 'Online', busy: 'Busy', asleep: 'Asleep', offline: 'Offline', disabled: 'Switched off' };
const awakeLine = (m: Machine): string => {
  if (!m.keepAvailable) return 'Keep available is off: the machine is kept awake only while it runs a job.';
  const a = m.awake;
  if (!a) return 'Keep available is on: waiting for the agent to confirm it is keeping the machine awake.';
  if (a.state === 'on') return 'Being kept available: the machine stays awake and the screen may turn off. Keep a laptop plugged in.';
  if (a.state === 'unsupported') return `Keep available is on but this machine can't do it: ${a.reason ?? 'not supported here.'}`;
  return `Keep available is on but the agent is not keeping it awake: ${a.reason ?? 'waiting.'}`;
};
const powerLine = (m: Machine): string | null => {
  if (!m.autoRestart) return null;
  const p = m.power;
  if (!p) return 'Start after power failure: waiting for the agent to confirm.';
  if (p.state === 'on') return 'Starts up by itself after a power failure.';
  return `Start after power failure is not set yet: ${p.reason ?? 'waiting for the agent.'}`;
};
const SERVICE: Record<string, string> = { launchd: 'starts at login, restarts if it crashes', launchdaemon: 'starts at boot, restarts if it crashes', systemd: 'starts at boot, restarts if it crashes' };
const restartLine = (m: Machine): string | null => {
  const r = m.lastRestart;
  if (!r) return null;
  const parts: string[] = [];
  if (r.bootAt) parts.push(`Last restarted ${when(r.bootAt)}`);
  if (r.agentStartedAt) parts.push(`agent started ${when(r.agentStartedAt)}`);
  parts.push(r.service && SERVICE[r.service] ? `agent ${SERVICE[r.service]}` : 'agent was started by hand, install the service so it survives a restart');
  return parts.join(' · ');
};
const tunnelLine = (m: Machine): string => {
  const t = m.tunnel;
  if (!t) return 'Live preview: waiting for the agent to report the tunnel.';
  if (t.state === 'up') return `Live preview: tunnel up at ${t.hostname}${t.mode === 'quick' ? ' (temporary address)' : ''}. Only signed-in OpenPocket users get in.`;
  if (t.state === 'starting') return 'Live preview: the tunnel is starting.';
  return `Live preview: ${t.reason ?? 'the tunnel is down.'}`;
};
const when = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : 'never');
const PHASE: Record<string, string> = { prepare: 'getting the code', install: 'installing dependencies', session: 'running Claude Code', sync: 'syncing with main', push: 'pushing the branch', preview: 'building the preview', done: 'finishing' };

// What runs on a machine now, each with its task and live log (OP #528).
function CurrentRuns({ runs }: { runs: CurrentRun[] }) {
  if (!runs.length) return <p className="muted small" data-current-runs="0">Nothing running here now.</p>;
  return (
    <ul className="machine-runs small" aria-label="Running now" data-current-runs={runs.length}>
      {runs.map((r) => (
        <li key={r.jobId}>
          <span className={`pill mstatus-${r.status === 'running' ? 'busy' : 'asleep'}`}>{r.status === 'running' ? 'Running' : 'Waiting'}</span>
          <a href={`/?task=${encodeURIComponent(r.ref ?? idRef(r.taskId))}`}>{r.ref ?? idRef(r.taskId)} {r.title}</a>
          <span className="muted">{r.projectName} · {r.status === 'running' ? `${r.phase ? (PHASE[r.phase] ?? titleCase(r.phase)) : 'started'}${r.startedAt ? ` since ${new Date(r.startedAt).toLocaleTimeString()}` : ''}` : `queued ${new Date(r.queuedAt).toLocaleTimeString()}`}</span>
          <a href={r.url}>Live log</a>
        </li>
      ))}
    </ul>
  );
}

// Watching a run on the machine itself: the agent's own commands and where the files are.
function WatchOnMachine({ name }: { name: string }) {
  return (
    <details className="machine-watch small">
      <summary>Watch runs on {name} itself</summary>
      <p className="muted">In Terminal on that machine:</p>
      <pre className="brief">{`node ~/.openpocket/agent.mjs status          # what runs now, with log paths and links
node ~/.openpocket/agent.mjs logs --follow    # follow the newest run until it ends
node ~/.openpocket/agent.mjs logs 77          # one run's log, by job number`}</pre>
      <p className="muted">Each run's log is <code>~/.openpocket/runs/&lt;job&gt;/run.log</code> (the same text as the task's Live log here); the agent's own log is <code>~/.openpocket/agent.log</code>. The code is in <code>~/.openpocket/work/&lt;project&gt;/&lt;task&gt;</code>.</p>
    </details>
  );
}

// Machines (OP #504): where coding runs happen. GitHub Actions is built in; the owner's own computers are paired with
// one command and a code, and everything else is set here.
export function MachinesPage() {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const load = () => api.machines().then(setMachines, (e: Error) => setErr(e.message));
  useEffect(() => { void load(); void api.projects().then(setProjects); const t = setInterval(() => void load(), 15000); return () => clearInterval(t); }, []);
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); await load(); } catch (e) { setErr((e as Error).message); } };

  if (!machines) return err ? <p className="error" role="alert">{err}</p> : <p className="muted">Loading machines…</p>;
  return (
    <div className="usage machines">
      <p className="muted usage-note">Machines run the coding for your tasks. GitHub Actions is always there; add your own computer to run tasks on it for free, with its own Claude login.</p>
      {err && <p className="error" role="alert">{err}</p>}
      {machines.map((m) => <MachineCard key={m.id} m={m} projects={projects} onChange={run} onPair={(p) => setPairing(p)} />)}

      <section className="card" aria-labelledby="m-add">
        <h2 id="m-add">Add a machine</h2>
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) return; void run(async () => { setPairing(await api.addMachine(name.trim())); setName(''); }); }}>
          <input aria-label="Machine name" placeholder="Mac mini" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit">Add machine</button>
        </form>
        {pairing && (
          <div className="pairing" role="status">
            <p>On <strong>{pairing.machine.name}</strong>, run this one command:</p>
            <pre className="brief">{pairing.command}</pre>
            <p className="muted small">The code {pairing.code} works once and stops working at {when(pairing.expiresAt)}. After that, everything is set here.</p>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="m-place">
        <h2 id="m-place">Where each project runs</h2>
        <p className="muted small">The same choice is in each project: Admin → Projects → General → Where tasks run.</p>
        {projects.length === 0 ? <p className="muted">No projects yet.</p> : projects.map((p) => <PlacementRow key={p.id} project={p} machines={machines} onSaved={load} />)}
      </section>
    </div>
  );
}

// Sonnet unless someone picks Opus (OP #536): "Follow the project" uses the project's choice, which is Sonnet by default.
function ModelSelect({ m, set }: { m: Machine; set: (patch: Parameters<typeof api.updateMachine>[1]) => Promise<void> }) {
  return (
    <label title="Opus uses your Claude limits several times faster than Sonnet">Model{' '}
      <select value={m.model ?? ''} data-machine-model onChange={(e) => void set({ model: e.target.value === 'sonnet' || e.target.value === 'opus' ? e.target.value : null })}>
        <option value="">Follow the project (Sonnet unless it picks Opus)</option>
        <option value="sonnet">Sonnet</option>
        <option value="opus">Opus (uses limits much faster)</option>
      </select>
    </label>
  );
}

function MachineCard({ m, projects, onChange, onPair }: { m: Machine; projects: Project[]; onChange: (f: () => Promise<unknown>) => Promise<void>; onPair: (p: Pairing) => void }) {
  const local = m.kind === 'local_agent';
  const [confirm, setConfirm] = useState<number | null>(null);
  const set = (patch: Parameters<typeof api.updateMachine>[1]) => onChange(() => api.updateMachine(m.id, patch));
  return (
    <section className="card machine" aria-label={m.name} data-status={m.status}>
      <h2>{m.name} <span className={`pill mstatus-${m.status}`}>{STATUS[m.status]}</span></h2>
      {!local ? (
        <>
          <p className="muted small">Built in. Always available, runs in parallel, uses GitHub Actions minutes. Cold start of one to three minutes.</p>
          <div className="row machine-set"><ModelSelect m={m} set={set} /></div>
        </>
      ) : (
        <>
          <p className="muted small">
            {m.paired ? `Last seen ${when(m.lastSeenAt)}${m.agentVersion ? `, agent ${m.agentVersion}` : ''}` : 'Not paired yet: run the install command with a pairing code.'}
            {m.ownerName ? ` · Owner ${m.ownerName}` : ''} · {m.running} of {m.capacity} runs now
          </p>
          <CurrentRuns runs={m.currentRuns ?? []} />
          <WatchOnMachine name={m.name} />
          <p className="muted small" data-awake={m.keepAvailable ? (m.awake?.state ?? 'unknown') : 'off'}>{awakeLine(m)}</p>
          {m.awake?.warning && <p className="muted small" data-sleep-warning>{m.awake.warning}{m.awake.onBattery ? ' (on battery now)' : ''}{m.awake.lidClosed ? ' (lid is closed)' : ''}</p>}
          {restartLine(m) && <p className="muted small" data-restart>{restartLine(m)}</p>}
          {powerLine(m) && <p className="muted small" data-power={m.power?.state ?? 'unknown'}>{powerLine(m)}</p>}
          {m.allowApp && <p className="muted small" data-tunnel={m.tunnel?.state ?? 'unknown'}>{tunnelLine(m)}</p>}
          <div className="row machine-set">
            <label>Runs at the same time <input type="number" min={1} max={16} value={m.capacity} onChange={(e) => void set({ capacity: Number(e.target.value) })} /></label>
            <label><input type="checkbox" checked={m.keepAvailable} onChange={(e) => void set({ keepAvailable: e.target.checked })} /> Keep available</label>
            <label title="macOS: start up automatically after a power failure (pmset autorestart)"><input type="checkbox" checked={m.autoRestart} onChange={(e) => void set({ autoRestart: e.target.checked })} /> Start after power failure (Mac)</label>
            <ModelSelect m={m} set={set} />
            <label>Claude login{' '}
              <select value={m.authMode} onChange={(e) => void set({ authMode: e.target.value as Machine['authMode'] })}>
                <option value="subscription">Subscription (signed in on the machine)</option>
                <option value="api_key">API key</option>
              </select>
            </label>
          </div>
          <fieldset className="machine-allow">
            <legend>May run on this machine</legend>
            <label><input type="checkbox" checked={m.allowApp} onChange={(e) => void set({ allowApp: e.target.checked })} /> The app</label>
            <label><input type="checkbox" checked={m.allowSimulator} onChange={(e) => void set({ allowSimulator: e.target.checked })} /> A simulator</label>
            <label><input type="checkbox" checked={m.allowBrowser} onChange={(e) => void set({ allowBrowser: e.target.checked })} /> A browser</label>
            <p className="muted small">Off by default. The production database is never reachable from a task.</p>
          </fieldset>
          {m.kind === 'local_agent' && <p className="muted small" data-default-for>{m.defaultFor?.length ? `Default machine for: ${m.defaultFor.map((p) => p.name).join(', ')}` : 'Not the default machine of any project.'}</p>}
          <fieldset className="machine-allow">
            <legend>Projects this machine may see</legend>
            {projects.length === 0 && <p className="muted small">No projects yet.</p>}
            {projects.map((p) => (
              <label key={p.id}>
                <input type="checkbox" checked={m.allowedProjects.includes(p.id)} onChange={(e) => {
                  if (!e.target.checked) void set({ allowedProjects: m.allowedProjects.filter((x) => x !== p.id) });
                  else setConfirm(p.id);
                }} /> {p.name}
              </label>
            ))}
            {m.allowedProjects.length === 0 && <p className="muted small">None: nothing runs here until you allow a project.</p>}
            {confirm !== null && (
              <div role="alertdialog" aria-label="Confirm" className="confirm">
                <p>This machine will see this project's code and the briefs of its tasks. Allow it?</p>
                <button type="button" onClick={() => { const id = confirm; setConfirm(null); void set({ allowedProjects: [...m.allowedProjects, id], confirmSeesCode: true }); }}>Yes, allow</button>{' '}
                <button type="button" className="ghost" onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            )}
          </fieldset>
          <SlotLimits m={m} set={set} />
          <PreviewHost m={m} projects={projects} set={set} onChange={onChange} />
          <div className="row">
            <button type="button" className="ghost small" onClick={() => void set({ disabled: !m.disabled })}>{m.disabled ? 'Switch on' : 'Switch off'}</button>
            <button type="button" className="ghost small" onClick={() => void onChange(async () => onPair(await api.pairMachine(m.id)))}>New pairing code</button>
            <button type="button" className="ghost small" onClick={() => { if (confirm === null && window.confirm(`Remove ${m.name}?`)) void onChange(() => api.removeMachine(m.id)); }}>Remove</button>
          </div>
        </>
      )}
    </section>
  );
}

const SLOT_STATE: Record<PreviewSlot['state'], string> = { warm: 'Ready', starting: 'Starting', cold: 'Not started', failed: 'Failed', evicted: 'Stopped' };

// Warm slots (OP #720, plan #710): the worktrees this machine keeps for coding runs and previews, one budget for both.
function SlotLimits({ m, set }: { m: Machine; set: (patch: Parameters<typeof api.updateMachine>[1]) => Promise<void> }) {
  const s = m.slots ?? { perProject: 2, diskGb: 20, idleDays: 7 };
  const held = Object.entries(m.warm ?? {});
  return (
    <fieldset className="machine-allow slot-limits" data-slot-limits="1">
      <legend>Warm slots</legend>
      <p className="muted small">The machine keeps a checkout with its dependencies installed per project, so a run starts without a clone or an install. The least recently used one is removed first.</p>
      <div className="row machine-set">
        <label>Slots per project <input type="number" min={1} max={16} aria-label="Slots per project" value={s.perProject} onChange={(e) => void set({ slotsPerProject: Number(e.target.value) })} /></label>
        <label>Disk for all slots (GB) <input type="number" min={1} max={2000} aria-label="Slot disk in GB" value={s.diskGb} onChange={(e) => void set({ slotDiskGb: Number(e.target.value) })} /></label>
        <label>Removed after idle days <input type="number" min={1} max={90} aria-label="Days idle before removal" value={s.idleDays} onChange={(e) => void set({ slotIdleDays: Number(e.target.value) })} /></label>
      </div>
      {held.length > 0 && <p className="muted small">{held.map(([repo, w]) => `${repo}: ${w.slots} slot${w.slots === 1 ? '' : 's'}, ${(w.bytes / 1024 ** 3).toFixed(1)} GB`).join(' · ')}</p>}
    </fieldset>
  );
}

// Preview host (OP #553, plan #475): the machine keeps a few versions of the projects it serves running, so "Try the preview"
// opens at once. Opt-in per machine and project; nothing changes for a project that is not ticked.
function PreviewHost({ m, projects, set, onChange }: { m: Machine; projects: Project[]; set: (patch: Parameters<typeof api.updateMachine>[1]) => Promise<void>; onChange: (f: () => Promise<unknown>) => Promise<void> }) {
  const [reset, setReset] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const allowed = projects.filter((p) => m.allowedProjects.includes(p.id));
  const slots = m.previewSlots ?? [];
  const address = (id: number) => m.previewAddresses?.find((a) => a.projectId === id)?.url ?? null;
  return (
    <fieldset className="machine-allow preview-host" data-preview-host={m.servesPreviews ? 'on' : 'off'}>
      <legend>Serves previews</legend>
      <label><input type="checkbox" checked={m.servesPreviews} onChange={(e) => void set({ servesPreviews: e.target.checked })} /> Build previews on this machine</label>
      <p className="muted small">On: previews of this project's tasks run on this machine. Off: GitHub builds them in the cloud. Either way the link to a preview is the same. While this machine is offline, GitHub builds new previews and the link shows a "not running yet" page until one is up.</p>
      {m.servesPreviews && (
        <>
          <div className="row machine-set">
            <label>Previews kept ready at once <input type="number" min={1} max={64} aria-label="Versions running at once" value={m.previewMaxSlots} onChange={(e) => void set({ previewMaxSlots: Number(e.target.value) })} /></label>
          </div>
          {allowed.length === 0 && <p className="muted small">Allow a project above first. Only allowed projects can be chosen here.</p>}
          {allowed.map((p) => (
            <div key={p.id} className="preview-project" data-preview-project={p.id}>
              <label><input type="checkbox" checked={m.previewProjects.includes(p.id)} onChange={(e) => void set({ previewProjects: e.target.checked ? [...m.previewProjects, p.id] : m.previewProjects.filter((x) => x !== p.id) })} /> {p.name}</label>
              {m.previewProjects.includes(p.id) && (
                <>
                  <WarmSlots project={p} />
                  {address(p.id) ? <p className="muted small">Link: <a href={address(p.id)!}>{address(p.id)}</a></p> : <p className="muted small" role="status" data-no-domain="1">No preview domain is set on the server, so there is no link and previews of {p.name} are still built on GitHub. Set the preview domain first.</p>}
                  {address(p.id) && !slots.some((s) => s.projectId === p.id && s.state === 'warm') && <p className="muted small" role="status" data-no-warm="1">{slots.some((s) => s.projectId === p.id && s.state === 'failed') ? `No version of ${p.name} is ready: the ones below failed to start.` : `No version of ${p.name} is ready yet.`}</p>}
                  <button type="button" className="ghost small" onClick={() => setReset(p.id)}>Reset preview data</button>
                </>
              )}
            </div>
          ))}
          {reset !== null && (
            <div role="alertdialog" aria-label="Confirm reset" className="confirm">
              <p>Reset the test data in {projects.find((p) => p.id === reset)?.name} previews? Anything people added while testing is lost.</p>
              <button type="button" onClick={() => { const id = reset; setReset(null); void onChange(async () => setNote((await api.resetPreviewData(id)).note)); }}>Yes, reset</button>{' '}
              <button type="button" className="ghost" onClick={() => setReset(null)}>Cancel</button>
            </div>
          )}
          {note && <p className="muted small" role="status">{note}</p>}
          {slots.length === 0 ? <p className="muted small" data-slots="0">No previews are running here now.</p> : (
            <ul className="machine-runs small" aria-label="Versions running here" data-slots={slots.length}>
              {slots.map((s) => (
                <li key={s.taskId}>
                  <span className={`pill slot-${s.state}`}>{s.stopped ? 'Stopped' : SLOT_STATE[s.state]}</span>
                  <a href={`/?task=${encodeURIComponent(idRef(s.taskId))}`}>{idRef(s.taskId)} {s.title}</a>
                  <span className="muted">{s.projectName}{s.reason ? ` · ${s.reason.split('\n')[0]}` : ''}{s.lastRequestAt ? ` · opened ${new Date(s.lastRequestAt).toLocaleTimeString()}` : ''}</span>
                  {s.reason && s.reason.includes('\n') && <pre className="muted small" aria-label={`Output of ${idRef(s.taskId)}`} style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{s.reason.split('\n').slice(1).join('\n')}</pre>}
                  {s.state === 'failed' && <button type="button" className="ghost small" aria-label={`Try ${idRef(s.taskId)} again`} onClick={() => void onChange(() => api.retryPreviewSlot(m.id, s.taskId))}>Try again</button>}
                  {(s.state === 'warm' || s.state === 'starting') && <button type="button" className="ghost small" aria-label={`Stop ${idRef(s.taskId)}`} onClick={() => void onChange(() => api.stopPreviewSlot(m.id, s.taskId))}>Stop</button>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </fieldset>
  );
}

// How many versions of one project stay warm (the project setting preview_warm_slots).
function WarmSlots({ project }: { project: Project }) {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => void api.projectSettings(project.id).then((s) => setN(Number(s.values.preview_warm_slots ?? 3)), () => setN(3)), [project.id]);
  if (n === null) return null;
  return <label className="small">Previews kept ready for {project.name} <input type="number" min={1} max={20} aria-label={`Warm versions of ${project.name}`} value={n} onChange={(e) => { const v = Number(e.target.value); setN(v); if (Number.isInteger(v) && v >= 1 && v <= 20) void api.saveProjectSettings(project.id, { preview_warm_slots: v }); }} /></label>;
}

function PlacementRow({ project, machines, onSaved }: { project: Project; machines: Machine[]; onSaved: () => void }) {
  const [p, setP] = useState<Placement | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void api.placement(project.id).then(setP, (e: Error) => setErr(e.message)), [project.id]);
  const save = async (patch: { preset?: Preset; asleep?: AsleepChoice }) => { setErr(''); try { setP(await api.setPlacement(project.id, patch)); } catch (e) { setErr((e as Error).message); } };
  if (!p) return <p className="muted small">{err || `Loading ${project.name}…`}</p>;
  return (
    <div className="placement-row">
      <h3>{project.name}</h3>
      <div className="row">
        <select aria-label={`${project.name} preset`} value={p.preset} onChange={(e) => void save({ preset: e.target.value as Preset })}>
          {p.presets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
        <select aria-label={`${project.name} when the machine is asleep`} value={p.asleep} onChange={(e) => void save({ asleep: e.target.value as AsleepChoice })}>
          {p.asleepChoices.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </div>
      <DefaultMachine projectId={project.id} projectName={project.name} placement={p} machines={machines} onChange={(x) => { setP(x); onSaved(); }} />
      <p className="muted small">{p.presets.find((x) => x.id === p.preset)?.text}</p>
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
