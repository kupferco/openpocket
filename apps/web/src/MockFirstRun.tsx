import { useState } from 'react';
import { Btn, Icon, Modal, TopBar } from './ui/ui';
import { useTheme } from './theme';
import { ADMIN_SECTIONS, TOUR, canContinue, freshSetup, suggestCode, suggestSlug, taskKeyHelp, tourDone, type Setup } from './firstrun';
import { GH_MARK, Pick, StepBar, Tick, TourTip } from './FirstRunPage';
import './ui/ui.css';
import './firstrun.css';

// First-run journey (OP #519): four setup steps with a horizontal timeline, then a tooltip tour on the board.
// Mock on made-up data at /mock/first-run. The real journey is FirstRunPage.tsx at /welcome; both share StepBar, Pick, Tick and TourTip.
const EXISTING = ['Garden Planner', 'Recipe Box', 'Trip Log'];
const MOCK_STAGES = ['Creating your project and its setup pull request', 'Saving your AI key', 'Connecting hosting', 'Your project is ready'];
const TABS = [['needs', 'Needs action'], ['prog', 'In progress'], ['live', 'Live']] as const;

function Onboarding({ s, set, done }: { s: Setup; set: (p: Partial<Setup>) => void; done: () => void }) {
  const [vercel, setVercel] = useState(0);
  const [provider, setProvider] = useState('Anthropic (Claude)');
  const [installed, setInstalled] = useState(false);
  const [running, setRunning] = useState<number | null>(null);
  const setType = (t: 'website' | 'mobile', on: boolean) => set({ types: (['website', 'mobile'] as const).filter((x) => (x === t ? on : s.types.includes(x))) });
  const setAlso = (t: 'cad' | 'other', on: boolean) => set({ also: (['cad', 'other'] as const).filter((x) => (x === t ? on : s.also.includes(x))) });
  const typeName = (e: string) => set({ name: e, ...(s.slugEdited ? {} : { slug: suggestSlug(e) }), ...(s.codeEdited ? {} : { code: suggestCode(e) }) });
  // "Start project": a progress bar that moves, then the board (the real screen does real calls).
  const start = () => {
    let i = 0;
    const tick = () => { setRunning(i); if (i < MOCK_STAGES.length) { i++; setTimeout(tick, 700); } else setTimeout(done, 500); };
    tick();
  };
  const next = () => (s.step === 3 ? start() : set({ step: s.step + 1 }));
  let body;
  if (s.step === 0) body = (
    <>
      <h2>Sign in with GitHub</h2>
      <p className="t">We use your GitHub account to know who you are. Nothing in your code changes.</p>
      <button type="button" className="ghbtn" onClick={() => set({ step: 1 })}>{GH_MARK}Continue with GitHub</button>
      <p className="nogh"><b>No GitHub account yet?</b> Press Continue anyway. GitHub's sign-in page has a link to create one, and when you are done you come straight back here.</p>
    </>
  );
  else if (s.step === 1) body = (
    <>
      <h2>Let OpenPocket work on your GitHub projects</h2>
      <p className="t">Now you choose which of your projects OpenPocket is allowed to work on. You do that on GitHub in one quick step.</p>
      <div className="explain">
        <div><b>It's a permission on GitHub</b><span>GitHub calls it the OpenPocket GitHub app. Adding it is how you let OpenPocket read your code and make changes to it.</span></div>
        <div><b>You choose which projects</b><span>OpenPocket can only see and change the projects you pick. Nothing else.</span></div>
        <div><b>You stay in charge</b><span>It always asks you before anything goes live, and you can remove it any time in your GitHub settings.</span></div>
      </div>
      <button type="button" className="ghbtn" onClick={() => setInstalled(true)}>{GH_MARK}Choose projects on GitHub</button>
      <p className="lbl">What you'll see on GitHub</p>
      <ol className="next">
        <li><span className="n">1</span><span><b>GitHub opens a page.</b> It's GitHub's own page, not ours.</span></li>
        <li><span className="n">2</span><span><b>Pick which projects.</b> Choose your account, then the projects you want OpenPocket to work on.</span></li>
        <li><span className="n">3</span><span><b>Press Install.</b> You come straight back here.</span></li>
      </ol>
      {installed && <p className="okline" style={{ marginTop: 22 }}>✓ Done: OpenPocket is allowed to work on your projects</p>}
    </>
  );
  else if (s.step === 2) body = (
    <>
      <h2>Choose which AI does the work</h2>
      <p className="t">Pick one or both. You can change this later.</p>
      <Pick kind="checkbox" on={s.ai.copilot} onChange={(v) => set({ ai: { ...s.ai, copilot: v }, copilotOk: false })} title="GitHub Copilot" text="Uses your Copilot plan. No key to paste.">
        {s.copilotOk ? <p className="okline">✓ Connected</p> : <button type="button" className="btn ghost small" onClick={() => set({ copilotOk: true })}>Connect GitHub Copilot</button>}
        <div><button type="button" className="tl2">How do I get this?</button></div>
      </Pick>
      <Pick kind="checkbox" on={s.ai.key} onChange={(v) => set({ ai: { ...s.ai, key: v }, keyOk: false })} title="Your own API key" text="Checked once, then stored only as a secret in your repo.">
        <label className="f" style={{ marginTop: 0 }}>Provider
          <select aria-label="Provider" value={provider} onChange={(e) => setProvider(e.target.value)}>{['Anthropic (Claude)', 'OpenAI (Codex)', 'Google Gemini'].map((p) => <option key={p}>{p}</option>)}</select>
        </label>
        {s.keyOk
          ? <p className="okline" style={{ marginTop: 12 }}>✓ Key saved <button type="button" className="tl2" onClick={() => set({ keyOk: false })}>Change</button></p>
          : <div className="key" style={{ marginTop: 12 }}><input aria-label="API key" type="password" placeholder="Paste key" /><button type="button" className="btn ghost small" onClick={() => set({ keyOk: true })}>Save key</button></div>}
        <button type="button" className="tl2">How do I get this?</button>
      </Pick>
    </>
  );
  else body = (
    <>
      <h2>Start a project</h2>
      <div className="grp">
        <div className="tabs">{(['new', 'existing'] as const).map((m) => <button type="button" key={m} className={s.mode === m ? 'on' : ''} onClick={() => set({ mode: m })}>{m === 'new' ? 'New project' : 'Existing project'}</button>)}</div>
        <label className="f">Project name<input value={s.name} placeholder="Your project name" autoComplete="off" onChange={(e) => typeName(e.target.value)} /></label>
        {s.mode === 'new'
          ? <label className="f">GitHub repository name<input value={s.slug} placeholder="your-repo-name" autoComplete="off" onChange={(e) => set({ slug: e.target.value.toLowerCase(), slugEdited: e.target.value !== '' })} /><span className="help">A new private repository is made for it on GitHub.</span></label>
          : <label className="f">GitHub repository
            <select className={s.pick ? '' : 'ph'} value={s.pick ?? ''} onChange={(e) => set({ pick: e.target.value || null })}><option value="">Choose a repository</option>{EXISTING.map((r) => <option key={r} value={r}>{r}</option>)}</select>
            <span className="help">OpenPocket works on the repository you pick.</span></label>}
        <label className="f">Task key<input value={s.code} placeholder="e.g. BO" autoComplete="off" maxLength={6} onChange={(e) => set({ code: e.target.value.toUpperCase(), codeEdited: e.target.value !== '' })} /><span className="help">{taskKeyHelp(s.code)}</span></label>
      </div>
      <div className="grp">
        <h3>What are you making?</h3>
        <p className="sub">Tick all that apply.</p>
        <Tick on={s.types.includes('website')} onChange={(v) => setType('website', v)} title="A website" text="Opens in a browser" />
        <Tick on={s.types.includes('mobile')} onChange={(v) => setType('mobile', v)} title="A mobile app" text="For phones, iPhone and Android" />
        <Tick on={s.also.includes('cad')} onChange={(v) => setAlso('cad', v)} title="A CAD project" text="3D models and drawings" />
        <Tick on={s.also.includes('other')} onChange={(v) => setAlso('other', v)} title="Something else" />
      </div>
      <div className="grp" role="radiogroup" aria-label="Hosting">
        <h3>Hosting</h3>
        <p className="sub">Hosting puts your project online with a test link for every change.</p>
        <Pick kind="radio" name="host" on={s.host === 'now'} onChange={() => set({ host: 'now' })} title={s.hostConnected ? 'Vercel connected' : 'Connect Vercel now'} text="Test links and going live.">
          {s.hostConnected ? <p className="okline">✓ Vercel connected</p> : <div className="key" style={{ marginTop: 0 }}><input aria-label="Vercel token" type="password" placeholder="Paste token" /><button type="button" className="btn ghost small" onClick={() => setVercel(1)}>Save</button></div>}
          <div><button type="button" className="tl2">How do I get this?</button></div>
        </Pick>
        <Pick kind="radio" name="host" on={s.host === 'skip'} onChange={() => set({ host: 'skip' })} title="Skip for now" text="You can add hosting later in Admin." />
      </div>
      {vercel > 0 && (
        <Modal title="Allow OpenPocket to use Vercel?" eyebrow="Hosting" onClose={() => setVercel(0)}>
          <ul className="ob-perm"><li>Put your project online</li><li>Make a test link for every change</li><li>Go live only when you approve</li></ul>
          <Btn primary onClick={() => { setVercel(0); set({ hostConnected: true, host: 'now' }); }}>Allow</Btn>
        </Modal>
      )}
      {running !== null && (
        <div className="ob-run" aria-live="polite">
          <div className="prog"><div className="fill2" style={{ width: `${Math.round((running / MOCK_STAGES.length) * 100)}%` }} /></div>
          <p className="muted" style={{ margin: '10px 0 0' }}>{MOCK_STAGES[Math.min(running, MOCK_STAGES.length - 1)]}</p>
        </div>
      )}
    </>
  );
  const ok = s.step === 1 ? installed : canContinue(s);
  return (
    <div className="ob-land">
      <header className="top"><a className="brand" href="/">OpenPocket</a></header>
      <section className="signup">
        {s.step === 0 && <a className="back" href="/">← Back</a>}
        <StepBar step={s.step} />
        {body}
        <div className="foot">
          <div>{s.step > 1 && running === null && <button type="button" className="btn ghost" onClick={() => set({ step: s.step - 1 })}>← Back</button>}</div>
          {s.step >= 1 && <button type="button" className="btn" disabled={!ok || running !== null} onClick={next}>{s.step === 3 ? 'Start project' : 'Next'}</button>}
        </div>
      </section>
    </div>
  );
}

