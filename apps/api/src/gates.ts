// Deploy gates as data (milestone R-E of task #420, plan #366 decision 6 and 10). One table says which kinds wait for the owner,
// which may go live by themselves, which run one at a time, when something runs alone, who may "go live after" others and
// what the budget holds. The functions below read the table and the lifecycle; kind.ts, serial.ts, deployafter.ts,
// bulkdeploy.ts, autodeploy.ts and risk.ts call them and keep no copy of a rule (gates.test.ts greps for that).
import { STATE_INFO, infoFor, type LifecycleState } from './lifecycle.js';
import type { Kind } from './kind.js';
import { kindsWhere } from './taskrules.js';

export const GATES = {
  /** One at a time per project, always wait for the owner, never in a bulk deploy, never auto-deployed. */
  heavyKinds: ['database', 'workflow'] as readonly Kind[],
  /** The only kinds that may go live by themselves (auto-deploy, task 196). Planning and unknown kinds never. */
  autoDeployKinds: kindsWhere('autoDeploy') as readonly Kind[],
  /** A task runs alone (waits for every other open task, others wait for it): a big rename, move or reformat. */
  exclusive: {
    fileLimit: 40,
    words: /\b(renam(?:e|es|ed|ing)|mov(?:e|es|ed|ing)\s+(?:all|every|the|files?|folders?|director(?:y|ies)|modules?|code)|reformat(?:s|ted|ting)?|re-?organi[sz]e)\b/i,
    /** More waits than this add none; the owner is told instead. */
    maxAutoWaits: 3,
  },
  /** "Go live after…": the stages a task can be approved from. */
  deployAfterFrom: ['pr_open', 'preview_ready', 'on_staging'] as readonly LifecycleState[],
  /** Bulk deploy turns these states away, with the reason said to the owner. */
  bulkRefuses: { merged: 'already in production', prod_queued: 'already queued for prod' } as Readonly<Record<string, string>>,
  /** The budget gate: at 100% new runs are held and the task is Paused with `tasks.usage_pause` (usagelimits.ts). */
  budget: { limits: ['monthly', 'actions'] as readonly string[], heldState: 'stopped' as LifecycleState, event: 'usage.held' as const },
} as const;

type KindFacts = { kind: Kind | null; kindAlso: Kind[] };

const heavyOf = (t: KindFacts): Kind | undefined => GATES.heavyKinds.find((k) => t.kind === k || t.kindAlso.includes(k));

export const isHeavy = (t: KindFacts): boolean => !!heavyOf(t);

export function autoDeployBlock(t: KindFacts): string | null {
  if (!!t.kind && GATES.autoDeployKinds.includes(t.kind) && !isHeavy(t)) return null;
  if (t.kind === 'planning') return 'it is a planning task';
  if (!t.kind) return 'its kind is not known yet';
  return `it is a ${heavyOf(t) ?? t.kind} change and those always wait for you`;
}

export function bulkBlock(t: KindFacts): string | null {
  const h = heavyOf(t);
  return h ? `needs you one by one (${h} change)` : null;
}

/** "database" or "workflow": the heavy kind to name in a sentence (database first). */
export const heavyWord = (k: Kind | null, also: readonly Kind[]): string => heavyOf({ kind: k, kindAlso: [...also] }) ?? 'workflow';

// ---- from the lifecycle table ------------------------------------------------------------------------------------------

export const isOpenState = (state: string, prodState?: string | null): boolean => {
  const i = infoFor(state);
  if (!i || !i.open) return false;
  return state === 'merged' ? prodState !== 'live' && prodState !== 'failed' : true;
};
export const isActiveState = (state: string): boolean => infoFor(state)?.active === true;
export const isAgentBusyState = (state: string): boolean => infoFor(state)?.liveness === true;
export const inProdDeployState = (state: string, prodState?: string | null): boolean =>
  infoFor(state)?.inProdDeploy === true && !(state === 'merged' && (prodState === 'live' || prodState === 'failed'));
export const canDeployAfterFrom = (state: string): boolean => (GATES.deployAfterFrom as readonly string[]).includes(state);

export const ALL_GATE_STATES = Object.keys(STATE_INFO) as LifecycleState[];
