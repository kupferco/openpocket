// Admin → AI and keys, and Admin → Planning (OP #499 follow-up): the setup and sizing pages on the design system.
import { useEffect, useState } from 'react';
import { api, type DoctorCheck, type NotificationSettings, type NotifyChannels, type Project, type ProjectSettings, type Setup } from './api';
import { THEME_LABEL, THEMES, useTheme } from './theme';
import { Btn, Check, Group, Inline, Setting, Tabs, Toggle } from './ui/ui';

function Host({ children }: { children: React.ReactNode }) { return <div className="tm tm-host">{children}</div>; }

function CopyBtn({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return <Btn icon="link" onClick={() => { void navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done ? 'Copied' : 'Copy'}</Btn>;
}

function Section({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <section className="tm-sec"><h2 className="tm-h2">{title}</h2>{hint && <p className="tm-note first">{hint}</p>}{children}</section>;
}

function Appearance() {
  const [theme, set] = useTheme();
  return (
    <Section title="Theme" hint="System follows your device. Saved in this browser only.">
      <Tabs tabs={THEMES.map((t) => THEME_LABEL[t])} tab={THEME_LABEL[theme]} onTab={(l) => set(THEMES.find((t) => THEME_LABEL[t] === l)!)} />
    </Section>
  );
}

const NOTIFY_ROWS: { key: keyof NotificationSettings; label: string; hint: string }[] = [
  { key: 'live', label: 'A task you approved is live in production', hint: 'Not sent for automatic retries or plan merges.' },
  { key: 'risky_kind', label: 'A task became a database or workflow change', hint: 'Recommended: it stops for your decision.' },
  { key: 'draft_deleted', label: 'Warn before a draft sketch is deleted', hint: 'Three days ahead.' },
];

function Notifications() {
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void api.notificationSettings().then(setS, () => setErr('Could not load the settings.')), []);
  if (err) return <p className="error" role="alert">{err}</p>;
  if (!s) return null;
  const set = (key: keyof NotificationSettings, value: boolean) => {
    const before = s;
    setS({ ...s, [key]: value });
    api.saveNotificationSettings({ [key]: value }).then(setS, () => { setS(before); setErr('Could not save.'); });
  };
  return (
    <Section title="Which events notify you" hint="Quiet by default: what the system fixes by itself is only in the feed.">
      <Setting label="Needs action and Ready for you" help="Always on, and decisions like approvals."><Toggle on label="Needs action and Ready for you" onChange={() => undefined} /></Setting>
      {NOTIFY_ROWS.map((r) => <Setting key={r.key} label={r.label} help={r.hint}><Toggle on={s[r.key]} label={r.label} onChange={(v) => set(r.key, v)} /></Setting>)}
      <Setting label="Show autopilot steps" help="Also tell me about things OpenPocket did by itself."><Toggle on={s.strict} label="Show autopilot steps" onChange={(v) => set('strict', v)} /></Setting>
    </Section>
  );
}

function Channels() {
  const [c, setC] = useState<NotifyChannels | null>(null);
  const [msg, setMsg] = useState('');
  const [test, setTest] = useState('Send a test');
  useEffect(() => void api.notifyChannels().then(setC), []);
  if (!c) return null;
  const run = (p: Promise<NotifyChannels>, done: string) => p.then((v) => { setC(v); setMsg(done); }, (e: Error) => setMsg(e.message));
  return (
    <Section title="Phone notifications" hint={c.topic ? <>Install the free ntfy app, tap +, and subscribe to this topic. Keep it private: anyone with it can read your pings. <a className="tm-link" href="https://ntfy.sh/app" target="_blank" rel="noreferrer">Get the app</a></> : 'Off. Run npm run deploy:secrets, then npm run deploy, to switch it on.'}>
      {c.topic && (
        <Setting label="ntfy topic"><span className="tm-acts"><code className="mono">{c.topic}</code><CopyBtn value={c.topic} /></span></Setting>
      )}
      {c.topic && (
        <Setting label="Test"><span className="tm-acts">
          <Btn icon="bell" onClick={() => void api.notifyTest().then(() => setTest('Sent'), () => setTest('Failed'))}>{test}</Btn>
          {c.rotatable && <Btn onClick={() => { if (window.confirm('Make a new topic? Subscribe to it in the ntfy app; the old one stops working.')) void run(api.rotateNotifyTopic(), 'New topic made. Subscribe to it in the ntfy app.'); }}>Make a new topic</Btn>}
        </span></Setting>
      )}
      {c.rotatable ? (
        <>
          <Setting label="Email" help="Optional."><Inline label="email" type="email" value={c.email ?? ''} placeholder="you@example.com" onSave={(v) => void run(api.saveNotifyChannels({ email: v, whatsapp: c.whatsapp ?? '' }), 'Saved.')} /></Setting>
          <Setting label="WhatsApp number"><Inline label="whatsapp" type="tel" value={c.whatsapp ?? ''} placeholder="+15551234567" onSave={(v) => void run(api.saveNotifyChannels({ email: c.email ?? '', whatsapp: v }), 'Saved.')} /></Setting>
          <Setting label="Enhanced security" help={`Send deploy codes to me instead of reading them out. Codes go to your email address${c.emailReady && c.email ? '' : ' (not possible yet: save an address and the server needs email set up)'}, otherwise to the ntfy topic.`}>
            <Toggle on={Boolean(c.enhancedSecurity)} label="Enhanced security" onChange={(v) => void run(api.saveNotifyChannels({ enhancedSecurity: v }), v ? 'Enhanced security is on.' : 'Enhanced security is off.')} />
          </Setting>
        </>
      ) : <Setting label="Email"><span className="tm-val">{c.email ? 'On' : 'Off'}</span></Setting>}
      {msg && <p className="tm-note" role="status">{msg}</p>}
    </Section>
  );
}

function Doctor() {
  const [checks, setChecks] = useState<DoctorCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = () => { setBusy(true); setErr(''); api.doctor().then((r) => setChecks(r.checks)).catch((e: Error) => setErr(e.message)).finally(() => setBusy(false)); };
  return (
    <Section title="Health check" hint="Checks the database, tokens, notifications and the preview, staging and production setup of every project.">
      <Setting label="Run the check"><Btn icon="refresh" disabled={busy} onClick={run}>{busy ? 'Checking…' : checks ? 'Check again' : 'Run the check'}</Btn></Setting>
      {err && <p className="error" role="alert">{err}</p>}
      {checks?.map((c) => <Setting key={c.id} label={c.title} help={c.fix && c.level !== 'ok' ? `${c.detail} Fix: ${c.fix}` : c.detail}><span className={c.level === 'ok' ? 'tm-val' : 'tm-flag'}>{c.level === 'ok' ? 'OK' : c.level === 'warn' ? 'Warning' : 'Problem'}</span></Setting>)}
    </Section>
  );
}

export function SetupPage() {
  const [setup, setSetup] = useState<Setup | null>(null);
  useEffect(() => void api.setup().then(setSetup), []);
  if (!setup) return null;
  return (
    <Host>
      <Appearance />
      <Notifications />
      <Section title="Connect the Claude app" hint="In Claude: Settings → Connectors → Add custom connector, and paste this URL. Keep it private: it is the key.">
        {setup.connectorUrl
          ? <Setting label="Connector URL"><span className="tm-acts"><code className="mono tm-wrap">{setup.connectorUrl}</code><CopyBtn value={setup.connectorUrl} /></span></Setting>
          : <p className="error">PUBLIC_URL isn't set on the server.</p>}
      </Section>
      {setup.github && (
        <Section title="GitHub token" hint={<>OpenPocket uses your own fine-grained token, so no GitHub App is needed. <a className="tm-link" href={setup.github.createUrl} target="_blank" rel="noreferrer">Create it on GitHub</a> (the form is filled in), then set it as GITHUB_TOKEN. {setup.github.repoAccess}</>}>
          {setup.github.permissions.map((p) => <Setting key={p.name} label={p.name}><span className="tm-val">{p.access}</span></Setting>)}
        </Section>
      )}
      {setup.engine && (
        <Section title="Coding engine">
          <Setting label="Credentials" help={setup.engine.subscriptionNotice ?? undefined}><span className="tm-val">{setup.engine.claudeToken ? 'Claude subscription token set' : setup.engine.apiKey ? 'Anthropic API key set' : 'No Claude token or API key set'}</span></Setting>
        </Section>
      )}
      {setup.neonKeysUrl && <p className="tm-note">Vercel and Neon connect with a pasted token on the Projects page. <a className="tm-link" href={setup.neonKeysUrl} target="_blank" rel="noreferrer">Neon API keys</a></p>}
      {setup.mode === 'single' && <Doctor />}
      <Channels />
      <Section title="Preview hook" hint="Each app's preview workflow posts here when a preview is live.">
        {setup.previewHookUrl && <Setting label="Hook URL"><code className="mono tm-wrap">{setup.previewHookUrl}</code></Setting>}
      </Section>
    </Host>
  );
}

// How plans are sized: defaults for every project, and one project's own values.
function SizingFields({ data, save, own }: { data: ProjectSettings; save: (key: string, value: number | boolean) => void; own?: Set<string> }) {
  return (
    <>
      {data.definitions.map((d) => {
        const v = data.values[d.key];
        const help = own && !own.has(d.key) ? 'Your default.' : undefined;
        return (
          <Setting key={d.key} label={d.label} help={help}>
            {d.type === 'boolean'
              ? <Toggle on={v === true} label={d.label} onChange={(on) => save(d.key, on)} />
              : <Inline label={d.label} type="number" value={String(v)} onSave={(t) => { const n = Number(t); if (t !== '' && n !== v) save(d.key, n); }} />}
          </Setting>
        );
      })}
    </>
  );
}

export function PlanningPage() {
  const [defaults, setDefaults] = useState<ProjectSettings | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [pid, setPid] = useState<number | null>(null);
  const [mine, setMine] = useState<ProjectSettings | null>(null);
  const [own, setOwn] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const sizing = (d: ProjectSettings) => ({ ...d, definitions: d.definitions.filter((x) => x.group === 'Sizing') });
  useEffect(() => {
    void api.sizingDefaults().then(setDefaults).catch((e: Error) => setError(e.message));
    void api.projects().then((p) => { setProjects(p); setPid(p[0]?.id ?? null); }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (pid === null) return;
    setOwn(new Set());
    void api.projectSettings(pid).then((d) => setMine(sizing(d))).catch((e: Error) => setError(e.message));
  }, [pid]);
  const saveDefault = async (key: string, value: number | boolean) => {
    setError(null);
    try { setDefaults(await api.saveSizingDefaults({ [key]: value })); if (pid !== null) setMine(sizing(await api.projectSettings(pid))); } catch (e) { setError((e as Error).message); }
  };
  const saveOwn = async (key: string, value: number | boolean) => {
    if (pid === null) return;
    setError(null);
    try { setMine(sizing(await api.saveProjectSettings(pid, { [key]: value }))); setOwn(new Set([...own, key])); } catch (e) { setError((e as Error).message); }
  };
  return (
    <Host>
      {error && <p className="error" role="alert">{error}</p>}
      <Section title="How plans are built" hint="When a plan becomes tasks, OpenPocket recommends one big task, milestones or small tasks. Convenient (the default) favours fewer, bigger tasks. Strict favours small tasks, so you review every step. These are your defaults for every project.">
        {defaults && <SizingFields data={defaults} save={(k, v) => void saveDefault(k, v)} />}
      </Section>
      <Section title="For one project" hint="A project can use its own values instead of your defaults. Changing a value here only changes this project.">
        {projects.length > 0 && (
          <Setting label="Project"><select value={pid ?? ''} onChange={(e) => setPid(Number(e.target.value))} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Setting>
        )}
        {mine && <SizingFields data={mine} own={own} save={(k, v) => void saveOwn(k, v)} />}
      </Section>
    </Host>
  );
}