type View = { view: 'board' | 'admin'; tab: string; modal: boolean; menu: boolean; section: string };

function Board({ v, set, open }: { v: View; set: (p: Partial<View>) => void; open: boolean }) {
  const tasks = [{ g: 'needs', ref: 2, t: 'Example: add a dark mode switch', n: 'Try the preview, then approve' }, { g: 'prog', ref: 3, t: 'Example: tidy up the welcome text', n: 'Working on it, 4 min' }, { g: 'live', ref: 1, t: 'Set up your project', n: 'Live since just now' }];
  const shown = tasks.filter((t) => t.g === v.tab);
  return (
    <div className="tm-wrap tm-main">
      <div className="tm-bar"><select aria-label="Project"><option>All projects</option></select><button type="button" className="tm-btn p" data-tour="create"><Icon n="plus" size={14} /> Create task</button></div>
      <div className="tm-tabs" data-tour="views"><button type="button" className="on">List</button><button type="button">Board</button></div>
      <div className="tm-tabs">{TABS.map(([id, label]) => <button type="button" key={id} data-tour={`tab-${id}`} className={v.tab === id ? 'on' : ''} onClick={() => set({ tab: id })}>{label}</button>)}</div>
      <div className="tm-stage">
        {shown.length === 0 && <p className="tm-muted">Nothing here.</p>}
        {shown.map((t) => (
          <div key={t.ref} className="tm-task" data-tour={t.ref === 2 ? 'task' : undefined} onClick={() => set({ modal: true })}>
            <div className="tm-task-h"><span className="ref">#{t.ref}</span><b>{t.t}</b></div>
            <p>{t.n}</p>
          </div>
        ))}
      </div>
      {v.modal && (
        <Modal title="Example: add a dark mode switch" eyebrow="#2" onClose={() => !open && set({ modal: false })}>
          <div className="ob-actions"><button type="button" className="tm-btn" data-tour="preview">Try the preview</button><button type="button" className="tm-btn p" data-tour="approve">Approve</button></div>
        </Modal>
      )}
    </div>
  );
}

