// Plain-language status for a task: what is happening and who is up next.
// Pure, so the web app, the API and the voice tools all say the same thing.

import { machineWaitLabel, RUN_ON_GITHUB_ACTION } from './taskrules.js';
import { depsText, type Dep } from './deps.js';
import { failureLine, failureNext, knownCause, type Failure } from './failure.js';
import { failureSteps, type FailureStep } from './lifecycle.js';
import { previewStale } from './previewrule.js';
import { diagnosisNext } from './diagnosis.js';

export const DEPLOY_NOT_STARTED = 'Deploy to prod did not start:';
export type StatusKey = 'working' | 'ready' | 'fixing' | 'nothing' | 'findings' | 'done' | 'staging' | 'live' | 'paused' | 'closed' | 'manual' | 'queued_prod' | 'deploying' | 'awaiting' | 'blocked' | 'diagnose' | 'redeploy' | 'nopreview' | 'backlog' | 'plan' | 'push' | 'diagnosis';

export interface StatusInput {
  state: string;
  runActive: boolean;
  // An open job (queued or leased) on one of the owner's machines: a run exists whatever the stored flag says (OP #646).
  jobOpen?: boolean;
  // OP #771: the run is queued (not started) on this machine, and the machine has not been seen for a while. Never shown as Coding.
  machineOffline?: { name: string; long: boolean } | null;
  lastNote: string | null;
  summary: string | null;
  followups: number;
  previewUrl: string | null;
  // 'passed' | 'failed' | 'running' | null (not read yet), from the last refresh.
  checks: string | null;
  checksDetail: string | null;
  conflicts: boolean;
  // The latest preview deploy run on the PR's latest commit: 'success' |
  // 'failed' | 'cancelled' | 'running'. null/undefined = not known.
  previewDeploy?: string | null;
  // false = the PR changes no app code (docs/notes only, or nothing).
  codeChanged?: boolean | null;
  // false = nothing visual changed, so no preview is built (previewrule.ts); Ready comes from the checks.
  needsPreview?: boolean | null;
  // The PR's head commit and the commit the current preview was built from (OP #534): a preview task is
  // Ready only when they are the same. Unknown = not checked.
  headSha?: string | null;
  previewSha?: string | null;
  // database | app | pipeline | repo, from the PR's files.
  changeType?: 'database' | 'app' | 'pipeline' | 'repo' | null;
  // The project sends work to staging before production.
  stagingFirst?: boolean;
  // The project has no preview workflow at all (docs-only repos, new or empty repos).
  noPreviewHost?: boolean;
  // The PR changes 3D model files, which OpenPocket shows in its own viewer.
  hasModels?: boolean;
  // The PR changes PNG renders (CAD views).
  hasImages?: boolean;
  // The project has no deploy pipeline: merging is the whole deploy, and the pull request is what is reviewed.
  noPipeline?: boolean;
  // How the project's preview is made: cloudrun (default), firebase or static.
  previewKind?: string | null;
  // The project's previews run on its preview host and this version is not up yet: why (OP #553).
  hostNote?: string | null;
  // OP #666: the owner chose to approve without a preview because it could not start.
  approveWithoutPreview?: boolean;
  // Why a deploy needs the owner on a computer (owner access); null/undefined = nothing does.
  manual?: string | null;
  // The stuck safety net caught this task (stuck.ts): what is wrong, in a few words. Shown as Needs action, "Stuck: ...".
  stuck?: string | null;
  // The stuck card's button when it is not Retry: "Run again" for a run lost with its machine (OP #532).
  stuckButton?: string | null;
  // Where the production deploy of the merge commit is (see proddeploy.ts); only read once merged.
  prodState?: string | null;
  prodRunUrl?: string | null;
  // Why it failed (step, error, category), when known.
  failure?: Failure | null;
  // What an awaiting task waits for, and why it can't go on (see deps.ts).
  dependsOn?: Dep[];
  depBlock?: string | null;
  // An existing task scheduled after others: it gets a follow-up when they are met.
  scheduled?: boolean;
  // Parked in the Backlog by hand (it has work): why, and that it returns to where it was.
  parked?: boolean;
  backlogReason?: string | null;
  // Approved to deploy to prod once these tasks are Live (deployafter.ts).
  deployAfter?: number[] | null;
  sendAfter?: number[] | null;
  // deployAfter / sendAfter wait for the tasks to be merged, not Live.
  afterMerged?: boolean;
  // A merged task whose failed prod deploy is fixed by this task; it is Live when that one is.
  goesLiveWith?: number | null;
  // A database change the deploy stopped for, waiting for the owner's approval.
  schemaWait?: 'prod' | 'staging' | null;
  // planning = writes a plan document, no preview (see plan.ts); change = today's behaviour.
  taskType?: 'change' | 'planning' | 'diagnosis';
  // A diagnosis: confidence and suggested-fix count read from the findings document (a cache, like plan_answered).
  diagnosisConfidence?: 'confirmed' | 'likely' | 'guess' | null;
  diagnosisFixes?: number | null;
  // The next step is handled by itself (waiting on another task, even in another project, or a fix that re-runs it): one plain line.
  autoWait?: string | null;
  // The task whose prod deploy this one waits behind (Queued to go live, after #n).
  queuedAfter?: number | null;
  // Open questions in the plan: null = not read yet.
  planAnswered?: number | null;
  planTotal?: number | null;
}

