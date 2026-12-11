// Admin → Projects: workspaces and projects on the design system (OP #499 follow-up). Table on desktop, grouped rows on
// phones, one modal per workspace or project with tabs. Replaces the old Projects screen; no old-style controls.
import { useCallback, useEffect, useState } from 'react';
import { DefaultMachine } from './defaultmachine';
import { api, AUTOPILOT_CATEGORIES, type AsleepChoice, type AutopilotCategory, type AutopilotSettings, type AutopilotTemplate, type Machine, type Placement, type Preset, type Project, type ProjectMemory, type ProjectSettings, type StagingStatus, type WorkspaceRow } from './api';
import { TASK_CODE_HELP, cleanCodeInput, codePreview, taskCodeProblem } from '../../api/src/taskref';
import { suggestCode } from './firstrun';
import { WorkspaceModal } from './team';
import { ProjectApprovalsSection } from './teamproject';
import { Btn, Check, DangerRow, DangerZone, Empty, Group, IconBtn, Inline, Modal, Radio, Row, Setting, Table, Toggle, useMobile } from './ui/ui';

const CATEGORY_LABEL: Record<AutopilotCategory, string> = {
  docs: 'Docs and notes', plans: 'Plans: technical questions only', review: 'Review-only', tests: 'Tests only',
  visual: 'Visual changes', database: 'Database', workflow: 'Workflow and release setup',
};
const PREVIEW_KINDS: [NonNullable<Project['previewKind']>, string][] = [['cloudrun', 'App (Cloud Run)'], ['firebase', 'Firebase Hosting'], ['static', 'Static'], ['cad', 'CAD (renders and 3D)'], ['vercel', 'Vercel']];
const list = (t: string) => [...new Set(t.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

function Host({ children }: { children: React.ReactNode }) { return <div className="tm tm-host">{children}</div>; }

// Where this project's tasks run (OP #755). The same preset the Machines page edits, shown in plain words, with the
// machines that may run the project next to it (read-only; managed on Machines).
const MACHINES_HREF = '/#section=machines&view=admin';
function PlacementFields({ project }: { project: Project }) {
  const [p, setP] = useState<Placement | null>(null);
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    void api.placement(project.id).then(setP, (e: Error) => setErr(e.message));
    void api.machines().then(setMachines, () => setMachines([]));
  }, [project.id]);
  const save = async (patch: { preset?: Preset; asleep?: AsleepChoice }) => { setErr(''); try { setP(await api.setPlacement(project.id, patch)); } catch (e) { setErr((e as Error).message); } };
  if (!p) return <Setting label="Where tasks run">{err ? <span className="error" role="alert">{err}</span> : <span className="muted">Loading…</span>}</Setting>;
  const mine = (machines ?? []).filter((m) => m.kind === 'local_agent' && !m.disabled && m.allowedProjects.includes(project.id));
  const text = p.presets.find((x) => x.id === p.preset)?.text;
  return (
    <>
      <Setting label="Where tasks run" help={text}>
        <select aria-label="Where tasks run" value={p.preset} onChange={(e) => void save({ preset: e.target.value as Preset })}>
          {p.presets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </Setting>
      <Setting label="Default machine" help="New features and tasks run here unless a feature picks another machine.">
        <DefaultMachine projectId={project.id} projectName={project.name} placement={p} machines={machines ?? []} onChange={setP} />
      </Setting>
      {p.preset !== 'always_github' && (
        <Setting label="If the machine is asleep">
          <select aria-label="If the machine is asleep" value={p.asleep} onChange={(e) => void save({ asleep: e.target.value as AsleepChoice })}>
            {p.asleepChoices.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </Setting>
      )}
      <Setting label="Machines allowed" help={p.preset !== 'always_github' && machines && mine.length === 0 ? 'No machine may run this project yet, so every task goes to GitHub Actions. Allow one on the Machines page.' : 'GitHub Actions is always the fallback. Change which machines may run this project on the Machines page.'}>
        <span>{machines === null ? 'Loading…' : mine.length ? mine.map((m) => m.name).join(', ') : 'None'} · <a className="tm-link" href={MACHINES_HREF}>Manage machines</a></span>
      </Setting>
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}

function AutopilotFields({ value, onChange }: { value: AutopilotSettings; onChange: (s: AutopilotSettings) => void }) {
  return (
    <>
      <Setting label="Approve changes up to risk" help="0 approves nothing, 0.35 only low-risk changes, 1 everything. Money, payments, customer data, privacy and security score high by themselves.">
        <span className="tm-range"><input type="range" min={0} max={1} step={0.05} value={value.riskThreshold} aria-label="Risk threshold" onChange={(e) => onChange({ ...value, riskThreshold: Number(e.target.value) })} /><b>{value.riskThreshold.toFixed(2)}</b></span>
      </Setting>
      <Setting label="It may do these jobs for you" help="Business questions in plans always go to you.">
        <div className="tm-checks">{AUTOPILOT_CATEGORIES.map((c) => <Check key={c} checked={value.categories[c]} label={CATEGORY_LABEL[c]} onChange={(v) => onChange({ ...value, categories: { ...value.categories, [c]: v } })} />)}</div>
      </Setting>
      <Setting label="Go live by themselves" help="Approved docs, plans and review-only tasks. Off: it stops and asks you to review them first.">
        <Toggle on={value.goLive} label="Go live by themselves" onChange={(v) => onChange({ ...value, goLive: v })} />
      </Setting>
    </>
  );
}

function TemplatesModal({ templates, projects, onChanged, onClose }: { templates: AutopilotTemplate[]; projects: Project[]; onChanged: () => void; onClose: () => void }) {
  const blank: AutopilotSettings = { enabled: true, riskThreshold: 0.35, categories: { docs: true, plans: true, review: true, tests: true, visual: false, database: false, workflow: false }, goLive: false };
  const [draft, setDraft] = useState<{ name: string; settings: AutopilotSettings } | null>(null);
  const [message, setMessage] = useState('');
  const run = async (fn: () => Promise<unknown>, done = '') => {
    try { await fn(); setMessage(done); } catch (e) { setMessage((e as Error).message); }
    onChanged();
  };
  return (
    <Modal title="Autopilot templates" onClose={onClose}>
      <p className="tm-note first">Set autopilot up once, then apply it to any or all projects, or start a new project from it.</p>
      {templates.length === 0 && !draft && <p className="tm-note">No templates yet.</p>}
      {templates.map((t) => (
        <Setting key={t.id} label={t.name} help={t.warnings.join(' ') || undefined}>
          <span className="tm-acts">
            <Btn onClick={() => setDraft({ name: t.name, settings: t.settings })}>Edit</Btn>
            <Btn onClick={() => { if (projects.length && confirm(`Apply “${t.name}” to all ${projects.length} projects? It replaces their autopilot settings.`)) void run(() => api.applyAutopilotTemplate(t.id, 'all'), `Applied “${t.name}” to all projects.`); }}>Apply to all</Btn>
            <IconBtn n="trash" tip="Delete template" danger onClick={() => { if (confirm(`Delete the template “${t.name}”? Projects keep their settings.`)) void run(() => api.deleteAutopilotTemplate(t.id)); }} />
          </span>
        </Setting>
      ))}
      {draft ? (
        <>
          <Setting label="Template name"><Inline label="template name" value={draft.name} placeholder="Name" onSave={(v) => setDraft({ ...draft, name: v })} /></Setting>
          <AutopilotFields value={draft.settings} onChange={(settings) => setDraft({ ...draft, settings })} />
          <div className="tm-after">
            <Btn primary disabled={!draft.name.trim()} onClick={() => void run(() => api.saveAutopilotTemplate(draft.name.trim(), draft.settings), `Saved “${draft.name.trim()}”.`).then(() => setDraft(null))}>Save template</Btn>{' '}
            <Btn onClick={() => setDraft(null)}>Cancel</Btn>
          </div>
        </>
      ) : <div className="tm-after"><Btn icon="plus" onClick={() => setDraft({ name: '', settings: blank })}>New template</Btn></div>}
      {message && <p className="tm-note">{message}</p>}
    </Modal>
  );
}

function SizingFields({ project }: { project: Project }) {
  const [data, setData] = useState<ProjectSettings | null>(null);
  const [error, setError] = useState('');
  useEffect(() => void api.projectSettings(project.id).then(setData).catch((e: Error) => setError(e.message)), [project.id]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return null;
  const save = async (key: string, value: number | boolean) => {
    setError('');
    try { setData(await api.saveProjectSettings(project.id, { [key]: value })); } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <p className="tm-note first">How long or how much. They never change which steps exist.</p>
      {data.definitions.filter((d) => d.key !== 'staging_sync' && d.key !== 'train_enabled' && d.type !== 'choice').map((d) => {
        const v = data.values[d.key];
        return (
          <Setting key={d.key} label={d.label}>
            {d.type === 'boolean'
              ? <Toggle on={v === true} label={d.label} onChange={(on) => void save(d.key, on)} />
              : <Inline label={d.label} type="number" value={String(v)} onSave={(t) => { const n = Number(t); if (t !== '' && n !== v) void save(d.key, n); }} />}
          </Setting>
        );
      })}
    </>
  );
}


// OP #648: the prod train is off by default. Off: each approved task goes to prod by itself, in turn; a newer code deploy replaces a
// running one, a database or workflow deploy always finishes first. On: the old train batches tasks. Refused while a batch is in flight.
function TrainFields({ project }: { project: Project }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => void api.projectSettings(project.id).then((d) => setOn(d.values.train_enabled === true)).catch((e: Error) => setError(e.message)), [project.id]);
  if (on === null) return error ? <p className="error" role="alert">{error}</p> : null;
  const toggle = async (v: boolean) => {
    setError('');
    try { const d = await api.saveProjectSettings(project.id, { train_enabled: v }); setOn(d.values.train_enabled === true); } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <Setting label="Prod train" help={on ? 'Approved tasks are batched and go out together after a short window.' : 'Off: each approved task goes to prod by itself, one deploy each, in turn. A newer code deploy replaces a running one; a database or workflow deploy always finishes first.'}>
        <Toggle on={on} label="Prod train" onChange={(v) => void toggle(v)} />
      </Setting>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

// Staging sync (OP #538): off skips deploy.yml's sync-staging job (no Actions minutes); "Sync staging now" catches up once.
function StagingSyncFields({ project }: { project: Project }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [status, setStatus] = useState<StagingStatus | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const loadStatus = useCallback(() => api.stagingStatus(project.id).then(setStatus).catch(() => setStatus(null)), [project.id]);
  useEffect(() => {
    void api.projectSettings(project.id).then((d) => setOn(d.values.staging_sync !== false)).catch((e: Error) => setError(e.message));
    void loadStatus();
  }, [project.id, loadStatus]);
  if (on === null) return error ? <p className="error" role="alert">{error}</p> : null;
  const toggle = async (v: boolean) => {
    setError(''); setNote('');
    try {
      const d = await api.saveProjectSettings(project.id, { staging_sync: v });
      setOn(d.values.staging_sync !== false);
      if (d.warning) setError(d.warning);
      void loadStatus();
    } catch (e) { setError((e as Error).message); }
  };
  const syncNow = async () => {
    setBusy(true); setError(''); setNote('');
    try { const r = await api.syncStagingNow(project.id); setNote(r.text); setStatus(r.status); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const pill = status?.state === 'behind' ? <span className="tm-pill disabled">Out of date</span>
    : status?.state === 'in_sync' ? <span className="tm-pill active">Up to date</span>
    : status?.state === 'no_branch' ? <span className="tm-pill">No staging branch</span> : null;
  return (
    <>
      <Setting label="Staging sync" help={on ? 'After every prod deploy, main is merged into staging and staging deploys. Uses Actions minutes each time.' : 'Off: deploys skip the staging sync, so staging falls behind prod until you sync it.'}>
        <Toggle on={on} label="Staging sync" onChange={(v) => void toggle(v)} />
      </Setting>
      <Setting label="Staging now" help={status?.text ?? 'Reading staging from GitHub…'}>
        <span className="tm-acts">{pill}<Btn icon="refresh" disabled={busy} onClick={() => void syncNow()}>{busy ? 'Syncing…' : 'Sync staging now'}</Btn></span>
      </Setting>
      {note && <p className="tm-note" role="status">{note}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

// How often the full test suite runs on main (OP #638, plan #633 part 3). The nightly workflow reads the setting.
export const TEST_FREQUENCY: { value: string; label: string; help: string }[] = [
  { value: 'nightly', label: 'Once a day, in the evening', help: 'A full run on main every evening. The default.' },
  { value: 'every_feature_deploy', label: 'On every feature deploy', help: 'When a feature goes live. Fits projects that bundle tasks into features and deploy less often.' },
  { value: 'every_deploy', label: 'On every deploy', help: 'Every prod deploy gets the full suite. Most Actions minutes.' },
];

function TestFrequencyFields({ project }: { project: Project }) {
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => void api.projectSettings(project.id).then((d) => setValue(String(d.values.full_test_frequency ?? 'nightly'))).catch((e: Error) => setError(e.message)), [project.id]);
  if (value === null) return error ? <p className="error" role="alert">{error}</p> : null;
  const save = async (v: string) => {
    setError('');
    try { const d = await api.saveProjectSettings(project.id, { full_test_frequency: v }); setValue(String(d.values.full_test_frequency ?? v)); } catch (e) { setError((e as Error).message); }
  };
  const current = TEST_FREQUENCY.find((o) => o.value === value);
  return (
    <>
      <Setting label="Run the full test suite" help={current?.help}>
        <span className="tm-acts">
          {TEST_FREQUENCY.map((o) => <Radio key={o.value} name={`test-frequency-${project.id}`} checked={value === o.value} onChange={() => void save(o.value)} label={o.label} />)}
        </span>
      </Setting>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

// The task code of a project (OP #665): every task is CODE-n. Owners and admins change it; the server says if another project has it.
function TaskCodeField({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const [value, setValue] = useState(project.code);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => setValue(project.code), [project.code]);
  const problem = value === project.code ? null : taskCodeProblem(value);
  const save = async () => {
    setError(''); setNote('');
    try {
      const r = await api.renameProjectCode(project.id, value.trim().toUpperCase());
      setNote(`Tasks are now ${r.code}-n. ${r.previous} no longer works.`);
      onChanged();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Setting label="Task code" help={<>{TASK_CODE_HELP} Tasks show as <b>{codePreview(value, 1)}</b>. Existing tasks keep their numbers; the old code stops working.</>}>
      <span className="tm-acts">
        <input aria-label="Task code" className="mono" value={value} maxLength={8} style={{ width: '7em' }} onChange={(e) => { setValue(cleanCodeInput(e.target.value)); setError(''); setNote(''); }} />
        <Btn disabled={value === project.code || !!problem} onClick={() => void save()}>Save</Btn>
      </span>
      {problem && value && <p className="error" role="alert">{problem}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {note && <p className="tm-note" role="status">{note}</p>}
    </Setting>
  );
}

// Project memory (OP #722): size and age of .openpocket/memory.md, and a button that asks for a refresh task (a normal pull request).
function MemoryField({ project }: { project: Project }) {
  const [m, setM] = useState<ProjectMemory | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(() => { void api.projectMemory(project.id).then(setM, () => setM(null)); }, [project.id]);
  useEffect(load, [load]);
  const age = !m || m.ageDays === null ? '' : m.ageDays === 0 ? ', changed today' : `, changed ${m.ageDays} day${m.ageDays === 1 ? '' : 's'} ago`;
  const text = !m ? 'Reading…' : !m.exists ? 'No memory yet.' : `About ${m.tokens.toLocaleString('en-US')} tokens (${Math.max(1, Math.round(m.bytes / 1024))} KB)${age}${m.overBudget ? ', over the 4,000 token budget' : ''}.`;
  return (
    <Setting label="Project memory" help="A short map of the project in the repo (.openpocket/memory.md). Every task reads it first. Only a refresh task changes it, through a normal pull request.">
      <span className="tm-acts" data-testid="project-memory">
        <span role="status">{text}</span>
        <Btn icon="refresh" disabled={!m || m.open} onClick={() => { setNote(''); void api.refreshProjectMemory(project.id).then(() => { setNote('Refresh task started.'); load(); }, (e: Error) => setNote(e.message)); }}>{m?.open ? 'Refresh running' : 'Refresh memory'}</Btn>
        {note && <span className="muted small">{note}</span>}
      </span>
    </Setting>
  );
}

function ProjectModal({ project: p, templates, onClose, onChanged }: { project: Project; templates: AutopilotTemplate[]; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState('General');
  const [error, setError] = useState('');
  const patch = async (body: Record<string, unknown>) => {
    setError('');
    try { await api.patchProject(p.id, body); onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const ap = p.autopilot;
  const [resync, setResync] = useState<string[] | null>(null);
  return (
    <Modal title={p.name} eyebrow="Project" onClose={onClose} tabs={['General', 'Deploy', 'Autopilot', 'Approvals', 'Limits', 'Danger']} tab={tab} onTab={setTab}>
      {error && <p className="error" role="alert">{error}</p>}
      {tab === 'General' && (
        <>
          <Setting label="Name"><Inline label="project name" value={p.name} onSave={(v) => v && v !== p.name && void patch({ name: v })} /></Setting>
          <TaskCodeField project={p} onChanged={onChanged} />
          <Setting label="Repository" help={`Say “${p.slug}” to the assistant.`}><a className="tm-link mono" href={`https://github.com/${p.repoOwner}/${p.repoName}`} target="_blank" rel="noreferrer">{p.repoOwner}/{p.repoName}</a></Setting>
          <Setting label="Active" help="Off hides it from the assistant and stops new tasks."><Toggle on={p.enabled} label="Active" onChange={(v) => void patch({ enabled: v })} /></Setting>
          <Setting label="Web search for docs"><Toggle on={p.webSearch} label="Web search for docs" onChange={(v) => void patch({ webSearch: v })} /></Setting>
          <Setting label="App paths" help="Folders that are the app even if they look like docs, e.g. docs/."><Inline label="app paths" value={(p.appPaths ?? []).join(', ')} placeholder="none" onSave={(v) => void patch({ appPaths: list(v) })} /></Setting>
          <Setting label="Extra secrets" help="Names only, e.g. SPIKE_TOKEN. Sessions get them as environment variables, so list only secrets meant for the agent."><Inline label="extra secrets" mono value={(p.extraSecrets ?? []).join(', ')} placeholder="none" onSave={(v) => void patch({ extraSecrets: list(v) })} /></Setting>
          {(p.workflowDropped ?? []).length > 0 && (
            <Setting label="Removed by re-sync" help={(p.workflowDropped ?? []).join(', ')}>
              <span className="tm-acts">
                <Btn onClick={() => void patch({ extraSecrets: [...new Set([...(p.extraSecrets ?? []), ...(p.workflowDropped ?? [])])] })}>Add back</Btn>
                <Btn onClick={() => void api.dismissDropped(p.id).then(onChanged)}>Dismiss</Btn>
              </span>
            </Setting>
          )}
          <PlacementFields project={p} />
          <Setting label="Re-sync" help="Rewrites the workflow, secrets and CLAUDE.md block in the repo.">
            <Btn icon="refresh" onClick={() => void api.resyncProject(p.id).then((r) => setResync(r.steps), (e: Error) => setError(e.message))}>Re-sync</Btn>
          </Setting>
          {resync && <ul className="tm-plain">{resync.map((s) => <li key={s}>{s}</li>)}</ul>}
          <MemoryField project={p} />
          <Setting label="Move to another repository" help={`Points ${p.name} at a different repo and keeps its tasks, numbers and history. Refused while any task is running, queued or going live. ${(p.previousRepos ?? []).length ? `Earlier: ${(p.previousRepos ?? []).join(', ')}.` : ''}`}>
            <Inline label="new repository" mono value="" placeholder="owner/name" onSave={(v) => {
              const repo = v.trim();
              if (!repo) return;
              if (!window.confirm(`Move ${p.name} from ${p.repoOwner}/${p.repoName} to ${repo}? OpenPocket will build, merge and deploy from the new repository.`)) return;
              setError('');
              void api.moveProject(p.id, repo).then((r) => { setResync([r.text, ...r.steps]); onChanged(); }, (e: Error) => setError(e.message));
            }} />
          </Setting>
        </>
      )}
      {tab === 'Deploy' && (
        <>
          <Setting label="Preview type">
            <select aria-label="Preview type" value={p.previewKind ?? 'cloudrun'} onChange={(e) => void patch({ previewKind: e.target.value })}>
              {PREVIEW_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Setting>
          <Setting label="Also require approval on GitHub" help={p.prodApproval === 'github_approval' ? 'Final production approval: your approval in OpenPocket, then a second review on GitHub (Review deployments on the Deploy run) before it goes live.' : 'Final production approval: your approval in OpenPocket is enough. The production deploy does not wait for a review on GitHub.'}>
            <Toggle on={p.prodApproval === 'github_approval'} label="Also require approval on GitHub" onChange={(v) => void patch({ prodApproval: v ? 'github_approval' : 'voice_confirm' })} />
          </Setting>
          <Setting label="Auto-deploy when checks pass" help={p.autoDeploy ? 'Changes go live without anyone reviewing them. Switch this off once you have real users.' : undefined}>
            <Toggle on={!!p.autoDeploy} label="Auto-deploy when checks pass" onChange={(v) => { if (v && !window.confirm(`Turn on going live automatically for ${p.name}? Finished tasks will go live as soon as their checks pass, without anyone reviewing them.`)) return; void patch({ autoDeploy: v }); }} />
          </Setting>
          <Setting label="Enhanced security" help={p.enhancedSecurity ? 'Approval codes go only to your phone.' : 'The assistant reads the approval code out.'}>
            <Toggle on={p.enhancedSecurity} label="Enhanced security" onChange={(v) => { if (!v && !window.confirm(`Switch off enhanced security for ${p.name}? Approval codes will appear in the assistant's replies again, so the assistant could read them out without you.`)) return; void patch({ enhancedSecurity: v }); }} />
          </Setting>
          {p.hasDeployPipeline === false && <p className="tm-note">Nothing to put live was detected. Approving adds it to main and that is the end.</p>}
          <TrainFields project={p} />
          <StagingSyncFields project={p} />
          <TestFrequencyFields project={p} />
          {p.stagingUrl && <Setting label="Staging"><a className="tm-link" href={p.stagingUrl} target="_blank" rel="noreferrer">{p.stagingUrl}</a></Setting>}
        </>
      )}
      {tab === 'Autopilot' && ap && (
        <>
          <Setting label="Autopilot" help="Approves low-risk work for you, within the limits below."><Toggle on={ap.enabled} label="Autopilot" onChange={(v) => void patch({ autopilot: { enabled: v } })} /></Setting>
          {ap.enabled && <AutopilotFields value={ap} onChange={(s) => void patch({ autopilot: { riskThreshold: s.riskThreshold, categories: s.categories, goLive: s.goLive } })} />}
          {ap.enabled && (p.autopilotWarnings ?? []).map((w) => <p key={w} className="tm-note">{w}</p>)}
          {templates.length > 0 && (
            <Setting label="Apply a template">
              <select aria-label="Apply a template" value="" onChange={(e) => { const id = Number(e.target.value); if (id) void api.applyAutopilotTemplate(id, [p.id]).then(onChanged, (er: Error) => setError(er.message)); }}>
                <option value="">Choose…</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Setting>
          )}
        </>
      )}
      {tab === 'Approvals' && <ProjectApprovalsSection project={p} />}
      {tab === 'Limits' && <SizingFields project={p} />}
      {tab === 'Danger' && (
        <DangerZone>
          <DangerRow title="Remove project" text="Removes it from OpenPocket with its task history. The repository is untouched." action={<Btn danger icon="trash" onClick={() => { if (confirm(`Remove ${p.name} from OpenPocket? Its task history goes too. The repo is untouched.`)) void api.removeProject(p.id).then(() => { onChanged(); onClose(); }, (e: Error) => setError(e.message)); }}>Remove</Btn>} />
        </DangerZone>
      )}
    </Modal>
  );
}

function AddProjectModal({ templates, onClose, onAdded }: { templates: AutopilotTemplate[]; onClose: () => void; onAdded: () => void }) {
  const [form, setForm] = useState({ repo: '', name: '', code: '', stagingUrl: '', githubApproval: false });
  const [codeEdited, setCodeEdited] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [error, setError] = useState('');
  const [steps, setSteps] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const r = await api.addProject({
        repo: form.repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, ''),
        name: form.name.trim() || undefined, code: form.code.trim() || undefined, stagingUrl: form.stagingUrl.trim() || null,
        prodApproval: form.githubApproval ? 'github_approval' : 'voice_confirm',
        autopilotTemplateId: templateId ? Number(templateId) : undefined,
      });
      setSteps(r.steps);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  if (steps) {
    return <Modal title="Connected" onClose={() => { onAdded(); onClose(); }}><ul className="tm-plain">{steps.map((s) => <li key={s}>{s}</li>)}</ul><div className="tm-after"><Btn primary onClick={() => { onAdded(); onClose(); }}>Done</Btn></div></Modal>;
  }
  return (
    <Modal title="New project" onClose={onClose}>
      <p className="tm-note first">First tick the repo on OpenPocket's GitHub token: edit the token, add the repo under Repository access, save. <a className="tm-link" href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noreferrer">Open GitHub tokens</a></p>
      <div className="tm-org-flow">
        <label className="tm-fl">Repository<input autoFocus placeholder="acme/demo-app" value={form.repo} onChange={(e) => setForm({ ...form, repo: e.target.value })} /></label>
        <label className="tm-fl">Name (optional)<input placeholder="Demo Ledger" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, ...(codeEdited ? {} : { code: suggestCode(e.target.value) }) })} /></label>
        <label className="tm-fl">Task code (optional)<input aria-label="Task code" className="mono" placeholder="DL" maxLength={8} value={form.code} onChange={(e) => { setCodeEdited(true); setForm({ ...form, code: cleanCodeInput(e.target.value) }); }} /></label>
        <p className="tm-note">{form.code ? `Tasks will be ${codePreview(form.code)}` : 'Without one, it is made from the name.'} {TASK_CODE_HELP}</p>
        {form.code && taskCodeProblem(form.code) && <p className="error" role="alert">{taskCodeProblem(form.code)}</p>}
        <label className="tm-fl">Staging URL (optional)<input value={form.stagingUrl} onChange={(e) => setForm({ ...form, stagingUrl: e.target.value })} /></label>
        <Check checked={form.githubApproval} label="Also require approval in GitHub before production deploys" onChange={(v) => setForm({ ...form, githubApproval: v })} />
        {templates.length > 0 && (
          <label className="tm-fl">Autopilot
            <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}><option value="">Off (set it up later)</option>{templates.map((t) => <option key={t.id} value={t.id}>Start from “{t.name}”</option>)}</select>
          </label>
        )}
        <p className="tm-note">OpenPocket sets up the repo's secrets, workflow and CLAUDE.md rules itself.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <Btn primary disabled={busy || !form.repo.includes('/') || (!!form.code && !!taskCodeProblem(form.code))} onClick={() => void submit()}>{busy ? 'Connecting…' : 'Connect'}</Btn>
      </div>
    </Modal>
  );
}

export function ProjectsPage() {
  const mobile = useMobile();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [templates, setTemplates] = useState<AutopilotTemplate[]>([]);
  const [ws, setWs] = useState<WorkspaceRow | 'new' | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [tpl, setTpl] = useState(false);
  const load = useCallback(() => {
    void api.projects().then(setProjects);
    void api.workspaces().then(setWorkspaces, () => undefined);
    void api.autopilotTemplates().then((r) => setTemplates(r.templates), () => undefined);
  }, []);
  useEffect(load, [load]);
  const open = projects?.find((p) => p.id === openId) ?? null;
  const cur = workspaces.find((w) => w.id === sel) ?? workspaces[0];
  const inWs = (p: Project) => !cur || cur.projects.some((x) => x.id === p.id);
  const shown = (projects ?? []).filter(inWs);
  const modals = (
    <>
      {ws && <WorkspaceModal ws={ws === 'new' ? null : ws} canEdit onClose={() => setWs(null)} onChanged={load} />}
      {open && <ProjectModal project={open} templates={templates} onClose={() => setOpenId(null)} onChanged={load} />}
      {adding && <AddProjectModal templates={templates} onClose={() => setAdding(false)} onAdded={load} />}
      {tpl && <TemplatesModal templates={templates} projects={projects ?? []} onChanged={load} onClose={() => setTpl(false)} />}
    </>
  );
  if (mobile) {
    return (
      <Host>
        <Group title="Workspaces">
          {workspaces.map((w) => <Row key={w.id} icon="grid" label={w.name} sub={`${w.projects.length} projects`} value={cur?.id === w.id ? 'Shown' : undefined} onClick={() => { setSel(w.id); setWs(w); }} />)}
          <Row icon="plus" label="New workspace" chevron={false} onClick={() => setWs('new')} />
        </Group>
        <Group title={`Projects${cur ? ` in ${cur.name}` : ''}`}>
          {shown.map((p) => <Row key={p.id} icon="folder" label={p.name} sub={`${p.repoOwner}/${p.repoName}`} value={p.autopilot?.enabled ? 'Autopilot' : undefined} onClick={() => setOpenId(p.id)} />)}
          {projects?.length === 0 && <Row label="No projects yet" chevron={false} />}
          <Row icon="plus" label="New project" chevron={false} onClick={() => setAdding(true)} />
        </Group>
        <Group hint="Set autopilot up once, then apply it to projects."><Row icon="cog" label="Autopilot templates" value={templates.length} onClick={() => setTpl(true)} /></Group>
        {modals}
      </Host>
    );
  }
  return (
    <Host>
      <Table id={(w) => String(w.id)} rows={workspaces} selected={cur ? String(cur.id) : undefined} onRow={(w) => setSel(w.id)}
        cols={[
          { label: 'Workspace', primary: true, w: '50%', render: (w) => w.name },
          { label: 'Projects', w: '25%', render: (w) => w.projects.length },
          { label: 'Actions', act: true, w: '25%', render: (w) => <span className="tm-acts"><IconBtn n="gear" tip="Workspace settings" onClick={() => setWs(w)} /></span> },
        ]} />
      <div className="tm-after"><Btn icon="plus" onClick={() => setWs('new')}>New workspace</Btn></div>
      {cur && <h2 className="tm-h2">Projects in {cur.name}</h2>}
      {shown.length ? (
        <Table id={(p) => String(p.id)} rows={shown} onRow={(p) => setOpenId(p.id)}
          cols={[
            { label: 'Project', primary: true, w: '24%', render: (p) => p.name },
            { label: 'Repo', w: '30%', render: (p) => <span className="mono">{p.repoOwner}/{p.repoName}</span> },
            { label: 'Active', w: '12%', render: (p) => <Toggle on={p.enabled} label={`Active ${p.name}`} onChange={(v) => void api.patchProject(p.id, { enabled: v }).then(load)} /> },
            { label: 'Autopilot', w: '14%', render: (p) => <Toggle on={!!p.autopilot?.enabled} label={`Autopilot ${p.name}`} onChange={(v) => void api.patchProject(p.id, { autopilot: { enabled: v } }).then(load)} /> },
            { label: 'Actions', act: true, w: '20%', render: (p) => <span className="tm-acts"><IconBtn n="gear" tip="Project settings" onClick={() => setOpenId(p.id)} /></span> },
          ]} />
      ) : <Empty icon="folder" title="No projects yet" text="Connect the first app." />}
      <div className="tm-after"><Btn icon="plus" onClick={() => setAdding(true)}>New project</Btn>{' '}<Btn icon="cog" onClick={() => setTpl(true)}>Autopilot templates</Btn></div>
      {modals}
    </Host>
  );
}
