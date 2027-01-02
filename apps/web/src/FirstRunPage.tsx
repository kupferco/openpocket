import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Btn, Modal } from './ui/ui';
import { Markdown } from './markdown';
import { api, type FirstRunState } from './api';
import { SETUP_STEPS, TOUR, canContinue, dotState, freshSetup, suggestCode, suggestSlug, taskKeyHelp, timelineFill, skipStep, tourDone, tourFor, tourNext, tourPrev, type AppType, type ExtraType, type Setup, type TourStep } from './firstrun';
import './ui/ui.css';
import './firstrun.css';

// The first-run journey (OP #500) on the design from #519 (sketch 3VGNfD53PuGr v6): four setup steps on a
// horizontal timeline, read from real state, then the tooltip tour on the real board. /mock/first-run keeps
// the same screens on made-up data (MockFirstRun.tsx); nothing made up is shown here.

// The sign-up limit message from the server's redirect: only our own wording is shown (OP #796).
export const limitNoteOf = (v: string | null): string => (v && v.startsWith('Too many sign-up attempts') ? v.slice(0, 200) : '');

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

/** Key providers for "Your own API key". Only Anthropic can run work today; the others show their own instructions and say so. */
const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic (Claude)', guide: 'anthropic', ready: true },
  { id: 'openai', name: 'OpenAI (Codex)', guide: 'codex', ready: false },
  { id: 'gemini', name: 'Google Gemini', guide: 'gemini', ready: false },
] as const;

type Run = { stage: number; label: string; error?: string; link?: { href: string; label: string } } | null;

const INSTALLING = 'openpocket_installing';
export const GH_MARK = <svg width="22" height="22" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" /></svg>;

/** The progress bar at the top of steps 1 to 4 (the landing page's look). */
export function StepBar({ step }: { step: number }) {
  return (
    <div className="tl" aria-label="Setup progress">
      {SETUP_STEPS.map((x, n) => {
        const st = dotState(n, step);
        return <div key={x.id} className={st === 'done' ? 'done' : st === 'now' ? 'now' : ''} aria-current={st === 'now' ? 'step' : undefined}><b>{st === 'done' ? '✓ ' : ''}{x.label}</b>{x.badge}</div>;
      })}
    </div>
  );
}

/** A tick box (square) or radio (round) that holds its own controls; they slide open when it is picked. */
export function Pick({ kind, name, on, onChange, title, text, children }: { kind: 'checkbox' | 'radio'; name?: string; on: boolean; onChange: (v: boolean) => void; title: string; text: string; children?: ReactNode }) {
  return (
    <div className={`opt optcard${kind === 'radio' ? ' radio' : ''}${on ? ' on' : ''}`}>
      <label className="hd">
        <input type={kind} name={name} checked={on} onChange={(e) => onChange(e.target.checked)} />
        <span className="box" aria-hidden="true" />
        <span><b>{title}</b><small>{text}</small></span>
      </label>
      <div className="body"><div className="inner"><div className="pad">{children}</div></div></div>
    </div>
  );
}