export type Stage = 'In progress' | 'Preview' | 'Review' | 'Staging' | 'Live' | 'Failed' | 'Needs you' | 'Paused' | 'Closed' | 'Queued to go live' | 'Going live' | 'Awaiting' | 'Not started';

// What is happening right now, as a short chip next to the stage. null = nothing in particular.
export type ActivityKey = 'agent' | 'followup' | 'checks' | 'preview' | 'prod' | 'github' | 'database' | 'fix' | 'computer';

export const ACTIVITY_LABEL: Record<ActivityKey, string> = {
  agent: 'Agent working',
  followup: 'Follow-up queued',
  checks: 'Checks running',
  preview: 'Building preview',
  prod: 'Going live',
  github: 'Waiting for GitHub approval',
  database: 'Waiting for database approval',
  fix: 'Send back to fix',
  computer: 'Do it',
};

export interface TaskStatus {
  key: StatusKey;
  activity: { key: ActivityKey; label: string } | null;
  label: string;
  // Short reason shown under the pill; only for "Send back to fix" and "Nothing changed".
  reason: string | null;
  // One line, after "Next:".
  next: string;
  // Pill 1, always there.
  stage: Stage;
  // Pill 2: what the owner is being waited on for, exactly; null when nothing is.
  waiting: string | null;
  // Where to act on `waiting` (the run's page for GitHub approval); null when there is no such page.
  link: string | null;
  // For a failure: the next steps offered, from the central rules (lifecycle.ts `failureSteps`). Empty otherwise.
  steps?: FailureStep[];
}

export const LABEL: Record<StatusKey, string> = {
  working: 'Working…',
  ready: 'Ready for you',
  fixing: 'Send back to fix',
  diagnose: 'Find out what failed',
  redeploy: 'Retry deploy',
  nothing: 'Nothing changed',
  findings: 'Findings ready',
  done: 'Done',
  staging: 'On staging',
  live: 'Live',
  paused: 'Paused',
  closed: 'Closed',
  manual: 'Do it',
  queued_prod: 'Queued to go live',
  deploying: 'Going live',
  awaiting: 'Awaiting',
  backlog: 'Not started',
  blocked: 'Needs attention',
  nopreview: 'No preview yet',
  plan: 'Plan ready',
  diagnosis: 'Findings ready',
  push: 'Do it',
};

const firstLine = (s: string | null, max = 140): string | null => {
  const line = (s ?? '').split('\n').find((l) => l.trim())?.trim();
  if (!line) return null;
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
};

const STAGE: Record<StatusKey, Stage> = {
  working: 'In progress', ready: 'Preview', fixing: 'Failed', diagnose: 'Failed', redeploy: 'Failed', nothing: 'Closed', findings: 'Preview',
  done: 'Closed', staging: 'Staging', live: 'Live', paused: 'Paused', closed: 'Closed', manual: 'Needs you', queued_prod: 'Queued to go live', deploying: 'Going live',
  awaiting: 'Awaiting', backlog: 'Not started', blocked: 'Needs you',
  nopreview: 'Needs you', plan: 'Needs you', push: 'Needs you', diagnosis: 'Needs you',
};

