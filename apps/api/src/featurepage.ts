// The merged feature page (OP #684, sketch "Feature page: merged"): every word and every switch the page needs beyond the task table.
// Pure rules. The screen only reads what these return; featureapi.ts feeds them facts from the database and GitHub.
import { pathsOverlap } from './conflictengine.js';
import type { ReleaseState } from './releases.js';
import { checksView, pickChecks, type FeatureChecksView, type RunFact } from './featurechecks.js';

/** What the feature is doing on its way out, from `releases.state` + `releases.prod_state` + the queue. null = nothing to say (Building, Live). */
export type GoingOutKind = 'checking' | 'waiting' | 'deploying' | 'failed';
export type GoingOutAction = 'open_run' | 'open_feature' | 'stop_checks' | 'stop_deploy' | 'open_logs' | 'retry_deploy';

export interface GoingOutFacts {
  state: ReleaseState;
  prodState: string | null;
  /** The owner asked it to go out (it is approved) and it has not started yet. */
  requested: boolean;
  /** Another feature of the project that goes out first (deploying now, or asked earlier and waiting). */
  ahead: { id: number; number: number; title: string } | null;
  /** When the production deploy started (ISO), for "started 09:33 · running 2 min". */
  startedAt: string | null;
  now: number;
  /** The plain reason the deploy failed (failure.ts), when known. */
  failure: string | null;
  /** GitHub run page of the checks or the deploy, when known. */
  runUrl: string | null;
  /** Names of checks still running, for "running checks". */
  pendingChecks: string[];
  /** OP #778: the feature went out and its deploy failed; it is back in Building but still says so, with Retry deploy. */
  deployFailed?: boolean;
}

export interface GoingOutBox {
  kind: GoingOutKind;
  /** Dot colour: amber while GitHub works, none while it waits, red when it failed. */
  dot: 'amber' | 'none' | 'red';
  title: string;
  text: string;
  failure: string | null;
  actions: GoingOutAction[];
  blockedBy: { id: number; number: number; title: string } | null;
  runUrl: string | null;
}

const minutes = (from: string | null, now: number): number | null => {
  const t = from ? Date.parse(from) : NaN;
  return Number.isFinite(t) && now >= t ? Math.max(0, Math.round((now - t) / 60_000)) : null;
};
const clock = (iso: string | null): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}` : '';
};
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

/** The one status box inside the Live step. Checking and deploying carry a Stop button; failed carries Retry deploy; waiting says who goes first. */
export function goingOutBox(f: GoingOutFacts): GoingOutBox | null {
  const run = (a: GoingOutAction): GoingOutAction[] => (f.runUrl ? [a] : []);
  if (f.state === 'open' && f.requested && f.prodState === 'checking') {
    const what = f.pendingChecks.length ? `Running ${f.pendingChecks.slice(0, 3).join(', ')}.` : 'Full run on the feature: tests, preview build.';
    return { kind: 'checking', dot: 'amber', title: 'GitHub · running checks', text: what, failure: null, actions: [...run('open_run'), 'stop_checks'], blockedBy: null, runUrl: f.runUrl };
  }
  if (f.state === 'open' && f.requested && f.ahead) {
    return { kind: 'waiting', dot: 'none', title: 'Waiting its turn', text: `Feature #${f.ahead.number} ${f.ahead.title} is going out first. This one starts when it is live.`, failure: null, actions: ['open_feature'], blockedBy: f.ahead, runUrl: null };
  }
  if ((f.state === 'going_out' || (f.deployFailed && f.state === 'open')) && f.prodState === 'failed') {
    const m = minutes(f.startedAt, f.now);
    const when = [f.startedAt ? `Started ${clock(f.startedAt)}` : null, m !== null ? `failed after ${plural(m, 'min')}` : 'failed'].filter(Boolean).join(' · ');
    return { kind: 'failed', dot: 'red', title: 'GitHub · production deploy failed', text: `${when}.`, failure: `${f.failure ?? 'The deploy failed. Open the logs to see why.'} Production is still running the previous version.`, actions: [...run('open_logs'), 'retry_deploy'], blockedBy: null, runUrl: f.runUrl };
  }
  if (f.state === 'going_out' && f.prodState !== 'live') {
    const m = minutes(f.startedAt, f.now);
    const wait = f.prodState === 'approval' ? 'Waiting for the approval on GitHub (the production environment).' : null;
    const text = wait ?? `Production deploy${f.startedAt ? ` started ${clock(f.startedAt)}` : ' started'}${m !== null ? ` · running ${plural(m, 'min')}` : ''}.`;
    return { kind: 'deploying', dot: 'amber', title: 'GitHub · deploying now', text, failure: null, actions: [...run('open_run'), 'stop_deploy'], blockedBy: null, runUrl: f.runUrl };
  }
  return null;
}

