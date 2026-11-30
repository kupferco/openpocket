import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Btn, Check, Modal, Radio, TopBar } from './ui/ui';
import { useTheme } from './theme';
import { Markdown } from './markdown';
import { api, type FirstRunState } from './api';
import { SETUP_STEPS, TOUR, canContinue, dotState, freshSetup, suggestCode, suggestSlug, timelineFill, skipStep, tourDone, tourFor, tourNext, tourPrev, type Setup, type TourStep } from './firstrun';
import './ui/ui.css';
import './firstrun.css';

// The first-run journey (OP #500) on the design from #519 (sketch 3VGNfD53PuGr v6): four setup steps on a
// horizontal timeline, read from real state, then the tooltip tour on the real board. /mock/first-run keeps
// the same screens on made-up data (MockFirstRun.tsx); nothing made up is shown here.

type GuideData = { title: string; body: string; provider: string | null; more: string | null };

/** The guide (docs/guides/<id>.md) loaded on demand; nothing is fetched until `on` is true. */
export function useGuide(id: string, on: boolean) {
  const [g, setG] = useState<GuideData | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { if (on && !g) api.guide(id).then(setG).catch(() => setErr('The guide did not load.')); }, [id, on, g]);
  return { g, err };
}

/** Short steps plus "More on <provider>'s site" at the bottom, for use inside a modal. */
export function GuideBody({ g, err }: { g: GuideData | null; err: string }) {
  if (!g) return <p className="tm-muted" role={err ? 'alert' : 'status'}>{err || 'Loading…'}</p>;
  return (
    <div className="ob-guide">
      <Markdown text={g.body} />
      {g.more && g.provider && <p className="ob-more"><a className="tm-link" href={g.more} target="_blank" rel="noreferrer">More on {g.provider}'s site</a></p>}
    </div>
  );
}

/** A guide in a modal, opened by the control the person pressed, so they stay in the journey. */
export function GuideModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { g, err } = useGuide(id, true);
  return <Modal title={g?.title ?? 'Guide'} eyebrow="How to" onClose={onClose}><GuideBody g={g} err={err} /></Modal>;
}

/** A small "How do I get this?" link inside a card: the instructions open only when it is pressed. */
export function GuideLink({ id, label }: { id: string; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="tm-link ob-howto" onClick={() => setOpen(true)}>{label}</button>
      {open && createPortal(<div className="tm"><GuideModal id={id} onClose={() => setOpen(false)} /></div>, document.body)}
    </>
  );
}

/** A small question-mark button with a tooltip; pressing it opens the guide. */
export function GuideHelp({ id, tip }: { id: string; tip: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="ob-help" aria-label={tip} data-tip={tip} onClick={() => setOpen(true)}>?</button>
      {/* Portalled: the button sits inside a heading, and a modal inside it would inherit the heading's size and weight. */}
      {open && createPortal(<div className="tm"><GuideModal id={id} onClose={() => setOpen(false)} /></div>, document.body)}
    </>
  );
}

export function Timeline({ step }: { step: number }) {
  return (
    <div className="ob-tl" aria-label="Setup progress">
      <div className="fill" style={{ width: `${timelineFill(step)}%` }} />
      {SETUP_STEPS.map((s, n) => {
        const st = dotState(n, step);
        return (
          <div key={s.id} className={`ob-st ${st}`} aria-current={st === 'now' ? 'step' : undefined}>
            <div className="ob-dot">{st === 'done' ? '✓' : n + 1}</div>
            <b>{s.label}</b>
            <span className="ob-badge">{s.badge}</span>
          </div>
        );
      })}
    </div>
  );
}