const short = (s: string | null, max = 60): string => {
  const t = (s ?? '').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

function make(key: StatusKey, next: string, reason: string | null = null, waiting: string | null = null, link: string | null = null): TaskStatus {
  return { key, activity: null, label: LABEL[key], reason, next, stage: STAGE[key], waiting, link };
}

// With a known failure the reason is its plain-English line and the next step
// follows its category (a repeat of the same failure says sending back won't help).
// What is offered comes from the central rules (`failureSteps`, lifecycle.ts): unknown cause = find out first,
// prod deploy = retry / deploy after, send back only for the task's own code or checks.
// `known` = the caller names the cause itself (conflict, failing checks, left out of the batch): treated as the task's own.
const fix = (reason: string, f?: Failure | null, where: 'prod_deploy' | 'task' = 'task', known = false): TaskStatus => {
  // #527 follow-up: the reason is the cause (what failed, in plain words) when it is known, said once; only the step is not a cause.
  const cause = knownCause(f);
  const steps = failureSteps({ where, category: f ? f.category : known ? 'code' : null, diagnosed: f?.diagnosed, causeKnown: f ? !!cause : undefined });
  const s = steps[0]!;
  const unknownLine = f?.step ? `It stopped at '${f.step}'. What failed isn't known yet.` : reason;
  const again = f?.repeat ? 'Same failure again, sending it back won\'t help. ' : '';
  const line = s === 'find_out' ? unknownLine : s === 'send_back' && cause ? `${again}${cause}` : f ? failureLine(f) : reason;
  const link = f?.runUrl || null;
  if (s === 'find_out') return { ...make('diagnose', 'find out what failed: an agent reads the run and logs, changes no code, and says what broke', line, `Find out what failed: ${short(line)}`, link), steps };
  if (s === 'retry_deploy') return { ...make('redeploy', 'the task\'s code is fine; retry the deploy, or deploy after the task that fixes the pipeline', line, `Retry deploy: ${short(line)}`, link), steps };
  const next = f ? failureNext(f) : 'send it back to fix';
  return { ...make('fixing', s === 'retry_checks' ? 'use Re-run the failed checks, it is probably temporary; no need to send it back' : next, line, `Send back to fix: ${short(line)}`, link), steps };
};

const act = (key: ActivityKey | null): TaskStatus['activity'] => (key ? { key, label: ACTIVITY_LABEL[key] } : null);

// Same inputs as the status, so the chip never disagrees with the stage or the tab.
function activityOf(t: StatusInput, s: TaskStatus): ActivityKey | null {
  switch (s.key) {
    case 'manual': return 'computer';
    case 'queued_prod': return t.state === 'prod_queued' && t.checks === 'running' ? 'checks' : null;
    case 'fixing': case 'diagnose': case 'redeploy': return 'fix';
    case 'deploying':
      return t.prodState === 'approval' ? 'github' : t.prodState === 'schema' ? 'database' : 'prod';
    case 'working':
      if (t.checks === 'running' && !t.runActive && t.state !== 'working' && t.state !== 'queued') return 'checks';
      if (t.previewDeploy === 'running' && !t.runActive && t.state !== 'working' && t.state !== 'queued') return 'preview';
      if (t.followups > 0 && t.runActive) return 'followup';
      return 'agent';
    default: return null;
  }
}

// A task is running when the flag says so, an open machine job exists, or it is queued/working with follow-ups waiting.
// The stored flag alone can be false while a run exists (a write that left it off), which dropped the card into Needs action.
export function isRunning(t: Pick<StatusInput, 'state' | 'runActive' | 'jobOpen' | 'followups'>): boolean {
  return t.runActive || !!t.jobOpen || ((t.state === 'queued' || t.state === 'working') && t.followups > 0);
}

export function taskStatus(input: StatusInput): TaskStatus {
  const t = isRunning(input) && !input.runActive ? { ...input, runActive: true } : input;
  const s = statusOf(t);
  const activity = act(activityOf(t, s));
  // The stage pill already says it: "Going live" was shown twice (stage + activity).
  return { ...s, activity: activity && activity.label === s.stage ? null : activity };
}

function statusOf(t: StatusInput): TaskStatus {
  // Caught by the safety net (an event never came): the owner is asked, with one button (Retry), whatever else the row says.
  if (t.stuck && !['closed', 'backlog'].includes(t.state)) {
    if (t.stuckButton === 'Run again') return make('manual', 'tap Run again to start the run again', `Stuck: ${t.stuck}`, `Stuck: ${short(t.stuck)}`);
    return make('manual', 'tap Retry; if it is still stuck, look at it', `Stuck: ${t.stuck}`, `Stuck: ${short(t.stuck)}`);
  }
  // "Find out what failed" started an investigate-only run: it reads the failed run and changes no code.
  if (t.runActive && t.failure?.investigating) {
    return make('working', 'nothing, an agent is reading the failed run and will say what broke; it changes no code', 'Agent is investigating…', 'Agent is investigating…');
  }
  // The run is queued for a machine that is gone: say so (never "Coding"); after a longer wait the owner can move it to GitHub.
  if (t.machineOffline && ['queued', 'working', 'pr_open', 'preview_ready', 'failed', 'no_changes', 'prod_skipped'].includes(t.state)) {
    const why = machineWaitLabel(t.machineOffline.name);
    return t.machineOffline.long
      ? make('blocked', `tap ${RUN_ON_GITHUB_ACTION.label}, or wait for ${t.machineOffline.name} to come back`, why, why)
      : make('awaiting', `nothing, it starts when ${t.machineOffline.name} is back`, why);
  }
  // A run in progress is In progress right away, whatever the earlier round left behind (a failure,
  // a manual step, a conflict): it returns to the owner's list only when the run ends.
  if (t.runActive && ['queued', 'working', 'pr_open', 'preview_ready', 'failed', 'no_changes', 'prod_skipped'].includes(t.state)) {
    return make('working', t.conflicts ? 'nothing, OpenPocket is fixing conflicts' : 'nothing, Claude is working on a follow-up');
  }
  // Waiting on a fixing task is Awaiting, not Needs action: nothing for the owner to do until it ships.
  if (t.state === 'merged' && t.goesLiveWith && t.prodState !== 'live') {
    return make('awaiting', 'nothing, it goes live by itself when the fix is live', `Goes live with #${t.goesLiveWith}`);
  }
  // Set and forget: a next step that handles itself is Awaiting with its reason, never Needs action.
  if (t.autoWait && !['merged', 'closed', 'backlog', 'stopped'].includes(t.state)) {
    return make('awaiting', 'nothing, it carries on by itself', t.autoWait);
  }
  // Sending it back to the coding session can't help: only the owner can do this.
  if (t.manual) {
    return make('manual', 'do it, then tap Done', t.manual, `Do it: ${short(t.manual)}`);
  }
  // The failure is something only the owner can fix: never offer "Send back to fix".
  const f = t.failure ?? null;
  const own = (k: Failure['kind']) => (f && f.kind === k ? f : null);
  if (f?.category === 'owner' && t.state !== 'closed' && t.prodState !== 'live') {
    return make('manual', failureNext(f), failureLine(f), `Do it: ${short(failureLine(f))}`, f.runUrl || null);
  }
  switch (t.state) {
    // Parked on other tasks: never started silently when one can't be met.
    // Saved for later: not started, and nothing starts it but the owner.
    case 'backlog': {
      if (t.parked) return make('backlog', 'bring it back when you are ready; it returns to where it was', t.backlogReason ? `Parked: ${t.backlogReason}` : 'Parked in the backlog');
      const on = depsText(t.dependsOn ?? []);
      return make('backlog', 'start it when you are ready, or edit or close it', on ? `Will wait for ${on} once started` : null);
    }
    // A2b: built on the owner's computer; nothing is reminded or cancelled, it waits for the push.
    case 'awaiting_push':
      return make('push', 'run the prompt in Claude Code on your computer, then push the branch (OpenPocket opens the pull request)', `Run this prompt in Claude Code on your computer, then push the branch`);
    case 'awaiting': {
      if (t.sendAfter?.length) return make('awaiting', `nothing, the follow-up goes out by itself when they are ${t.afterMerged ? 'merged' : 'live'}; cancel it to decide again`, `Follow-up waits for ${t.sendAfter.map((i) => `#${i}`).join(', ')}${t.afterMerged ? ' to be merged' : ''}`);
      if (t.deployAfter?.length) return make('awaiting', `nothing, it deploys to prod by itself when they are ${t.afterMerged ? 'merged' : 'live'}; cancel it to decide again`, `Deploys after ${t.deployAfter.map((i) => `#${i}`).join(', ')}${t.afterMerged ? ' is merged' : ''}`);
      const on = depsText(t.dependsOn ?? []);
      if (t.depBlock) return make('blocked', t.scheduled ? 'run it now, change what it waits for, or remove the schedule' : 'start it anyway, change what it waits for, or close it', t.depBlock, t.depBlock);
      if (t.scheduled) return make('awaiting', 'nothing, it gets a follow-up by itself when its dependencies are met', on ? `Waiting for ${on}` : null);
      return make('awaiting', 'nothing, it starts by itself when its dependencies are met', on ? (t.dependsOn ?? []).some((d) => d.project) ? `Waits for ${on}` : on : null);
    }
    // Live only after a real, successful prod deploy of a commit containing the merge.
    case 'prod_queued':
      // OP #579: approved while the full tests run: Checking, then it goes live by itself.
      if (t.checks === 'running') return make('queued_prod', 'nothing, it goes live by itself when the full tests pass', 'Full tests running, then it goes live', null);
      return make('queued_prod', 'nothing, it is waiting for its prod batch', t.queuedAfter ? `Queued to go live, after #${t.queuedAfter}` : 'Queued to go live, waiting for its batch', null);
    case 'prod_skipped':
      return fix(firstLine(t.lastNote) ?? 'Left out of the prod batch', null, 'task', true);
    case 'merged':
      // Merged is not live: only a finished, successful production deploy of the merge commit is.
      // A recorded database wait is real action even if prod_state was not set to 'schema'.
      if (t.schemaWait && t.prodState !== 'live') return make('deploying', 'approve the database change (button, or say "approve the database change")', null, 'Waiting for database change', t.prodRunUrl ?? null);
      switch (t.prodState) {
        case 'live':
          return make('live', 'nothing, it is in production');
        case 'approval':
          return make('deploying', 'approve the production deploy in GitHub', null, 'Waiting for GitHub approval', t.prodRunUrl ?? null);
        case 'schema':
          return make('deploying', 'approve the database change (button, or say "approve the database change")', null, 'Waiting for database change', t.prodRunUrl ?? null);
        case 'failed':
        {
          // Back to Needs action with where it stopped and the run to open; follow-ups waiting on it stay waiting.
          const d = own('deploy');
          const s = fix('The production deploy failed', d, 'prod_deploy');
          const at = d?.step ? `Deploy failed at: ${d.step}` : 'Deploy failed';
          return { ...s, reason: s.reason ? `${at}. ${s.reason}` : at, link: s.link ?? t.prodRunUrl ?? null };
        }
        case 'checking':
          // OP #612: the production run is still in its check job (tests). Checking, not Going live; the deploy job comes after.
          return { ...make('working', 'nothing, the tests run first, then it deploys; it is Live only when the deploy run reports success', null, null, t.prodRunUrl ?? null), label: 'Checking' };
        default:
          // Not Live until the deploy run reports success: Going live, with the run to open.
          return make('deploying', 'nothing, production is deploying; it is Live only when the deploy run reports success', 'Deploy running', null, t.prodRunUrl ?? null);
      }
    case 'on_staging':
      if (t.schemaWait === 'staging') return make('staging', 'approve the database change (button, or say "approve the database change")', null, 'Waiting for database change');
      // The staging pipeline is still running: nothing for the owner yet, so it is in To staging, not Needs action.
      if (t.checks === 'running' || t.previewDeploy === 'running') return make('staging', 'nothing, it is going to staging', null, null);
      return make('staging', 'try it on staging, then approve it going live', null, 'Awaiting approval: staging → prod');
    case 'stopped':
      return make('paused', t.runActive ? 'nothing, it is finishing up' : 'continue it (with or without a note), close it or archive it');
    case 'closed':
      if (t.codeChanged === false && !t.previewUrl) return make('done', 'nothing, the findings were read');
      return make('closed', 'send a follow-up to carry on, or leave it', 'Pull request closed without merging');
    case 'no_changes':
      if (f?.repeat) return fix(firstLine(t.lastNote) ?? 'Same failure again', f);
      return make('nothing', 'send a follow-up with more detail, or leave it', firstLine(t.summary) ?? firstLine(t.lastNote));
    case 'failed':
      return fix(firstLine(t.lastNote) ?? 'The run failed', own('run'));
    case 'queued':
    case 'working':
      // No live run behind it any more (it ended, failed or was cancelled with no report): not "Working".
      return make('blocked', 'open the task, then send it back with a note or close it', 'The run ended without a result', 'The run ended without a result');
  }
  // An open pull request (pr_open, preview_ready), or an unknown state.
  if (t.runActive) {
    return make('working', t.conflicts ? 'nothing, OpenPocket is fixing conflicts' : 'nothing, Claude is working on a follow-up');
  }
  if (t.conflicts) return fix('Merge conflicts with main', own('conflict'), 'task', true);
  if (t.previewDeploy === 'cancelled') return fix('Cancelled with no newer deploy, re-run it', null, 'task', true);
  if (t.previewDeploy === 'failed') return fix('Preview deploy failed', own('preview'));
  if (t.checks === 'failed') {
    return fix(t.checksDetail ? `Checks failing: ${t.checksDetail}` : 'Checks failed', own('checks'), 'task', true);
  }
  if (t.checks === 'running') return make('working', 'nothing, checks are running; if you approve now, tests running, deploy waits');
  // Ready only once the preview of the latest commit is really up.
  if (t.previewDeploy === 'running' && t.needsPreview !== false) return make('working', 'nothing, the preview is deploying');
  // OP #534: a preview task whose preview is from an older commit is not Ready, whatever the checks say.
  if ((t.state === 'preview_ready' || t.state === 'pr_open') && previewStale(t)) {
    if (!t.checks || !t.previewDeploy) return make('working', 'nothing, the preview of the latest commit is being built');
    return make('nopreview', 're-run the preview so it shows the latest commit', 'the preview shows an older version', 'No preview yet: the preview shows an older version');
  }
  // A planning task has no preview: the plan document and its open questions are what is reviewed.
  if (t.taskType === 'planning' && (t.state === 'preview_ready' || t.state === 'pr_open')) return planStatus(t);
  // A diagnosis has no preview either: the findings document is what is read.
  if (t.taskType === 'diagnosis' && (t.state === 'preview_ready' || t.state === 'pr_open')) return diagnosisStatus(t);
  // A deploy the owner asked for that did not start: say so, not "Awaiting approval: deploy".
  if ((t.state === 'preview_ready' || t.state === 'pr_open') && t.lastNote?.startsWith(DEPLOY_NOT_STARTED)) {
    return { ...make('ready', 'read the reason, fix it, then approve again', firstLine(t.lastNote.slice(DEPLOY_NOT_STARTED.length).trim()), 'Going live did not start'), stage: 'Review' };
  }
  const approve = 'Awaiting approval';
  // CAD projects: the preview is always something to look at (renders, 3D viewer), never code.
  if (t.previewKind === 'cad' && !t.previewUrl && (t.state === 'preview_ready' || t.state === 'pr_open')) {
    if (t.hasModels || t.hasImages) return { ...make('ready', 'look at the renders and the 3D model, then approve', null, 'Awaiting approval: review the renders'), stage: 'Review' };
    const n = noPreview('cad');
    return make('nopreview', n.next, n.reason, `No preview yet: ${n.reason}`);
  }
  // A CAD change with no app to preview: the 3D viewer is the one thing to open.
  if (!t.previewUrl && t.hasModels && (t.state === 'preview_ready' || t.state === 'pr_open') && (t.noPreviewHost || t.codeChanged === false || t.changeType === 'repo' || t.changeType === 'pipeline')) {
    return { ...make('ready', 'review the 3D model, then approve', null, 'Awaiting approval: review the 3D model'), stage: 'Review' };
  }
  // Nothing visual changed: no preview is built, and Ready comes from the checks alone.
  // Never says "try the preview": it says approve or merge.
  if (t.needsPreview === false && t.checks === 'passed' && (t.state === 'preview_ready' || t.state === 'pr_open') && t.changeType !== 'database') {
    const mergeOnly = t.noPipeline || t.changeType === 'repo' || t.changeType === 'pipeline';
    return { ...make('ready', 'read the note of what changed, then approve', 'Nothing visual changed, so no preview was built', mergeOnly ? 'Awaiting approval' : approve), stage: 'Review' };
  }
  // Nothing to deploy to a server (docs only, or no preview workflow): the "preview" is the
  // changed files on GitHub. Ready as soon as the work is done and checks pass.
  // A preview link that exists but shows nothing new (docs or repo-only, workflows) counts as no preview.
  const open = t.state === 'preview_ready' || t.state === 'pr_open';
  const nothingToPreview = t.noPreviewHost || t.codeChanged === false || t.changeType === 'repo' || t.changeType === 'pipeline';
  if (open && nothingToPreview && t.changeType !== 'app' && t.changeType !== 'database') {
    const mergeOnly = t.noPipeline || t.changeType === 'repo' || t.changeType === 'pipeline';
    return { ...make('ready', 'read the note of what changed, then approve', null, mergeOnly ? 'Awaiting approval' : approve), stage: 'Review' };
  }
  // OP #666: the owner explicitly chose to approve without a preview (it could not start): the normal approve, nothing to try.
  if (!t.previewUrl && t.approveWithoutPreview && (t.state === 'preview_ready' || t.state === 'pr_open') && t.checks !== 'failed') {
    return { ...make('ready', 'read the note of what changed, then approve', 'You chose to approve without a preview', approve), stage: 'Review' };
  }
  // Never Ready for you without a link to check the work: say why there is none and what to do.
  if (t.previewUrl) return make('ready', 'try the preview, then approve', null, approve);
  if (t.state === 'preview_ready' || t.state === 'pr_open') {
    if (t.hostNote) return make('nopreview', 'wait for the preview to start, then try it', t.hostNote, `No preview yet: ${t.hostNote}`);
    const n = noPreview(t.previewKind);
    const st = make('nopreview', n.next, n.reason, `No preview yet: ${n.reason}`);
    // Checks passed: the work is reviewable from the PR's files and can be deployed, so it is not stuck.
    return t.checks === 'passed' ? { ...st, stage: 'Review' } : st;
  }
  // Never leave a task off the board: an unrecognised state is shown under Needs action.
  if (t.state !== 'pr_open' && t.state !== 'preview_ready') {
    return make('blocked', 'open the task and check what state it is in', `Unknown state: ${t.state}`, `Unknown state: ${t.state}`);
  }
  return make('working', 'nothing, OpenPocket is on it');
}

// One next action for a diagnosis: read the findings. Never ready to deploy, never "No preview yet".
export function diagnosisStatus(t: Pick<StatusInput, 'diagnosisConfidence' | 'diagnosisFixes'>): TaskStatus {
  return make('diagnosis', diagnosisNext(t.diagnosisConfidence ?? null, t.diagnosisFixes ?? 0), null, 'Awaiting you: read the findings');
}

// One next action for a planning task, from how many open questions are answered.
export function planStatus(t: Pick<StatusInput, 'planAnswered' | 'planTotal'>): TaskStatus {
  const total = t.planTotal ?? null;
  const done = t.planAnswered ?? 0;
  if (total === null) return make('plan', 'read the plan, then approve it or send it back with a note', null, 'Awaiting you: read the plan');
  if (total === 0) return make('plan', 'read the plan, then approve it or turn it into change tasks', null, 'Awaiting you: review the plan');
  if (done < total) {
    const left = total - done;
    return make('plan', `answer the open questions (${done} of ${total} answered)`, null, `Awaiting you: answer ${left} open question${left === 1 ? '' : 's'}`);
  }
  return make('plan', 'turn the plan into change tasks, or merge the plan as is', null, 'Awaiting you: turn the plan into tasks or merge it');
}

// Why a project's task has no preview link, and what the owner does about it.
export function noPreview(kind: string | null | undefined): { reason: string; next: string } {
  switch (kind) {
    case 'firebase':
      return {
        reason: 'no Firebase Hosting preview channel link was posted on the pull request',
        next: 'set up Firebase Hosting preview channels for the repo (firebase init hosting:github), then re-run the PR checks; the pull request is the fallback',
      };
    case 'cad':
      return {
        reason: 'the run did not produce any renders (PNG views) or a 3D model of the parts',
        next: 'send it back and ask for the renders and the 3D model; code is never offered as the preview',
      };
    case 'static':
      return {
        reason: 'this static site has no preview host',
        next: 'add the static preview workflow (templates/static-preview.yml) to the repo, then re-run the PR checks; the pull request and changed files are the fallback',
      };
    default:
      return {
        reason: 'the preview deploy has not reported a link',
        next: 'wait for it or re-run the preview deploy; if the app has no preview workflow, set the project preview type; the pull request is the fallback',
      };
  }
}

export const ARCHIVE_DAYS = 7;

// Finished and quiet for a week: out of the way of the main list.
export function isArchived(status: TaskStatus, updatedAt: string, now = Date.now()): boolean {
  return (
    // A closed PR is a known, finished state: never on the owner's list (it is archived with a reason).
    status.key === 'done' || status.key === 'closed' ||
    ((status.key === 'live' || status.key === 'nothing') &&
      now - Date.parse(updatedAt) > ARCHIVE_DAYS * 86_400_000)
  );
}

// One spoken sentence: "Ready for you. Next: try the preview, then deploy."
export function spoken(s: TaskStatus): string {
  const label = s.label.replace('…', '');
  const lead = s.waiting ? `${s.stage}. ${s.waiting.replace('→', 'to')}` : `${label}${s.reason ? `: ${s.reason}` : ''}`;
  const now = s.activity && s.activity.key !== 'agent' && !lead.includes(s.activity.label) ? ` Now: ${s.activity.label}.` : '';
  return `${lead}.${now} Next: ${s.next}.`;
}

// A preview on a Cloud Run service shared by every task, not one per PR
// (per-PR services are named <app>-pr-<number>, OpenPocket's <app>-preview-<task>).
export function isSharedPreview(url: string | null): boolean {
  if (!url) return false;
  try {
    return !/-(pr|preview)-\d+(-|\.|$)/.test(new URL(url).hostname);
  } catch {
    return true;
  }
}

// Why a task can't be closed, or null when it can.
export function closeBlocker(task: { state: string; status: TaskStatus }, pr: { merged: boolean } | null): string | null {
  if (task.state === 'closed') return 'That task is already closed.';
  if (task.status.key === 'live' || task.state === 'merged') return 'That task is already live, so there is nothing to close.';
  if (pr?.merged) return 'That pull request is already merged, so it cannot be closed.';
  return null;
}

// Why a task can't be archived, or null when it can. Any stage may be filed
// away (failed, needs fixing, closed, live) as long as nothing is running.
export function archiveBlocker(task: { status: TaskStatus; runActive: boolean; state?: string; followups?: unknown[] }): string | null {
  if (task.runActive || task.state === 'queued' || task.state === 'working' || task.status.key === 'working') {
    return 'It is still running (a coding run or checks), so it cannot be archived yet. Stop it first, or wait for it to finish.';
  }
  if (task.followups?.length) return 'It has follow-ups queued, so it cannot be archived yet. Stop it to drop them, or wait for them to run.';
  if (task.status.key === 'deploying') return 'A deploy is in progress, so it cannot be archived yet. Wait for it to finish.';
  return null;
}

export const CLOSED_UNMERGED_REASON = 'PR closed without merging';

// A task whose PR was closed without merging, nothing running or queued, not yet filed away or kept by hand.
export function shouldAutoArchiveClosed(t: { state: string; runActive: boolean; archiveOverride: 'archived' | 'active' | null; followups?: unknown[] }): boolean {
  return t.state === 'closed' && !t.runActive && !t.followups?.length && t.archiveOverride === null;
}

export const MERGED_NOT_LIVE =
  "This task's changes are merged but not live in production yet. Archive anyway?";

// Merged into main but no successful production deploy of its commit yet.
export function mergedNotLive(task: { state: string; prodState?: string | null }): boolean {
  return task.state === 'merged' && task.prodState !== 'live';
}

// Archived by hand, or automatically (see isArchived). Archived tasks keep
// their real stage but send no notifications.
export function isTaskArchived(task: { archiveOverride: 'archived' | 'active' | null; status: TaskStatus; updatedAt: string }, now = Date.now()): boolean {
  if (task.archiveOverride === 'archived') return true;
  if (task.archiveOverride === 'active') return false;
  return isArchived(task.status, task.updatedAt, now);
}

// The PR is merged or closed: the app's preview-cleanup job has deleted (or is
// deleting) the preview service, so its link would only say "can't be found".
export const previewGone = (state: string): boolean => state === 'merged' || state === 'closed';

// Mark as live only touches OpenPocket's record, so a merged task is exactly what it is for.
export function markLiveBlocker(t: { state: string; prodState: string | null }): string | null {
  if (t.state !== 'merged') return 'Only a merged task can be marked live.';
  if (t.prodState === 'live') return 'It is already live.';
  return null;
}

// The board group a task sits in. One rule for the web tabs and the MCP listing: In progress is only a live run
// or running checks; Awaiting, Backlog and Queued/Deploying for prod have their own groups; owner action is Needs action.
export type BoardGroup = 'Needs action' | 'In progress' | 'Going live' | 'Awaiting' | 'Paused' | 'Live' | 'Closed' | 'Backlog';
export function boardGroup(s: TaskStatus, t?: { state?: string; archiveOverride?: string | null }): BoardGroup {
  // OP #775: a closed or archived task is out of every active list, whatever its last status said.
  if (t && (t.state === 'closed' || t.archiveOverride === 'archived') && t.state !== 'merged') return 'Closed';
  switch (s.key) {
    case 'closed': case 'done': return 'Closed';
    case 'awaiting': return 'Awaiting';
    case 'backlog': return 'Backlog'; // not started (OP #775): belongs to the Backlog, back in Needs action only once started
    case 'paused': return 'Paused';
    case 'working': return s.waiting === null ? 'In progress' : 'Needs action';
    case 'live': case 'staging': return s.waiting !== null ? 'Needs action' : 'Live';
    case 'queued_prod': case 'deploying': return s.waiting === null ? 'Going live' : 'Needs action';
    default: return 'Needs action';
  }
}


// --- Card chips (task 540): the one place that decides what a board card or list row shows besides its title. ---
// A card shows only where it runs, the ticket type and link chips. No stage chip (the column says it), no status
// sentence, and risk only when the owner has to decide. Rule: no link, no chip. The type chip is not a link.
export type BoardStage = 'waiting' | 'infeature' | 'coding' | 'checking' | 'previewing' | 'staging' | 'deploying' | 'awaiting' | 'paused' | 'live';

export interface CardChip {
  key: 'where' | 'type' | 'flag' | 'preview' | 'review' | 'risk';
  label: string;
  // null = not a link.
  href: string | null;
  // The where chip is internal when it opens OpenPocket's own agent log (same tab rules as other app links).
  internal?: boolean;
}

export interface ChipInput {
  stage: BoardStage | null;
  // The owner's machine by name, or null/"GitHub" when the coding run is on GitHub Actions.
  runsOn: string | null;
  // OP #774: set when that machine is offline, asleep or disabled: "Waiting: Demo Mac offline" instead of looking like coding.
  runsOnWaiting?: string | null;
  // OpenPocket's run log for a machine run (null when there is none).
  agentLogUrl: string | null;
  // The GitHub Actions run (coding run, checks, preview or deploy), when known.
  actionsUrl: string | null;
  kindLabel: string | null;
  // A preview URL that is really clickable (a visual task whose preview is up), else null.
  previewUrl: string | null;
  prUrl: string | null;
  reviewUrl: string | null;
  // Set only when the owner has to decide on it (Needs action, approving): "Risk 0.82 high".
  risk: string | null;
  // The kind flags (Database, Code, Workflow) and the risk level, shown on every card (plan #366 T3).
  flags?: string[];
  riskLevel?: string | null;
}

export function cardChips(i: ChipInput): CardChip[] {
  const out: CardChip[] = [];
  const s = i.stage;
  if (s === 'coding') {
    const mac = i.runsOn && i.runsOn !== 'GitHub' ? i.runsOn : null;
    out.push(mac && i.runsOnWaiting
      ? { key: 'where', label: i.runsOnWaiting, href: i.agentLogUrl, internal: true }
      : mac
      ? { key: 'where', label: `Agent: ${mac}`, href: i.agentLogUrl, internal: true }
      : { key: 'where', label: 'Agent: GitHub', href: i.actionsUrl });
  } else if (s === 'checking' || s === 'previewing' || s === 'staging' || s === 'deploying') {
    out.push({ key: 'where', label: 'GitHub', href: i.actionsUrl });
  } else {
    // Every other task still says where its work happens: the machine by name, else GitHub.
    out.push({ key: 'where', label: i.runsOn || 'GitHub', href: null });
  }
  if (i.kindLabel) out.push({ key: 'type', label: i.kindLabel, href: null });
  if (i.previewUrl) out.push({ key: 'preview', label: 'Preview', href: i.previewUrl });
  const review = i.reviewUrl || i.prUrl;
  if (review && s !== 'coding' && s !== 'awaiting') out.push({ key: 'review', label: 'Review', href: review });
  for (const f of i.flags ?? []) if (f !== i.kindLabel) out.push({ key: 'flag', label: f, href: null });
  // The scored risk shows when the owner has to decide on it; every other card still shows its level.
  const risk = i.risk ?? i.riskLevel ?? null;
  if (risk) out.push({ key: 'risk', label: risk, href: null });
  return out;
}

// OP #679: why a version has no preview database, in plain words. The one place that words these; the web app only shows them
// (apps/web/src/tasks.ts), the agent's own text for a missing Postgres is kept equal by a test.
export const POSTGRES_INSTALL = 'brew install postgresql@16';
export type PreviewDatabaseReasonInput =
  | { kind: 'postgres_missing'; machine: string }
  // A GitHub or Cloud preview of a project whose database needs a machine (no Neon, no server): never a failure.
  | { kind: 'no_database_here' }
  // The answer to "set up a database?" for a project that has no Vercel/Neon: the machine makes one.
  | { kind: 'local_database' };
export function previewDatabaseReason(r: PreviewDatabaseReasonInput): string {
  switch (r.kind) {
    case 'postgres_missing': return `Postgres is not installed on ${r.machine}. Install it once with: ${POSTGRES_INSTALL}`;
    case 'no_database_here': return 'No preview database here, use the machine preview.';
    case 'local_database': return 'Previews on your machine use a local database, nothing to set up.';
  }
}
