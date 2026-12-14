// OP #811: the three steps that happen when a feature is approved, each with its state right now and a link when one exists.
// One pure rule, read by the API (featureapi.ts) and drawn by the feature page. It only reads what the board already knows
// (the going-out box, the checks view, the release's state); it changes nothing.
export type StepState = 'not_started' | 'running' | 'done' | 'failed';

export interface ApproveStep { id: 'merge' | 'checks' | 'live'; label: string; state: StepState; /** Plain words for the state. */ text: string; url: string | null }

export interface ApproveStepsFacts {
  state: 'open' | 'going_out' | 'live' | string;
  prodState: string | null;
  /** The owner has approved the feature (asked it to go out). */
  requested: boolean;
  /** The going-out box kind, when there is one. */
  boxKind: 'checking' | 'waiting' | 'deploying' | 'failed' | null;
  /** The feature branch's checks, as the page shows them. */
  checks: { state: string; url: string | null } | null;
  /** GitHub run page of the checks or the deploy, when known. */
  runUrl: string | null;
  /** The feature's pull request. */
  prUrl: string | null;
}

export interface ApproveSteps { approved: boolean; steps: ApproveStep[]; intro: string }

const WORDS: Record<StepState, string> = { not_started: 'Not started yet', running: 'Running', done: 'Done', failed: 'Failed' };

export function approveSteps(f: ApproveStepsFacts): ApproveSteps {
  const live = f.state === 'live' || (f.state === 'going_out' && f.prodState === 'live');
  const deployFailed = f.prodState === 'failed' && (f.state === 'going_out' || f.boxKind === 'failed');
  const out = f.state === 'going_out' || deployFailed;
  const waiting = f.boxKind === 'waiting';
  const checking = f.requested && !waiting && !out && !live && (f.boxKind === 'checking' || f.prodState === 'checking');
  const merging = f.requested && !waiting && !out && !live && !checking;
  let merge: StepState = 'not_started', checks: StepState = 'not_started', goLive: StepState = 'not_started';
  if (live) { merge = checks = goLive = 'done'; }
  else if (out) { merge = checks = 'done'; goLive = deployFailed ? 'failed' : 'running'; }
  else if (checking) { merge = 'done'; checks = f.checks?.state === 'failed' ? 'failed' : 'running'; }
  else if (merging) merge = 'running';
  const url = (s: ApproveStep['id']): string | null => (s === 'merge' ? f.prUrl : s === 'checks' ? f.checks?.url ?? (checks === 'running' ? f.runUrl : null) : goLive === 'not_started' ? null : f.runUrl);
  const mk = (id: ApproveStep['id'], label: string, state: StepState): ApproveStep => ({ id, label, state, text: WORDS[state], url: state === 'not_started' ? null : url(id) });
  const steps = [mk('merge', 'Main is merged into the feature', merge), mk('checks', 'The full checks run once on the result', checks), mk('live', 'It goes live', goLive)];
  const approved = f.requested || out || live;
  const intro = !approved
    ? 'None of these steps has happened yet. They start after you approve.'
    : live ? 'All three steps are done.'
    : waiting ? 'Approved. Another feature is going out first; these steps start when it is live.'
    : 'Approved. These steps run by themselves, in this order.';
  return { approved, steps, intro };
}
