import { ProjectsPage } from './adminprojects';
import { PlanningPage, SetupPage } from './adminsetup';
import { AdminShell, ProfileMenu, ProfilePage, type AdminSection } from './team';
import { Btn, Chip, Drawer, Empty, Group, Icon, IconBtn, MenuItem, Modal, Page, Pop, Row, Tabs, Toggle, TopBar, Toast, useMaxWidth, useMobile } from './ui/ui';
import { CHECKS_CHOICES } from '../../api/src/taskrules';
import { FeatureFilter, FeatureNav, FeaturePicker, FeatureScreen, FeaturesList, TaskFeatureSelector, MoveFeatureSheet } from './features';
import { Fragment, createContext, useContext, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { ProjectApprovalsSection, AcceptInvite } from './teamproject';
import { api, AUTOPILOT_CATEGORIES, type Milestone, type SpawnReply, type AutopilotCategory, type AutopilotSettings, type AutopilotTemplate, type ProjectSettings, type Activity, type Kind, type LivePreview, type PlanView, type DiagnosisView, type Project, type Round, type RunProgress, type SchemaApproval, type NotificationSettings, type NotifyChannels, type Setup, type DoctorCheck, type SketchCard, type Task, type UsageLimits, type TaskEvent, type TaskComment, type TaskRequestInfo, type TaskFileView } from './api';
import { Viewer } from './Viewer';
import type { CardChip } from '../../api/src/status';
import './board.css';
import { idRef, parseTaskRef } from '../../api/src/taskref';
import { modelLabel } from '../../api/src/models';
import { ErrorBoundary } from './ErrorBoundary';
import { Markdown } from './markdown';
import { UntrackedItems, UntrackedTableRows, useUntracked, matchesUntrackedSearch, UNTRACKED_LABEL } from './untracked';
import { ChipEl, OwnerChip, ShowOwners, TableChips, TaskTable } from './TaskTable';
import { RenameTitle, renameApi } from './RenameTitle';
import { LIST_CHIPS, columnsForChip, listColumns, withOwnerColumn } from './tasktablerules';
import { openFromAddress, redirectToRefs, resolveTaskParam } from './links';
import { approveOutcome, type ApproveResult, featureHref, stageName, statusDetail, updatedLine, chainOrder, afterMarker, testCostLine } from './tasks';
import { useGithubSync, SYNC_EVERY_MS } from './githubsync';
import { changedTasks, pollInterval, updatedAgo, upsertTask, useLive, useTick, useVisiblePoll } from './live';
import { offerOrder, moveAcross, SIZE_TEXT, type SizeChoice } from './tasks';
import { defaultOwnerFilter, ownerFilterKey, ownerMatches, ownerName, readOwnerFilter, showOwners, ownersIn, type Owner, type OwnerFilter } from '../../api/src/owners';
import { boardAllowed, prefsKey, projectKey, readPrefs, readProject } from './tasksprefs';
import { buildHash, parseHash, useViewParams, writeHash } from './viewstate';
import { canMoveToAnotherFeature } from '../../api/src/taskrules';
import { PREVIEW_PLACE_NOT_READY, PREVIEW_TOGGLE_LABEL, previewToggleSub } from '../../api/src/taskrules';
import { CRITERIA, CRIT_WORD, canSchedule, scheduleLine, depsLabel, parseDeps, mergedNotLive, actionLabel, mergesOnClose, mergeOnly, isPlanning, isDiagnosis, runSpawn, type SpawnResult, nextAction, planOpenQuestions, PIPELINE_WARNING, STALE_NOTE, actionsFor, approveFor, isFailed, isFailedAny, isInvestigating, noteOptional, sendBackLabel, ago, duration, plainSummary, type StepPart, matchesSearch, matchesView, runAfterChoices, groupByProject, matchesKind, deployAfterChoices, deployChoice, approveWords, deployBlockers, taskKind, kindAlso, kindText, typeLabel, linkLabel, previewMissingReason, KIND_LIST, KIND_LABEL, diagnosisFields, kindOptionLabel, kindLabel, viewLabel, oneLine, roundLabel, roundOutcome, short, sortStable, holdGroups, sortNeedsActionFirst, needsGroup, blockerLines, hasVisual, checkLine, previewSwitch, NEEDS_GROUPS, bulkDeployProgress, VIEWS, when, runsOnLabel, hasLiveRun, chipsOf, viewOf, archived, stopNote, hasTaskSettings, featureStrip, taskOpenPlace, approveWhileRunning, BOARD_STAGES, STAGE_CHIPS, SCOPES, scopeView, stale, isBoardStage, type Scope, type ActionKey, type View } from './tasks';
import { THEME_LABEL, THEMES, useTheme } from './theme';
import { ManualSteps } from './StepList';
import { UsagePage, UsageLineText } from './Usage';
import { UsageMeter } from './UsageRings';
import { bannerLevel, DISMISS_KEY, dismissToken, isDismissed } from './usagedismiss';
import { MachinesPage } from './Machines';
import { MachineRunLine, RunLogPage } from './RunLog';
import { MockFirstRun } from './MockFirstRun';
import { BoardTour, FirstRun, type BoardTourView } from './FirstRunPage';

function Copy({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ghost small"
      onClick={() => {
        void navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // Only a preview build answers with test credentials.
  const [test, setTest] = useState<{ label: string; password: string } | null>(null);
  // Hosted (multi) mode signs in with GitHub; a single instance with its password.
  const [hosted, setHosted] = useState(false);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    api.loginOptions().then((o) => {
      setTest(o.testLogin); setHosted(o.mode === 'multi'); setFresh(!!o.freshTestLogin);
    }, () => {});
  }, []);
  const submit = async (e: FormEvent, given = password) => {
    e.preventDefault();
    try {
      await api.login(given);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const freshBlock = fresh && (
    <>
      <p className="login-or muted small" aria-hidden="true">or, on this preview</p>
      <button
        type="button"
        className="ghost"
        onClick={async () => {
          try { const r = await api.freshTestLogin(); window.location.href = r.next; } catch (err) { setError((err as Error).message); }
        }}
      >
        Try the first-run journey as a new user
      </button>
    </>
  );
  if (hosted) {
    return (
      <div className="card narrow">
        <h1>OpenPocket</h1>
        <p><a className="button" href="/account/signin?next=/">Sign in with GitHub</a></p>
        <p className="muted small">New here? <a href="/signup">Sign up</a>. It is open to everyone.</p>
        {freshBlock}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }
  return (
    <form className="card narrow" onSubmit={submit}>
      <h1>OpenPocket</h1>
      <input type="password" autoFocus placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <button type="submit">Sign in</button>
      {test && (
        <>
          <p className="login-or muted small" aria-hidden="true">or, on this preview</p>
          <button
            type="button"
            className="ghost"
            onClick={(e) => {
              setPassword(test.password);
              void submit(e as unknown as FormEvent, test.password);
            }}
          >
            Sign in as {test.label.toLowerCase()}
          </button>
        </>
      )}
      {freshBlock}
    </form>
  );
}

function stepText(e: TaskEvent): string {
  if (e.kind === 'start') return 'Session started';
  if (e.kind === 'stop') return 'Session finished';
  return `${e.tool} ${e.description}`.trim();
}

// Steps the running session reported, newest last. Polls only while the task
// is being worked on; shows what was stored once it is not.
function Feed({ task }: { task: Task }) {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [open, setOpen] = useState(false);
  const live = task.state === 'queued' || task.state === 'working';
  const last = events.length ? events[events.length - 1]!.id : undefined;
  const lastRef = useRef(last);
  lastRef.current = last;

  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try {
        const more = await api.taskEvents(task.id, lastRef.current);
        if (!stop && more.length) setEvents((prev) => [...prev, ...more].slice(-300));
      } catch {
        // The feed is a nicety; a failed poll is retried next time.
      }
    };
    void poll();
    if (!live) return () => { stop = true; };
    const timer = setInterval(() => void poll(), 4000);
    return () => { stop = true; clearInterval(timer); };
  }, [task.id, live]);

  if (!events.length) return live ? <p className="muted">Waiting for the first step…</p> : null;
  // No disclosure triangles: a plain button shows or hides the list, and each
  // step is one line (output of a failed step inline, in its own scroll box).
  const shown = open || live;
  return (
    <div className="feed">
      <button type="button" className="ghost small" aria-expanded={shown} disabled={live}
        onClick={() => setOpen(!open)}>
        {live ? `Live steps (${events.length})` : `${shown ? 'Hide' : 'Show'} steps (${events.length})`}
      </button>
      {shown && (
        <ol>
          {events.map((e) => (
            <li key={e.id} className={e.success ? '' : 'bad'}>
              <span className="muted">{new Date(e.at).toLocaleTimeString()}</span> {e.success ? '' : '✗ '}
              {stepText(e)}
              {!e.success && e.output && <pre>{e.output}</pre>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Ext({ href, children }: { href: string; children: string }) {
  return <a href={href} target="_blank" rel="noreferrer">{children} ↗</a>;
}

const PAGE = 50;

function useNarrow(): boolean {
  const q = '(max-width: 639px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

// The one expand/collapse control, on Tasks and History: a big chevron.
function Chevron({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" className={`chevron${open ? ' open' : ''}`} aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} details for ${label}`}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <svg aria-hidden viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7" /></svg>
    </button>
  );
}

// A click on a row's header toggles it, except on links, buttons and fields.
const headerClick = (toggle: () => void) => (e: MouseEvent) => {
  if ((e.target as HTMLElement).closest('a, button, input, select, textarea')) return;
  toggle();
};

function RoundPill({ round, compact }: { round: Round; compact?: boolean }) {
  const o = roundOutcome(round);
  const text = compact && o.text.startsWith('Failed') ? 'Failed' : o.text;
  return <span className={`pill out-${o.tone}`} title={o.text}>{text}</span>;
}

function RoundExpanded({ r }: { r: Round }) {
  const work = r.kind === 'start' || r.kind === 'followup' || r.kind === 'steer';
  const took = duration(r);
  const files = r.files ?? [];
  return (
    <div className="expanded rexpanded">
      {(r.machineName || r.model) && (
        <p className="muted small" data-ran-on>
          {r.machineName ? `Ran on ${r.machineName}` : 'Ran'}{r.model ? <> with <span data-model={r.model} title={r.model}>{modelLabel(r.model)}</span></> : null}
        </p>
      )}
      {testCostLine(r) && <p className="muted small" data-test-cost>{testCostLine(r)}</p>}
      <h4>What was asked</h4>
      <pre className="brief">{r.brief || 'No brief recorded'}</pre>
      {work && (
        <>
          <h4>What changed</h4>
          {r.summary ? <p className="prewrap">{r.summary}</p> : <p className="muted">No summary recorded</p>}
          <h4>Files changed{files.length ? ` (${files.length})` : ''}</h4>
          {files.length ? (
            <ul className="files">
              {files.map((f) => (
                <li key={f.path}><code>{f.path}</code> <span className="add">+{f.add}</span> <span className="del">−{f.del}</span></li>
              ))}
            </ul>
          ) : <p className="muted">No file list recorded</p>}
          <h4>Checks</h4>
          <p>{r.checks === 'passed' ? 'Passed' : r.checks === 'failed' ? 'Failed' : r.checks === 'running' ? 'Still running' : <span className="muted">Not recorded</span>}</p>
        </>
      )}
      {r.conflict && (
        <>
          <h4>Files in the pull request{r.conflict.files.length ? ` (${r.conflict.files.length})` : ''}</h4>
          {r.conflict.files.length ? <ul className="files">{r.conflict.files.map((f) => <li key={f}><code>{f}</code></li>)}</ul> : <p className="muted">No file list recorded</p>}
          <p className="muted">Type: {r.conflict.type}</p>
          {r.conflict.ai && (
            <>
              <h4>Resolved by AI, look at it (round {r.conflict.ai.round} of 2{r.conflict.ai.tokens ? `, ${r.conflict.ai.tokens.toLocaleString()} tokens` : ''})</h4>
              {r.conflict.ai.hunks ? <pre className="hunks">{r.conflict.ai.hunks}</pre> : <p className="muted">No hunks recorded</p>}
            </>
          )}
        </>
      )}
      {r.detail && <p className={r.outcome === 'failed' ? 'bad-text' : 'muted'}>{r.detail}</p>}
      {took && <p className="muted">Took {took}</p>}
      <div className="row links">
        {r.previewUrl && work && <Ext href={r.previewUrl}>Open preview</Ext>}
        {r.prUrl && <Ext href={r.prUrl}>View PR on GitHub</Ext>}
        {r.runUrl && <Ext href={r.runUrl}>View log</Ext>}
      </div>
    </div>
  );
}

// One row per round of work on a task. Rows open in place, like Tasks.
function HistoryPage({ taskFilter }: { taskFilter: number | null }) {
  const [items, setItems] = useState<Round[] | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState(0);
  const [search, setSearch] = useState('');
  const [task, setTask] = useState(taskFilter === null ? '' : idRef(taskFilter));
  const [more, setMore] = useState(true);
  const [conflictLine, setConflictLine] = useState('');
  const [fileLines, setFileLines] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<number | null>(null);
  const narrow = useNarrow();
  const now = useTick(30_000);
  // The task filter takes a ref (OP-12) or a global id.
  const parsedTask = parseTaskRef(task);
  const [refTask, setRefTask] = useState<{ ref: string; id: number } | null>(null);
  useEffect(() => {
    if (parsedTask?.kind !== 'ref') { setRefTask(null); return; }
    const ref = `${parsedTask.code}-${parsedTask.number}`;
    void api.resolveRef(ref).then((r) => setRefTask({ ref, id: r.taskId })).catch(() => setRefTask(null));
  }, [parsedTask?.kind === 'ref' ? `${parsedTask.code}-${parsedTask.number}` : '']);
  const taskId = parsedTask?.kind === 'id' ? parsedTask.id : parsedTask?.kind === 'ref' && refTask?.ref === `${parsedTask.code}-${parsedTask.number}` ? refTask.id : undefined;
  useEffect(() => setTask(taskFilter === null ? '' : idRef(taskFilter)), [taskFilter]);

  const load = useCallback(async () => {
    const list = await api.rounds({ project: project || undefined, task: taskId, q: search });
    setItems(list);
    setMore(list.length >= PAGE);
    void api.conflicts(project || undefined).then((c) => setConflictLine(c.line), () => undefined);
    void api.fileMeasures(project || undefined).then((m) => setFileLines(m.lines), () => undefined);
  }, [project, taskId, search]);
  useEffect(() => void api.projects().then(setProjects), []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 200); // typing in search shouldn't fire a request per key
    return () => clearTimeout(t);
  }, [load]);
  useLive({ activity: () => void load(), open: () => void load() });
  useVisiblePoll(() => void load());

  const older = async () => {
    const last = items![items!.length - 1]!.id;
    const list = await api.rounds({ project: project || undefined, task: taskId, q: search, before: last });
    setItems([...items!, ...list]);
    setMore(list.length >= PAGE);
  };
  const toggle = (id: number) => setExpanded((e) => (e === id ? null : id));
  const head = (r: Round) => `${r.taskRef}, ${roundLabel(r)}`;

  return (
    <>
      <div className="filters">
        <div className="row hfilters">
          <select value={project} onChange={(e) => setProject(Number(e.target.value))} aria-label="Project">
            <option value={0}>All projects</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input type="search" placeholder="Search rounds" value={search} aria-label="Search rounds"
            onChange={(e) => setSearch(e.target.value)} />
          <input type="search" className="taskfilter" placeholder="Task, like OP-12" value={task} aria-label="Task"
            onChange={(e) => setTask(e.target.value)} />
        </div>
      </div>
      {conflictLine && <p className="muted small conflict-count">{conflictLine}</p>}
      {fileLines.length > 0 && <div className="muted small file-measures" aria-label="File tracking">{fileLines.map((l) => <p key={l}>{l}</p>)}</div>}
      {!items && <p className="muted">Loading…</p>}
      {items?.length === 0 && <p className="muted">No rounds match.</p>}
      {items && items.length > 0 && (narrow ? (
        <div className="tgrid hgrid hphone" role="table" aria-label="History">
          <div className="trow thead" role="row">
            <span role="columnheader">Time</span><span role="columnheader">#</span><span role="columnheader">Round</span>
            <span role="columnheader">Outcome</span><span role="columnheader"><span className="sr">Details</span></span>
          </div>
          {items.map((r) => (
            <div key={r.id} className="tgroup">
              <div className="trow main" role="row" onClick={headerClick(() => toggle(r.id))}>
                <span role="cell" className="muted small"><time title={r.startedAt}>{short(r.startedAt, now)}</time></span>
                <span role="cell" className="hnum">{r.taskRef}</span>
                <span role="cell" className="hround">
                  <span className="hlabel">{roundLabel(r)}</span>
                  <small className="muted oneline">{oneLine(r.brief, 120)}</small>
                </span>
                <span role="cell"><RoundPill round={r} compact /></span>
                <span role="cell" className="chevcell"><Chevron open={expanded === r.id} label={head(r)} onToggle={() => toggle(r.id)} /></span>
              </div>
              {expanded === r.id && <div className="detail"><p className="muted small proj">{r.projectName}</p><RoundExpanded r={r} /></div>}
            </div>
          ))}
        </div>
      ) : (
        <div className="tgrid hgrid" role="table" aria-label="History">
          <div className="trow thead" role="row">
            <span role="columnheader">Time</span><span role="columnheader">#</span><span role="columnheader">Round</span>
            <span role="columnheader">Asked</span><span role="columnheader">Outcome</span>
            <span role="columnheader"><span className="sr">Details</span></span>
          </div>
          {items.map((r) => (
            <div key={r.id} className="tgroup">
              <div className="trow main" role="row" onClick={headerClick(() => toggle(r.id))}>
                <span role="cell" className="nowrap"><time title={r.startedAt}>{when(r.startedAt, now)}</time></span>
                <span role="cell" className="tnum">{r.taskRef}</span>
                <span role="cell"><span className="rlabel">{roundLabel(r)}</span><small className="muted subproj">{r.projectName}</small></span>
                <span role="cell" className="oneline">{oneLine(r.brief, 160)}</span>
                <span role="cell"><RoundPill round={r} /></span>
                <span role="cell" className="chevcell"><Chevron open={expanded === r.id} label={head(r)} onToggle={() => toggle(r.id)} /></span>
              </div>
              {expanded === r.id && <div className="detail"><RoundExpanded r={r} /></div>}
            </div>
          ))}
        </div>
      ))}
      {items && items.length > 0 && more && <button type="button" className="ghost" onClick={() => void older()}>Show older rounds</button>}
    </>
  );
}

const stageClass = (stage: string) => `st-${stage.toLowerCase().replace(/ /g, '-')}`;

// Stage: a small coloured dot and plain text, no chip.
function StageLabel({ task }: { task: Task }) {
  const s = task.status;
  return (
    <span className="stage">
      <span className={`dot ${stageClass(s.stage)}`} aria-hidden="true" />
      <span className="stage-text">{s.key === 'awaiting' && s.reason ? (task.autoWait ? s.reason : `Awaiting ${s.reason}`) : s.stage}</span>
      {s.activity && <span className="muted stage-act">· {s.activity.label}</span>}
    </span>
  );
}


// OP #479: which kind of round the last one was, and a way to ask for the full check on demand.
function RoundLine({ task }: { task: Task }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!task.roundMode || !task.prUrl || ['merged', 'closed', 'backlog', 'awaiting'].includes(task.state)) return null;
  const light = task.roundMode === 'in_between';
  return (
    <p className="muted round-mode" data-round={task.roundMode}>
      {light ? 'In-between round: checks for what changed only. ' : 'Final round: full checks. '}
      {light && (
        <button
          type="button"
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            setBusy(true);
            api.requestFullCheck(task.id).then((r) => setMsg(r.text), (err: Error) => setMsg(err.message)).finally(() => setBusy(false));
          }}
        >
          Run full check
        </button>
      )}
      {msg && <span> {msg}</span>}
    </p>
  );
}

// OP #557 (fast mode): the checks chip ("cheap checks", "no checks"), a way to change it for this task, and the question asked when the
// preview machine is offline. Shown only for projects served by a preview machine or a task that has its own choice.
// OP #666: the last lines of the preview's log, with a button that copies them.
function StartLog({ log }: { log: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div data-start-log="1">
      <pre className="small" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '40vh', overflow: 'auto' }}>{log}</pre>
      <Btn onClick={() => { void navigator.clipboard?.writeText(log).then(() => setCopied(true)); }}>{copied ? 'Copied' : 'Copy log'}</Btn>
    </div>
  );
}
// OP #763: where this task's preview is (machine or cloud, with the link), and the one switch. Words: taskrules; decision: previewPlace.
function PreviewPlaceBox({ task }: { task: Task }) {
  const place = task.previewPlace;
  if (!place || task.needsPreview === false || ['closed', 'merged', 'backlog'].includes(task.state)) return null;
  return (
    <div className="preview-place" data-preview-place={place.where} onClick={(e) => e.stopPropagation()}>
      <b>Preview</b> <span className="muted">· {place.text}</span>{' '}
      {task.previewUrl ? <a href={task.previewUrl} target="_blank" rel="noreferrer">{task.previewUrl}</a> : <span className="muted small">{PREVIEW_PLACE_NOT_READY}</span>}
    </div>
  );
}
function FastMode({ task, onDone }: { task: Task; onDone: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const off = task.hostOffline ?? null;
  const failed = task.startFailure ?? null;
  const [dismissed, setDismissed] = useState(false);
  if (!off && !failed && !task.checksChip && task.checksChoice == null) return null;
  const run = (p: Promise<{ text: string }>) => { setBusy(true); p.then((r) => onDone(r.text), (err: Error) => onDone(err.message)).finally(() => setBusy(false)); };
  return (
    <div className="fast-mode" onClick={(e) => e.stopPropagation()}>
      {failed && !dismissed && (
        <Modal title={failed.title} onClose={() => setDismissed(true)}>
          <div role="alert" data-start-failure="1">
            <p>{failed.why}</p>
            {failed.log ? <StartLog log={failed.log} /> : null}
            <p className="muted small">{failed.note}</p>
            <div className="actions">
              {failed.options.map((o) => (
                <Btn key={o.id} disabled={busy} onClick={() => run(api.answerStartFailure(task.id, o.id))}>{o.label}</Btn>
              ))}
              <Btn onClick={() => setDismissed(true)}>Decide later</Btn>
            </div>
          </div>
        </Modal>
      )}
      {task.checksChip && <Chip tip="Between rounds only. The full run on the feature before staging or prod always happens.">{task.checksChip}</Chip>}
      {(['full', 'cheap', 'none'] as const).map((m) => (
        <button key={m} type="button" className="linkbtn" disabled={busy || task.checksMode === m} aria-pressed={task.checksMode === m} onClick={() => run(api.setChecksMode(task.id, m))}>
          {m === 'full' ? 'Full checks' : m === 'cheap' ? 'Cheap checks' : 'No checks'}
        </button>
      ))}
      {task.checksChoice != null && <button type="button" className="linkbtn" disabled={busy} onClick={() => run(api.setChecksMode(task.id, null))}>Use the project setting</button>}
      {off && (
        <div className="fast-offline" role="alert">
          <p>{off.choice === 'wait' ? 'Waiting for the preview machine to come back.' : off.prompt}</p>
          {off.options.map((o) => (
            <Btn key={o.id} disabled={busy || off.choice === o.id} onClick={() => run(api.answerHostOffline(task.id, o.id))}>{o.label}</Btn>
          ))}
        </div>
      )}
    </div>
  );
}

// OP #534: is this a preview task? The guess, and a one-tap switch the pipeline follows. Lives in Task settings (OP #580).
function TaskSettingsSheet({ task, onDone, onClose }: { task: Task; onDone: (m: string) => void; onClose: () => void }) {
  const sw = previewSwitch(task);
  const [busy, setBusy] = useState(false);
  const mobile = useMobile();
  if (!hasTaskSettings(task)) return null;
  const set = (v: boolean | null) => {
    setBusy(true);
    api.setPreviewChoice(task.id, v).then((r) => onDone(r.text), (err: Error) => onDone(err.message)).finally(() => setBusy(false));
  };
  const setChecks = (m: 'full' | 'cheap' | 'none' | null) => {
    setBusy(true);
    api.setChecksMode(task.id, m).then((r) => onDone(r.text), (err: Error) => onDone(err.message)).finally(() => setBusy(false));
  };
  const body = (
    <div data-preview={sw?.on ? 'on' : 'off'} onClick={(e) => e.stopPropagation()}>
      {sw && (
        <Group title={mobile ? undefined : 'Task settings'} hint="When on, every code change builds a preview you can open and try before approving. When off, only the checks run.">
          <Row label="Build a preview" sub={sw.hint} chevron={false} trail={<Toggle on={sw.on} onChange={(v) => { if (!busy) set(v); }} label="Build a preview for this task" />} />
        </Group>
      )}
      <Group title="Checks" hint="Between rounds. The full run before staging or prod always happens.">
        {CHECKS_CHOICES.map((c) => (
          <Row key={c.id} label={c.label} sub={c.hint} chevron={false} onClick={() => { if (!busy && task.checksMode !== c.id) setChecks(c.id); }} trail={task.checksMode === c.id ? <Icon n="check" size={14} /> : undefined} />
        ))}
      </Group>
      {task.feature && (
        <Group title="Runs with" hint="Set by the feature, not by the task.">
          <Row label="Machine" sub={task.feature.machine} chevron={false} />
          <Row label="Agent" sub={task.feature.agent} chevron={false} />
          {task.previewPlace && task.needsPreview !== false && <Row label={PREVIEW_TOGGLE_LABEL} sub={previewToggleSub(task.previewPlace.where)} chevron={false} trail={<Toggle on={task.previewPlace.where === 'cloud'} label="Preview in the cloud" onChange={(v) => api.setTaskPreviewPlace(task.id, v ? 'cloud' : 'machine').then((r) => onDone(r.text))} />} />}
        </Group>
      )}
      <div className="actions">
        {sw && task.previewChoice != null && <Btn disabled={busy} onClick={() => set(null)}>Use the guess</Btn>}
        {!mobile && <Btn onClick={onClose}>Done</Btn>}
      </div>
    </div>
  );
  // Phone: the bottom sheet. Desktop and tablet: a panel inside the task modal, so nothing outside it is covered and History stays reachable.
  if (mobile) return <Drawer title="Task settings" onClose={onClose}>{body}</Drawer>;
  return <section className="task-settings" aria-label="Task settings">{body}</section>;
}

function PlainLines({ task, happened, happenedOpen, todo, todoOpen, before }: { task: Task; happened?: ReactNode; happenedOpen?: boolean; todo?: ReactNode; todoOpen?: boolean; before?: ReactNode }) {
  const p = plainSummary(task);
  const next = task.status.link && task.status.waiting && !isFailedAny(task) ? <a href={task.status.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{p.todo}</a> : p.todo;
  return (
    <div className="plain" aria-label="Summary">
      {before}
      {(p.did || p.kind) && (
        <Accordion title="What I did">
          <p className="tm-note first">{p.kind && <span className="kind">{p.kind}. </span>}{p.did}</p>
        </Accordion>
      )}
      <Accordion title="What happened" defaultOpen={happenedOpen}>
        <p className="tm-note first happened">{p.happened}{p.log && <> <a className="loglink" href={p.log} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Open the failed run">Log ↗</a></>}</p>
        {p.sync && <p className="muted">{p.sync}</p>}
        <RoundLine task={task} />
        {happened}
      </Accordion>
      <Accordion title="What you need to do" defaultOpen={todoOpen || !!p.steps?.length}>
        <p className="next tm-note first">{next}</p>
        {p.safe && <p className="muted">{p.safe}</p>}
        {p.steps?.length ? <ManualSteps steps={p.steps} /> : null}
        {todo}
      </Accordion>
    </div>
  );
}

// One chip per row: the stage worded as the action the owner takes. A link opens
// the obvious thing (preview, PR files); otherwise a tap opens the card.
function rowAction(task: Task): { label: string; href?: string | null; tone: string } | null {
  const steps = plainSummary(task).steps?.length ?? 0;
  const k = task.status.key;
  if (task.schemaWait) return { label: 'Approve DB', tone: 'act' };
  if (k === 'manual') return { label: steps ? `Your steps (${steps})` : 'Your steps', tone: 'act' };
  // #527: the chip says what it is, never the button's label again.
  if (k === 'diagnose' || k === 'redeploy' || k === 'fixing') return { label: 'Failed', tone: 'act' };
  if (steps && (k === 'ready' || k === 'nopreview' || k === 'findings' || k === 'done')) return { label: `Your steps (${steps})`, tone: 'act' };
  if (k === 'plan') {
    const open = planOpenQuestions(task);
    return { label: open > 0 ? `Answer ${task.planAnswered ?? 0}/${task.planTotal}` : task.planTotal ? 'Create tasks' : 'Read plan', href: open > 0 || task.planTotal ? null : task.reviewUrl ?? task.prUrl, tone: 'act' };
  }
  if (k === 'diagnosis') return { label: 'Findings ready', href: null, tone: 'act' };
  // "Preview" only when there is a real preview link to open; otherwise the chip says Review and opens the PR's files.
  if (k === 'ready') {
    const tk = taskKind(task);
    const real = task.status.stage !== 'Review' && !!task.previewUrl && tk !== 'review' && tk !== 'workflow' && hasVisual(task);
    return { label: real ? 'Preview' : 'Review', href: real ? task.previewUrl : task.reviewUrl ?? task.prUrl, tone: 'act' };
  }
  if (k === 'nopreview' || k === 'findings' || k === 'done') return { label: 'Review', href: task.reviewUrl ?? task.prUrl, tone: 'act' };
  if (task.status.stage === 'Failed') return { label: 'Fix', tone: 'act' };
  if (k === 'awaiting') return { label: 'Awaiting', tone: '' };
  if (k === 'working') return { label: 'Working…', tone: '' };
  // Everything that needs the owner is already in a group that says so (Review and approve, Do it): no "Needs you" chip.
  if (task.status.stage === 'Needs you') return null;
  return { label: task.status.stage, tone: '' };
}

// The kind: one chip for what the owner is asked to do, small "Also" chips for the lesser parts.
function KindChip({ task }: { task: Task }) {
  const k = taskKind(task);
  if (!k) return null;
  const also = kindAlso(task);
  const why = task.kindChangedFrom ? `Changed from ${kindLabel(task.kindChangedFrom)} to ${kindLabel(k)}${task.kindReason ? `: ${task.kindReason}` : ''}` : kindText(task);
  return (
    <span className="kindchips">
      <span className={`pill kind kind-${k}`} title={why}>{kindText(task)}</span>
      {also.length > 0 && <span className="kindalso" title={`Also: ${also.map((a) => kindLabel(a)).join(', ')}`}>{also.map((a) => <span key={a} className={`pill kind kind-${a}`}>Also {kindLabel(a).toLowerCase()}</span>)}</span>}
      {typeof task.riskScore === 'number' && <span className="pill" title={(task.riskReasons ?? []).join('; ')}>Risk {task.riskScore.toFixed(2)} {task.riskScore >= 0.7 ? 'high' : task.riskScore >= 0.35 ? 'medium' : 'low'}</span>}
      {task.kindChangedFrom && <span className="muted hint kindwhy">Changed from {kindLabel(task.kindChangedFrom)}{task.kindReason ? `: ${task.kindReason}` : ''}</span>}
    </span>
  );
}

// Where an In progress run is: "GitHub" or the owner's machine by name (OP #528).
function RunsOnChip({ task }: { task: Task }) {
  const where = runsOnLabel(task);
  if (!where) return null;
  return <Chip live icon={where === 'GitHub' ? 'github' : 'grid'} tip={`Running on ${where}`} className="runson">{where}</Chip>;
}

function RowChips({ task }: { task: Task }) {
  const act = rowAction(task);
  const { label, href, tone } = act ?? { label: '', href: null, tone: '' };
  const noPreview = previewMissingReason(task);
  const cls = `pill ${stageClass(task.status.stage)}${tone ? ' rowact' : ''}`;
  // A second link only when the chip does not already open it: the PR beside a preview, the failed run's log.
  const extra = task.failure?.runUrl && task.failure.runUrl !== href
    ? { url: task.failure.runUrl, text: 'Log', title: 'Open the failed run' }
    : task.prUrl && href && task.prUrl !== href ? { url: task.prUrl, text: 'PR', title: 'Open the pull request' } : null;
  return (
    <>
      <RunsOnChip task={task} />
      <KindChip task={task} />
      {!!task.overlapWith?.length && <Chip icon="alert" tip={task.overlap ?? undefined} className="overlapchip">Same files as {task.overlapWith.map((n) => idRef(n)).join(', ')}</Chip>}
      {noPreview && !href && <span className="pill rowact disabled" aria-disabled="true" title={noPreview}>Preview ↗ <span className="muted small">{noPreview}</span></span>}
      {!act ? null : href
        ? <a className={cls} href={href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={`${task.status.stage}: open`}>{label} ↗</a>
        : <span className={cls} title={task.status.stage}>{label}</span>}
      {extra && <a className="rowlink" href={extra.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={extra.title} aria-label={extra.title}>{extra.text}↗</a>}
    </>
  );
}

// What the owner does on a computer, in order: workspace, branch, prerequisites,
// then the prompt for Claude Code. Each part has its own copy button.
function CopyPart({ title, text, shown }: { title: string; text: string; shown?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <section className="manual-part">
      <h4>{title}</h4>
      <pre>{shown ?? text}</pre>
      <button type="button" className="action" onClick={copy}>{copied ? 'Copied' : `Copy ${title.toLowerCase()}`}</button>
    </section>
  );
}

function ManualPrompt({ guide, commands }: { guide: NonNullable<Task['manualGuide']>; commands: string[] }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(guide.prompt).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <div className="manual-prompt manual-card">
      <p className="manual-summary">{guide.summary}</p>
      <button type="button" className="action primary manual-copy" onClick={copy}>{copied ? 'Copied' : 'Copy prompt'}</button>
      <p className="muted">Paste it into Claude Code on your computer. It has everything.</p>
      <details className="manual-details">
        <summary>Details</summary>
        <CopyPart title="Workspace" text={guide.workspace.repo} shown={guide.workspace.text} />
        <CopyPart title="Branch" text={guide.branch.commands.join('\n')} shown={guide.branch.text} />
        <CopyPart title="Prerequisites" text={guide.prerequisites.items.join('\n')} shown={guide.prerequisites.text} />
        {commands.length > 0 && <CopyPart title="Commands" text={commands.join('\n')} />}
        <p><strong>It worked when:</strong> {guide.verify}</p>
      </details>
    </div>
  );
}

// OP #647: frees the project's prod lock when nothing runs on GitHub. One tap with a confirm; the server checks the role
// (whoever can approve on the project), refuses while a run is active and writes who tapped it into History.
function ReleaseLockButton({ projectId, projectName, onResult }: { projectId: number; projectName: string; onResult: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="ghost small release-lock" disabled={busy} title="Frees the deploy lock when a deploy is stuck. It refuses while a production run is active on GitHub."
      onClick={async () => {
        if (!confirm(`Release the prod lock for ${projectName}? Only do this when nothing is deploying. It is refused while a production run is active, and History records that you did it.`)) return;
        setBusy(true);
        try { onResult((await api.releaseProdLock(projectId)).text); } catch (e) { onResult((e as Error).message); } finally { setBusy(false); }
      }}>
      Release the prod lock{projectName ? ` · ${projectName}` : ''}
    </button>
  );
}

// Waiting for a prod batch: who else is in it, the countdown while the window
// is open, and a way out until it closes.
function ProdBatch({ task, onDone }: { task: Task; onDone: (message: string) => void }) {
  const now = useTick(1000);
  const [busy, setBusy] = useState(false);
  const q = task.prodQueue;
  if (task.state !== 'prod_queued') return null;
  const left = q?.closesAt ? Math.max(0, Math.ceil((Date.parse(q.closesAt) - now) / 1000)) : null;
  const open = q?.phase === 'window';
  const mates = q?.mates ?? [];
  return (
    <div className="prodbatch">
      <p>
        {open && (left ?? 0) > 0 ? `Queued to go live. The batch goes live in ${(left ?? 0) >= 120 ? Math.ceil((left ?? 0) / 60) + ' min' : (left ?? 0) + ' s'}; more approved tasks on this project join it and ship together.`
          : `Queued to go live. ${q?.why ?? 'Starting the deploy'}.`}
      </p>
      {mates.length > 0 && (
        <p className="muted">Going live with {mates.map((m) => idRef(m.id)).join(', ')}: {mates.map((m) => m.title).join(', ')}</p>
      )}
      {open && (
        <button type="button" className="ghost small" disabled={busy}
          onClick={async () => {
            setBusy(true);
            try { onDone((await api.unqueueTask(task.id)).text); } catch (e) { onDone((e as Error).message); } finally { setBusy(false); }
          }}>
          Remove from batch
        </button>
      )}
    </div>
  );
}

// Buttons for what can be done right now, the primary one first. Anything
// that deploys, closes or stops asks first, naming the task and the target.
const EditTask = createContext<(t: Task) => void>(() => undefined);
// Acting on a task from its modal: the modal closes at once, a spinner shows on the card, and the board applies the
// server's answer straight away. Errors come back on the board. The task only moves when the lifecycle engine says so.
const TaskAct = createContext<(id: number, fn: () => Promise<string | null>) => Promise<void>>(async (_id, fn) => { await fn(); });
// Every task on screen, so "Run after…" can offer the other tasks of the same project.
const AllTasks = createContext<Task[]>([]);

// Create a task, or edit one that has not started. "Start" begins now (or waits per the
// dependency); "Add without starting" leaves it in Needs action.
const KIND_HELP: Record<Kind, string> = {
  planning: 'a plan and questions for you, no preview',
  diagnosis: 'find out why something is broken: it only reads and reports, nothing is changed',
  design: 'clickable mocks you review in rounds, one brief kept up to date',
  preview: 'something to try in a preview',
  review: 'read the changes, nothing to try',
  database: 'schema or data, you approve it',
  workflow: 'CI or release setup, you review it',
};

function TaskSheet({ projects, tasks, editing, onClose, onDone }: {
  projects: Project[]; tasks: Task[]; editing: Task | null; onClose: () => void; onDone: (message: string) => void;
}) {
  const [plan, setPlan] = useState(editing?.plan ?? '');
  const [title, setTitle] = useState(editing?.title ?? '');
  const [projectId, setProjectId] = useState(editing?.projectId ?? projects[0]?.id ?? 0);
  const first = editing?.dependsOn?.[0];
  const [depId, setDepId] = useState(first ? first.taskId : 0);
  const [crit, setCrit] = useState<'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live'>(first?.criterion ?? 'after_live');
  const [kind, setKind] = useState<Kind | ''>(editing?.kindSource === 'chosen' ? editing.kind ?? '' : '');
  const [featureId, setFeatureId] = useState(0);
  const type = kind === 'planning' ? 'planning' : 'change';
  const [symptom, setSymptom] = useState('');
  const [since, setSince] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!editing || editing.plan !== undefined) return;
    let stop = false;
    void api.task(editing.id).then((d) => { if (!stop) setPlan(d.task.plan ?? ''); }, () => undefined);
    return () => { stop = true; };
  }, [editing]);
  const blockers = tasks.filter((t) => t.projectId === projectId && t.id !== editing?.id && t.state !== 'closed' && t.state !== 'failed' && t.state !== 'no_changes' && !(t.state === 'merged' && t.prodState === 'live'));
  const dependsOn = depId ? [{ task_id: depId, criterion: crit }] : [];
  const submit = async (backlog: boolean) => {
    if (!plan.trim()) return setErr('Write the description first.');
    if (!projectId) return setErr('Pick a project.');
    setBusy(true);
    setErr(null);
    try {
      if (editing) {
        const r = await api.editBacklog(editing.id, { projectId, plan, title: title.trim() || undefined, dependsOn, kind: kind && kind !== 'planning' && kind !== 'diagnosis' ? kind : undefined });
        const s = backlog ? '' : ` ${(await api.startBacklog(editing.id)).text}`;
        onDone(r.text + s);
      } else {
        onDone((await api.createTask({ projectId, plan, title: title.trim() || undefined, dependsOn, backlog, type, kind: kind || undefined, ...diagnosisFields(kind, symptom, since), featureId: featureId > 0 ? featureId : undefined })).text);
      }
      onClose();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="sheet-back" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={editing ? 'Edit task that has not started' : 'Create task'} onClick={(e) => e.stopPropagation()}>
        <h3>{editing ? `Edit ${editing.ref}` : 'Create task'}</h3>
        {(!editing || (editing.taskType !== 'planning' && editing.taskType !== 'diagnosis')) && (
          <label>Kind
            <select value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}>
              <option value="">Let OpenPocket guess</option>
              {KIND_LIST.filter((k) => !editing || (k !== 'planning' && k !== 'diagnosis')).map((k) => <option key={k} value={k}>{kindOptionLabel(k)}: {KIND_HELP[k]}</option>)}
            </select>
          </label>
        )}
        {kind === 'diagnosis' && !editing && (
          <>
            <label>What did you see?
              <input value={symptom} onChange={(e) => setSymptom(e.target.value)} placeholder="e.g. Exports time out for big accounts" />
            </label>
            <label>Since when? (optional)
              <input value={since} onChange={(e) => setSince(e.target.value)} placeholder="e.g. since yesterday's deploy" />
            </label>
          </>
        )}
        <label>{kind === 'diagnosis' ? 'What should it find out?' : 'Description (the brief)'}
          <textarea value={plan} onChange={(e) => setPlan(e.target.value)} placeholder={type === 'planning' ? 'What to plan and what you want decided' : kind === 'diagnosis' ? 'What you want to know. It reads code, runs and logs and changes nothing' : 'What to change and what done looks like'} />
        </label>
        <label>Project
          <select value={projectId} onChange={(e) => { setProjectId(Number(e.target.value)); setDepId(0); }}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label>Title (optional)
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Taken from the description if empty" />
        </label>
        {!editing && projectId > 0 && <FeaturePicker projectId={projectId} value={featureId} onChange={setFeatureId} />}
        <label>Wait for another task (optional)
          <select value={depId} onChange={(e) => setDepId(Number(e.target.value))}>
            <option value={0}>Don't wait</option>
            {blockers.map((t) => <option key={t.id} value={t.id}>{t.ref} {t.title}</option>)}
          </select>
        </label>
        {depId > 0 && (
          <label>Until it
            <select value={crit} onChange={(e) => setCrit(e.target.value as 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live')}>
              {CRITERIA.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
        )}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="sheet-actions">
          <button type="button" disabled={busy} onClick={() => void submit(false)}>{depId ? 'Start when ready' : 'Start'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => void submit(true)}>{editing ? 'Save without starting' : 'Add without starting'}</button>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// Preview, pull request and run log as icon links beside the main action.
function taskIconLinks(task: Task): { tip: string; href: string; icon: string }[] {
  const out: { tip: string; href: string; icon: string }[] = [];
  // The preview whenever the task has one, whatever its kind, next to the review link.
  if (task.previewUrl) out.push({ tip: linkLabel(task), href: task.previewUrl, icon: 'link' });
  if (task.reviewUrl && task.reviewUrl !== task.previewUrl) out.push({ tip: 'Read the changes', href: task.reviewUrl, icon: 'link' });
  if (task.prUrl) out.push({ tip: isInvestigation(task) ? 'Read findings on GitHub' : 'View PR on GitHub', href: task.prUrl, icon: 'pr' });
  const run = task.status.key === 'deploying' && task.status.link ? task.status.link : task.status.key !== 'deploying' ? task.runUrl : null;
  if (run) out.push({ tip: task.status.key === 'deploying' ? 'View the run' : 'View log', href: run, icon: 'log' });
  return out;
}

function TaskActions({ task, onDone }: { task: Task; onDone: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [schemaSheet, setSchemaSheet] = useState(false);
  const [afterSheet, setAfterSheet] = useState(false);
  const [deployAfterSheet, setDeployAfterSheet] = useState(false);
  const [fixSheet, setFixSheet] = useState(false);
  const [turnSheet, setTurnSheet] = useState(false);
  const [settingsSheet, setSettingsSheet] = useState(false);
  const act = useContext(TaskAct);
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    try {
      await act(task.id, fn);
    } finally {
      setBusy(false);
    }
  };
  const edit = useContext(EditTask);
  const ref = `${task.ref} '${task.title}'`;
  const ask = (q: string, fn: () => Promise<{ text: string }>) => {
    if (confirm(q)) void run(async () => (await fn()).text);
  };
  const go: Record<ActionKey, () => void> = {
    deploy_prod: () => setDeployAfterSheet(true),
    approve_feature: () => void run(async () => approveOutcome(await api.featureTaskAction(task.id, 'approve') as ApproveResult).text),
    promote: () => setDeployAfterSheet(true),
    deploy_staging: () => ask(`Put ${ref} on staging?`, () => api.deployTask(task.id, { target: 'staging' })),
    fix: () => setSheet(true),
    continue: () => setSheet(true),
    close: () => {
      if (!mergesOnClose(task)) return ask(`Close ${ref} without merging? The pull request is closed and nothing is deployed.`, () => api.closeTask(task.id));
      const open = isPlanning(task) ? planOpenQuestions(task) : 0;
      ask(open > 0
        ? `${open} plan question${open === 1 ? ' is' : 's are'} still open. Merging records the assumed defaults as the answers. Merge ${ref} anyway and close it?`
        : `Merge the ${isPlanning(task) ? 'plan' : 'findings'} of ${ref} into main and close the task? Nothing is deployed.`, () => api.closeTask(task.id, open > 0));
    },
    stop: () => ask(`Pause ${ref}? Work so far is kept on the branch.`, () => api.stopTask(task.id)),
    archive: () => {
      const q = mergedNotLive(task) ? "This task's changes are merged but not live in production yet. Close it anyway?" : `Close ${ref}? It moves to Stale and shows as Closed; Reopen brings it back.`;
      const reason = window.prompt(`${q}\n\nReason (optional):`);
      if (reason !== null) void run(async () => (await api.archiveTask(task.id, reason)).text);
    },
    manual_done: () => ask(`Have you done the manual step for ${ref}? Anything that stopped because of it starts again by itself.`, () => api.manualDone(task.id)),
    run_on_github: () => void run(async () => (await api.runOnGithub(task.id)).text),
    retry_stuck: () => void run(async () => (await api.retryStuck(task.id)).text),
    rerun_preview: () => void run(async () => (await api.rerunPreview(task.id)).text),
    start_now: () => ask(`Start ${ref} now, without waiting for ${depsLabel(task.dependsOn ?? [])}?`, () => api.startNow(task.id)),
    edit_deps: () => {
      const input = window.prompt(`What should ${ref} wait for? e.g. "47 live, 48 ready" (a bare number means live). Leave empty to start it now.`, depsLabel(task.dependsOn ?? []).replace(/[()]/g, ''));
      if (input === null) return;
      const deps = parseDeps(input);
      if (!deps) return onDone('Write it like "47 live, 48 ready".');
      void run(async () => (await api.setDependencies(task.id, deps)).text);
    },
    run_after: () => setAfterSheet(true),
    cancel_send_after: () => ask(`Cancel the waiting follow-up of ${ref}? Nothing is sent and it goes back to where it was.`, () => api.cancelSendAfter(task.id)),
    cancel_deploy_after: () => ask(`Cancel the delayed deploy of ${ref}? Nothing is deployed and it goes back to Ready.`, () => api.cancelDeployAfter(task.id)),
    unschedule: () => ask(`Remove the schedule from ${ref}? It goes back to where it was and nothing runs.`, () => api.unschedule(task.id)),
    start_backlog: () => void run(async () => (await api.startBacklog(task.id)).text),
    edit_backlog: () => edit(task),
    approve_schema: () => setSchemaSheet(true),
    // The card itself shows "Agent is investigating…" and then what failed: no extra note repeating it (#527). When no
    // agent was started (the re-read found the cause, or it could not start) the answer is shown, never nothing.
    find_out: () => void run(async () => { const r = await api.findOutWhatFailed(task.id); return r.investigating ? '' : r.text; }),
    retry_deploy: () => ask(`Retry the production deploy of ${ref}? The same commit is deployed again; nothing new is merged.`, () => api.rerunFailed(task.id)),
    retry_checks: () => void run(async () => (await api.rerunFailed(task.id)).text),
    deploy_after_fix: () => setFixSheet(true),
    fix_task: () => setTurnSheet(true),
    stop_deploy: () => ask(`Stop the production deploy of ${ref}? GitHub cancels the runs on its merge commit. Nothing is reverted; Retry deploy runs it again.`, () => api.stopDeploy(task.id)),
    mark_live_anyway: () => ask(`Mark ${ref} as live even though GitHub still shows a run as active? Only do this if the deploy is genuinely stuck and you have confirmed the change is in production.`, () => api.markLive(task.id, true)),
    mark_live: () => ask(`Mark ${ref} as live? Only do this if you have confirmed the production deploy succeeded.`, () => api.markLive(task.id)),
    unarchive: () => ask(`Unarchive ${ref}? It goes back to the task list.`, () => api.unarchiveTask(task.id)),
  };
  const mobile = useMobile();
  const [menu, setMenu] = useState(false);
  const keys = actionsFor(task);
  if (!keys.length) { const n = stopNote(task); return n ? <p className="tm-hint stopnote">{n}</p> : null; }
  const label = (a: ActionKey) => (a === 'fix' || a === 'continue' ? sendBackLabel(task) : actionLabel(a, task));
  const first = keys[0]!;
  const quiet = first === 'archive' || first === 'unarchive';
  const link = taskIconLinks(task);
  const hasSettings = hasTaskSettings(task);
  const stopHelp = stopNote(task);
  const swNow = previewSwitch(task);
  const previewOff = swNow && !swNow.on && task.previewChoice == null && task.previewGuess === false ? swNow.hint.replace(/\.$/, '') : null;
  return (
    <>
    <div className="tm-td-a actions">
      <Btn tour={first === 'approve_feature' || first === 'deploy_prod' || first === 'deploy_staging' || first === 'promote' ? 'approve' : undefined} primary={!quiet} disabled={busy} onClick={go[first]}>{label(first)}</Btn>
      {keys.length > 1 && (
        <span className="tm-anchor">
          <IconBtn n="more" tip="More actions" onClick={() => setMenu(!menu)} on={menu} />
          {menu && (
            <Pop sheet={mobile} onClose={() => setMenu(false)} className="tm-menu inline">
              {keys.slice(1).map((a) => <MenuItem key={a} danger={a === 'stop' || a === 'close'} onClick={() => { setMenu(false); if (!busy) go[a](); }}>{label(a)}</MenuItem>)}
            </Pop>
          )}
        </span>
      )}
      {(link.length > 0 || hasSettings) && (
        <span className="tm-td-l">
          {link.map((l, n) => <a key={l.tip} data-tour={n === 0 ? 'preview' : undefined} className="tm-ib" href={l.href} target="_blank" rel="noreferrer" aria-label={l.tip} data-tip={l.tip}><Icon n={l.icon} /></a>)}
          {hasSettings && <IconBtn n="gear" tip="Task settings" onClick={() => setSettingsSheet(true)} on={settingsSheet} />}
        </span>
      )}
      {settingsSheet && mobile && <TaskSettingsSheet task={task} onClose={() => setSettingsSheet(false)} onDone={onDone} />}
      {afterSheet && (
        <RunAfterSheet task={task} onCancel={() => setAfterSheet(false)}
          onSave={(deps, instruction) => { setAfterSheet(false); void run(async () => (await api.schedule(task.id, deps, instruction)).text); }} />
      )}
      {deployAfterSheet && (
        <DeployAfterSheet task={task} onCancel={() => setDeployAfterSheet(false)}
          onSave={(ids, afterCriterion) => { setDeployAfterSheet(false); void run(async () => (await api.deployTask(task.id, { target: 'prod', ...(ids.length ? { after: ids, afterCriterion } : {}) })).text); }} />
      )}
      {fixSheet && (
        <FixTaskSheet task={task} onCancel={() => setFixSheet(false)}
          onSave={(fixId) => { setFixSheet(false); void run(async () => (await api.goesLiveWith(task.id, fixId)).text); }} />
      )}
      {turnSheet && (
        <TurnIntoFixSheet task={task} onCancel={() => setTurnSheet(false)}
          onSave={(fixes) => { setTurnSheet(false); void run(async () => (await api.turnDiagnosis(task.id, fixes)).text); }} />
      )}
      {schemaSheet && (
        <SchemaSheet task={task} onCancel={() => setSchemaSheet(false)}
          onApproved={(m) => { setSchemaSheet(false); onDone(m); }} />
      )}
      {sheet && (
        <SendBackSheet task={task} onCancel={() => setSheet(false)}
          onSend={(note, after, criterion) => { setSheet(false); void run(async () => (await api.fixTask(task.id, note, after, criterion)).text); }} />
      )}
    </div>
    {settingsSheet && !mobile && <TaskSettingsSheet task={task} onClose={() => setSettingsSheet(false)} onDone={onDone} />}
    {first === 'approve_feature' && approveFor(task).line && <p className="tm-hint" data-testid="approve-target">{approveFor(task).line}</p>}
    {stopHelp && <p className="tm-hint stopnote">{stopHelp}</p>}
    {previewOff && <p className="tm-hint" data-testid="preview-off-reason">{previewOff}</p>}
    </>
  );
}

// Tasks of every project, grouped under the project name, with a checkbox each.
// Two-way switch: wait for "merged" or for "live" (default live).
function CriterionToggle({ value, onChange, label }: { value: 'after_merged' | 'after_in_feature' | 'after_live'; onChange: (v: 'after_merged' | 'after_in_feature' | 'after_live') => void; label: string }) {
  const opts: ['after_merged' | 'after_in_feature' | 'after_live', string][] = [['after_in_feature', 'In the feature'], ['after_merged', 'After merged'], ['after_live', 'After live']];
  return (
    <span className="crit-toggle" role="group" aria-label={label}>
      {opts.map(([v, t]) => (
        <button key={v} type="button" className={`tm-btn${value === v ? ' p' : ''}`} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>
      ))}
    </span>
  );
}

function PickList({ others, task, q, picked, toggle }: { others: Task[]; task: Task; q: string; picked: number[]; toggle: (n: number) => void }) {
  if (others.length === 0) return <li className="muted ra-empty">{q.trim() ? 'No task matches.' : 'No other open tasks.'}</li>;
  return (
    <>
      {groupByProject(others, task.projectId).map((g) => (
        <li key={g.projectId} className="ra-group">
          <strong className="ra-gname">{g.projectName}</strong>
          <ul className="ra-sub">
            {g.tasks.map((t) => (
              <li key={t.id}>
                <label className="ra-row">
                  <input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} />
                  <span className="ra-num">{t.ref}</span><span className="ra-title">{t.title}</span>
                  <span className={`pill ${stageClass(t.status.stage)}`}>{t.status.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </>
  );
}

// "Run after…": pick the tasks (any project) this one waits for, and optionally what it does then.
function RunAfterSheet({ task, onSave, onCancel }: { task: Task; onSave: (deps: { task_id: number; criterion: 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live' }[], instruction: string) => void; onCancel: () => void }) {
  const all = useContext(AllTasks);
  const [q, setQ] = useState('');
  const others = runAfterChoices(all, task, q);
  const [picked, setPicked] = useState<number[]>([]);
  const [crit, setCrit] = useState<'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live'>('after_live');
  const [custom, setCustom] = useState(false);
  const [instruction, setInstruction] = useState('');
  const id = useId();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  const toggle = (n: number) => setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]));
  // Only one dependency can be after_ready (the task builds on that branch).
  const crits = crit === 'after_ready' && picked.length > 1 ? 'Only one task can be "preview ready"; pick "is live" for several.' : '';
  return (
    <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className="sheet ra-sheet" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}
        onSubmit={(e) => { e.preventDefault(); if (picked.length && !crits) onSave(picked.map((n) => ({ task_id: n, criterion: crit })), custom ? instruction.trim() : ''); }}>
        <h3 id={`${id}-t`}>Run after… · {task.ref}</h3>
        <p className="muted sheet-note">It waits in Awaiting, then fixes itself. Taking the schedule off puts it back where it was.</p>
        <input type="search" className="ra-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by number or title" aria-label="Search tasks" />
        <ul className="ra-list">
          <PickList others={others} task={task} q={q} picked={picked} toggle={toggle} />
        </ul>
        <div className="ra-opts">
        <label htmlFor={`${id}-c`}>Run when each of them</label>
        <select id={`${id}-c`} value={crit} onChange={(e) => setCrit(e.target.value as 'after_ready' | 'after_merged' | 'after_in_feature' | 'after_live')}>
          {CRITERIA.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
        {crits && <p className="muted" role="alert">{crits}</p>}
        <label><input type="checkbox" checked={custom} onChange={(e) => setCustom(e.target.checked)} /> Use my own instruction</label>
        {custom
          ? <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="What should it do then?" aria-label="Follow-up instruction" />
          : <p className="muted sheet-note">By default it merges the latest main, resolves conflicts keeping both sides, runs the checks and commits.</p>}
        </div>
        <div className="row sheet-buttons ra-footer">
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" disabled={!picked.length || !!crits || (custom && !instruction.trim())}>Schedule{picked.length ? ` (${picked.length})` : ''}</button>
        </div>
      </form>
    </div>
  );
}

// Deploy to prod: one sheet, two choices. Choosing "Deploy now" or confirming "Deploy after…" is the confirmation.
function DeployAfterSheet({ task, onSave, onCancel }: { task: Task; onSave: (ids: number[], criterion: 'after_merged' | 'after_in_feature' | 'after_live') => void; onCancel: () => void }) {
  const all = useContext(AllTasks);
  const [q, setQ] = useState('');
  const [crit, setCrit] = useState<'after_merged' | 'after_in_feature' | 'after_live'>('after_live');
  const others = deployAfterChoices(all, task, q);
  const blockers = deployBlockers(all, task);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<number[]>(blockers.slice(0, 1));
  const id = useId();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  const toggle = (n: number) => setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]));
  const w = approveWords(task);
  const suggested = blockers.length ? `${w.verb} after ${idRef(blockers[0]!)}` : null;
  return (
    <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className={`sheet${picking ? ' ra-sheet' : ''}`} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}
        onSubmit={(e) => { e.preventDefault(); if (picked.length) onSave(picked, crit); }}>
        <h3 id={`${id}-t`}>Approve · {task.ref}</h3>
        <p className="muted sheet-note">{w.note}</p>
        {!picking ? (
          <>
            {suggested && <p className="sheet-note">{idRef(blockers[0]!)} is deploying and database or workflow changes go one at a time. {suggested} is suggested.</p>}
            <div className="dp-opts">
              <button type="button" className={`tm-btn dp-btn${suggested ? '' : ' p'}`} onClick={() => onSave([], 'after_live')}>{w.now}</button>
              <button type="button" className={`tm-btn dp-btn${suggested ? ' p' : ''}`} onClick={() => (suggested ? onSave(blockers.slice(0, 1), 'after_live') : setPicking(true))}>{suggested ?? w.after}</button>
              {suggested && <button type="button" className="tm-btn dp-btn" onClick={() => setPicking(true)}>{w.verb} after other tasks…</button>}
              <button type="button" className="dp-cancel" onClick={onCancel}>Cancel</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted sheet-note">Approved now. It waits in Awaiting, checks again that the checks pass and the branch is current, then {w.verb === 'Merge' ? 'merges' : 'goes live'}. You can cancel it there.</p>
            <div className="dp-crit">{w.verb === 'Merge' ? 'Merge' : 'Go live'} when they are
              <CriterionToggle value={crit} onChange={setCrit} label="Wait until they are" />
            </div>
            <input type="search" className="ra-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by number or title" aria-label="Search tasks" />
            <ul className="ra-list">
              <PickList others={others} task={task} q={q} picked={picked} toggle={toggle} />
            </ul>
            <div className="ra-footer">
              <button type="button" className="tm-btn dp-btn" onClick={() => setPicking(false)}>Back</button>
              <button type="submit" className="tm-btn dp-btn p" disabled={!picked.length}>{w.verb} after{picked.length ? ` (${picked.length})` : ''}{crit === 'after_in_feature' ? ', in the feature' : crit === 'after_merged' ? ', merged' : ', live'}</button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

// Approving a database change: what it does, whether it loses data, then the
// same code check as the MCP tool. Enhanced security ON: the code is on the phone.
function SchemaSheet({ task, onApproved, onCancel }: { task: Task; onApproved: (m: string) => void; onCancel: () => void }) {
  const [info, setInfo] = useState<SchemaApproval | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  useEffect(() => {
    api.schemaApproval(task.id).then(setInfo).catch((e: Error) => setErr(e.message));
  }, [task.id]);
  const getCode = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await api.schemaCode(task.id);
      setCode(r.code);
      setSent(r.sent);
      setTyped('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const approve = async () => {
    setBusy(true);
    setErr('');
    try {
      onApproved((await api.approveSchema(task.id, typed)).text);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const haveCode = code !== null || sent;
  return (
    <div className="sheet-back" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}
        onSubmit={(e) => { e.preventDefault(); if (/^\d{4}$/.test(typed)) void approve(); }}>
        <h3 id={`${id}-t`}>Approve database change · {task.ref}</h3>
        {!info && !err && <p className="muted">Loading…</p>}
        {info && (
          <>
            <p><strong>{info.project}</strong> · <span className={`envtag ${info.env}`}>{info.envLabel}</span></p>
            <p className="muted sheet-note">This change:</p>
            <ul className="plan-lines">
              {info.lines.length ? info.lines.map((l) => <li key={l}>{l}</li>) : <li>Something OpenPocket couldn't describe; open the details below.</li>}
            </ul>
            {info.loosesData
              ? <div className="loss" role="alert"><strong>Loses data.</strong> {info.destructive.join('; ')}. This can't be undone.</div>
              : <p className="muted sheet-note">Nothing in it loses data.</p>}
            <div className="row links">
              {info.filesUrl && <Ext href={info.filesUrl}>Changed files (migration)</Ext>}
              {info.prUrl && <Ext href={info.prUrl}>View PR on GitHub</Ext>}
              {info.runUrl && <Ext href={info.runUrl}>View the run</Ext>}
            </div>
            {!haveCode && (
              <p className="muted sheet-note">{info.enhancedSecurity ? 'Tap below and the code is sent to your phone.' : 'Tap below to get a code, then type it to confirm.'}</p>
            )}
            {code !== null && <p className="bigcode" aria-label="Code">{code}</p>}
            {sent && <p className="muted sheet-note">The code is on your phone. It works once and expires in 5 minutes.</p>}
            {code !== null && <p className="muted sheet-note">It works once and expires in 5 minutes.</p>}
            {haveCode && (
              <label>Type the code
                <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{4}" maxLength={4} value={typed}
                  onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))} />
              </label>
            )}
          </>
        )}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="sheet-actions">
          {info && haveCode && <button type="submit" disabled={busy || !/^\d{4}$/.test(typed)}>Approve database change</button>}
          {info && <button type="button" className={haveCode ? 'ghost' : ''} disabled={busy} onClick={() => void getCode()}>{haveCode ? 'Get a new code' : info.enhancedSecurity ? 'Send me a code' : 'Get a code'}</button>}
          <button type="button" className="ghost" disabled={busy} onClick={onCancel}>Don't approve</button>
        </div>
      </form>
    </div>
  );
}

// "Deploy after another task" for a task whose prod deploy failed: pick the task of this project that fixes the pipeline.
// This task goes live by itself when that one is live (same as the agent tool goes_live_with).
function FixTaskSheet({ task, onSave, onCancel }: { task: Task; onSave: (fixId: number) => void; onCancel: () => void }) {
  const all = useContext(AllTasks);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const id = useId();
  const others = deployAfterChoices(all, task, q).filter((t) => t.projectId === task.projectId);
  return (
    <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}
        onSubmit={(e) => { e.preventDefault(); if (picked) onSave(picked); }}>
        <h3 id={`${id}-t`}>Deploy after another task · {task.ref}</h3>
        <p className="muted sheet-note">Pick the task that fixes the deploy pipeline. {task.ref} goes live by itself when it is live.</p>
        <input type="search" className="ra-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by number or title" aria-label="Search tasks" />
        <ul className="ra-list">
          {others.length === 0 && <li className="muted">No other open tasks in this project.</li>}
          {others.map((t) => (
            <li key={t.id}>
              <label className="ra-row">
                <input type="radio" name={`${id}-fix`} checked={picked === t.id} onChange={() => setPicked(t.id)} />
                <span className="ra-num">{t.ref}</span><span className="ra-title">{t.title}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="row sheet-buttons">
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" disabled={!picked}>Deploy after it</button>
        </div>
      </form>
    </div>
  );
}

// Bottom sheet for the note that goes with a send-back. Optional when the task
// failed (the session gets the failure reason), required otherwise.
function SendBackSheet({ task, onSend, onCancel }: { task: Task; onSend: (note: string, after: number[], criterion: 'after_merged' | 'after_in_feature' | 'after_live') => void; onCancel: () => void }) {
  const all = useContext(AllTasks);
  const [note, setNote] = useState('');
  const [later, setLater] = useState(false);
  const [crit, setCrit] = useState<'after_merged' | 'after_in_feature' | 'after_live'>('after_live');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const others = deployAfterChoices(all, task, q);
  const toggle = (n: number) => setPicked((p) => (p.includes(n) ? p.filter((x) => x !== n) : [...p, n]));
  const failed = noteOptional(task);
  const trimmed = note.trim();
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  return (
    <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby={`${id}-t`}
        onSubmit={(e) => { e.preventDefault(); if ((failed || trimmed) && (!later || picked.length)) onSend(trimmed, later ? picked : [], crit); }}>
        <h3 id={`${id}-t`}>{sendBackLabel(task)} · {task.ref}</h3>
        {failed && isFailed(task) && <p className="muted sheet-note">The failure reason is included automatically.</p>}
        <label htmlFor={`${id}-n`}>{failed ? 'Note (optional)' : 'What should change?'}</label>
        <textarea id={`${id}-n`} ref={area} rows={4} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={failed ? 'Add anything the session should know' : 'What should change?'} />
        <label className="ra-row">
          <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
          <span className="ra-title">Send after other tasks are {CRIT_WORD[crit]}…</span>
        </label>
        {later && (
          <>
            <CriterionToggle value={crit} onChange={setCrit} label="Send when they are" />
            <input type="search" className="ra-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by number or title" aria-label="Search tasks" />
            <ul className="ra-list">
              <PickList others={others} task={task} q={q} picked={picked} toggle={toggle} />
            </ul>
            <p className="muted sheet-note">It waits in Awaiting and is sent by itself when they are all {CRIT_WORD[crit]}. You can cancel it there.</p>
          </>
        )}
        <div className="row sheet-buttons">
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" disabled={(!failed && !trimmed) || (later && !picked.length)}>{later ? `Send after${picked.length ? ` (${picked.length})` : ''}` : 'Send'}</button>
        </div>
      </form>
    </div>
  );
}

const isInvestigation = (t: Task) => t.status.key === 'findings' || t.status.key === 'done';

// Each 3D model with a link to OpenPocket's viewer (opens in the same tab; the file comes from the branch).
function ModelLinks({ task }: { task: Task }) {
  if (!task.models?.length) return null;
  return (
    <ul className="models">
      {task.models.map((m) => (
        <li key={m.path}><span className="mname">{m.name}</span> <a href={m.url} onClick={(e) => e.stopPropagation()}>View in 3D</a></li>
      ))}
    </ul>
  );
}

// Full-screen image with a close button (top left, 44px, safe-area aware). Close with the button,
// Escape, the browser/phone back gesture (a history entry is pushed on open), a backdrop tap or a
// downward swipe. The page underneath stays mounted, so the scroll position is untouched.
function Lightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const closed = useRef(false);
  const startY = useRef<number | null>(null);
  const close = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  }, [onClose]);
  useEffect(() => {
    history.pushState({ lightbox: true }, '');
    const onPop = () => close();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
    const dismiss = () => { if (history.state?.lightbox) history.back(); else close(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      if (history.state?.lightbox) history.back();
    };
  }, [close]);
  const dismiss = () => { if (history.state?.lightbox) history.back(); else close(); };
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={name} onClick={dismiss}
      onTouchStart={(e) => { startY.current = e.touches[0]!.clientY; }}
      onTouchEnd={(e) => { if (startY.current !== null && e.changedTouches[0]!.clientY - startY.current > 80) dismiss(); startY.current = null; }}>
      <button type="button" className="lightbox-close" aria-label="Close image" autoFocus onClick={(e) => { e.stopPropagation(); dismiss(); }}>✕</button>
      <img src={src} alt={name} onClick={(e) => e.stopPropagation()} />
    </div>
  );
}

// PNG renders the pull request changed, shown inline; tapping one opens it in the lightbox.
function Renders({ task }: { task: Task }) {
  const [open, setOpen] = useState<{ url: string; name: string } | null>(null);
  if (!task.images?.length) return null;
  return (
    <div className="renders">
      {task.images.map((m) => (
        <a key={m.path} href={m.url} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen({ url: m.url, name: m.name }); }}><img src={m.url} alt={m.name} loading="lazy" /><span className="muted small">{m.name}</span></a>
      ))}
      {open && <Lightbox src={open.url} name={open.name} onClose={() => setOpen(null)} />}
    </div>
  );
}

// Screenshots of the changed screens, from the bucket. Hidden when there are none; filter chips on the task page.
function ShotStrip({ task, full }: { task: Task; full?: boolean }) {
  const [viewport, setViewport] = useState('');
  const [theme, setTheme] = useState('');
  const all = task.shots ?? [];
  if (!all.length) return null;
  const shown = all.filter((s) => (!viewport || s.viewport === viewport) && (!theme || s.theme === theme));
  const list = full ? shown : shown.slice(0, 4);
  const chip = (cur: string, set: (v: string) => void, v: string) => (
    <button key={v} className={`chip${cur === v ? ' on' : ''}`} aria-pressed={cur === v} onClick={(e) => { e.stopPropagation(); set(cur === v ? '' : v); }}>{v}</button>
  );
  return (
    <div className="shotstrip" onClick={(e) => e.stopPropagation()}>
      {full && <div className="row">{['phone', 'desktop'].map((v) => chip(viewport, setViewport, v))}{['light', 'dark'].map((v) => chip(theme, setTheme, v))}</div>}
      <div className="shots">
        {list.map((s) => {
          const label = [s.page, s.state, s.viewport, s.theme].filter(Boolean).join(' · ');
          return <a key={s.name} href={s.viewerUrl} target="_blank" rel="noreferrer" title={label}><img src={s.url} alt={label} loading="lazy" /></a>;
        })}
        {!full && all.length > list.length && <span className="muted small">+{all.length - list.length} more</span>}
      </div>
    </div>
  );
}

// Full-size view of one screenshot.
function ShotPage() {
  const q = new URLSearchParams(location.search);
  const [id, setId] = useState<string | null>(null);
  useEffect(() => { void resolveTaskParam(q.get('task')).then((r) => { if (r) { if (r.ref) redirectToRefs({ task: { ref: r.ref } }); setId(String(r.id)); } }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const name = q.get('name');
  if (!q.get('task') || !name) return <p className="muted">No screenshot chosen.</p>;
  if (!id) return <p className="muted">Loading…</p>;
  const v = q.get('v');
  return <a href={`/api/tasks/${encodeURIComponent(id)}/shot?name=${encodeURIComponent(name)}${v ? `&v=${encodeURIComponent(v)}` : ''}`}><img className="shotfull" src={`/api/tasks/${encodeURIComponent(id)}/shot?name=${encodeURIComponent(name)}${v ? `&v=${encodeURIComponent(v)}` : ''}`} alt={name} /></a>;
}

// Links go out of OpenPocket and say so with ↗; they are never buttons.
function TaskLinks({ task }: { task: Task }) {
  const review = task.status.stage === 'Review';
  // The task ran on one of the owner's machines: a button for the live dev server while its tunnel is up (OP #513).
  const [live, setLive] = useState<LivePreview | null>(null);
  useEffect(() => { let on = true; void api.livePreview(task.id).then((l) => { if (on) setLive(l); }, () => null); return () => { on = false; }; }, [task.id, task.status.key]);
  return (
    <div className="row links">
      {live?.available && (live.state === 'up' && live.url
        ? <Ext href={live.url}>Live preview</Ext>
        : <span className="muted hint" data-live-preview="down"><button type="button" className="action" disabled title={live.reason ?? ''}>Live preview</button> {live.reason}</span>)}
      {previewMissingReason(task) && <span className="muted hint"><button type="button" className="action" disabled title={previewMissingReason(task)!}>Preview</button> {previewMissingReason(task)}</span>}
      {review && (task.prUrl || task.reviewUrl) && <Ext href={(task.prUrl ?? task.reviewUrl)!}>Review the pull request</Ext>}
      {review && task.reviewUrl && task.prUrl && task.reviewUrl !== task.prUrl && <Ext href={task.reviewUrl}>Read the changes</Ext>}
      {review && task.previewUrl && <Ext href={task.previewUrl}>Preview</Ext>}
      {task.previewUrl && task.previewShared && !isInvestigation(task) && (
        <span className="muted hint">May show another task's version.</span>
      )}
      {task.models?.length && (!task.previewUrl || review) ? <a href={task.models[0]!.url}>Review the 3D model</a> : null}
      {task.changeType === 'pipeline' && task.status.key === 'ready' && <span className="muted hint">{PIPELINE_WARNING}</span>}
    </div>
  );
}

// What the accordion shows: branch, next step, actions, links, the events of
// the task (last 4, or all), the live steps and, on request, the run details.
const REQUEST_STATUS = { queued: 'Queued', starting: 'Starting', ran: 'Ran', not_started: 'Not started', dropped: 'Dropped' } as const;

// One accordion for the description, the original brief and each follow-up:
// a button with aria-expanded, a chevron that turns when open, closed by default.
function Accordion({ title, meta, children, defaultOpen = false }: { title: ReactNode; meta?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className={`tm-col acc${open ? ' open' : ''}`}>
      <button type="button" className="tm-col-h acc-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <svg className="tm-ic acc-chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
        <b className="acc-title">{title}</b>{meta && <small>{meta}</small>}
      </button>
      <div id={id} className="tm-col-w acc-body"><div className="tm-col-i"><div className="tm-col-b">{children}</div></div></div>
    </section>
  );
}

// What was asked for: the summary, the description, the full brief and each follow-up.
function RequestSection({ request }: { request: TaskRequestInfo | null }) {
  if (!request) return null;
  return (
    <section className="request" aria-label="Request">
      {request.summary && <Accordion title="What was asked"><p className="tm-note first"><strong>{request.summary}</strong></p></Accordion>}
      {request.description && <Accordion title="Description"><p>{request.description}</p></Accordion>}
      {!request.summary && !request.brief && <Accordion title="Original brief"><p>Brief not recorded</p></Accordion>}
      {request.brief && (
        <Accordion title="Original brief">
          <div className="row links"><Copy value={request.brief} /></div>
          <Markdown text={request.brief} />
        </Accordion>
      )}
    </section>
  );
}

// Follow-ups and steers sent on the task, shown last in the task view.
function FollowupsSection({ request }: { request: TaskRequestInfo | null }) {
  if (!request || request.followups.length === 0) return null;
  return (
    <section className="request" aria-label="Follow-ups">
        <ol className="followups">
          {request.followups.map((f) => (
            <li key={f.id}>
              <Accordion title={<>
                {f.kind === 'steer' ? 'Steer' : 'Follow-up'} · <time title={f.createdAt}>{when(f.createdAt)}</time>{' '}
                <span className={`pill req-${f.status}`}>{REQUEST_STATUS[f.status]}</span>
              </>}>
                <div className="row links">
                  <Copy value={f.text} />
                  {f.runUrl && <Ext href={f.runUrl}>Open the run</Ext>}
                </div>
                {f.status === 'not_started' && f.reason && <p>Not started: {f.reason}</p>}
                <Markdown text={f.text} />
              </Accordion>
            </li>
          ))}
        </ol>
    </section>
  );
}

// A planning task has no preview: its plan document and open questions are what is reviewed.
function PlanPanel({ task, onDone }: { task: Task; onDone: (message: string) => void }) {
  const [view, setView] = useState<PlanView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let stop = false;
    setErr(null);
    void api.plan(task.id).then((v) => { if (!stop) setView(v); }, (e: Error) => { if (!stop) setErr(e.message); });
    return () => { stop = true; };
  }, [task.id, task.updatedAt, rev]);
  if (err) return <p className="muted">{err}</p>;
  if (!view) return <p className="muted">Loading the plan…</p>;
  if (!view.text) return <p className="muted">The plan document is not on the branch yet{task.runActive ? ', Claude is still writing it' : ''}.</p>;
  const left = view.total - view.answered;
  const locked = task.runActive || task.state === 'merged' || task.state === 'closed';
  return (
    <div className="plan">
      <div className="plan-progress" role="status">
        <strong>{view.total ? `${view.answered} of ${view.total} answered` : 'No open questions'}</strong>
        {view.total > 0 && <progress value={view.answered} max={view.total} aria-label="Questions answered" />}
      </div>
      {view.path && <p className="muted small plan-file"><code>{view.path}</code></p>}
      <div className="plan-doc"><Markdown text={view.text} /></div>
      {view.questions.map((q) => (
        <QuestionCard key={q.id} q={q} locked={locked} onSave={async (answer) => {
          try {
            onDone((await api.answerPlan(task.id, q.id, answer)).text);
            setRev((n) => n + 1);
          } catch (e) { onDone((e as Error).message); }
        }} />
      ))}
      {!!view.held && !locked && (
        <p>
          <button type="button" className="btn primary" onClick={async () => {
            try { onDone((await api.donePlanAnswers(task.id)).text); setRev((n) => n + 1); } catch (e) { onDone((e as Error).message); }
          }}>Done answering ({view.held} held)</button>
          <span className="muted small"> Answers are saved in one commit, or by themselves after 10 quiet minutes.</span>
        </p>
      )}
      {view.total > 0 && left === 0 && !locked && (view.spawned?.length ? <p className="muted" role="status">Tasks created: {taskRange(view.spawned)}</p> : <SplitEditor task={task} view={view} onDone={onDone} />)}
    </div>
  );
}

// A diagnosis has no preview: its findings document is what is read. Summary, how sure, the suggested fixes, then the file.
function DiagnosisPanel({ task }: { task: Task }) {
  const [view, setView] = useState<DiagnosisView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    setErr(null);
    void api.diagnosis(task.id).then((v) => { if (!stop) setView(v); }, (e: Error) => { if (!stop) setErr(e.message); });
    return () => { stop = true; };
  }, [task.id, task.updatedAt]);
  if (err) return <p className="muted">{err}</p>;
  if (!view) return <p className="muted">Loading the findings…</p>;
  if (!view.text) return <p className="muted">The findings are not on the branch yet{task.runActive ? ', Claude is still writing them' : ''}.</p>;
  const sure = view.confidence === 'confirmed' ? 'Confirmed' : view.confidence === 'likely' ? 'Likely' : view.confidence === 'guess' ? 'A guess' : null;
  return (
    <div className="plan diagnosis">
      <p className="dx-summary">{view.summary || 'The findings have no summary.'}</p>
      <p className="muted small">{sure && <span className={`pill dx-${view.confidence}`}>{sure}</span>} {view.fixes.length ? `${view.fixes.length} suggested fix${view.fixes.length === 1 ? '' : 'es'}` : 'No suggested fixes'}</p>
      {view.fixes.length > 0 && (
        <ol className="dx-fixes">
          {view.fixes.map((f) => (
            <li key={f.n} value={f.n}><strong>{f.title}</strong>{[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`, f.kind].filter(Boolean).length > 0 && <span className="muted small"> ({[f.size && `size ${f.size}`, f.risk && `risk ${f.risk}`, f.kind].filter(Boolean).join(', ')})</span>}{f.text && <> {f.text}</>}</li>
          ))}
        </ol>
      )}
      {view.missing.length > 0 && <p className="muted small">The document is missing: {view.missing.join(', ')}.</p>}
      {view.spawned.length > 0 && <p className="muted" role="status">Fix task made: {idRef(view.spawned[0]!)}</p>}
      {view.path && <p className="muted small plan-file"><code>{view.path}</code></p>}
      <Accordion title="Full findings"><div className="plan-doc"><Markdown text={view.text} /></div></Accordion>
    </div>
  );
}

// "Turn into fix task": pick the suggested fixes (all by default); one change task is made, not started, editable before it starts.
function TurnIntoFixSheet({ task, onSave, onCancel }: { task: Task; onSave: (fixes: number[]) => void; onCancel: () => void }) {
  const [view, setView] = useState<DiagnosisView | null>(null);
  const [picked, setPicked] = useState<number[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    void api.diagnosis(task.id).then((v) => { if (!stop) { setView(v); setPicked(v.fixes.map((f) => f.n)); } }, (e: Error) => { if (!stop) setErr(e.message); });
    return () => { stop = true; };
  }, [task.id]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  const toggle = (n: number) => setPicked((p) => (p ?? []).includes(n) ? (p ?? []).filter((x) => x !== n) : [...(p ?? []), n]);
  const none = !!view && view.fixes.length > 0 && !(picked?.length);
  return (
    <div className="sheet-back" onClick={onCancel}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="Turn into fix task" onClick={(e) => e.stopPropagation()}>
        <h3>Turn into fix task</h3>
        {err ? <p className="error">{err}</p> : !view ? <p className="muted">Loading the findings…</p> : (
          <>
            <p className="muted">One change task is made, not started, from the fixes you pick. You can edit it before it starts.</p>
            {view.fixes.length === 0 ? <p className="muted">The findings list no fixes. The task will ask for the smallest change that removes the cause.</p> : (
              <ul className="ra-sub">
                {view.fixes.map((f) => (
                  <li key={f.n}>
                    <label className="ra-row">
                      <input type="checkbox" checked={(picked ?? []).includes(f.n)} onChange={() => toggle(f.n)} />
                      <span className="ra-num">{f.n}.</span><span className="ra-title">{f.title}</span>
                      {f.risk && <span className="muted small">risk {f.risk}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <div className="row">
          <button type="button" disabled={!view || none} onClick={() => onSave(view!.fixes.length ? picked ?? [] : [])}>Make the fix task</button>
          <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function QuestionCard({ q, locked, onSave }: { q: PlanView['questions'][number]; locked: boolean; onSave: (answer: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (a: string) => { setBusy(true); try { await onSave(a); setEditing(false); setText(''); } finally { setBusy(false); } };
  const answered = q.answer !== null && !editing;
  return (
    <div className={`qcard${answered ? ' answered' : ''}`}>
      <p className="qtext"><span className="qid">{q.id}</span> {q.text}</p>
      {q.context && !answered && <p className="muted">{q.context}</p>}
      {answered ? (
        <p><strong>Answer:</strong> {q.answer} {!locked && <button type="button" className="ghost small" onClick={() => { setText(q.answer ?? ''); setEditing(true); }}>Change</button>}</p>
      ) : (
        <>
          {q.assumed && <p className="assumed"><span className="muted">Default:</span> {q.assumed}</p>}
          <textarea rows={2} value={text} disabled={locked || busy} aria-label={`Answer to ${q.id}`} placeholder="Type your own answer" onChange={(e) => setText(e.target.value)} />
          <div className="row">
            {q.assumed && <button type="button" disabled={locked || busy} onClick={() => void save(q.assumed!)}>Accept default</button>}
            <button type="button" className={q.assumed ? 'ghost' : ''} disabled={locked || busy || !text.trim()} onClick={() => void save(text)}>Save</button>
            {editing && <button type="button" className="ghost" onClick={() => setEditing(false)}>Cancel</button>}
          </div>
        </>
      )}
    </div>
  );
}

// "OP-255-OP-260" for a run of tasks, else "OP-3, OP-7".
const taskRange = (ids: number[]): string => {
  const s = [...ids].sort((a, b) => a - b);
  return s.length > 1 && s.every((n, i) => n === s[0]! + i) ? `${idRef(s[0]!)}-${idRef(s[s.length - 1]!)}` : s.map((n) => idRef(n)).join(', ');
};

// The plan's suggested split into change tasks, editable, in build order.
function SplitEditor({ task, view, onDone }: { task: Task; view: PlanView; onDone: (message: string) => void }) {
  const [items, setItems] = useState(() => (view.suggested.length ? view.suggested : [{ title: task.title, brief: `Build what the plan describes: ${task.title}.`, after: null }]).map((i) => ({ ...i })));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SpawnResult | null>(null);
  const set = (i: number, patch: Partial<(typeof items)[number]>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const remove = (i: number) => setItems(items.filter((_, j) => j !== i).map((x) => ({ ...x, after: x.after === null || x.after === i + 1 ? null : x.after > i + 1 ? x.after - 1 : x.after })));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = items.map((x) => ({ ...x }));
    [next[i], next[j]] = [next[j]!, next[i]!];
    // Positions changed: a dependency that no longer points to an earlier task is dropped.
    setItems(next.map((x, k) => ({ ...x, after: x.after === null ? null : (x.after === i + 1 ? j + 1 : x.after === j + 1 ? i + 1 : x.after) >= k + 1 ? null : (x.after === i + 1 ? j + 1 : x.after === j + 1 ? i + 1 : x.after) })));
  };
  const [offer, setOffer] = useState<SpawnReply['offer'] | null>(null);
  const [groups, setGroups] = useState<Milestone[]>([]);
  const create = async (mode?: SizeChoice) => {
    setBusy(true);
    setResult(null);
    let offered: SpawnReply['offer'] | undefined;
    const r = await runSpawn(async () => {
      const reply = await api.spawnFromPlan(task.id, items, mode, mode === 'milestones' ? groups : undefined);
      offered = reply.offer;
      return reply;
    }, items.map((i) => i.title.trim()));
    setBusy(false);
    // The plan is long and mostly small steps: nothing was made yet, the owner picks how to build it.
    if (r.ok && offered) { setOffer(offered); setGroups(offered.groups.map((g) => ({ ...g, steps: [...g.steps] }))); return; }
    setOffer(null);
    setResult(r);
    onDone(r.text);
  };
  return (
    <div className="split">
      <h4>Next: turn the plan into change tasks</h4>
      <p className="muted">All questions are answered. Edit the split and order, then create the tasks; or add the plan as is with the button below.</p>
      {items.map((it, i) => (
        <div key={i} className="splititem">
          <div className="row">
            <strong>{i + 1}.</strong>
            <input value={it.title} aria-label={`Title of task ${i + 1}`} onChange={(e) => set(i, { title: e.target.value })} />
          </div>
          <textarea rows={2} value={it.brief} aria-label={`Description of task ${i + 1}`} onChange={(e) => set(i, { brief: e.target.value })} />
          <div className="row">
            {i > 0 && (
              <label className="muted">Starts after
                <select value={it.after ?? 0} onChange={(e) => set(i, { after: Number(e.target.value) || null })}>
                  <option value={0}>Right away</option>
                  {items.slice(0, i).map((p, j) => <option key={j} value={j + 1}>{j + 1}. {p.title.slice(0, 30)} is live</option>)}
                </select>
              </label>
            )}
            <button type="button" className="ghost small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move task ${i + 1} up`}>↑</button>
            <button type="button" className="ghost small" disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move task ${i + 1} down`}>↓</button>
            <button type="button" className="ghost small" disabled={items.length === 1} onClick={() => remove(i)}>Remove</button>
          </div>
        </div>
      ))}
      <div className="row">
        <button type="button" className="ghost" onClick={() => setItems([...items, { title: '', brief: '', after: null }])}>Add a task</button>
        {!result?.ok && !offer && <button type="button" disabled={busy || items.some((i) => !i.title.trim() || !i.brief.trim())} onClick={() => void create()}>{busy ? 'Creating…' : `Create ${items.length} change task${items.length === 1 ? '' : 's'}`}</button>}
        {busy && <span className="spinner" aria-hidden="true" />}
      </div>
      {offer && <OfferPanel offer={offer} items={items} groups={groups} setGroups={setGroups} busy={busy} onChoose={(m) => void create(m)} />}
      <div role="status" aria-live="polite">
        {busy && <p className="muted">Creating the tasks from the plan and your answers…</p>}
        {result && <p className={result.ok ? 'muted' : 'error'}>{result.ok ? '✓ ' : ''}{result.text}</p>}
      </div>
    </div>
  );
}

// The size offer (#446): a long plan of small steps can be one big task (the usual recommendation), milestones, small tasks, or built on
// the owner's computer (shown smaller). Plain words on what each gives and costs. Milestones can be regrouped before they are made.
function OfferPanel({ offer, items, groups, setGroups, busy, onChoose }: { offer: NonNullable<SpawnReply['offer']>; items: { title: string }[]; groups: Milestone[]; setGroups: (g: Milestone[]) => void; busy: boolean; onChoose: (m: SizeChoice) => void }) {
  const [editing, setEditing] = useState(false);
  const order = offerOrder(offer.recommended);
  return (
    <div className="offer" role="group" aria-label="How to build this plan">
      <h4>How should this be built?</h4>
      <p>This plan has {items.length} steps. {offer.reasons.join('; ')}.</p>
      <div className="row offer-buttons">
        {order.filter((m) => m !== 'computer').map((m, i) => (
          <button key={m} type="button" className={i === 0 ? '' : 'ghost'} disabled={busy} onClick={() => onChoose(m)}>
            {SIZE_TEXT[m]?.label ?? m}{m === offer.recommended ? ' (recommended)' : ''}
          </button>
        ))}
      </div>
      <ul className="offer-text">
        {order.filter((m) => m !== 'computer').map((m) => <li key={m}><strong>{SIZE_TEXT[m].label}.</strong> {SIZE_TEXT[m].line}</li>)}
      </ul>
      {groups.length > 1 && (
        <div>
          <button type="button" className="ghost small" onClick={() => setEditing(!editing)}>{editing ? 'Hide the milestone groups' : `Edit the ${groups.length} milestones`}</button>
          {editing && (
            <ol className="milestones">
              {groups.map((g, gi) => (
                <li key={gi}>
                  <input value={g.title} aria-label={`Title of milestone ${gi + 1}`} onChange={(e) => setGroups(groups.map((x, j) => (j === gi ? { ...x, title: e.target.value } : x)))} />
                  <ol className="stepchips" start={g.steps[0]}>
                    {g.steps.map((n) => <li key={n}>{n}. {items[n - 1]?.title}</li>)}
                  </ol>
                  <div className="row">
                    <button type="button" className="ghost small" disabled={gi === 0} onClick={() => setGroups(moveAcross(groups, gi, -1))} aria-label={`Move the first step of milestone ${gi + 1} up to milestone ${gi}`}>↑ First step to the one above</button>
                    <button type="button" className="ghost small" disabled={gi === groups.length - 1} onClick={() => setGroups(moveAcross(groups, gi, 1))} aria-label={`Move the last step of milestone ${gi + 1} down to milestone ${gi + 2}`}>↓ Last step to the one below</button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      <p className="muted offer-computer">
        <button type="button" className="ghost small" disabled={busy} onClick={() => onChoose('computer')}>{SIZE_TEXT.computer.label}</button>{' '}
        {SIZE_TEXT.computer.line}
      </p>
    </div>
  );
}

// "Do it" (#446): a task built on the owner's computer. The prompt to copy, and "Done, I pushed it".
function DoItBlock({ task, onDone }: { task: Task; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const pushed = async () => {
    setBusy(true);
    try { setMsg((await api.computerPushed(task.id)).text); onDone(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="doit">
      <p><strong>Run this in Claude Code on your computer, then push <code>{task.branch}</code>.</strong> OpenPocket opens the pull request when it sees the branch. There is no deadline.</p>
      <pre className="prompt" aria-label="Prompt for Claude Code">{task.plan}</pre>
      <div className="row">
        <Copy value={task.plan ?? ''} />
        <button type="button" disabled={busy} onClick={() => void pushed()}>Done, I pushed it</button>
      </div>
      {msg && <p className="muted" role="status">{msg}</p>}
    </div>
  );
}

// Real progress of what runs for a task: steps of its GitHub run, and the time
// left only when earlier runs give a median. Updates in place; never moves the card.

const isRunning = (t: Task) => t.status.key === 'working' || t.status.key === 'deploying' || !!t.status.activity;

function useRunProgress(task: Task): RunProgress | null {
  const [p, setP] = useState<RunProgress | null>(null);
  const on = isRunning(task);
  const load = useCallback(() => {
    api.taskProgress(task.id).then(setP).catch(() => undefined);
  }, [task.id]);
  useEffect(() => {
    if (!on) { setP(null); return; }
    load();
  }, [on, load, task.updatedAt]);
  useVisiblePoll(() => { if (on) load(); }, 15_000);
  return p;
}

function ProgressBar({ p, full = false }: { p: RunProgress; full?: boolean }) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  return (
    <div className={`rprog${full ? ' full' : ''}`} role="group" aria-label="Progress">
      <div className={`rbar${p.indeterminate ? ' indet' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-valuetext={p.text}>
        <span className="rfill" style={{ width: `${pct}%` }} />
        {p.indeterminate && <span className="rpulse" style={{ left: `${pct}%`, width: `${Math.max(100 / p.total, 8)}%` }} />}
      </div>
      <p className="rtext small muted">{p.text}{p.latest ? ` · ${p.latest}` : ''}</p>
      {full && (
        <ol className="rsteps small">
          {p.steps.map((s, i) => (
            <li key={i} className={`rs-${s.state}${s.coding ? ' rs-coding' : ''}`}>
              <span className="rs-mark" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'failed' ? '✗' : s.state === 'running' ? '●' : s.state === 'skipped' ? '–' : '○'}</span>
              {s.name}{s.seconds !== null && s.state !== 'todo' && s.state !== 'running' ? <span className="muted"> · {s.seconds < 60 ? `${s.seconds} s` : `${Math.round(s.seconds / 60)} min`}</span> : null}
              <span className="sr"> ({s.state})</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function CardProgress({ task }: { task: Task }) {
  const p = useRunProgress(task);
  return p ? <ProgressBar p={p} /> : null;
}

// Desktop table cell: thin bar and a short "5/9 · ~3 min"; the full sentence is the tooltip.
function shortProgress(p: RunProgress): string {
  const m = /about (\d+) (min|s)/.exec(p.text);
  return `${p.done}/${p.total}${m ? ` · ~${m[1]} ${m[2]}` : ''}`;
}
function ProgressCell({ task }: { task: Task }) {
  const p = useRunProgress(task);
  if (!p) return <span role="cell" className="pcell" />;
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  return (
    <span role="cell" className="pcell" title={p.text}>
      <span className={`rbar${p.indeterminate ? ' indet' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-valuetext={p.text}>
        <span className="rfill" style={{ width: `${pct}%` }} />
        {p.indeterminate && <span className="rpulse" style={{ left: `${pct}%`, width: `${Math.max(100 / p.total, 8)}%` }} />}
      </span>
      <span className="rtext small muted">{shortProgress(p)}</span>
    </span>
  );
}

// The files a task declared and edited, and which other running tasks share them (OP #635). Display only.
function TaskFiles({ task }: { task: Task }) {
  const [v, setV] = useState<TaskFileView | null>(null);
  useEffect(() => {
    let stop = false;
    api.taskFiles(task.id).then((r) => { if (!stop) setV(r); }).catch(() => { if (!stop) setV(null); });
    return () => { stop = true; };
  }, [task.id, task.updatedAt]);
  if (!v || !v.files.length) return null;
  const tag = (f: TaskFileView['files'][number]) => f.source === 'edit' ? (f.declaredFirst ? 'declared, edited' : 'edited, not declared first') : f.source === 'declared' ? 'declared, not edited yet' : 'on the pull request';
  return (
    <Accordion title="Files" meta={<span className="muted small">{v.files.length}{v.overlaps.length ? ` · same as ${v.overlaps.map((o) => idRef(o.taskId)).join(', ')}` : ''}</span>} defaultOpen={v.overlaps.length > 0}>
      {v.from !== 'reported' && <p className="muted small">The session reported no files, so this is the pull request's list.</p>}
      {v.overlaps.map((o) => <p key={o.taskId} className="overlap muted" role="note">⚠ Task {idRef(o.taskId)} also changes {o.shared.slice(0, 3).join(', ')}{o.shared.length > 3 ? ` and ${o.shared.length - 3} more` : ''}.</p>)}
      <ul className="taskfiles">
        {v.files.map((f) => <li key={f.path}><code>{f.path}</code> <span className="muted small">{tag(f)}</span></li>)}
      </ul>
    </Accordion>
  );
}

function TaskProgress({ task }: { task: Task }) {
  const p = useRunProgress(task);
  return p ? <ProgressBar p={p} full /> : null;
}

// Plain notes on a task, in any stage. Adding one starts no run; the next run reads them.
// Always visible at the bottom of the task, never an accordion.
function Comments({ taskId }: { taskId: number }) {
  const [items, setItems] = useState<TaskComment[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    api.taskComments(taskId).then((c) => { if (!stop) setItems(c); }).catch(() => { if (!stop) setItems([]); });
    return () => { stop = true; };
  }, [taskId]);
  const add = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const c = await api.addTaskComment(taskId, text);
      setItems((prev) => [...(prev ?? []), c]);
      setText('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: number) => {
    try {
      await api.deleteTaskComment(taskId, id);
      setItems((prev) => (prev ?? []).filter((c) => c.id !== id));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section className="comments" aria-label="Comments">
      <h3 className="tm-td-h">Comments</h3>
      {items?.length ? (
        <div className="tm-thread">
          {items.map((c) => (
            <div key={c.id} className="tm-cm">
              <span className="tm-av s" style={{ background: 'var(--muted)' }} aria-hidden="true">{initials(c.author)}</span>
              <div>
                <b>{c.author || 'You'}</b><small><time title={c.createdAt}>{ago(c.createdAt)}</time></small>
                <button type="button" className="tm-cm-del" aria-label="Delete comment" onClick={() => void remove(c.id)}>Delete</button>
                <p>{c.text}</p>
              </div>
            </div>
          ))}
        </div>
      ) : items ? <p className="tm-hint">No comments yet.</p> : null}
      <div className="tm-cm-in">
        <input aria-label="New comment" placeholder="Add a comment" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} />
        <IconBtn n="send" tip={busy ? 'Adding…' : 'Add comment'} onClick={() => void add()} />
      </div>
      <p className="tm-hint">Starts nothing; the next run reads it.</p>
      {err && <p className="failure" role="alert">{err}</p>}
    </section>
  );
}

const initials = (name: string) => (name || 'You').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

// The task detail as a dialog over the list (the shared Modal: a full screen on a phone). Escape, the backdrop or the close button leave it.
function TaskModal({ task, onClose, children }: { task: Task; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    document.body.classList.add('modal-open');
    return () => document.body.classList.remove('modal-open');
  }, []);
  const showOwner = useContext(ShowOwners);
  return (
    <div className="tm tm-layer">
      <Modal eyebrow={<>{`${task.ref} · ${task.projectName}`} {showOwner && <OwnerChip owner={task.owner} plain />} <span className={`pill kind kind-${taskKind(task) ?? 'code'} tm-type`} data-testid="task-type-chip">{typeLabel(task)}</span></>} title={task.title} titleNode={<RenameTitle place="window" value={task.title} what={task.ref} save={renameApi.task(task.id)} clickToEdit>{task.title}</RenameTitle>} onClose={onClose}>{children}</Modal>
    </div>
  );
}

// OP #673: the two-row "Part of feature" strip. Every word comes from featureStrip (tasks.ts); a task outside a feature has none.
function FeatureStrip({ task, onMoved }: { task: Task; onMoved?: (m: string) => void }) {
  const [moving, setMoving] = useState(false);
  const s = featureStrip(task);
  if (!s || !task.feature) return null;
  // OP #680: the name opens "Move to another feature" while the feature is Building; otherwise it stays a link to the feature page.
  const movable = canMoveToAnotherFeature(task.feature);
  return (
    <div className="tm-fstrip" data-testid="feature-strip">
      {moving && <MoveFeatureSheet task={task} onClose={() => setMoving(false)} onDone={(m) => onMoved?.(m)} />}
      <div className="tm-fstrip-r"><span className="tm-fstrip-k">Part of feature</span>{movable ? <a href={`/?feature=${task.feature.id}`} data-testid="feature-move-open" onClick={(e) => { e.preventDefault(); setMoving(true); }}>{s.partOf.label}</a> : <a href={`/?feature=${task.feature.id}`}>{s.partOf.label}</a>}<span className="muted">{s.partOf.status}</span></div>
      <div className="tm-fstrip-r"><span className="tm-fstrip-k">Runs with</span><span>Machine: {s.runsWith.machine}</span><span>Agent: {s.runsWith.agent}</span></div>
    </div>
  );
}

function TaskExpanded({ task, note, onChanged, onMessage, openHistory }: {
  task: Task; note?: string; onChanged: () => void; onMessage: (id: number, m: string) => void; openHistory: (id: number) => void;
}) {
  const [events, setEvents] = useState<Activity[]>([]);
  const [request, setRequest] = useState<TaskRequestInfo | null>(null);
  const [all, setAll] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stop = false;
    void api.task(task.id).then((d) => { if (!stop) { setEvents(d.activity); setRequest(d.request); } }, () => undefined);
    return () => { stop = true; };
  }, [task.id, task.updatedAt]);
  // Run details come from GitHub, so they are fetched only when opened.
  const toggleDetails = async () => {
    if (showDetails) { setShowDetails(false); return; }
    setShowDetails(true);
    setBusy(true);
    try {
      setDetails((await api.taskDetails(task.id)).text);
    } catch (e) {
      setDetails((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const shownEvents = all ? events : events.slice(0, 4);
  const tone = task.status.stage === 'Live' ? 'active' : task.status.stage === 'Needs you' || task.status.stage === 'Preview' || task.status.stage === 'Review' ? 'invited' : 'disabled';
  return (
    <div className="tm-td expanded">
      {/* A failure is said once, in What happened (#527): here only "Failed". */}
      <FeatureStrip task={task} onMoved={(m) => { onMessage(task.id, m); onChanged(); }} />
      <div className="tm-td-s"><span className={`tm-pill ${tone}`}>{isFailedAny(task) ? 'Failed' : task.status.label}</span>{!isFailedAny(task) && <span>{task.status.reason ?? nextAction(task)}</span>}</div>
      <TaskActions task={task} onDone={(m) => { onMessage(task.id, m); onChanged(); }} />
      {note && <p className="tm-hint tm-td-done note" role="status"><Icon n="check" size={13} /> {note}</p>}
      <div className="tm-accs">
      <PlainLines
        task={task}
        before={isPlanning(task) && task.prUrl && task.state !== 'backlog' ? <Accordion title="Plan" defaultOpen><PlanPanel task={task} onDone={(m) => { onMessage(task.id, m); onChanged(); }} /></Accordion> : isDiagnosis(task) && task.prUrl && task.state !== 'backlog' ? <Accordion title="Findings" defaultOpen><DiagnosisPanel task={task} /></Accordion> : null}
        happened={<>
          <RunsOnChip task={task} />
          <TaskProgress task={task} />
          <MachineRunLine taskId={task.id} rev={task.updatedAt} running={task.state === 'queued' || task.state === 'working' || task.runActive} />
          {task.state === 'awaiting' && task.waitReason && <p className="muted" role="note">{task.waitReason}</p>}
          {task.archiveOverride === 'archived' && task.archiveReason && <p className="archive-reason"><strong>Closed:</strong> {task.archiveReason}</p>}
          {task.status.key === 'paused' && (
            <p>Paused <time title={task.updatedAt}>{ago(task.updatedAt)}</time>. The commits made so far are kept on <code>{task.branch}</code>{task.prUrl ? ', and the pull request is open' : ''}.</p>
          )}
          {scheduleLine(task) && <p className="muted" role="note">{scheduleLine(task)}</p>}
          {task.conflictWith && task.failure?.category === 'conflict' && <p className="conflict-with" role="note">{task.conflictWith}</p>}
          {task.overlap && <p className="overlap muted" role="note">⚠ {task.overlap}</p>}
          {task.failure && task.status.key === 'manual' && (
            <p className={`failure failure-${task.failure.category}`}>
              {task.failure.repeat && <strong>Same failure again, sending it back won't help. </strong>}
              {task.failure.step && <>Failed at <strong>{task.failure.step}</strong>. </>}
              {plainFailureError(task.failure.error) && <code>{plainFailureError(task.failure.error)}</code>}{' '}
              {task.failure.runUrl && <a href={task.failure.runUrl} target="_blank" rel="noreferrer">Failed run</a>}
            </p>
          )}
          {task.lastNote && !isFailedAny(task) && !isInvestigating(task) && <p>{oneLine(task.lastNote, 300)}</p>}
        </>}
        happenedOpen={task.state === 'queued' || task.state === 'working' || !!task.runActive}
        todoOpen={task.status.key === 'push' || !!task.manualGuide || task.state === 'prod_queued'}
        todo={<>
          {task.status.key === 'push' && <DoItBlock task={task} onDone={onChanged} />}
          {task.manualGuide && <ManualPrompt guide={task.manualGuide} commands={task.manual?.commands ?? []} />}
          <ProdBatch task={task} onDone={(m) => { onMessage(task.id, m); onChanged(); }} />
        </>}
      />
      <PreviewPlaceBox task={task} />
      <FastMode task={task} onDone={(m) => { onMessage(task.id, m); onChanged(); }} />
      <Accordion title="Preview, pull request and screenshots">
        <ModelLinks task={task} />
        <TaskLinks task={task} />
        <Renders task={task} />
        <ShotStrip task={task} />
        <SketchFrom task={task} />
      </Accordion>
      {task.state !== 'backlog' && (
        <Accordion title="Usage and branch"><UsageLineText kind="task" id={task.id} /><p className="muted"><code>{task.branch}</code></p></Accordion>
      )}
      <RequestSection request={request} />
      {!!task.roundCount && (
        <Accordion title="History" meta={`${task.roundCount} ${task.roundCount === 1 ? 'round' : 'rounds'}`}>
          <p className="tm-note first"><a href={`?history=${task.id}`} onClick={(e) => { e.preventDefault(); openHistory(task.id); }}>View history ({task.roundCount} {task.roundCount === 1 ? 'round' : 'rounds'})</a></p>
        </Accordion>
      )}
      <Accordion title="Events and steps" meta={events.length ? String(events.length) : undefined}>
        {shownEvents.length > 0 && (
          <ul className={`recent${all ? ' full' : ''}`}>
            {shownEvents.map((a) => (
              <li key={a.id}>
                <time className="muted" title={a.at}>{ago(a.at)}</time>
                <span className="etext">
                  {a.title}
                  {all && a.body && <span className="muted"> — {a.body.split('\n')[0]}</span>}
                  {all && a.link && <> · <Ext href={a.link}>Open link</Ext></>}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="row links">
          {events.length > 4 && (
            <button type="button" className="ghost small" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer events' : `Show all events (${events.length})`}
            </button>
          )}
          <button type="button" className="ghost small" aria-expanded={showDetails} disabled={busy} onClick={() => void toggleDetails()}>
            {busy ? 'Loading…' : showDetails ? 'Hide run details' : 'View run details'}
          </button>
        </div>
        {showDetails && details && <pre>{details}</pre>}
        <Feed task={task} />
      </Accordion>
      <FollowupsSection request={request} />
      <TaskFiles task={task} />
      <Accordion title="Feature"><TaskFeatureSelector taskId={task.id} projectId={task.projectId} onMessage={(m) => onMessage(task.id, m)} /></Accordion>
      <Comments taskId={task.id} />
      </div>
    </div>
  );
}

const sentence = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '');

const IDLE_MS = 8000;

type BulkResult = { what: 'deploy' | 'send-back' | 'archive'; text: string; ids: number[]; skipped: { id: number; reason: string }[]; seconds: number };

// Notice after a bulk action: headline, task chips, one secondary line, close. Deploys update as the list refreshes.
function BulkNotice({ result, tasks, onClose, onOpen }: { result: BulkResult; tasks: Task[]; onClose: () => void; onOpen: (id: number) => void }) {
  const { what, ids, skipped } = result;
  const n = ids.length;
  const noun = `${n} task${n === 1 ? '' : 's'}`;
  let tone: 'work' | 'ok' | 'bad' | 'plain' = 'plain';
  let headline = result.text;
  let detail = '';
  if (n > 0 && what === 'deploy') {
    const p = bulkDeployProgress(ids, tasks, result.seconds, skipped);
    ({ tone, headline, detail } = p);
  } else if (n > 0) {
    tone = 'ok';
    headline = what === 'archive' ? `${noun} archived` : `${noun} sent back to update`;
    detail = what === 'archive' ? 'Find them under Stale.' : 'Each branch is updated from main and conflicts are resolved.';
  }
  const title = (id: number) => tasks.find((t) => t.id === id)?.title ?? idRef(id);
  return (
    <section className={`bulknotice ${tone}`} role="status" aria-live="polite">
      <div className="bn-main">
        <strong className="bn-head">{headline}</strong>
        {n > 0 && (
          <div className="bn-chips">
            {ids.map((id) => (
              <button key={id} type="button" className="bn-chip" title={title(id)} aria-label={`${idRef(id)} ${title(id)}`} onClick={() => onOpen(id)}>{idRef(id)}</button>
            ))}
          </div>
        )}
        {detail && <p className="bn-detail">{detail}</p>}
        {skipped.length > 0 && (
          <ul className="bn-skipped">
            {skipped.map((s) => <li key={s.id}><button type="button" className="bn-chip" title={title(s.id)} onClick={() => onOpen(s.id)}>{idRef(s.id)}</button> left out: {s.reason}</li>)}
          </ul>
        )}
      </div>
      <button type="button" className="bn-close" aria-label="Close" onClick={onClose}>×</button>
    </section>
  );
}

// A thumbnail that falls back to the kind label when the image is missing (expired or not stored).
function Thumb({ src, kind, alt }: { src: string | null; kind: 'cad' | 'ui' | 'copy'; alt: string }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <span className="thumb-empty" aria-hidden>{SKETCH_KIND[kind]}</span>;
  return <img src={src} alt={alt} loading="lazy" onError={() => setBad(true)} />;
}

const SKETCH_KIND: Record<'cad' | 'ui' | 'copy', string> = { cad: 'CAD', ui: 'UI', copy: 'Copy' };

// "From sketch" on a task made real from a kept sketch: thumbnail, title and the version it was made from.
function SketchFrom({ task }: { task: Task }) {
  const s = task.sketch;
  if (!s) return null;
  return (
    <a className="fromsketch" href={s.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
      <Thumb src={s.thumb} kind={s.kind} alt="" />
      <span>From sketch: <strong>{s.title}</strong>{s.version ? ` (version ${s.version})` : ''}</span>
    </a>
  );
}

// Sketches are not tasks: no number, never in Needs action, no notifications. Open and kept ones show here until made real.
function SketchArea({ project, search, onTaskStarted }: { project: number; search: string; onTaskStarted: (msg: string) => void }) {
  const [cards, setCards] = useState<SketchCard[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [revising, setRevising] = useState<string | null>(null);
  const [text, setText] = useState('');
  const load = useCallback(() => void api.sketches().then(setCards).catch(() => {}), []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  const q = search.trim().toLowerCase();
  const shownCards = (cards ?? []).filter((c) => (!project || c.projectId === project) && (!q || c.title.toLowerCase().includes(q) || c.projectName.toLowerCase().includes(q)));
  if (!shownCards.length && !msg) return null;
  const run = async (c: SketchCard, fn: () => Promise<{ text: string }>, makesTask = false) => {
    setBusy(c.id); setMsg(null);
    try { const r = await fn(); setMsg(r.text); if (makesTask) onTaskStarted(r.text); } catch (e) { setMsg((e as Error).message); }
    setBusy(null); load();
  };
  const reviseLine = (c: SketchCard) => `Revise sketch ${c.id}: ${text.trim() || '…'}`;
  return (
    <section className="sketches" aria-label="Sketches">
      <h3 className="sketches-head">Sketches <span className="count">{shownCards.length}</span></h3>
      <p className="muted small">Quick throwaway looks made in the conversation. Not tasks: nothing runs or deploys until you make one real.</p>
      {msg && <p className="muted" role="status">{msg}</p>}
      <ul className="sketchlist">
        {shownCards.map((c) => (
          <li key={c.id} className="card sketchcard">
            <a className="sthumb" href={c.link} target="_blank" rel="noreferrer" aria-label={`Open ${c.title}`}>
              <Thumb src={c.thumb} kind={c.kind} alt={`Preview of ${c.title}`} />
            </a>
            <div className="sbody">
              <strong className="ttitle">{c.title}</strong>
              <div className="sline">
                <span className="projchip">{c.projectName}</span>
                <span className="kindchip">{SKETCH_KIND[c.kind]}</span>
                <span className="muted small">v{c.version}{c.versions > c.version ? ` of ${c.versions}` : ''}</span>
                <span className={`pill ${c.state === 'kept' ? 'kept' : 'open'}`}>{c.state === 'kept' ? 'Kept' : 'Open'}</span>
              </div>
              <div className="sbtns">
                <button type="button" className="action" disabled={busy === c.id} onClick={() => { setRevising(revising === c.id ? null : c.id); setText(''); }}>Revise</button>
                {c.state === 'open' && <button type="button" className="action" disabled={busy === c.id} onClick={() => void run(c, () => api.keepSketch(c.id))}>Keep</button>}
                <button type="button" className="action primary" disabled={busy === c.id} onClick={() => void run(c, () => api.makeSketchReal(c.id), true)}>Make this real</button>
                <button type="button" className="action" disabled={busy === c.id} onClick={() => { if (confirm(`Discard "${c.title}"?`)) void run(c, () => api.discardSketch(c.id)); }}>Discard</button>
              </div>
              {revising === c.id && (
                <div className="srevise">
                  <label>What should change? <input type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. make the handle longer" /></label>
                  <p className="muted small">Revisions are made in the conversation. Say this to the assistant: <code>{reviseLine(c)}</code></p>
                  <button type="button" className="linkbtn" onClick={() => void navigator.clipboard?.writeText(reviseLine(c))}>Copy</button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Shown above the board while a limit holds new runs, and as a quiet warning from 80%. One tap raises the monthly limit.
function UsageBanner() {
  const [lim, setLim] = useState<UsageLimits | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [stored, setStored] = useState<string | null>(() => { try { return localStorage.getItem(DISMISS_KEY); } catch { return null; } });
  const load = useCallback(() => { api.usageLimits().then(setLim).catch(() => undefined); }, []);
  useEffect(() => { load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load]);
  if (!lim) return null;
  const warn = !lim.pause && lim.money.level === 'warn80';
  if (!lim.pause && !warn) return null;
  const month = new Date().toISOString().slice(0, 7);
  const level = bannerLevel(lim);
  if (isDismissed(stored, level, month)) return null;
  const dismiss = () => {
    if (!level) return;
    const token = dismissToken(level, month);
    try { localStorage.setItem(DISMISS_KEY, token); } catch { /* private mode: hide for this visit only */ }
    setStored(token);
  };
  const raise = async (usd: number) => {
    setBusy(true); setErr('');
    try { setLim((await api.raiseUsageLimit(usd)).state); setValue(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const suggested = Math.ceil((lim.money.limitUsd * 1.5) / 10) * 10;
  return (
    <div className={`usage-banner ${lim.pause ? 'paused' : 'warn'}`} role={lim.pause ? 'alert' : 'status'}>
      <strong>{lim.pause ? lim.pause.text : `Usage at ${Math.round(lim.money.percent)}% of the monthly limit`}</strong>
      <span>{lim.pause ? lim.pause.hint : `$${lim.money.usedUsd.toFixed(2)} of $${lim.money.limitUsd.toFixed(2)} this month at API prices.`}</span>
      {(!lim.pause || lim.pause.kind === 'monthly') && (
        <span className="row">
          <button type="button" disabled={busy} onClick={() => void raise(suggested)}>Raise to ${suggested}{lim.pause ? ' and resume' : ''}</button>
          <input type="number" min="1" inputMode="decimal" placeholder="Other amount" aria-label="New monthly limit in dollars" value={value} onChange={(e) => setValue(e.target.value)} />
          <button type="button" disabled={busy || !value} onClick={() => void raise(Number(value))}>Set</button>
        </span>
      )}
      {lim.pause?.kind === 'actions' && <a href={lim.raiseActionsUrl} target="_blank" rel="noreferrer">Raise the budget in GitHub billing</a>}
      {err && <span className="err" role="alert">{err}</span>}
      <button type="button" className="usage-banner-dismiss" aria-label="Dismiss until the next limit" title="Hide until the next limit is reached" onClick={dismiss}>×</button>
    </div>
  );
}

type TaskFilters = { project: number; kind: Kind | 'untracked' | ''; projects: Project[]; owner: OwnerFilter; meId: number | null; onOwners: (o: Owner[]) => void };

function Tasks({ tourModal, focus, openHistory, openAdminHistory, filters, resetFilters, newTask, user, overlay, onOverlayClose }: {
  overlay: number | null; onOverlayClose: () => void;
  tourModal?: boolean; user: string | null; focus: number | null; openHistory: (id: number) => void; openAdminHistory: () => void;
  filters: TaskFilters; resetFilters: () => void; newTask: number;
}) {
  const { project, kind, projects, owner: ownerFilter, meId, onOwners } = filters;
  // OP #672: the Feature filter above the table. Nothing ticked = every feature, and tasks in none.
  const [featureIds, setFeatureIds] = useState<number[]>([]);
  const featureNavCtx = useContext(FeatureNav);
  const kinds: Kind[] = kind && kind !== 'untracked' ? [kind] : [];
  const un = useUntracked();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  // Board / List, and Active / Stale. Stale and the Live chip are always a list: the Board tab stays, greyed and disabled.
  // List is the default; the last pick (view, scope, stage filter) is kept per user in this browser.
  const saved = useMemo(() => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(prefsKey(user)); } catch { /* private mode */ }
    return readPrefs<Scope, View>(raw, SCOPES.map((s) => s.key), STAGE_CHIPS.map((s) => s.key));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Address first, then this browser, then the old saved pick (viewstate.ts).
  const [tl, setTl] = useViewParams('t', {
    mode: ['board', 'list'], scope: SCOPES.map((s) => s.key as string), stage: ['all', ...STAGE_CHIPS.map((s) => s.key as string)], q: 'text',
  }, { mode: saved.mode, scope: saved.scope, stage: saved.stage, q: '' }, `openpocket_list:tasks:${user || 'me'}`);
  const mode = tl.mode as 'board' | 'list';
  const scope = tl.scope as Scope;
  const stageFilter = tl.stage as View | 'all';
  const search = tl.q;
  const setMode = (v: 'board' | 'list') => setTl({ mode: v });
  const setScope = (v: Scope) => setTl({ scope: v });
  const setStageFilter = (v: View | 'all') => setTl({ stage: v });
  const setSearch = (v: string) => setTl({ q: v });
  const [phoneStage, setPhoneStage] = useState<View>('waiting');
  const [sheet, setSheet] = useState<{ editing: Task | null } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [dir] = useState<'desc' | 'asc'>('desc');
  const [shown, setShown] = useState(PAGE);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [flash, setFlash] = useState<number[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [selecting, setSelecting] = useState(false);
  // The desktop layouts squeeze, then flip to the phone layout at their real minimum width (no sideways scrolling anywhere).
  const phone = useMobile();
  const narrowList = useMaxWidth(LIST_FLIP);
  const narrowBoard = useMaxWidth(BOARD_FLIP);
  const mobileList = phone || narrowList;
  const mobileBoard = phone || narrowBoard;
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ what: 'deploy' | 'send-back' | 'archive'; text: string; ids: number[]; skipped: { id: number; reason: string }[]; seconds: number } | null>(null);
  const latest = useRef<Task[] | null>(null);
  const now = useTick();
  // Swaps the list in place: filters, page size and scroll stay as they are,
  // and rows whose status changed get a short highlight.
  const shownRef = useRef<Task[] | null>(null);
  const expandedRef = useRef<number | null>(null);
  const lastTouch = useRef(0);
  // Tasks the owner just acted on: never held back, the answer shows as soon as it arrives.
  const [acting, setActing] = useState<number[]>([]);
  const actingRef = useRef<number[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [held, setHeld] = useState(0);
  const frozen = () => document.visibilityState === 'visible' && Date.now() - lastTouch.current < IDLE_MS;
  // Shows `raw` without moving cards while the person is busy; the rest waits.
  const reconcile = useCallback((raw: Task[], force = false) => {
    const r = holdGroups(shownRef.current, raw, !force && frozen(), force ? null : expandedRef.current, Date.now(), actingRef.current);
    shownRef.current = r.list;
    setTasks(r.list);
    setHeld(r.held);
  }, []);
  const commit = useCallback((next: Task[], force = false) => {
    const changed = changedTasks(latest.current, next);
    latest.current = next;
    reconcile(next, force);
    setUpdatedAt(Date.now());
    if (changed.length) {
      setFlash((f) => [...f, ...changed]);
      setTimeout(() => setFlash((f) => f.filter((id) => !changed.includes(id))), 2500);
    }
  }, [reconcile]);
  useEffect(() => {
    const touch = () => { lastTouch.current = Date.now(); };
    const evs = ['pointerdown', 'pointermove', 'touchstart', 'touchmove', 'wheel', 'scroll', 'keydown'];
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    const apply = () => { if (latest.current && !frozen()) reconcile(latest.current); };
    const timer = setInterval(apply, 1000);
    document.addEventListener('visibilitychange', apply);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
      clearInterval(timer);
      document.removeEventListener('visibilitychange', apply);
    };
  }, [reconcile]);
  // Closing a card lets it move to where it now belongs.
  useEffect(() => {
    expandedRef.current = expanded;
    if (latest.current) reconcile(latest.current);
  }, [expanded, reconcile]);
  // `mine`: the person just did this (archive, send back, deploy, bulk, refresh), so it applies at once.
  const load = useCallback(async (mine = false) => {
    setRefreshing(true);
    try {
      commit(await api.tasks(), mine);
      setFailed(false);
    } catch {
      // Keep what is shown; the next push or poll tries again.
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  }, [commit]);
  useEffect(() => void load(), [load]);
  // OP #804: the tasks on the page follow GitHub while it is open (the server reads them, the list is loaded again when one changed).
  const syncIds = useRef<number[]>([]);
  const gh = useGithubSync(() => ({ taskIds: syncIds.current }), () => void load(), SYNC_EVERY_MS);
  const reloadUntracked = un.reload;
  const setActingIds = (f: (a: number[]) => number[]) => { actingRef.current = f(actingRef.current); setActing(actingRef.current); };
  const act = useCallback(async (id: number, fn: () => Promise<string | null>) => {
    setActionError(null);
    setActingIds((a) => (a.includes(id) ? a : [...a, id]));
    setExpanded(null);
    try {
      const m = await fn();
      if (m) setNotes((n) => ({ ...n, [id]: m }));
    } catch (e) {
      setActionError(`${idRef(id)}: ${(e as Error).message}`);
    }
    // Success or not, read the real state; the spinner stays until it is applied.
    try { await load(true); } finally { setActingIds((a) => a.filter((x) => x !== id)); }
  }, [load]);
  useLive({
    task: (t) => commit(upsertTask(latest.current ?? [], t)),
    open: () => void load(),
  });
  useVisiblePoll(() => void load(), pollInterval(tasks));
  useEffect(() => setShown(PAGE), [scope, mode, stageFilter, project, kind, search, dir]);
  // A selection belongs to what is on screen: changing it clears the ticks.
  useEffect(() => setSelected([]), [scope, stageFilter, project, kind, search]);
  // The "+ New task" in the top bar.
  useEffect(() => { if (newTask > 0) setSheet({ editing: null }); }, [newTask]);
  const note = (id: number, m: string) => setNotes((n) => ({ ...n, [id]: m }));
  const toggle = (id: number) => setExpanded((e) => (e === id ? null : id));
  // The first-run tour opens the first task on its preview and approve steps and closes it again after.
  const tourOpened = useRef(false);
  useEffect(() => {
    if (tourModal) {
      const id = Number(document.querySelector('[data-tour="task"]')?.id.replace('task-', ''));
      if (id) { setExpanded(id); tourOpened.current = true; }
    } else if (tourOpened.current) { tourOpened.current = false; setExpanded(null); }
  }, [tourModal, tasks === null]); // eslint-disable-line react-hooks/exhaustive-deps
  // A task opened over a feature page (OP #682): no filter reset, closing hands back to the feature page.
  const overlayWas = useRef<number | null>(null);
  useEffect(() => {
    if (overlay !== null) setExpanded(overlay);
    else if (overlayWas.current !== null) setExpanded(null);
    overlayWas.current = overlay;
  }, [overlay]);
  // A link to a task opens it here: filters cleared, task opened, scrolled to.
  useEffect(() => {
    if (focus === null) return;
    resetFilters(); setScope('active'); setStageFilter('all'); setSearch(''); setExpanded(focus);
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (focus === null || !tasks) return;
    const t = tasks.find((x) => x.id === focus);
    if (!t) return;
    const v = viewOf(t, Date.now());
    setScope(stale(t) ? 'stale' : 'active');
    if (v === 'live' && !archived(t, Date.now())) setStageFilter('live');
  }, [focus, tasks === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const taskOwners = tasks ? ownersIn(tasks) : null;
  useEffect(() => { if (taskOwners) onOwners(taskOwners); }, [taskOwners?.map((o) => o.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!tasks) return <p className="muted">Loading…</p>;
  const t0 = Date.now();
  const showOwner = showOwners(tasks.map((t) => t.owner?.id));
  const onlyUntracked = kind === 'untracked';
  const inScope = onlyUntracked ? [] : tasks.filter((t) => (!project || t.projectId === project) && ownerMatches(ownerFilter, t.owner?.id, meId) && matchesKind(t, kinds) && matchesSearch(t, search) && (featureIds.length === 0 || (!!t.feature && featureIds.includes(t.feature.id))));
  // Untracked pull requests (OP #582) sit in Needs action of the Active scope, with the same Project, Type and search filters.
  const untrackedShown = scope === 'active' && (kind === '' || onlyUntracked) ? un.rows.filter((r) => (!project || r.projectId === project) && matchesUntrackedSearch(r, search)) : [];
  const untrackedHere = untrackedShown.length > 0 && (stageFilter === 'all' || stageFilter === 'waiting');
  const untrackedDone = (text: string) => { setInfo(text); void un.reload(); void load(true); };
  const untrackedFail = (m: string) => setActionError(m);
  // Top of the Going live section: one Release button per project that has something there.
  const lockButtons = (ts: Task[]) => {
    const byProject = new Map<number, string>();
    for (const t of ts) byProject.set(t.projectId, t.projectName);
    return [...byProject].map(([id, name]) => <ReleaseLockButton key={id} projectId={id} projectName={byProject.size > 1 ? name : ''} onResult={setInfo} />);
  };
  const inStage = (list: Task[], s: View) => list.filter((t) => matchesView(t, s, t0));
  const count = (s: View) => inStage(inScope, s).length;
  const active = scope === 'active';
  // Board only in Active; the other three are lists, with the Board tab disabled (nothing jumps).
  const liveChip = active && stageFilter === 'live';
  const asBoard = boardAllowed(phone, active, liveChip, mode);
  const sv = scopeView(scope);
  const activeRows = inScope.filter((t) => BOARD_STAGES.some((s) => matchesView(t, s.key, t0)));
  const ordered = sortNeedsActionFirst(sortStable(active ? (liveChip ? inScope : activeRows).filter((t) => stageFilter === 'all' || matchesView(t, stageFilter, t0)) : inScope.filter((t) => matchesView(t, sv!, t0)), dir));
  // In the Awaiting list the rows follow the chain: after the task they wait for.
  const rows = (active ? stageFilter === 'awaiting' : sv === 'awaiting') ? chainOrder(ordered) : ordered;
  const page = asBoard ? rows : rows.slice(0, shown);
  const target = rows.find((t) => t.id === focus);
  if (target && !page.includes(target)) page.push(target);

  const visible = new Set(rows.map((t) => t.id));
  syncIds.current = page.filter((t) => t.prUrl && ['pr_open', 'preview_ready', 'prod_queued', 'waiting_checks'].includes(t.state)).map((t) => t.id);
  const picked = selected.filter((id) => visible.has(id));
  const allPicked = rows.length > 0 && picked.length === rows.length;
  const tick = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const tickAll = () => setSelected(allPicked ? [] : rows.map((t) => t.id));
  // Each ticked task waits for the one ticked before it (the order of the ticks), then fixes itself.
  const chain = async () => {
    const order = picked.map((id) => idRef(id)).join(' → ');
    if (!confirm(`Chain ${order}? The first stays as it is; each of the others waits until the one before is live, then merges main, resolves conflicts and checks by itself.`)) return;
    setBulkBusy(true);
    try {
      const r = await api.chain(picked);
      setBulkResult({ what: 'send-back', text: r.text, ids: [], skipped: [], seconds: 0 });
      setSelected([]);
      await load(true);
    } catch (e) {
      setBulkResult({ what: 'send-back', text: (e as Error).message, ids: [], skipped: [], seconds: 0 });
    } finally {
      setBulkBusy(false);
    }
  };
  const bulk = async (what: 'deploy' | 'send-back' | 'archive') => {
    const n = picked.length;
    const q = {
      deploy: `Approve ${n} selected task${n === 1 ? '' : 's'}? They go live one by one, for everyone. Tasks with failing or running checks, or no pull request, are left out and listed.`,
      'send-back': `Send ${n} selected task${n === 1 ? '' : 's'} back to update from main and resolve conflicts?`,
      archive: `Archive ${n} selected task${n === 1 ? '' : 's'}?`,
    }[what];
    if (!confirm(q)) return;
    setBulkBusy(true);
    try {
      const r = await api.bulk(what, picked);
      setBulkResult({ what, text: r.text, ids: r.ids ?? [], skipped: r.skipped ?? [], seconds: r.seconds ?? 10 });
      setSelected([]);
      void load(true);
    } catch (e) {
      setBulkResult({ what, text: (e as Error).message, ids: [], skipped: [], seconds: 0 });
    } finally {
      setBulkBusy(false);
    }
  };
  const tickbox = (t: Task) => (
    <input type="checkbox" className="tick" checked={picked.includes(t.id)} onChange={() => tick(t.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${t.ref} ${t.title}`} />
  );

  const expand = (t: Task) => (
    <TaskExpanded task={t} note={notes[t.id]} onChanged={() => void load(true)} onMessage={note} openHistory={openHistory} />
  );
  const openTask = expanded === null ? null : tasks.find((x) => x.id === expanded) ?? null;
  const open = (e: MouseEvent, t: Task) => { if (!(e.target as HTMLElement).closest('a, input, select, textarea, label')) toggle(t.id); };

  // A card: the title and chips, nothing else (where it runs, the ticket type, links). The column says the stage.
  const card = (t: Task, i = 0) => (
    <ErrorBoundary key={t.id} compact what="Couldn't show this task">
      <article id={`task-${t.id}`} data-tour={i === 0 ? 'task' : undefined} className={`bd-card tm-task click card-task${flash.includes(t.id) ? ' flash' : ''}`} aria-busy={acting.includes(t.id)} onClick={(e) => open(e, t)}>
        {acting.includes(t.id) && <span className="acting spinner" role="status" aria-label="Working on it" />}
        <div className="bd-t">
          {selecting && tickbox(t)}
          <span className="ref tnum">{t.ref}</span>
          <RenameTitle place="list" value={t.title} what={t.ref} save={renameApi.task(t.id)}><button type="button" className="tm-tt ttitle" aria-label={`Show details for ${t.ref} ${t.title}`}>{t.title}</button></RenameTitle>
        </div>
        {showOwners(tasks.map((x) => x.owner?.id)) && <OwnerChip owner={t.owner} plain />}
        {statusBlock(t)}
        <div className="bd-chips">{chipsOf(t, t0).map((c) => <ChipEl key={c.key} c={c} running={hasLiveRun(t, t0)} />)}</div>
      </article>
    </ErrorBoundary>
  );
  // Status detail (the stage is the column, filter or pill) and last update, shared by cards and phone rows; the stage word leads only when asked.
  // The status sentence; in Awaiting every number is a link to that task.
  const statusText = (t: Task): React.ReactNode => {
    const w = t.waits;
    if (viewOf(t, t0) !== 'awaiting' || !w || !w.items.length) return statusDetail(t, t0);
    const lead = w.kind === 'deploy_after' ? 'Approved, deploys after' : w.kind === 'send_after' ? 'Follow-up waits for' : 'Waits for';
    return <>{lead} {w.items.map((i, k) => (
      <span key={i.id}>{k > 0 && '; '}<button type="button" className="linkbtn waitlink" onClick={(e) => { e.stopPropagation(); setSearch(i.ref || idRef(i.id)); }}>{i.ref || idRef(i.id)}</button>{i.title && ` ${i.title}`}, {i.state.toLowerCase()}</span>
    ))}{w.total > w.items.length && ` +${w.total - w.items.length} more`}{w.merged && ' to be merged'}</>;
  };
  const statusBlock = (t: Task, withStage = false) => (
    <div className="bd-status">
      <span className="bd-sline">{withStage && <span className="bd-stagename">{stageName(t, t0)}</span>}{statusText(t)}</span>
      {viewOf(t, t0) === 'awaiting' && t.waits?.reason && <span className="bd-waitwhy">{t.waits.reason}</span>}
      <span className="bd-upd">{updatedLine(t)}</span>
    </div>
  );
  const cell = (t: Task, keys: CardChip['key'][]) => chipsOf(t, t0).filter((c) => keys.includes(c.key)).map((c) => <ChipEl key={c.key} c={c} running={hasLiveRun(t, t0)} />);
  const titleBtn = (t: Task) => <RenameTitle place="list" value={t.title} what={t.ref} save={renameApi.task(t.id)}><button type="button" className="tm-tt ttitle" aria-label={`Show details for ${t.ref} ${t.title}`}>{t.title}</button></RenameTitle>;
  const stageTabs = (
    <div className="bd-tabs" role="tablist" aria-label="Stage">
      {BOARD_STAGES.map((s) => (
        <button key={s.key} type="button" role="tab" aria-selected={phoneStage === s.key} className={phoneStage === s.key ? 'on' : ''} onClick={() => setPhoneStage(s.key)}>{s.label} <span className="tm-cnt">{count(s.key)}</span></button>
      ))}
    </div>
  );
  const stageFilters = <TableChips chips={LIST_CHIPS.map((c) => ({ ...c, count: count(c.key as View) }))} active={stageFilter} onPick={(k) => setStageFilter(k as View)} tourKey="live" />;
  const showStage = active && stageFilter === 'all';
  const emptyTitle = active && !liveChip ? 'Nothing here' : `Nothing in ${liveChip ? 'Live' : SCOPES.find((s) => s.key === scope)!.label}`;

  return (
    <AllTasks.Provider value={tasks}>
    <EditTask.Provider value={(t) => setSheet({ editing: t })}>
    <TaskAct.Provider value={act}>
      {sheet && <TaskSheet projects={projects} tasks={tasks} editing={sheet.editing} onClose={() => setSheet(null)} onDone={(m) => { if (sheet.editing) note(sheet.editing.id, m); void load(true); }} />}
      <div className="tasks-col">
      <UsageBanner />
      <div className="tm tm-board">
        <div className="bd-bar">
          {!phone && <div className="bd-views" role="tablist" aria-label="View" data-tour="views">
            {(['list', 'board'] as const).map((m) => {
              const off = m === 'board' && !(active && !liveChip);
              const on = m === 'board' ? asBoard : !asBoard;
              return (
                <button key={m} type="button" role="tab" aria-selected={on} aria-disabled={off} disabled={off} title={off ? 'Stale and Live are lists' : undefined}
                  className={`${on ? 'on ' : ''}${off ? 'dis' : ''}`} onClick={() => { if (!off) setMode(m); }}>{m === 'board' ? 'Board' : 'List'}</button>
              );
            })}
          </div>}
          <div className="bd-seg" role="group" aria-label="Show">
            {SCOPES.map((s) => (
              <button key={s.key} type="button" aria-pressed={scope === s.key} className={scope === s.key ? 'on' : ''} onClick={() => setScope(s.key)}>{s.key === 'stale' ? `${s.label} (${inScope.filter(stale).length})` : s.label}</button>
            ))}
          </div>
        </div>
        <div className="tm-filters">
          <FeatureFilter project={project} value={featureIds} onChange={setFeatureIds} />
          <label className="tm-search"><Icon n="search" size={14} /><input type="search" placeholder="Search tasks" aria-label="Search tasks" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
          {failed && !refreshing
            ? <span className="tm-upd bad-note" role="status">Couldn't update <button type="button" className="linkbtn" onClick={() => void load(true)}>Retry</button></span>
            : <span className="tm-upd muted updated" aria-live="off">{updatedAgo(updatedAt, now)}</span>}
          {gh.syncing && <span className="tm-upd muted updating" role="status"><span className="spinner" aria-hidden="true" /> Updating from GitHub</span>}
          <button type="button" className={`tm-ib refresh iconbtn${refreshing || gh.syncing ? ' busy' : ''}`} disabled={refreshing} onClick={() => void gh.syncNow().then(() => load(true))}
            aria-label="Refresh now" data-tip="Refresh" aria-busy={refreshing}>
            <svg aria-hidden className="tm-ic refresh-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
          </button>
          <IconBtn n="check" tip={selecting ? 'Stop selecting' : 'Select tasks'} on={selecting} onClick={() => { setSelecting(!selecting); setSelected([]); }} />
        </div>
      </div>

      {openTask && <ErrorBoundary key={openTask.id} what="Couldn't show this task"><TaskModal task={openTask} onClose={() => { setExpanded(null); if (overlay !== null) onOverlayClose(); }}>{expand(openTask)}</TaskModal></ErrorBoundary>}
      {actionError && <Toast tone="error" onClose={() => setActionError(null)}>{actionError}</Toast>}
      {info && !actionError && <Toast onClose={() => setInfo(null)}>{info}</Toast>}
      {held > 0 && !actionError && (
        <Toast action={<Btn onClick={() => latest.current && reconcile(latest.current, true)}>Tap to refresh</Btn>}>{held} update{held === 1 ? '' : 's'} waiting</Toast>
      )}
      {scope === 'stale' && <p className="muted archive-note">{STALE_NOTE}</p>}
      {selecting && rows.length > 0 && (
        <label className="selall">
          <input type="checkbox" className="tick" checked={allPicked} onChange={tickAll} aria-label="Select all shown" />
          Select all shown ({rows.length})
        </label>
      )}
      {bulkResult && <BulkNotice result={bulkResult} tasks={tasks} onClose={() => setBulkResult(null)} onOpen={(id) => { setSearch(idRef(id)); }} />}
      {picked.length > 0 && (
        <div className="bulkbar" role="toolbar" aria-label="Bulk actions">
          <span className="bulkcount">{picked.length} selected</span>
          {active && !liveChip && <button type="button" className="action primary" disabled={bulkBusy} onClick={() => void bulk('deploy')}>Approve selected</button>}
          {active && !liveChip && <button type="button" className="action" disabled={bulkBusy} onClick={() => void bulk('send-back')}>Send back to update</button>}
          {active && <button type="button" className="action" disabled={bulkBusy} onClick={() => void bulk('archive')}>Archive</button>}
          {active && !liveChip && picked.length > 1 && <button type="button" className="action" disabled={bulkBusy} onClick={() => void chain()}>Chain in this order</button>}
          <button type="button" className="linkbtn" onClick={() => setSelected([])}>Clear</button>
        </div>
      )}
      {focus !== null && !tasks.some((x) => x.id === focus) && <p className="notfound" role="alert"><strong>Task not found.</strong> <span className="muted">There is no task {idRef(focus)} here.</span></p>}
      <div className="tm tm-board">
        {active && blockerLines(activeRows).map((b) => <p key={b} className="blocker">{b}</p>)}
        {asBoard && !mobileBoard && (
          <div className="bd-board" role="list">
            {BOARD_STAGES.map((s) => {
              const ts = sortNeedsActionFirst(sortStable(inStage(activeRows, s.key), dir));
              return (
                <section key={s.key} className={`bd-col${ts.length === 0 ? ' empty' : ''}`} role="listitem" aria-label={s.label} data-stage={s.key}>
                  <h4 title={s.hint}>{s.label}<span className="tm-cnt">{ts.length}</span></h4>
                  {s.key === 'deploying' && lockButtons(ts)}
                  {s.key === 'waiting' && untrackedShown.length > 0 && <UntrackedItems rows={untrackedShown} variant="card" onChanged={untrackedDone} onError={untrackedFail} />}
                  {ts.map(card)}
                </section>
              );
            })}
          </div>
        )}
        {asBoard && mobileBoard && (
          <div className="bd-phone">
            {stageTabs}
            {phoneStage === 'deploying' && lockButtons(inStage(activeRows, 'deploying'))}
            {phoneStage === 'waiting' && <UntrackedItems rows={untrackedShown} variant="card" onChanged={untrackedDone} onError={untrackedFail} />}
            {sortNeedsActionFirst(sortStable(inStage(activeRows, phoneStage), dir)).map(card)}
            {count(phoneStage) === 0 && !(phoneStage === 'waiting' && untrackedShown.length > 0) && <p className="muted bd-none">Nothing here</p>}
          </div>
        )}
        {!asBoard && (
          <div className="bd-list">
            {active && stageFilters}
            {untrackedHere && mobileList && <UntrackedItems rows={untrackedShown} variant="row" onChanged={untrackedDone} onError={untrackedFail} />}
            {rows.length === 0 && !untrackedHere && (
              <Empty icon="board" title={tasks.length === 0 ? 'No tasks yet' : emptyTitle}
                text={tasks.length === 0 ? 'Create one here or start one from the Claude app.' : 'No tasks here. Create one, or pick another view or project.'}
                action={<Btn tour="create-empty" onClick={() => setSheet({ editing: null })}>Create task</Btn>} />
            )}
            {(rows.length > 0 || untrackedHere) && !mobileList && (
              <TaskTable columns={withOwnerColumn(columnsForChip(listColumns({ selecting, showStage }), undefined, stageFilter), showOwner)} onOpenFeature={featureNavCtx.openFeature} now={t0} onOpen={(t) => toggle(t.id)}
                before={untrackedHere && <UntrackedTableRows rows={untrackedShown} selecting={selecting} showStage={showStage} onChanged={untrackedDone} onError={untrackedFail} />}
                rows={page.map((t) => ({
                  task: t, first: t.id === page[0]?.id, flash: flash.includes(t.id), select: tickbox(t),
                  titleExtra: <>{afterMarker(t, rows) !== null && <span className="muted aftermark">after {idRef(afterMarker(t, rows)!)}</span>} {acting.includes(t.id) && <span className="acting spinner inline" role="status" aria-label="Working on it" />}</>,
                  status: <><span>{statusText(t)}</span>{viewOf(t, t0) === 'awaiting' && t.waits?.reason && <span className="bd-waitwhy">{t.waits.reason}</span>}</>,
                }))} />
            )}
            {rows.length > 0 && mobileList && page.map((t, i) => (
              <article key={t.id} id={`task-${t.id}`} data-tour={i === 0 ? 'task' : undefined} className={`bd-row click${flash.includes(t.id) ? ' flash' : ''}`} aria-busy={acting.includes(t.id)} onClick={(e) => open(e, t)}>
                {acting.includes(t.id) && <span className="acting spinner" role="status" aria-label="Working on it" />}
                <div className="bd-t">{selecting && tickbox(t)}<span className="ref tnum">{t.ref}</span>{titleBtn(t)}</div>
                {statusBlock(t, showStage)}
                <div className="bd-chips">{cell(t, ['where', 'type', 'flag', 'preview', 'review', 'risk'])}</div>
              </article>
            ))}
            {rows.length > shown && (
              <button type="button" className="ghost" onClick={() => setShown(shown + PAGE)}>
                Show more ({rows.length - shown} left)
              </button>
            )}
          </div>
        )}
      </div>
      {active && <SketchArea project={project} search={search} onTaskStarted={() => void load(true)} />}
      </div>
    </TaskAct.Provider>
    </EditTask.Provider>
    </AllTasks.Provider>
  );
}

// Real minimum widths of the desktop layouts (see board.css): below these the phone layout takes over.
const LIST_FLIP = 860;
const BOARD_FLIP = 1160;

type Tab = 'tasks' | 'admin' | 'profile';
const ADMIN_IDS: AdminSection[] = ['overview', 'users', 'projects', 'keys', 'hosting', 'usage', 'machines', 'history', 'org'];

/** The view in the address: `view=features|admin|profile` (none = Tasks), `feature=<id>`, `section=<admin section>`. Bad values mean the Tasks list. */
export function readView(p: Record<string, string>): { tab: Tab; board: 'Tasks' | 'Features'; feature: number | null; section: AdminSection } {
  const section = ADMIN_IDS.includes(p.section as AdminSection) ? (p.section as AdminSection) : 'overview';
  if (p.view === 'admin') return { tab: 'admin', board: 'Tasks', feature: null, section };
  if (p.view === 'profile') return { tab: 'profile', board: 'Tasks', feature: null, section };
  const feature = Number(p.feature);
  if (p.view === 'features') return { tab: 'tasks', board: 'Features', feature: Number.isInteger(feature) && feature > 0 ? feature : null, section };
  return { tab: 'tasks', board: 'Tasks', feature: null, section };
}
function viewToParams(v: { tab: Tab; board: 'Tasks' | 'Features'; feature: number | null; section: AdminSection }): Record<string, string> {
  if (v.tab === 'admin') return { view: 'admin', section: v.section === 'overview' ? '' : v.section, feature: '' };
  if (v.tab === 'profile') return { view: 'profile', section: '', feature: '' };
  if (v.board === 'Features') return { view: 'features', feature: v.feature ? String(v.feature) : '', section: '' };
  return { view: '', feature: '', section: '' };
}

// Older stored failures may carry colour codes or an echoed script line; never show those.
function plainFailureError(raw?: string): string {
  const t = (raw ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\[\d{1,3}(?:;\d{1,3})*m/g, '').trim();
  return /^(?:elif|if|then|else|fi|for|while|do|done|case|esac)\b|\|\||&&|;\s*then\b|^\S+=\S*\s/.test(t) ? '' : t;
}

export function App() {
  return <ErrorBoundary what="Something went wrong"><AppInner /></ErrorBoundary>;
}

function AppInner() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [me, setMe] = useState<{ login: string; name: string | null } | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  // OP #750: the Owner filter. Mine is the default for people who are not the project owner, when several people own things.
  const [meId, setMeId] = useState<number | null>(null);
  const [projectOwner, setProjectOwner] = useState(true);
  const [owners, setOwners] = useState<Owner[]>([]);
  const [ownerChoice, setOwnerChoice] = useState<OwnerFilter | null>(null);
  const multiOwner = owners.length > 1;
  const ownerFilter: OwnerFilter = !multiOwner ? 'all' : typeof ownerChoice === 'number' && !owners.some((o) => o.id === ownerChoice) ? defaultOwnerFilter(true, projectOwner) : ownerChoice ?? defaultOwnerFilter(true, projectOwner);
  const pickOwner = (v: OwnerFilter) => { setOwnerChoice(v); try { localStorage.setItem(ownerFilterKey(String(meId ?? 'me')), String(v)); } catch { /* private mode */ } };
  const reportOwners = useCallback((list: Owner[]) => setOwners((cur) => (cur.map((o) => o.id).join() === list.map((o) => o.id).join() ? cur : list)), []);
  // The first-run tooltip tour on the real board (?tour=1 after Start project, or Setup guide in the account menu).
  const [tour, setTour] = useState(() => new URLSearchParams(location.search).get('tour') === '1' ? 1 : 0);
  const [tourMenu, setTourMenu] = useState(false);
  const [tourModal, setTourModal] = useState(false); // the tour holds the first task open on its preview and approve steps
  // Where the user is (tasks, features, a feature, admin section, profile) lives in the address hash, so refresh, back, forward and shared links return to it.
  const startView = useMemo(() => readView(parseHash(location.hash)), []);
  const [tab, setTab] = useState<Tab>(startView.tab);
  // ?task=13 opens the Tasks tab with that row expanded.
  // ?task=OP-12 (also op12, op 12) opens it too: the ref is resolved to the task once, a bare number stays the global id.
  // An old link with an internal id is resolved and the address rewritten to the ref (links.ts, OP #686).
  const [focus, setFocus] = useState<number | null>(null);
  const [linkFeature, setLinkFeature] = useState<number | null>(null);
  useEffect(() => {
    void openFromAddress().then(({ task, feature }) => {
      if (task) setFocus(task.id);
      if (feature) setLinkFeature(feature.id);
    });
  }, []);
  const [historyTask, setHistoryTask] = useState<number | null>(null);
  const [adminSection, setAdminSection] = useState<AdminSection>(startView.section);
  const [adminKey, setAdminKey] = useState(0);
  // The Project and Type filters live in the top bar and apply to every view of the tasks.
  const [project, setProject] = useState(0);
  const [kind, setKind] = useState<Kind | 'untracked' | ''>('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [newTask, setNewTask] = useState(0);
  // Tasks / Features tab bar on the board (OP #558). A feature opened from the list replaces the list until "‹ Features".
  const [boardTab, setBoardTab] = useState<'Tasks' | 'Features'>(startView.board);
  const [featureId, setFeatureId] = useState<number | null>(startView.feature);
  const [overlay, setOverlay] = useState<number | null>(null);
  const [newFeature, setNewFeature] = useState(0);
  const [featureNote, setFeatureNote] = useState<string | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const go = (t: Tab) => { setFocus(null); setHistoryTask(null); setTab(t); };
  // The task window is one window: a feature page opens it on the Tasks tab, and its feature link comes back here.
  const featureNav = useMemo(() => ({
    openTask: (id: number) => {
      if (taskOpenPlace(boardTab === 'Features') === 'over') { setOverlay(id); return; }
      setBoardTab('Tasks'); setFocus(null); setTimeout(() => setFocus(id), 0);
    },
    openFeature: (id: number) => { setOverlay(null); setFocus(null); setBoardTab('Features'); setFeatureId(id); setFeatureNote(null); },
  }), [boardTab]);
  useEffect(() => { if (linkFeature) featureNav.openFeature(linkFeature); }, [linkFeature, featureNav]);
  const onFeatures = tab === 'tasks' && boardTab === 'Features';
  // Write the view to the address: a new history entry when the place changes, so Back goes to where the user was.
  const viewParams = viewToParams({ tab, board: boardTab, feature: featureId, section: adminSection });
  const lastView = useRef(buildHash(viewParams));
  useEffect(() => {
    const next = buildHash(viewParams);
    if (next === lastView.current && parseHash(location.hash).view === viewParams.view) return;
    lastView.current = next;
    writeHash(viewParams, true);
  }, [viewParams.view, viewParams.feature, viewParams.section]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const back = () => {
      const v = readView(parseHash(location.hash));
      lastView.current = buildHash(viewToParams({ tab: v.tab, board: v.board, feature: v.feature, section: v.section }));
      setTab(v.tab); setBoardTab(v.board); setFeatureId(v.feature); setAdminSection(v.section);
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const [theme, setTheme] = useTheme();
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  // History is the one in Admin (task 540: the Tasks/History pair is gone from the main screen).
  const openAdminHistory = (id: number | null = null) => { setAdminOpen(true); setFocus(null); setHistoryTask(id); setAdminSection('history'); setAdminKey((k) => k + 1); setTab('admin'); };
  const openHistory = (id: number) => openAdminHistory(id);
  const [profileVersion, setProfileVersion] = useState(0);
  useEffect(() => void api.me().then((m) => { setSignedIn(m.signedIn); setMe(m.user ?? null); setNeedsSetup(!!m.needsSetup); setMeId(m.userId ?? null); setProjectOwner(m.projectOwner !== false); try { setOwnerChoice(readOwnerFilter(localStorage.getItem(ownerFilterKey(String(m.userId ?? 'me'))), [])); } catch { /* private mode */ } }), []);
  // The project filter is remembered per user in this browser, restored once the project list is known.
  const projectRestored = useRef(false);
  useEffect(() => {
    if (!signedIn) return;
    void api.projects().then((list) => {
      setProjects(list);
      if (projectRestored.current) return;
      projectRestored.current = true;
      let raw: string | null = null;
      try { raw = localStorage.getItem(projectKey(me?.login)); } catch { /* private mode */ }
      setProject(readProject(raw, list.map((p) => p.id)));
    }, () => undefined);
  }, [signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!projectRestored.current) return;
    try { localStorage.setItem(projectKey(me?.login), String(project)); } catch { /* private mode */ }
  }, [project, me?.login]);
  const tourView = (v: BoardTourView) => {
    setTourMenu(v.menu);
    setTourModal(!!v.modal);
    setFocus(null);
    if (v.view === 'admin') { setAdminSection((v.section ?? 'overview') as AdminSection); setTab('admin'); } else setTab('tasks');
  };
  const endTour = () => { setTour(0); setTourMenu(false); setTourModal(false); if (location.search.includes('tour=')) history.replaceState(null, '', location.pathname); };

  if (location.pathname === '/viewer' && new URLSearchParams(location.search).has('sketch')) return <main className="viewer-page"><Viewer /></main>;
  if (location.pathname.startsWith('/invite/') && signedIn) return <main><AcceptInvite token={location.pathname.slice('/invite/'.length)} /></main>;
  if (location.pathname.startsWith('/mock/first-run')) return <MockFirstRun />;
  // The first-run journey reads its own state, signed out included (step 1 is signing in).
  if (location.pathname === '/welcome') return <FirstRun />;
  if (signedIn === null) return null;
  // A hosted user with no project yet starts at the first-run journey.
  if (signedIn && needsSetup && location.pathname === '/') { location.replace('/welcome'); return null; }
  if (!signedIn) return <main><Login onDone={() => setSignedIn(true)} /></main>;
  if (location.pathname === '/shots') return <main className="viewer-page"><ShotPage /></main>;
  if (location.pathname === '/viewer') return <main className="viewer-page"><Viewer /></main>;
  if (location.pathname === '/run-log') return <main className="viewer-page"><RunLogPage /></main>;

  return (
    <div className="tm">
      <TopBar
        crumb="Tasks" dark={dark} onTheme={() => setTheme(dark ? 'light' : 'dark')} onHome={() => go('tasks')} wide={tab === 'tasks'}
        filters={tab === 'tasks' ? (
          <>
            <select className="tm-sel" aria-label="Project" value={project} onChange={(e) => setProject(Number(e.target.value))}>
              <option value={0}>Project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {multiOwner && (
              <select className="tm-sel" aria-label="Owner" value={String(ownerFilter)} onChange={(e) => pickOwner(e.target.value === 'all' || e.target.value === 'mine' ? e.target.value : Number(e.target.value))}>
                <option value="all">Owner: All</option>
                <option value="mine">Mine</option>
                {owners.filter((o) => o.id !== meId).map((o) => <option key={o.id} value={o.id}>{ownerName(o)}</option>)}
              </select>
            )}
            <select className="tm-sel" aria-label="Type" value={kind} disabled={onFeatures} title={onFeatures ? 'Type does not apply to features' : undefined} onChange={(e) => setKind(e.target.value as Kind | 'untracked' | '')}>
              <option value="">Type</option>
              {KIND_LIST.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              <option value="untracked">{UNTRACKED_LABEL}</option>
            </select>
          </>
        ) : undefined}
        action={tab === 'tasks' ? <button type="button" className="bd-new" data-tour="create" aria-label={onFeatures ? 'New feature' : 'New task'} onClick={() => (onFeatures ? setNewFeature((n) => n + 1) : setNewTask((n) => n + 1))}><Icon n="plus" size={16} /><span className="bd-new-t">{onFeatures ? 'New feature' : 'New task'}</span></button> : undefined}
        usage={<UsageMeter onOpenPage={() => { setAdminOpen(true); setAdminSection('usage'); setAdminKey((k) => k + 1); go('admin'); }} />}
        avatar={<ProfileMenu version={profileVersion} tourOpen={tourMenu} onSetupGuide={me ? () => setTour((n) => n + 1) : undefined} onProfile={() => go('profile')} onAdmin={() => { setAdminOpen(false); setAdminSection('overview'); setAdminKey((k) => k + 1); go('admin'); }} onSignOut={async () => { await api.logout(); setSignedIn(false); setMe(null); }} />}
      />
      <ShowOwners.Provider value={multiOwner}>
      <FeatureNav.Provider value={featureNav}>
      <main className={`tm-wrap tm-main${tab === 'admin' ? ' wide' : ''}${tab === 'tasks' ? ' bwide' : ''}`}>
        {tab === 'tasks' && <div className="ft-tabs"><Tabs tabs={['Tasks', 'Features']} tab={boardTab} onTab={(t) => { setBoardTab(t as 'Tasks' | 'Features'); setFeatureId(null); setFeatureNote(null); }} /></div>}
        {onFeatures && featureNote && <p className="ft-note" role="status">{featureNote}</p>}
        {onFeatures && (featureId
          ? <FeatureScreen id={featureId} onBack={() => { setFeatureId(null); setFeatureNote(null); }} onMessage={setFeatureNote} />
          : <FeaturesList project={project} projects={projects} owner={ownerFilter} meId={meId} onOwners={reportOwners} onOpen={(id) => { setFeatureNote(null); setFeatureId(id); }} newFeature={newFeature} onMessage={setFeatureNote} />)}
        {tab === 'tasks' && <div hidden={boardTab !== 'Tasks' && overlay === null} className={boardTab !== 'Tasks' ? 'ft-under' : undefined}><Tasks overlay={overlay} onOverlayClose={() => setOverlay(null)} key={me?.login ?? 'anon'} user={me?.login ?? null} tourModal={tourModal} focus={focus} openHistory={openHistory} openAdminHistory={() => openAdminHistory(null)} filters={{ project, kind, projects, owner: ownerFilter, meId, onOwners: reportOwners }} resetFilters={() => { setProject(0); setKind(''); }} newTask={newTask} /></div>}
        {tab === 'admin' && <AdminShell key={adminKey} startOpen={adminOpen} section={adminSection} onSection={setAdminSection} onBack={() => go('tasks')} onSaved={() => setProfileVersion((v) => v + 1)} pages={{ projects: <ProjectsPage />, keys: <SetupPage />, hosting: <PlanningPage />, usage: <UsagePage />, machines: <MachinesPage />, history: <HistoryPage taskFilter={historyTask} /> }} />}
        {tab === 'profile' && <ProfilePage onBack={() => go('tasks')} onSaved={() => setProfileVersion((v) => v + 1)} />}
      </main>
      </FeatureNav.Provider>
      </ShowOwners.Provider>
      {tour > 0 && <BoardTour key={tour} onView={tourView} onDone={endTour} />}
    </div>
  );
}
