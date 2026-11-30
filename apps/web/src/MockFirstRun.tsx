import { useState } from 'react';
import { Btn, Check, Icon, Modal, Radio, TopBar } from './ui/ui';
import { useTheme } from './theme';
import { ADMIN_SECTIONS, TOUR, canContinue, freshSetup, suggestCode, suggestSlug, tourDone, type Setup } from './firstrun';
import { Opt, Timeline, TourTip } from './FirstRunPage';
import './ui/ui.css';
import './firstrun.css';

// First-run journey (OP #519): four setup steps with a horizontal timeline, then a tooltip tour on the board.
// Mock on made-up data at /mock/first-run. The real journey is FirstRunPage.tsx at /welcome; both share Timeline, Opt and TourTip.
const EXISTING = ['Garden Planner', 'Recipe Box', 'Trip Log'];
const TABS = [['needs', 'Needs action'], ['prog', 'In progress'], ['live', 'Live']] as const;

function Onboarding({ s, set, done }: { s: Setup; set: (p: Partial<Setup>) => void; done: () => void }) {
  const [vercel, setVercel] = useState(0);
  const setType = (t: 'website' | 'mobile', on: boolean) => { const types = (['website', 'mobile'] as const).filter((x) => (x === t ? on : s.types.includes(x))); if (types.length) set({ types }); };
  const next = () => (s.step === 3 ? done() : set({ step: s.step + 1 }));
  let body;
  if (s.step === 0) body = <><h2>Sign in with GitHub</h2><p className="tm-muted">We use your GitHub account to know who you are. Nothing in your code changes.</p><Btn primary onClick={next}>Continue with GitHub</Btn></>;
  else if (s.step === 1) body = <><h2>Install the OpenPocket app</h2><p className="tm-muted">Choose which of your projects OpenPocket can work on. It always asks you before anything goes live.</p><Btn primary onClick={next}>Install on GitHub</Btn></>;
  else if (s.step === 2) body = (
    <>
      <h2>Choose which AI does the work</h2><p className="tm-muted">Pick one or both. You can change this later.</p>
      <Opt on={s.ai.copilot} title="GitHub Copilot" text="Uses your Copilot plan. Nothing else to set up." onClick={() => set({ ai: { ...s.ai, copilot: !s.ai.copilot } })} />
      <Opt on={s.ai.key} title="Your own API key" text="Anthropic, OpenAI or Gemini." onClick={() => set({ ai: { ...s.ai, key: !s.ai.key }, keyOk: false })} />
      {s.ai.key && (s.keyOk
        ? <p className="ob-ok">✓ Key saved <button type="button" className="tm-link" onClick={() => set({ keyOk: false })}>Change</button></p>
        : <div className="ob-key"><input aria-label="API key" placeholder="Paste key" /><Btn onClick={() => set({ keyOk: true })}>Save key</Btn></div>)}
    </>
  );
  else body = (
    <>
      <h2>Start a project</h2>
      <div className="tm-tabs">{(['new', 'existing'] as const).map((m) => <button type="button" key={m} className={s.mode === m ? 'on' : ''} onClick={() => set({ mode: m })}>{m === 'new' ? 'New project' : 'Existing project'}</button>)}</div>
      {s.mode === 'new' ? (
        <div className="ob-form">
          <label>Project name<input value={s.name} placeholder="e.g. Bakery orders" onChange={(e) => set({ name: e.target.value, ...(s.slugEdited ? {} : { slug: suggestSlug(e.target.value) }), ...(s.codeEdited ? {} : { code: suggestCode(e.target.value) }) })} /></label>
          <h4>What are you making?</h4>
          <p className="tm-muted">Tick one or both.</p>
          <div className="ob-choices">
            <Check checked={s.types.includes('website')} onChange={(v) => setType('website', v)} label={<span><b>A website</b><small>Opens in a browser</small></span>} />
            <Check checked={s.types.includes('mobile')} onChange={(v) => setType('mobile', v)} label={<span><b>A mobile app</b><small>For phones, iPhone and Android</small></span>} />
          </div>
          <label>Repo name<input value={s.slug} aria-label="Repo name" placeholder="bakery-orders" onChange={(e) => set({ slug: e.target.value.toLowerCase(), slugEdited: true })} /></label>
          <label>Task code<input value={s.code} aria-label="Task code" placeholder="BO" maxLength={8} onChange={(e) => set({ code: e.target.value.toUpperCase(), codeEdited: true })} /></label>
          <p className="tm-muted">Tasks are numbered {s.code || 'KEY'}-1, {s.code || 'KEY'}-2.</p>
        </div>
      ) : (
        <div className="ob-form">{EXISTING.map((p) => <Opt key={p} on={s.pick === p} title={p} text="Updated recently" onClick={() => set({ pick: p })} />)}</div>
      )}
      <h4>Hosting</h4>
      <p className="tm-muted">Hosting puts your project online with a test link for every change.</p>
      <div className="ob-choices" role="radiogroup" aria-label="Hosting">
        <Radio checked={s.host === 'now'} name="host" onChange={() => { set({ host: 'now' }); if (!s.hostConnected) setVercel(1); }} label={<span><b>{s.hostConnected ? 'Vercel connected' : 'Connect Vercel now'}</b><small>Test links and going live.</small></span>} />
        <Radio checked={s.host === 'skip'} name="host" onChange={() => set({ host: 'skip', hostConnected: false })} label={<span><b>Skip for now</b><small>You can add hosting later in Admin.</small></span>} />
      </div>
      {vercel > 0 && (
        <Modal title={vercel === 1 ? 'Sign in to Vercel' : 'Allow OpenPocket to use Vercel?'} eyebrow={`Hosting · step ${vercel} of 2`} onClose={() => { setVercel(0); set({ host: null }); }}>
          {vercel === 1
            ? <><p className="tm-muted">Vercel puts your project online.</p><Btn primary onClick={() => setVercel(2)}>Continue with GitHub</Btn></>
            : <><ul className="ob-perm"><li>Put your project online</li><li>Make a test link for every change</li><li>Go live only when you approve</li></ul><Btn primary onClick={() => { setVercel(0); set({ hostConnected: true, host: 'now' }); }}>Allow</Btn></>}
        </Modal>
      )}
    </>
  );
  return (
    <div className="tm-wrap tm-main ob-wrap">
      <h1 className="tm-large">Welcome to OpenPocket</h1>
      <p className="tm-muted">Four quick steps, then you're on your board.</p>
      <Timeline step={s.step} />
      <div className="tm-card ob-card">
        {body}
        <div className="tm-foot">
          <div className="l">{s.step > 0 && <Btn onClick={() => set({ step: s.step - 1 })}>← Back</Btn>}</div>
          {s.step >= 2 && <Btn primary disabled={!canContinue(s)} onClick={next}>{s.step === 3 ? 'Start project' : 'Next'}</Btn>}
        </div>
      </div>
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
  return (
    <div className="tm">
      <TopBar crumb={<>OpenPocket</>} dark={dark} onTheme={() => setTheme(dark ? 'light' : 'dark')} onHome={() => undefined}
        avatar={onBoard ? (
          <span className="ob-avatar">
            <button type="button" className="tm-ib" aria-label="Menu" onClick={() => setView({ menu: !v.menu })}><Icon n="user" /></button>
            {v.menu && <div className="ob-menu"><button type="button" data-tour="menu-admin" className="tm-mi" onClick={() => setView({ view: 'admin', menu: false })}>Admin</button></div>}
          </span>
        ) : <span />} />
      {!onBoard ? <Onboarding s={s} set={(p) => setS((o) => ({ ...o, ...p }))} done={finish} />
        : v.view === 'admin' ? <Admin v={v} set={setView} /> : <Board v={v} set={setView} open={touring} />}
      {touring && <TourTip i={tour} go={goTour} />}
    </div>
  );
}