function Admin({ v, set }: { v: View; set: (p: Partial<View>) => void }) {
  const cur = ADMIN_SECTIONS.find(([id]) => id === v.section) ?? ADMIN_SECTIONS[0];
  return (
    <div className="tm-wrap wide tm-main">
      <div className="tm-admin">
        <nav className="tm-side" data-tour="admin-side">
          <button type="button" className="back" onClick={() => set({ view: 'board' })}>← Tasks</button>
          {ADMIN_SECTIONS.map(([id, label]) => <button type="button" key={id} data-tour={`admin-${id}`} className={v.section === id ? 'on' : ''} onClick={() => set({ section: id })}>{label}</button>)}
        </nav>
        <div className="tm-content">
          <h1>{cur[1]}</h1>
          {cur[0] === 'overview' && <div className="tm-stats" data-tour="admin-stats"><div className="tm-stat"><small>Tasks this month</small><b>3</b><span>1 live</span></div><div className="tm-stat"><small>People</small><b>1</b><span>Just you for now</span></div></div>}
          {cur[0] === 'machines' && <p className="tm-muted">Where your tasks run. Use the OpenPocket cloud, or add your own computer so tasks run there instead.</p>}
        </div>
      </div>
    </div>
  );
}

export function MockFirstRun() {
  const [theme, setTheme] = useTheme();
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [s, setS] = useState<Setup>(() => { const n = Number(new URLSearchParams(location.search).get('step')); return { ...freshSetup(), step: n >= 0 && n <= 3 ? n : 0 }; });
  const [onBoard, setOnBoard] = useState(false);
  const [tour, setTour] = useState(-1);
  const [v, setV] = useState<View>({ view: 'board', tab: 'needs', modal: false, menu: false, section: 'overview' });
  const setView = (p: Partial<View>) => setV((o) => ({ ...o, ...p }));
  const goTour = (n: number) => {
    setTour(n);
    if (tourDone(n)) return setV({ view: 'board', tab: 'needs', modal: false, menu: false, section: 'overview' });
    const t = TOUR[n]!;
    setV({ view: t.view, tab: t.tab ?? 'needs', modal: !!t.modal, menu: !!t.menu, section: t.section ?? 'overview' });
  };
  const touring = onBoard && !tourDone(tour);
  const finish = () => { setOnBoard(true); goTour(0); };
  if (!onBoard) return <Onboarding s={s} set={(p) => setS((o) => ({ ...o, ...p }))} done={finish} />;
  return (
    <div className="tm">
      <TopBar crumb={<>OpenPocket</>} dark={dark} onTheme={() => setTheme(dark ? 'light' : 'dark')} onHome={() => undefined}
        avatar={(
          <span className="ob-avatar">
            <button type="button" className="tm-ib" aria-label="Menu" onClick={() => setView({ menu: !v.menu })}><Icon n="user" /></button>
            {v.menu && <div className="ob-menu"><button type="button" data-tour="menu-admin" className="tm-mi" onClick={() => setView({ view: 'admin', menu: false })}>Admin</button></div>}
          </span>
        )} />
      {v.view === 'admin' ? <Admin v={v} set={setView} /> : <Board v={v} set={setView} open={touring} />}
      {touring && <TourTip i={tour} go={goTour} />}
    </div>
  );
}