export function Opt({ on, title, text, onClick, disabled }: { on: boolean; title: string; text: string; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className={`tm-opt${on ? ' on' : ''}`} disabled={disabled} onClick={onClick}><span className="box">{on ? '✓' : ''}</span><span><b>{title}</b><small>{text}</small></span></button>;
}

/** One tooltip of the tour. A target that is not on the page (an empty board, the phone's Admin list) gets the tip centred, without a highlight. */
export function TourTip({ i, go, steps = TOUR }: { i: number; go: (n: number) => void; steps?: TourStep[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const step = steps[i]!;
  const last = i === steps.length - 1;
  const [tries, setTries] = useState(0);
  useEffect(() => setTries(0), [i]);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    if (!step.target) {
      // A welcome step: nothing to point at, centred on the screen.
      tip.style.visibility = 'visible';
      tip.style.top = `${window.scrollY + Math.max(16, (window.innerHeight - tip.offsetHeight) / 2)}px`;
      tip.style.left = `${Math.max(8, (window.innerWidth - tip.offsetWidth) / 2)}px`;
      return;
    }
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (!el) {
      // Never over unrelated parts of the page: hidden until the target shows (BoardTour skips the step when it never does).
      tip.style.visibility = 'hidden';
      if (tries < 8) { const t = setTimeout(() => setTries((n) => n + 1), 250); return () => clearTimeout(t); }
      return;
    }
    tip.style.visibility = 'visible';
    el.classList.add('ob-hl');
    const r = el.getBoundingClientRect();
    const below = r.bottom + tip.offsetHeight + 20 < window.innerHeight;
    tip.style.top = `${(below ? r.bottom + 12 : r.top - tip.offsetHeight - 12) + window.scrollY}px`;
    tip.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - tip.offsetWidth - 8))}px`;
    return () => el.classList.remove('ob-hl');
  });
  return (
    <div className="ob-tour" ref={ref} role="dialog" aria-label={step.title}>
      <b>{step.title}</b>{step.text}
      <div className="tr"><span>{i + 1} of {steps.length}{!last && <button type="button" className="skip" onClick={() => go(steps.length)}>Skip tour</button>}</span>
        <span>{i > 0 && <button type="button" className="b" onClick={() => go(tourPrev(i))}>Back</button>}<button type="button" className="b b2" onClick={() => go(tourNext(i))}>{last ? 'Done' : 'Next'}</button></span></div>
    </div>
  );
}

// "Start project" runs these in order; the bar moves after each one really finished.
const STAGES = ['Creating your project and its setup pull request', 'Saving your AI key', 'Connecting hosting'] as const;

function Progress({ at, of }: { at: number; of: number }) {
  return (
    <div className="ob-prog" role="progressbar" aria-label="Starting your project" aria-valuemin={0} aria-valuemax={of} aria-valuenow={at}>
      <div className="fill" style={{ width: `${Math.round((at / of) * 100)}%` }} />
    </div>
  );
}

/** Key providers for "Your own API key". Only Anthropic can run work today; the others show their own instructions and say so. */
const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic (Claude)', guide: 'anthropic', ready: true },
  { id: 'openai', name: 'OpenAI (Codex)', guide: 'codex', ready: false },
  { id: 'gemini', name: 'Google Gemini', guide: 'gemini', ready: false },
] as const;

type Run = { stage: number; label: string; error?: string; link?: { href: string; label: string } } | null;

function Steps({ fr, s, set, reload }: { fr: FirstRunState; s: Setup; set: (p: Partial<Setup>) => void; reload: () => Promise<void> }) {
  const [vercel, setVercel] = useState(0);
  const [copilot, setCopilot] = useState<{ reason: string; auto: boolean }>({ reason: '', auto: false });
  const [vtoken, setVtoken] = useState('');
  const [key, setKey] = useState('');
  const [provider, setProvider] = useState<string>('anthropic');
  const prov = PROVIDERS.find((p) => p.id === provider) ?? PROVIDERS[0]!;
  // The pasted key stays in this page only, so it can be written to the new repo; OpenPocket never keeps it.
  const kept = useRef('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [run, setRun] = useState<Run>(null);
  const q = new URLSearchParams(location.search);
  const notice = q.get('install') === 'requested' ? 'GitHub asked an owner of that account to approve the install. Once they do, come back here.'
    : q.get('install') === 'failed' ? "We couldn't confirm the install with GitHub. Try Install on GitHub again." : '';

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const signIn = () => act(async () => {
    if (fr.signInUrl) { location.href = fr.signInUrl; return; }
    const r = await api.freshTestLogin();
    location.href = r.next;
  });
  const saveKey = () => act(async () => {
    const ai = await api.firstRunAi({ key });
    kept.current = key;
    setKey('');
    set({ keyOk: ai.key });
  });
  // The GitHub sign-in may already give Copilot: shown as connected without asking again.
  useEffect(() => {
    if (s.step !== 2 || s.copilotOk) return;
    api.firstRunCopilot().then((c) => { if (c.found) { setCopilot({ reason: '', auto: true }); set({ copilotOk: true }); } }).catch(() => undefined);
  }, [s.step]); // eslint-disable-line react-hooks/exhaustive-deps
  const connectCopilot = () => act(async () => {
    try { await api.firstRunCopilotConnect(); set({ copilotOk: true }); setCopilot({ reason: '', auto: false }); }
    catch (e) { setCopilot({ reason: (e as Error).message, auto: false }); }
  });
  const aiNext = () => act(async () => {
    await api.firstRunAi({ copilot: s.ai.copilot });
    await reload();
    set({ step: 3 });
  });
  const allowVercel = () => act(async () => {
    await api.firstRunVercel(vtoken);
    setVercel(0); setVtoken('');
    set({ hostConnected: true, host: 'now' });
  });
  const start = async () => {
    setError('');
    // The key is checked and kept only in this page; after a reload it has to be pasted again to reach the new repo.
    if (s.ai.key && !kept.current && !fr.preview) { set({ step: 2, keyOk: false }); setError('Paste your API key once more, so it can be stored in the new repo.'); return; }
    const total = STAGES.length;
    try {
      setRun({ stage: 0, label: STAGES[0] });
      const input = s.mode === 'new'
        ? { mode: 'new' as const, name: s.name.trim(), types: s.types, slug: s.slug, code: s.code }
        : { mode: 'existing' as const, repo: s.pick!, installationId: fr.repos.find((r) => r.fullName === s.pick)?.installationId ?? 0 };
      const made = await api.firstRunProject(input);
      if (made.projectId === null) {
        setRun({ stage: 0, label: made.note ?? 'GitHub needs one more step.', link: made.link ? { href: made.link, label: 'Open GitHub' } : undefined });
        return;
      }
      setRun({ stage: 1, label: STAGES[1] });
      if (kept.current) { await api.firstRunAi({ key: kept.current, copilot: s.ai.copilot }); kept.current = ''; }
      setRun({ stage: 2, label: STAGES[2] });
      if (s.host === 'now' && s.hostConnected) await api.firstRunLinkVercel(made.projectId);
      setRun({ stage: total, label: made.note ?? 'Your project is ready' });
      // The board, with the tooltip tour (App.tsx BoardTour). A note (preview, task code taken) stays a moment to be read.
      setTimeout(() => { location.href = '/?tour=1'; }, made.note ? 2500 : 400);
    } catch (e) {
      setRun((r) => ({ stage: r?.stage ?? 0, label: r?.label ?? STAGES[0], error: (e as Error).message }));
    }
  };

  // At least one stays ticked: unticking the last one does nothing.
  const setType = (t: 'website' | 'mobile', on: boolean) => { const types = (['website', 'mobile'] as const).filter((x) => (x === t ? on : s.types.includes(x))); if (types.length) set({ types }); };
  const next = () => (s.step === 3 ? void start() : s.step === 2 ? void aiNext() : set({ step: s.step + 1 }));
  let body;
  if (s.step === 0) body = <><h2>Sign in with GitHub</h2><p className="tm-muted">We use your GitHub account to know who you are. Nothing in your code changes.</p>
    {fr.signedIn ? <p className="ob-ok">✓ Signed in as {fr.login}</p> : <Btn primary disabled={busy} onClick={() => void signIn()}>{fr.signInUrl ? 'Continue with GitHub' : 'Continue as a new test user'}</Btn>}</>;
  else if (s.step === 1) body = <><h2>Install the OpenPocket app</h2><p className="tm-muted">Choose which of your projects OpenPocket can work on. It always asks you before anything goes live.</p>
    {notice && <p className="tm-muted" role="status">{notice}</p>}
    {fr.installed ? <p className="ob-ok">✓ Installed on GitHub</p> : <Btn primary onClick={() => { location.href = fr.installUrl; }}>Install on GitHub</Btn>}</>;
  else if (s.step === 2) body = (
    <>
      <h2>Choose which AI does the work</h2><p className="tm-muted">Pick one or both. You can change this later.</p>
      <div className={`ob-ai${s.ai.copilot ? ' on' : ''}`}>
        <Opt on={s.ai.copilot} title="GitHub Copilot" text="Uses your Copilot plan. No key to paste." onClick={() => set({ ai: { ...s.ai, copilot: !s.ai.copilot } })} />
        <div className="ob-ai-body">
          {s.copilotOk
            ? <p className="ob-ok">✓ Connected{copilot.auto ? ' (found on your GitHub sign-in)' : ''}</p>
            : <Btn disabled={!s.ai.copilot || busy} onClick={() => void connectCopilot()}>Connect GitHub Copilot</Btn>}
          {s.ai.copilot && !s.copilotOk && copilot.reason && <p className="error" role="alert">{copilot.reason}</p>}
          <GuideLink id="copilot" label="How do I get this?" />
        </div>
      </div>
      <div className={`ob-ai${s.ai.key ? ' on' : ''}`}>
        <Opt on={s.ai.key} title="Your own API key" text="Checked once, then stored only as a secret in your repo." onClick={() => set({ ai: { ...s.ai, key: !s.ai.key }, keyOk: s.ai.key ? s.keyOk : !!fr.ai.last4 })} />
        <div className="ob-ai-body">
          <label className="ob-prov">Provider
            <select aria-label="Provider" disabled={!s.ai.key} value={provider} onChange={(e) => { setProvider(e.target.value); setKey(''); }}>
              {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {!prov.ready
            ? <p className="tm-muted">{prov.name.replace(/ \(.*\)/, '')} keys can't run work in OpenPocket yet. Pick Anthropic to continue.</p>
            : s.keyOk
              ? <p className="ob-ok">✓ Key saved{fr.ai.last4 ? ` (ends in ${fr.ai.last4})` : ''} <button type="button" className="tm-link" disabled={!s.ai.key} onClick={() => set({ keyOk: false })}>Change</button></p>
              : <div className="ob-key"><input aria-label="API key" type="password" autoComplete="off" placeholder="Paste key" disabled={!s.ai.key} value={key} onChange={(e) => setKey(e.target.value)} /><Btn disabled={!s.ai.key || busy || key.trim().length < 8} onClick={() => void saveKey()}>Save key</Btn></div>}
          <GuideLink key={prov.guide} id={prov.guide} label="How do I get this?" />
        </div>
      </div>
    </>
  );
  else body = (
    <>
      <h2>Start a project <GuideHelp id="first-project" tip="Click to learn what starting a project involves" /></h2>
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
          <p className="tm-muted">Tasks are numbered {s.code || 'CODE'}-1, {s.code || 'CODE'}-2...{fr.canCreateRepo ? ' A new private repo is made for it on GitHub.' : ''}</p>
        </div>
      ) : (
        <div className="ob-form">
          {fr.repos.length === 0 && <p className="tm-muted">{fr.preview ? "A preview can't read GitHub, so there are no repos to list here." : 'No repos are selected yet.'} {!fr.preview && <a className="tm-link" href={fr.installUrl}>Pick repos on GitHub</a>}</p>}
          {fr.repos.map((p) => <Opt key={p.fullName} on={s.pick === p.fullName} title={p.fullName} text="On GitHub" onClick={() => set({ pick: p.fullName })} />)}
        </div>
      )}
      <h4>Hosting</h4>
      <p className="tm-muted">Hosting puts your project online with a test link for every change.</p>
      <div role="radiogroup" aria-label="Hosting">
        <div className={`ob-ai${s.host === 'now' ? ' on' : ''}`}>
          <div className="ob-ai-pick"><Radio checked={s.host === 'now'} name="host" onChange={() => set({ host: 'now' })} label={<span><b>{s.hostConnected ? 'Vercel connected' : 'Connect Vercel now'}</b><small>Test links and going live.</small></span>} /></div>
          <div className="ob-ai-body">
            {s.hostConnected
              ? <p className="ob-ok">✓ Vercel connected</p>
              : <div className="ob-key"><input aria-label="Vercel token" type="password" autoComplete="off" placeholder="Paste token" disabled={s.host !== 'now'} value={vtoken} onChange={(e) => setVtoken(e.target.value)} /><Btn disabled={s.host !== 'now' || vtoken.trim().length < 8} onClick={() => setVercel(2)}>Save</Btn></div>}
            <GuideLink id="vercel" label="How do I get this?" />
          </div>
        </div>
        <div className={`ob-ai${s.host === 'skip' ? ' on' : ''}`}>
          <div className="ob-ai-pick"><Radio checked={s.host === 'skip'} name="host" onChange={() => set({ host: 'skip' })} label={<span><b>Skip for now</b><small>You can add hosting later in Admin.</small></span>} /></div>
        </div>
      </div>
      {vercel > 0 && (
        <Modal title="Allow OpenPocket to use Vercel?" eyebrow="Hosting" onClose={() => setVercel(0)}>
          <ul className="ob-perm"><li>Put your project online</li><li>Make a test link for every change</li><li>Go live only when you approve</li></ul>
          {error && <p className="error" role="alert">{error}</p>}
          <Btn primary disabled={busy} onClick={() => void allowVercel()}>Allow</Btn>
        </Modal>
      )}
      {run && (
        <div className="ob-run" aria-live="polite">
          <Progress at={run.stage} of={STAGES.length} />
          <p className={run.error ? 'error' : 'tm-muted'} role={run.error ? 'alert' : undefined}>{run.error ?? run.label}</p>
          {run.link && <p><a className="tm-link" href={run.link.href}>{run.link.label}</a></p>}
        </div>
      )}
    </>
  );
  const running = !!run && !run.error && !run.link;
  return (
    <div className="tm-wrap tm-main ob-wrap">
      <h1 className="tm-large">Welcome to OpenPocket</h1>
      <p className="tm-muted">Four quick steps, then you're on your board.</p>
      <Timeline step={s.step} />
      <div className="tm-card ob-card">
        {body}
        {error && !vercel && <p className="error" role="alert">{error}</p>}
        <div className="tm-foot">
          <div className="l">{s.step > 1 && !running && <Btn onClick={() => set({ step: s.step - 1 })}>← Back</Btn>}</div>
          {(s.step >= 2 || (s.step === 1 && fr.installed)) && <Btn primary disabled={!canContinue(s) || busy || running || (s.step === 2 && s.ai.key && !prov.ready)} onClick={next}>{s.step === 3 ? (run?.error ? 'Try again' : 'Start project') : 'Next'}</Btn>}
        </div>
      </div>
    </div>
  );
}

/** Setup state from the server: the step is the first one not done; the person can still go back to the AI step. */
export function setupFrom(fr: FirstRunState): Setup {
  const step = !fr.signedIn ? 0 : !fr.installed ? 1 : (!fr.ai.copilot && !fr.ai.key) ? 2 : 3;
  return { ...freshSetup(), step, ai: { copilot: fr.ai.copilot, key: fr.ai.key }, keyOk: fr.ai.key, copilotOk: fr.ai.copilot, hostConnected: fr.vercel };
}

export function FirstRun() {
  const [theme, setTheme] = useTheme();
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [fr, setFr] = useState<FirstRunState | null>(null);
  const [s, setS] = useState<Setup | null>(null);
  const [error, setError] = useState('');
  const load = async () => {
    const st = await api.firstRun();
    setFr(st);
    return st;
  };
  useEffect(() => {
    load().then((st) => {
      // Someone who already has a project is done with setup: straight to the board.
      if (st.signedIn && st.hasProject) { location.replace('/'); return; }
      setS(setupFrom(st));
    }, (e: Error) => setError(e.message));
  }, []);
  return (
    <div className="tm">
      <TopBar crumb={<>OpenPocket</>} dark={dark} onTheme={() => setTheme(dark ? 'light' : 'dark')} onHome={() => undefined} avatar={<span />} />
      {error && <div className="tm-wrap tm-main ob-wrap"><p className="error" role="alert">{error}</p></div>}
      {fr && s && <Steps fr={fr} s={s} set={(p) => setS((o) => ({ ...o!, ...p }))} reload={async () => void (await load())} />}
    </div>
  );
}

export type BoardTourView = { view: 'board' | 'admin'; section?: string; menu: boolean; modal?: boolean };

/** The tooltip tour on the real board, after "Start project" (/?tour=1) or from Setup guide in the account menu. App.tsx moves the real views. */
export function BoardTour({ onView, onDone }: { onView: (v: BoardTourView) => void; onDone: () => void }) {
  const [i, setI] = useState(0);
  const [steps, setSteps] = useState<TourStep[] | null>(null);
  const back = useRef(false);
  const finish = () => { onView({ view: 'board', menu: false }); onDone(); };
  const show = (list: TourStep[], n: number) => {
    if (tourDone(n, list)) return finish();
    const t = list[n]!;
    setI(n);
    onView({ view: t.view, section: t.section, menu: !!t.menu, modal: !!t.modal });
  };
  const go = (n: number) => { back.current = n < i; show(steps!, n); };
  // Choose the tour once the board has loaded: a task card means the full tour, otherwise the short one for an empty account.
  useEffect(() => {
    let tries = 0;
    const t = setInterval(() => {
      const hasTasks = !!document.querySelector('[data-tour="task"]');
      if (!hasTasks && !document.querySelector('[data-tour="create-empty"]') && ++tries < 12) return;
      clearInterval(t);
      const list = tourFor(hasTasks);
      setSteps(list); show(list, 0);
    }, 250);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A step whose target never shows up is skipped, so the box is never left over unrelated parts of the page.
  useEffect(() => {
    const step = steps?.[i];
    if (!steps || !step || !step.target) return;
    let tries = 0;
    const t = setInterval(() => {
      if (document.querySelector(`[data-tour="${step.target}"]`)) return clearInterval(t);
      if (++tries < 10) return;
      clearInterval(t);
      const r = skipStep(steps, i, back.current);
      setSteps(r.steps); show(r.steps, r.i);
    }, 250);
    return () => clearInterval(t);
  }, [steps, i]); // eslint-disable-line react-hooks/exhaustive-deps
  return steps && steps[i] ? <TourTip i={i} go={go} steps={steps} /> : null;
}