/** The header pill: the stage while building, then what is happening on the way out. */
export function headerPill(stageLabel: string, box: GoingOutBox | null, state: ReleaseState): { label: string; tone: 'accent' | 'amber' | 'red' | 'plain' } {
  if (box?.kind === 'checking') return { label: 'Checking', tone: 'amber' };
  if (box?.kind === 'waiting') return { label: `Waiting for #${box.blockedBy!.number}`, tone: 'amber' };
  if (box?.kind === 'deploying') return { label: 'Going out', tone: 'amber' };
  if (box?.kind === 'failed') return { label: 'Deploy failed', tone: 'red' };
  return { label: stageLabel, tone: state === 'open' ? 'accent' : 'plain' };
}

// ---- Delete feature ---------------------------------------------------------------------------------------------------

export interface DeleteGate { allowed: boolean; why: string }

/** Delete is one button at a time: enabled for an empty open feature, otherwise disabled with the reason. Any open task blocks it, even a rejected or taken-out one; closed and archived tasks do not (`taskCount` counts open ones). */
export function deleteGate(f: { state: ReleaseState; taskCount: number }): DeleteGate {
  if (f.state === 'going_out') return { allowed: false, why: 'Delete is blocked while the feature is going out.' };
  if (f.state !== 'open') return { allowed: false, why: `Delete is blocked: the feature is ${f.state}. Its history stays.` };
  if (f.taskCount > 0) return { allowed: false, why: `Delete is blocked while the feature has ${plural(f.taskCount, 'task')}. Move them to another feature first.` };
  return { allowed: true, why: 'Asks you to confirm first. Nothing else changes.' };
}

// ---- Release queue ----------------------------------------------------------------------------------------------------

export interface QueueFeature {
  id: number; number: number; title: string; state: ReleaseState; prodState: string | null;
  goingOutAt: string | null; goOutRequestedAt: string | null; deploySha: string | null; createdAt: string;
}
export interface QueueRow {
  position: number | null; id: number; number: number; title: string; mine: boolean; note: string;
  pill: { label: string; tone: 'amber' | 'red' | 'plain' } | null; automatic: boolean;
}
export interface QueueView {
  rows: QueueRow[];
  /** Short line under a failed first row. */
  failedNote: string | null;
  /** Whether "Go first" is offered on this feature's row. */
  canGoFirst: boolean;
}

/** Features going out in order: the one deploying (or failed), then those asked to go out in request order, then this feature when it has not been asked yet, then the latest live one. */
export function releaseQueue(all: QueueFeature[], thisId: number, now = Date.now()): QueueView {
  const t = (iso: string | null, d = 0): number => (iso ? Date.parse(iso) : d);
  const out = all.filter((x) => x.state === 'going_out' && x.prodState !== 'live').sort((a, b) => t(a.goingOutAt) - t(b.goingOutAt) || a.id - b.id);
  const asked = all.filter((x) => x.state === 'open' && x.goOutRequestedAt).sort((a, b) => t(a.goOutRequestedAt) - t(b.goOutRequestedAt) || a.id - b.id);
  const me = all.find((x) => x.id === thisId);
  const line = [...out, ...asked];
  const rows: QueueRow[] = [];
  const noteOf = (x: QueueFeature, idx: number): { note: string; pill: QueueRow['pill'] } => {
    if (x.state === 'going_out') return x.prodState === 'failed' ? { note: 'deploy failed', pill: { label: 'Failed', tone: 'red' } } : { note: 'deploying now', pill: { label: 'Going out', tone: 'amber' } };
    if (x.prodState === 'checking') return { note: 'checking on GitHub', pill: null };
    const first = line[0]!;
    return { note: idx === 0 ? 'starting' : `waiting for #${first.number}`, pill: null };
  };
  line.forEach((x, i) => { const n = noteOf(x, i); rows.push({ position: i + 1, id: x.id, number: x.number, title: x.title, mine: x.id === thisId, note: n.note, pill: n.pill, automatic: false }); });
  if (me && !line.some((x) => x.id === me.id) && me.state === 'open') rows.push({ position: line.length + 1, id: me.id, number: me.number, title: me.title, mine: true, note: 'not approved yet', pill: null, automatic: false });
  const live = all.filter((x) => x.state === 'live').sort((a, b) => t(b.createdAt) - t(a.createdAt) || b.id - a.id)[0];
  if (live) rows.push({ position: null, id: live.id, number: live.number, title: live.title, mine: live.id === thisId, note: 'went live', pill: { label: 'Live', tone: 'plain' }, automatic: false });
  const idx = rows.findIndex((r) => r.mine && r.position !== null);
  const head = rows[0];
  void now;
  return {
    rows,
    failedNote: head && head.pill?.tone === 'red' ? `The queue waits until this deploy is live or retried.` : null,
    // Go first only makes sense for an open feature that is not already first.
    canGoFirst: Boolean(me && me.state === 'open' && idx > 0),
  };
}

/** The files this feature changes that a feature ahead of it also changes: the "Go first" warning. */
export function goFirstOverlap(mine: string[], ahead: { number: number; files: string[] }[]): { numbers: number[]; files: string[] } {
  const numbers: number[] = [];
  const files = new Set<string>();
  for (const a of ahead) {
    const shared = mine.filter((m) => a.files.some((f) => pathsOverlap(m, f)));
    if (shared.length) { numbers.push(a.number); shared.forEach((s) => files.add(s)); }
  }
  return { numbers, files: [...files].sort() };
}