export function Tick({ on, onChange, title, text }: { on: boolean; onChange: (v: boolean) => void; title: string; text?: string }) {
  return (
    <label className={`ck${on ? ' on' : ''}`}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="box" aria-hidden="true" />
      <span><b>{title}</b>{text && <small>{text}</small>}</span>
    </label>
  );
}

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
  const limitNote = limitNoteOf(q.get('signup_limit'));
  const notice = q.get('install') === 'requested' ? 'GitHub asked an owner of that account to approve the install. Once they do, come back here.'
    : q.get('install') === 'failed' ? "We couldn't confirm the install with GitHub. Try Choose projects on GitHub again." : '';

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

  const setType = (t: AppType, on: boolean) => set({ types: (['website', 'mobile'] as const).filter((x) => (x === t ? on : s.types.includes(x))) });
  const setAlso = (t: ExtraType, on: boolean) => set({ also: (['cad', 'other'] as const).filter((x) => (x === t ? on : s.also.includes(x))) });
  const next = () => (s.step === 3 ? void start() : s.step === 2 ? void aiNext() : set({ step: s.step + 1 }));
  const typeName = (e: string) => set({ name: e, ...(s.slugEdited ? {} : { slug: suggestSlug(e) }), ...(s.codeEdited ? {} : { code: suggestCode(e) }) });
  let body;
  if (s.step === 0) body = (
    <>
      <a className="back" href="/">← Back</a>
      <h2>Sign in with GitHub</h2>
      <p className="t">We use your GitHub account to know who you are. Nothing in your code changes.</p>
      {limitNote && <p className="error" role="alert">{limitNote}</p>}
      {fr.signedIn
        ? <p className="okline">✓ Signed in as {fr.login}</p>
        : <button type="button" className="ghbtn" disabled={busy} onClick={() => void signIn()}>{GH_MARK}{fr.signInUrl ? 'Continue with GitHub' : 'Continue as a new test user'}</button>}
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
      {notice && <p className="muted" role="status">{notice}</p>}
      <button type="button" className="ghbtn" onClick={() => { try { sessionStorage.setItem(INSTALLING, '1'); } catch { /* blocked: the next step is simply shown */ } location.href = fr.installUrl; }}>{GH_MARK}Choose projects on GitHub</button>
      <p className="lbl">What you'll see on GitHub</p>
      <ol className="next">
        <li><span className="n">1</span><span><b>GitHub opens a page.</b> It's GitHub's own page, not ours.</span></li>
        <li><span className="n">2</span><span><b>Pick which projects.</b> Choose your account, then the projects you want OpenPocket to work on.</span></li>
        <li><span className="n">3</span><span><b>Press Install.</b> You come straight back here.</span></li>
      </ol>
      {fr.installed && <p className="okline" style={{ marginTop: 22 }}>✓ Done: OpenPocket is allowed to work on your projects</p>}
    </>
  );
  else if (s.step === 2) body = (
    <>
      <h2>Choose which AI does the work</h2>
      <p className="t">Pick one or both. You can change this later.</p>
      <Pick kind="checkbox" on={s.ai.copilot} onChange={(v) => set({ ai: { ...s.ai, copilot: v } })} title="GitHub Copilot" text="Uses your Copilot plan. No key to paste.">
        {s.copilotOk
          ? <p className="okline">✓ Connected{copilot.auto ? ' (found on your GitHub sign-in)' : ''}</p>
          : <button type="button" className="btn ghost small" disabled={busy} onClick={() => void connectCopilot()}>Connect GitHub Copilot</button>}
        {!s.copilotOk && copilot.reason && <p className="error" role="alert">{copilot.reason}</p>}
        <div><GuideLink id="copilot" label="How do I get this?" /></div>
      </Pick>
      <Pick kind="checkbox" on={s.ai.key} onChange={(v) => set({ ai: { ...s.ai, key: v }, keyOk: v ? !!fr.ai.last4 : s.keyOk })} title="Your own API key" text="Checked once, then stored only as a secret in your repo.">
        <label className="f" style={{ marginTop: 0 }}>Provider
          <select aria-label="Provider" value={provider} onChange={(e) => { setProvider(e.target.value); setKey(''); }}>
            {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {!prov.ready
          ? <p className="muted">{prov.name.replace(/ \(.*\)/, '')} keys can't run work in OpenPocket yet. Pick Anthropic to continue.</p>
          : s.keyOk
            ? <p className="okline" style={{ marginTop: 12 }}>✓ Key saved{fr.ai.last4 ? ` (ends in ${fr.ai.last4})` : ''} <button type="button" className="tl2" onClick={() => set({ keyOk: false })}>Change</button></p>
            : <div className="key" style={{ marginTop: 12 }}><input aria-label="API key" type="password" autoComplete="off" placeholder="Paste key" value={key} onChange={(e) => setKey(e.target.value)} /><button type="button" className="btn ghost small" disabled={busy || key.trim().length < 8} onClick={() => void saveKey()}>Save key</button></div>}
        <div><GuideLink key={prov.guide} id={prov.guide} label="How do I get this?" /></div>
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
            <select className={s.pick ? '' : 'ph'} value={s.pick ?? ''} onChange={(e) => set({ pick: e.target.value || null })}>
              <option value="">Choose a repository</option>
              {fr.repos.map((r) => <option key={r.fullName} value={r.fullName}>{r.fullName}</option>)}
            </select>
            <span className="help">{fr.repos.length === 0 ? <>{fr.preview ? "A preview can't read GitHub, so there are no repositories to list here." : 'No repositories are selected yet.'} {!fr.preview && <a className="tl2" href={fr.installUrl}>Pick repositories on GitHub</a>}</> : 'OpenPocket works on the repository you pick.'}</span>
          </label>}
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
        <Pick kind="radio" name="host" on={s.host === 'now'} onChange={() => set({ host: 'now' })} title={s.hostConnected ? 'Vercel connected' : 'Connect Vercel now'} text="One place to host the app and go live. Test links do not need it.">
          {s.hostConnected
            ? <p className="okline">✓ Vercel connected</p>
            : <div className="key" style={{ marginTop: 0 }}><input aria-label="Vercel token" type="password" autoComplete="off" placeholder="Paste token" value={vtoken} onChange={(e) => setVtoken(e.target.value)} /><button type="button" className="btn ghost small" disabled={vtoken.trim().length < 8} onClick={() => setVercel(2)}>Save</button></div>}
          <div><GuideLink id="vercel" label="How do I get this?" /></div>
        </Pick>
        <Pick kind="radio" name="host" on={s.host === 'skip'} onChange={() => set({ host: 'skip' })} title="Skip for now" text="You can add hosting later in Admin." />
      </div>
      {vercel > 0 && createPortal(
        <div className="tm"><Modal title="Allow OpenPocket to use Vercel?" eyebrow="Hosting" onClose={() => setVercel(0)}>
          <ul className="ob-perm"><li>Put your project online</li><li>Make a test link for every change</li><li>Go live only when you approve</li></ul>
          {error && <p className="error" role="alert">{error}</p>}
          <Btn primary disabled={busy} onClick={() => void allowVercel()}>Allow</Btn>
        </Modal></div>, document.body)}
      {run && (
        <div className="ob-run" aria-live="polite">
          <div className="prog" role="progressbar" aria-label="Starting your project" aria-valuemin={0} aria-valuemax={STAGES.length} aria-valuenow={run.stage}><div className="fill2" style={{ width: `${Math.round((run.stage / STAGES.length) * 100)}%` }} /></div>
          <p className={run.error ? 'error' : 'muted'} role={run.error ? 'alert' : undefined} style={{ margin: '10px 0 0' }}>{run.error ?? run.label}</p>
          {run.link && <p><a className="tl2" href={run.link.href}>{run.link.label}</a></p>}
        </div>
      )}
    </>
  );
  const running = !!run && !run.error && !run.link;
  const nextOff = !canContinue(s, fr.installed) || busy || running || (s.step === 2 && s.ai.key && !prov.ready);
  return (
    <section className="signup">
      <StepBar step={s.step} />
      {body}
      {error && !vercel && <p className="error" role="alert">{error}</p>}
      <div className="foot">
        <div>{s.step > 1 && !running && <button type="button" className="btn ghost" onClick={() => set({ step: s.step - 1 })}>← Back</button>}</div>
        {s.step >= 1 && <button type="button" className="btn" disabled={nextOff} onClick={next}>{s.step === 3 ? (run?.error ? 'Try again' : 'Start project') : 'Next'}</button>}
      </div>
    </section>
  );
}

