// The autopilot engine: looks at one task in Needs action and says what the agent does in the owner's place.
// Pure: the sweep (service.runAutopilot) gathers the numbers, calls this, then acts and writes the audit row.
// Reads the project's settings (autopilot.ts). Never deploys code that needs a human: database approvals,
// the GitHub production approval and manual steps stay with the owner.
import { autopilotAllows, type AutopilotSettings } from './autopilot.js';
import { flagsUnsafe } from './autodeploy.js';
import type { Kind } from './kind.js';
import { KIND_RULES } from './taskrules.js';

// The autopilot is a driver of the lifecycle machine, not a second path: going live is the owner's own event, judged by the table.
export const AUTOPILOT_EVENT = 'owner.deploy_prod';

export const LIMITS = { sendBacksPerTask: 2, rerunsPerTask: 3, runsPerDayProject: 10, runsPerDayTotal: 30 } as const;

export type AutoAction = 'send_back' | 'rerun_checks' | 'rerun_preview' | 'approve' | 'give_up';
// Actions that start work and count against the daily budget.
export const BUDGETED: AutoAction[] = ['send_back', 'rerun_checks', 'rerun_preview'];

export interface EngineFailure { category: 'code' | 'owner' | 'conflict' | 'infra' | 'unknown'; step: string; error: string; repeat: boolean; noChange: boolean; rerun?: boolean }

export interface EngineTask {
  state: string;
  runActive: boolean;
  archived: boolean;
  taskType: string;
  checks: string | null;
  previewDeploy: string | null;
  conflicts: boolean;
  failure: EngineFailure | null;
  manual: boolean;
  agentSteps: string[];
  agentSafe: string | null;
  schemaWait: boolean;
  depBlock: string | null;
  followups: number;
  kind: Kind | null;
  kindAlso: Kind[];
  changeType: string | null;
  riskScore: number | null;
  approved: boolean;
  /** A preview task whose preview is missing or from an older commit while the checks passed (status `nopreview`): it rebuilds itself. */
  previewStale?: boolean;
}

// Counted since the owner last acted on the task (a follow-up, steer or start by hand). The engine never resets them.
export interface EngineCounts { sendBacks: number; checkReruns: number; previewReruns: number; gaveUp: boolean }
export interface EngineBudget { projectToday: number; totalToday: number }

export interface EngineVerdict { action: AutoAction | null; why: string; brief?: string }
const none = (why = ''): EngineVerdict => ({ action: null, why });

const OPEN = ['pr_open', 'preview_ready'];

export function sendBackBrief(f: EngineFailure): string {
  return [
    'OpenPocket sent this back: the checks are failing. Fix only this, run the checks, commit.',
    '',
    `Step: ${f.step || 'unknown'}.`,
    ...(f.error ? ['Error:', '```', f.error, '```'] : []),
  ].join('\n');
}

const giveUp = (why: string): EngineVerdict => ({ action: 'give_up', why });

export function autopilotDecide(s: AutopilotSettings, t: EngineTask, c: EngineCounts, b: EngineBudget): EngineVerdict {
  if (t.archived || t.runActive || t.followups > 0 || !OPEN.includes(t.state)) return none();
  // Plan #510 Q5: for now autopilot never acts on a diagnosis (no re-runs, send-backs, approval or turning it into a task).
  // Later this becomes an autopilot setting; until then it always waits for the owner.
  if (t.taskType === 'diagnosis') return none('A diagnosis always waits for the owner.');
  if (c.gaveUp) return none('Autopilot already handed this back.');
  if (t.depBlock || t.manual || t.schemaWait) return none('Needs the owner.');
  const budgeted = (a: AutoAction, v: EngineVerdict): EngineVerdict => {
    if (b.projectToday >= LIMITS.runsPerDayProject) return giveUp(`Autopilot paused for today on this project (${LIMITS.runsPerDayProject} automatic runs).`);
    if (b.totalToday >= LIMITS.runsPerDayTotal) return giveUp(`Autopilot paused for today (${LIMITS.runsPerDayTotal} automatic runs across all projects).`);
    return { ...v, action: a };
  };
  const reruns = c.checkReruns + c.previewReruns;

  if (t.checks === 'failed' && t.failure) {
    const f = t.failure;
    if (f.category === 'owner' || f.category === 'conflict') return none();
    // A hiccup (timeout, network, cancelled) is re-run once before anyone is sent back.
    if (f.rerun && c.checkReruns < 1 && reruns < LIMITS.rerunsPerTask) return budgeted('rerun_checks', { action: 'rerun_checks', why: `Re-ran the failed checks: ${f.step || 'a step'} looks like a temporary hiccup.` });
    if (f.repeat || f.noChange) return giveUp(`The checks fail on ${f.step || 'the same step'} again after a send-back that changed nothing.`);
    if (c.sendBacks >= LIMITS.sendBacksPerTask) return giveUp(`The checks keep failing on ${f.step || 'a step'}${f.error ? `: ${f.error.split('\n')[0]!.slice(0, 120)}` : ''}.`);
    return budgeted('send_back', { action: 'send_back', why: `Sent back, try ${c.sendBacks + 1} of ${LIMITS.sendBacksPerTask}: checks failing on ${f.step || 'a step'}.`, brief: sendBackBrief(f) });
  }

  if ((t.previewDeploy === 'cancelled' || t.previewDeploy === 'failed') && t.checks === 'passed' && !t.conflicts) {
    if (c.previewReruns >= 1 || reruns >= LIMITS.rerunsPerTask) return giveUp(`The preview deploy ${t.previewDeploy} again after a re-run.`);
    return budgeted('rerun_preview', { action: 'rerun_preview', why: `Re-ran the preview deploy, it ${t.previewDeploy}.` });
  }

  // OP #728: a missing or older-commit preview rebuilds itself, once, with no one tapping "re-run preview". Not while a deploy is running.
  if (t.previewStale && t.previewDeploy !== 'running' && t.checks === 'passed' && !t.conflicts && !t.taskType.match(/^(planning|diagnosis)$/)) {
    if (c.previewReruns >= 1 || reruns >= LIMITS.rerunsPerTask) return giveUp('The preview is still missing or out of date after a rebuild.');
    return budgeted('rerun_preview', { action: 'rerun_preview', why: 'Rebuilt the preview: it was missing or showed an older version.' });
  }

  // Approval is the only part that needs autopilot switched on; fixing its own failures does not (max 2 tries, then Do it).
  if (!s.enabled) return none('Autopilot is off for this project.');
  // Approval: finished, green, nothing for the owner to do, and within the settings.
  if (t.approved || t.taskType === 'planning') return none();
  if (t.checks !== 'passed' || t.previewDeploy === 'running' || t.conflicts || t.agentSteps.length) return none();
  if (flagsUnsafe(t.agentSafe)) return none('The session says it is not safe to merge.');
  const v = autopilotAllows(s, { kind: t.kind, kindAlso: t.kindAlso, changeType: t.changeType }, t.riskScore);
  return v.allowed ? { action: 'approve', why: v.why } : none(v.why);
}

// A task approved by autopilot goes live by itself only when the setting is on and the work is low risk.
// Which kinds: the rows of KIND_RULES in taskrules.ts (goLive, and repoOnly for a preview-kind change).
export function mayGoLive(s: AutopilotSettings, t: Pick<EngineTask, 'kind' | 'kindAlso' | 'changeType'>): boolean {
  if (!s.goLive || !t.kind) return false;
  return [t.kind, ...t.kindAlso].every((k) => KIND_RULES[k].goLive && (!KIND_RULES[k].repoOnly || t.changeType === 'repo'));
}
