import { autoDeployBlock, type Kind } from './kind.js';

// Auto-deploy when checks pass (per project, off by default). Decides whether a
// finished task may go to prod by itself. Pure, so it can be tested.

export interface AutoDeployInput {
  autoDeploy: boolean;
  taskType: string;
  kind: Kind | null;
  kindAlso: Kind[];
  state: string;
  runActive: boolean;
  checks: string | null;
  previewDeploy: string | null;
  conflicts: boolean;
  schemaWait: boolean;
  manual: boolean;
  agentSteps: string[];
  agentSafe: string | null;
  resumeDeploy: boolean;
  // The project's autopilot is on: the engine decides what goes live, so this hard-coded path stays off.
  autopilotOn?: boolean;
}

export type AutoDeployVerdict = { go: true } | { go: false; why: string | null };

// The session's "OpenPocket-Safe:" line says merging is not safe.
export const flagsUnsafe = (safe: string | null): boolean =>
  !!safe && /\bunsafe\b|\bnot\s+(?:\w+\s+)?safe\b|\b(?:isn|aren|wasn)['’]?t\s+(?:\w+\s+)?safe\b|\b(?:don['’]?t|do\s+not|never)\s+merge\b|\bhold\s+off\b/i.test(safe);

// why = null: nothing to say yet (still running); a string is the reason it was not deployed.
export function autoDeployVerdict(t: AutoDeployInput): AutoDeployVerdict {
  if (!t.autoDeploy || t.autopilotOn || t.taskType === 'planning' || t.taskType === 'diagnosis' || t.resumeDeploy) return { go: false, why: null };
  const heavy = autoDeployBlock(t);
  if (heavy) return { go: false, why: heavy };
  if (!['pr_open', 'preview_ready'].includes(t.state) || t.runActive) return { go: false, why: null };
  if (t.checks === 'failed') return { go: false, why: 'checks are failing' };
  if (t.checks !== 'passed' || t.previewDeploy === 'running') return { go: false, why: null };
  if (t.conflicts) return { go: false, why: 'it has merge conflicts' };
  if (t.schemaWait) return { go: false, why: null };
  if (t.manual || t.agentSteps.length) return { go: false, why: 'the task lists steps for you to do' };
  if (flagsUnsafe(t.agentSafe)) return { go: false, why: 'the task says it is not safe to merge' };
  return { go: true };
}