/** Setup state from the server: the step is the first one not done; the person can still go back to the AI step. */
export function setupFrom(fr: FirstRunState, backFromGitHub = false): Setup {
  // Coming straight back from GitHub's install page, the person sees the Done line first and presses Next.
  const step = !fr.signedIn ? 0 : !fr.installed || backFromGitHub ? 1 : (!fr.ai.copilot && !fr.ai.key) ? 2 : 3;
  return { ...freshSetup(), step, ai: { copilot: fr.ai.copilot, key: fr.ai.key }, keyOk: fr.ai.key, copilotOk: fr.ai.copilot, hostConnected: fr.vercel, types: ['website'] };
}

export function FirstRun() {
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
      let back = false;
      try { back = sessionStorage.getItem(INSTALLING) === '1'; sessionStorage.removeItem(INSTALLING); } catch { /* blocked */ }
      setS(setupFrom(st, back && st.installed));
    }, (e: Error) => setError(e.message));
  }, []);
  // The journey wears the landing page's look (dark), whatever the board's theme is.
  return (
    <div className="ob-land">
      <header className="top"><a className="brand" href="/">OpenPocket</a></header>
      {error && <section className="signup"><p className="error" role="alert">{error}</p></section>}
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
      // The List/Board switch is hidden on phones, so its step is left out there.
      const list = tourFor(hasTasks).filter((st) => !(st.target === 'views' && window.matchMedia('(max-width: 639px)').matches));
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
