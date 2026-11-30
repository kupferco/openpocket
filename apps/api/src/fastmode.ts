// Fast mode (OP #557, plan #554 part 3): how many checks run between preview rounds, and what happens when the preview machine
// is offline. Pure: settings, kinds and states in, plain decisions out. Nothing here touches the database or the network.
//
// Decisions this file carries (owner's answers):
//  - `cheap` = typecheck, lint and tests of changed files, on the machine; `none` = nothing between rounds, a per-task choice
//    shown as a chip; `full` = today's behaviour (Q7);
//  - database and workflow tasks ignore fast mode and always run as `full` (Q7);
//  - the full run on the feature before staging or prod can never be turned off, whatever the mode (Q7);
//  - the machine offline in fast mode: never decided silently, the person picks "Use GitHub now" or "Wait for the machine" (Q8);
//  - autopilot never approves a `none` task (plan "Risks").
import type { ChecksMode } from './releases.js';

export const CHECKS_MODES: readonly ChecksMode[] = ['full', 'cheap', 'none'];
export const isChecksMode = (v: unknown): v is ChecksMode => typeof v === 'string' && (CHECKS_MODES as readonly string[]).includes(v);

/** Kinds that always run the full checks: exclusive and serial already (`serial.ts`). */
export const FULL_ONLY_KINDS = ['database', 'workflow'] as const;

export interface ChecksModeInput {
  /** The project setting (layered: org lock, project) already resolved. */
  project: ChecksMode;
  /** The per-task choice (`tasks.checks_choice`), if any. */
  choice: ChecksMode | null;
  /** The task's kind and the lesser kinds it also has (`kind.ts`). */
  kind: string | null;
  also?: string[];
  /** The setting is locked by the org: a task may not loosen it. */
  locked?: boolean;
  /** Is the project served by a preview host at all? Fast mode is only offered then (plan "Interaction with #475"). */
  hostServed: boolean;
}

export interface EffectiveChecks {
  mode: ChecksMode;
  /** Why the mode is not what was asked for, one plain sentence; null when it is. */
  note: string | null;
  /** The chip on the card and in History; null for `full`. */
  chip: string | null;
}

const RANK: Record<ChecksMode, number> = { full: 0, cheap: 1, none: 2 };

/** The mode a task's rounds run with. A task's choice beats the project's, unless the org locked it to something stricter. */
export function effectiveChecks(i: ChecksModeInput): EffectiveChecks {
  const full = (note: string | null): EffectiveChecks => ({ mode: 'full', note, chip: null });
  const heavy = [i.kind, ...(i.also ?? [])].find((k) => (FULL_ONLY_KINDS as readonly string[]).includes(String(k)));
  if (heavy) return full(`Fast mode is ignored: a ${heavy} task always runs the full checks.`);
  let mode: ChecksMode = i.choice ?? i.project;
  let note: string | null = null;
  // An org lock keeps a task from loosening the project's mode (never from tightening it).
  if (i.locked && i.choice && RANK[i.choice] > RANK[i.project]) {
    mode = i.project;
    note = 'Your organisation fixed how many checks run, so this choice was not used.';
  }
  if (mode !== 'full' && !i.hostServed) return full('Fast mode needs a preview machine for this project, so the full checks run.');
  return { mode, note, chip: mode === 'none' ? 'no checks' : mode === 'cheap' ? 'cheap checks' : null };
}

/** The full run on the feature (before staging and before prod) is not a mode: no setting and no choice turns it off. */
export function fullRunRequired(_env: 'staging' | 'prod', _mode: ChecksMode): true {
  return true;
}

/** The task's checks are enough to approve it into a feature: with `none` there is nothing to wait for. */
export const checksNeededToApprove = (mode: ChecksMode): boolean => mode !== 'none';

/** Autopilot never approves a task that ran no checks. */
export const autopilotMayApprove = (mode: ChecksMode): boolean => mode !== 'none';

// ---- What `cheap` runs on the machine ----------------------------------------------------------------------------------

export interface CheapStep { name: 'typecheck' | 'lint' | 'tests'; command: string }

const TEST_FILE = /(\.|\/)(test|spec)\.[cm]?[jt]sx?$|(^|\/)__tests__\//;
const CODE_FILE = /\.[cm]?[jt]sx?$/;