/** "Going first puts #21 ahead of #22. Both change a.ts, so one may need a merge fix." */
export function goFirstWarning(me: number, overlap: { numbers: number[]; files: string[] }, aheadNumbers: number[]): string {
  const names = aheadNumbers.map((n) => `#${n}`).join(', ');
  const base = `Going first puts #${me} ahead of ${names}.`;
  if (!overlap.numbers.length) return `${base} They change different files.`;
  const f = overlap.files.slice(0, 2).join(', ') + (overlap.files.length > 2 ? ` and ${overlap.files.length - 2} more` : '');
  return `${base} Both change ${f}, so one may need a merge fix.`;
}

/** The request time that puts a feature in front of everything already asked: one millisecond before the earliest. */
export function frontOfQueue(asked: (string | null)[], now: number): Date {
  const times = asked.map((a) => (a ? Date.parse(a) : NaN)).filter((n) => Number.isFinite(n));
  return new Date(times.length ? Math.min(...times) - 1 : now);
}

// OP #740: the Approve button looks ready only when the feature's checks passed. One rule, read by the API and drawn by the web.
export type ChecksState = 'running' | 'passed' | 'failed' | 'none';


/** The feature branch's checks from its GitHub runs (the rule lives in featurechecks.ts, OP #744). */
export function checksStateOf(runs: RunFact[] | null): { state: ChecksState; url: string | null } {
  const { state, run } = pickChecks(runs);
  return { state, url: run?.url ?? null };
}

export interface ApproveButton {
  label: string;
  /** primary = plain blue, quiet = approve ahead (queued until checks pass), none = disabled. */
  look: 'primary' | 'quiet' | 'disabled';
  disabled: boolean;
  /** The checks next to the button: running, passed, failed (or none reported). */
  checks: ChecksState;
  checksText: string | null;
  checksUrl: string | null;
  /** Red note under the button, only when the checks failed. */
  note: string | null;
}

/** `held` is the existing "tasks still waiting" message: the button stays as it is today for that case. */
export function approveButton(f: { label: string; held: string | null; checks: ChecksState; checksUrl: string | null }): ApproveButton {
  const base = { checks: f.checks, checksUrl: f.checksUrl, note: null as string | null };
  if (f.held) return { ...base, label: f.label, look: 'disabled', disabled: true, checksText: null };
  if (f.checks === 'failed') return { ...base, label: f.label, look: 'disabled', disabled: true, checksText: 'Checks failed', note: 'Checks failed' };
  if (f.checks === 'running') return { ...base, label: 'Approve when checks pass', look: 'quiet', disabled: false, checksText: 'Checks running' };
  return { ...base, label: f.label, look: 'primary', disabled: false, checksText: f.checks === 'passed' ? 'Checks passed' : null };
}

// ---- OP #762: the feature's Approve button and its Checks line (same family as taskrules `approveDecision`) -------------------
// THE rule for the feature page's own Approve: shown only while it can actually be pressed. Building, checks allow it, not already
// approved (asked to go out), not checking, not waiting its turn, not going out, not merged into main. Every other state hides the
// button and says the state in words. The inputs are the release's own fields today; OP-722's derived state replaces `FeatureApprovalFacts`
// in this one function and nothing else changes.
export interface FeatureApprovalFacts {
  state: ReleaseState;
  prodState: string | null;
  /** The owner already asked it to go out (`goOutRequestedAt`). */
  requested: boolean;
  box: GoingOutBox | null;
}
export type FeatureApproval = { approvable: true; stateText: null } | { approvable: false; stateText: string };
export function featureApproval(f: FeatureApprovalFacts): FeatureApproval {
  if (f.state === 'live' || (f.state === 'going_out' && f.prodState === 'live')) return { approvable: false, stateText: 'Merged into main and live.' };
  if (f.state === 'going_out') return { approvable: false, stateText: f.box?.kind === 'failed' ? 'The deploy failed. Retry it from the box above.' : 'Going out now.' };
  if (f.state !== 'open') return { approvable: false, stateText: 'This feature is closed.' };
  if (f.box?.kind === 'checking' || f.prodState === 'checking') return { approvable: false, stateText: 'Approved. Checking: waiting for the feature branch’s checks. It goes out by itself when they pass.' };
  if (f.box?.kind === 'waiting') return { approvable: false, stateText: 'Approved. Waiting its turn to go out.' };
  if (f.requested) return { approvable: false, stateText: 'Approved. It goes out by itself.' };
  return { approvable: true, stateText: null };
}

/** The Checks line and the "running checks" box read the same facts: while the box says checks run, the line says Running. */
export function reconcileChecks(view: FeatureChecksView | null, box: GoingOutBox | null): FeatureChecksView | null {
  if (box?.kind === 'checking' && view && view.state !== 'running') return checksView('running', box.runUrl ?? view.url);
  return view;
}