/**
 * The cheap checks for a round, from the repo's package scripts and the files the round changed: `typecheck` and `lint` when the
 * repo has them, and the tests next to the changed files (never the whole suite). No script, no step; never an invented command.
 */
export function cheapSteps(i: { scripts: Record<string, string>; changed: string[]; testRunner?: 'node' | 'vitest' | 'jest' | null }): CheapStep[] {
  const steps: CheapStep[] = [];
  if (i.scripts.typecheck) steps.push({ name: 'typecheck', command: 'npm run typecheck' });
  if (i.scripts.lint) steps.push({ name: 'lint', command: 'npm run lint' });
  const tests = testsFor(i.changed);
  if (tests.length && i.scripts.test) {
    const quoted = tests.map((t) => `'${t.replace(/'/g, `'\\''`)}'`).join(' ');
    const runner = i.testRunner ?? 'node';
    // Only runners that take file paths after `--` are used; others fall back to nothing rather than the whole suite.
    if (runner === 'vitest') steps.push({ name: 'tests', command: `npx vitest run ${quoted}` });
    else if (runner === 'jest') steps.push({ name: 'tests', command: `npx jest ${quoted}` });
    else steps.push({ name: 'tests', command: `node --import tsx --test ${quoted}` });
  }
  return steps;
}

/** Test files for the changed files: a changed test itself, or `<name>.test.<ext>` beside a changed source file. Deduplicated. */
export function testsFor(changed: string[]): string[] {
  const out = new Set<string>();
  for (const f of changed) {
    if (TEST_FILE.test(f)) { out.add(f); continue; }
    if (!CODE_FILE.test(f)) continue;
    const m = /^(.*)\.([cm]?[jt]sx?)$/.exec(f);
    if (!m) continue;
    // The test file is only named when it exists in the change set or by the repo's convention; the agent skips a missing one.
    out.add(`${m[1]}.test.${m[2]}`);
  }
  return [...out].sort();
}

// ---- The preview machine is offline in fast mode (Q8) ------------------------------------------------------------------

export type OfflineChoice = 'github' | 'wait';
export interface OfflineView {
  /** Fast mode applies to this task (mode is not `full`, project is served). */
  fast: boolean;
  hostOnline: boolean;
  /** The person's answer for this round, if given. */
  choice: OfflineChoice | null;
}
export type OfflineAction =
  | { action: 'proceed' }
  | { action: 'ask'; prompt: string; options: { id: OfflineChoice; label: string }[] }
  | { action: 'github' }
  | { action: 'wait'; note: string };

export const OFFLINE_PROMPT = 'The preview machine is offline. Use GitHub now (slower, costs Actions minutes) or wait for the machine?';
export const OFFLINE_OPTIONS: { id: OfflineChoice; label: string }[] = [
  { id: 'github', label: 'Use GitHub now' },
  { id: 'wait', label: 'Wait for the machine' },
];

/** What a fast-mode round does when the machine is (not) there. It never falls back silently: no answer means ask. */
export function offlineDecision(v: OfflineView): OfflineAction {
  if (!v.fast || v.hostOnline) return { action: 'proceed' };
  if (v.choice === 'github') return { action: 'github' };
  if (v.choice === 'wait') return { action: 'wait', note: 'Waiting for the preview machine to come back.' };
  return { action: 'ask', prompt: OFFLINE_PROMPT, options: OFFLINE_OPTIONS };
}

/** The answer belongs to one round: a new round (follow-up, steer) asks again. The sweep re-checks a waiting task. */
export function offlineChoiceStillValid(chosenRound: number | null, currentRound: number): boolean {
  return chosenRound !== null && chosenRound === currentRound;
}

/** A task waiting for the machine goes on once it is back; if the person switches to GitHub meanwhile it goes at once. */
export function waitingTaskReady(i: { choice: OfflineChoice | null; hostOnline: boolean }): 'continue' | 'github' | 'keep_waiting' {
  if (i.choice === 'github') return 'github';
  return i.hostOnline ? 'continue' : 'keep_waiting';
}

/** History line for the choice (it is recorded on the round). */
export const offlineHistory = (c: OfflineChoice, machine?: string): string =>
  c === 'github' ? `${machine ?? 'The preview machine'} was offline: ran on GitHub.` : `${machine ?? 'The preview machine'} was offline: waited for it.`;

// ---- The repo variable in fast mode ----------------------------------------------------------------------------------

/**
 * What OPENPOCKET_PREVIEW_HOST says for a project (previewtasklink.ts has the plain rule: "1" while served and online). In fast mode
 * the GitHub preview must not start by itself when the machine drops out (Q8: never decided silently): while the machine is offline the
 * value stays "1" for a project that has fast-mode tasks nobody answered for, and goes "0" as soon as one person chose "Use GitHub now".
 */
export function fastHostVariable(i: { served: boolean; online: boolean; fastTasks: { choice: OfflineChoice | null }[]; hasAddress?: boolean }): '1' | '0' {
  if (!i.served) return '0';
  // OP #596: without an address (no preview domain) nothing can ever link to a version, so GitHub must keep building.
  if (i.hasAddress === false) return '0';
  if (i.online) return '1';
  if (!i.fastTasks.length) return '0';
  return i.fastTasks.some((t) => t.choice === 'github') ? '0' : '1';
}

/** Does this task still need an answer to the offline prompt (fast mode, machine offline, no answer for this round)? */
export function needsOfflineAnswer(i: { fast: boolean; hostOnline: boolean; choice: OfflineChoice | null; choiceRound: number | null; round: number }): boolean {
  if (!i.fast || i.hostOnline) return false;
  return !(i.choice && offlineChoiceStillValid(i.choiceRound, i.round));
}

// ---- A version that fails to start on the machine (OP #596, plan #590 part 2, Q3) ------------------------------------------
// No automatic fallback: the person sees a warning that says why and chooses. Nothing moves to GitHub without a yes.
export type StartFailureChoice = 'github' | 'machine' | 'approve';
/** The pull request label that makes the pipeline build this task's preview even while OPENPOCKET_PREVIEW_HOST is on. */
export const GITHUB_PREVIEW_LABEL = 'op-github-preview';
export const START_FAILURE_OPTIONS: { id: StartFailureChoice; label: string }[] = [
  { id: 'github', label: 'Build the preview on GitHub instead' },
  { id: 'machine', label: 'Keep trying on the machine' },
  // OP #666: an explicit owner choice, recorded in History, never automatic.
  { id: 'approve', label: 'Approve without preview' },
];

/** The reason the person sees: the agent's first line. The lines after it are the program's own output (the log). */
export const plainFailureReason = (reason: string | null | undefined): string => ((reason ?? '').split('\n')[0] ?? '').trim() || 'The dev server did not start.';

/** The last lines of the version's log (the lines after the reason's first line), at most 30, or ''. */
export const failureLog = (reason: string | null | undefined): string => (reason ?? '').split('\n').slice(1).join('\n').trim().split('\n').slice(-30).join('\n');

export interface StartFailurePrompt { title: string; why: string; log: string; note: string; options: typeof START_FAILURE_OPTIONS; choice: StartFailureChoice | null }

/**
 * The warning for a task whose version failed to start, or null. Shown while the slot is failed and nobody chose for this round;
 * "Keep trying on the machine" quiets it for the round (a new round asks again), "GitHub" ends it for the task.
 */
export function startFailurePrompt(i: { slot: string | null; reason: string | null; hostName: string | null; choice: StartFailureChoice | null; choiceRound: number | null; round: number }): StartFailurePrompt | null {
  if (i.slot !== 'failed') return null;
  if (i.choice === 'github') return null;
  if (i.choice === 'machine' && i.choiceRound === i.round) return null;
  const where = i.hostName ? `on ${i.hostName}` : 'on the preview machine';
  return {
    title: `The preview could not start ${where}`,
    why: plainFailureReason(i.reason),
    log: failureLog(i.reason),
    note: 'Nothing has moved to GitHub. The machine tries again by itself every two minutes. If the change needs no preview (a text change, a plan), you can approve without one.',
    options: START_FAILURE_OPTIONS,
    choice: null,
  };
}

export function startFailureHistory(choice: StartFailureChoice, hostName?: string): string {
  return choice === 'github'
    ? `The preview could not start on ${hostName ?? 'the preview machine'}. Chosen: build the preview on GitHub instead.`
    : choice === 'approve'
      ? `The preview could not start on ${hostName ?? 'the preview machine'}. The owner chose to approve without a preview.`
      : `The preview could not start on ${hostName ?? 'the preview machine'}. Chosen: keep trying on the machine.`;
}
