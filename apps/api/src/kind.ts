// The kind of a task, shown as one chip: planning, design, preview, review, database or workflow.
// It says what the owner will be asked to do. It is derived from the older change types
// (changetype.ts) by one mapping, so there is one vocabulary on cards and two in storage
// for one release. Riskiest wins: database > workflow > preview > review. Planning is exclusive.
import type { ChangeType, Classified } from './changetype.js';

export type Kind = 'planning' | 'diagnosis' | 'design' | 'preview' | 'review' | 'database' | 'workflow';
export type KindSource = 'chosen' | 'predicted' | 'detected';

export const KINDS: Kind[] = ['planning', 'diagnosis', 'design', 'preview', 'review', 'database', 'workflow'];
// Riskiest first. Planning is not in the order: it never mixes with the others.
const RISK: Kind[] = ['database', 'workflow', 'preview', 'design', 'review'];
const rank = (k: Kind): number => (k === 'planning' || k === 'diagnosis' ? RISK.length : RISK.indexOf(k));

export const isKind = (v: unknown): v is Kind => typeof v === 'string' && (KINDS as string[]).includes(v);
export const isKindSource = (v: unknown): v is KindSource => v === 'chosen' || v === 'predicted' || v === 'detected';

// Is `a` riskier than `b`? Planning is never riskier than anything.
export const riskier = (a: Kind, b: Kind): boolean => a !== 'planning' && a !== 'diagnosis' && (b === 'planning' || b === 'diagnosis' || rank(a) < rank(b));

export const kindLabel = (k: Kind): string => k[0]!.toUpperCase() + k.slice(1);

export function kindFromChange(t: ChangeType): Kind {
  switch (t) {
    case 'app': return 'preview';
    case 'repo': return 'review';
    case 'database': return 'database';
    case 'pipeline': return 'workflow';
  }
}

export interface KindSet { kind: Kind; also: Kind[] }

// The primary kind and the lesser ones, from a change classification. Riskiest wins.
export function kindsFromChange(c: Classified): KindSet {
  const all = [...new Set([c.type, ...c.also].map(kindFromChange))].sort((a, b) => rank(a) - rank(b));
  return { kind: all[0]!, also: all.slice(1) };
}

const sortKinds = (ks: Kind[]): Kind[] => [...new Set(ks)].sort((a, b) => rank(a) - rank(b));

// Why a kind was changed, for the card and History.
const WHY: Record<Kind, string> = {
  database: 'the PR changes a migration or SQL',
  workflow: 'the PR changes how deploys or checks run',
  preview: 'the PR changes the app',
  review: 'the PR changes only docs or files that run nowhere',
  planning: 'the task is a plan',
  diagnosis: 'the task is a diagnosis',
  design: 'the task is a design to review',
};

export interface KindState {
  kind: Kind | null;
  source: KindSource | null;
  also: Kind[];
}

export interface KindUpdate extends KindState {
  // Set when the primary kind changed from an earlier one.
  changedFrom: Kind | null;
  reason: string | null;
  // The History line for this change, or null when the primary kind did not change.
  event: string | null;
  // A planning task whose PR changes code: flagged, never changed.
  planningMistake: boolean;
  // The change made the kind riskier: the owner's next step changed.
  riskier: boolean;
}

// Applies what the diff says to what the task has. Rules (plan "When reality differs"):
//  - nothing known yet, or a prediction: the detected kind wins
//  - chosen: detected wins only when riskier; otherwise chosen stays and the detected kind is shown as "also"
//  - detected: follows the diff, but never downgrades away from database or workflow
//  - planning is exclusive: kept, and flagged when the diff touches code
export function applyDetected(cur: KindState, detected: KindSet | null): KindUpdate {
  const keep = (extra: Partial<KindUpdate> = {}): KindUpdate => ({ ...cur, changedFrom: null, reason: null, event: null, planningMistake: false, riskier: false, ...extra });
  if (!detected) return keep();
  const wasKind = cur.kind;
  if (wasKind === 'planning') {
    return keep({ planningMistake: detected.kind !== 'review' });
  }
  const detectedAll = [detected.kind, ...detected.also];
  const change = (to: Kind, source: KindSource, also: Kind[]): KindUpdate => {
    const changed = wasKind !== null && wasKind !== to;
    const reason = changed ? WHY[to] : null;
    return {
      kind: to, source, also: sortKinds(also.filter((k) => k !== to)),
      changedFrom: changed ? wasKind : null, reason,
      event: changed ? `Changed from ${kindLabel(wasKind!)} to ${kindLabel(to)}: ${reason}.` : null,
      planningMistake: false,
      riskier: changed && riskier(to, wasKind!),
    };
  };
  if (wasKind === null || cur.source === 'predicted' || cur.source === null) return change(detected.kind, 'detected', detected.also);
  if (cur.source === 'chosen') {
    if (riskier(detected.kind, wasKind)) return change(detected.kind, 'detected', [...detected.also, wasKind]);
    // Chosen stays; what the diff found shows as "also".
    return keep({ also: sortKinds(detectedAll.filter((k) => k !== wasKind)) });
  }
  // detected: never downgrade away from database or workflow.
  if ((wasKind === 'database' || wasKind === 'workflow') && riskier(wasKind, detected.kind)) {
    return keep({ also: sortKinds(detectedAll.filter((k) => k !== wasKind)) });
  }
  return change(detected.kind, 'detected', detected.also);
}

// A preview reported later turns a predicted review into preview.
export function applyPreviewReported(cur: KindState): KindState {
  if (cur.kind === 'review' && cur.source === 'predicted') return { kind: 'preview', source: 'predicted', also: cur.also.filter((k) => k !== 'preview') };
  return cur;
}

// The owner sets the kind by hand: source chosen. `also` is cleared; the next detection refills it.
export function chooseKind(kind: Kind): KindState {
  return { kind, source: 'chosen', also: [] };
}

// Plain words for voice: "a database change". Used where the kind changes what the owner does.
const SPOKEN: Record<Kind, string> = {
  planning: 'a planning task',
  diagnosis: 'a diagnosis',
  design: 'a design task',
  preview: 'a preview change',
  review: 'a review change',
  database: 'a database change',
  workflow: 'a workflow change',
};

export interface KindFields { kind: Kind | null; kindSource: KindSource | null; kindAlso: Kind[] }

// One short tag for list lines, e.g. "database (guessed), also workflow". Empty when unknown.
export function kindTag(t: KindFields): string {
  if (!t.kind) return '';
  const guessed = t.kindSource === 'predicted' ? ' (guessed)' : '';
  return `${t.kind}${guessed}${t.kindAlso.length ? `, also ${t.kindAlso.join(' and ')}` : ''}`;
}

// A sentence that reads well aloud, e.g. "This is a database change, also workflow change."
export function kindSentence(t: KindFields): string {
  if (!t.kind) return '';
  const guessed = t.kindSource === 'predicted' ? ', as far as I can tell' : '';
  const also = t.kindAlso.length ? `, also ${t.kindAlso.map((k) => SPOKEN[k].replace(/^an? /, '')).join(' and ')}` : '';
  return `This is ${SPOKEN[t.kind]}${guessed}${also}.`;
}

// "database,workflow" or a list becomes kinds; an unknown word is an error so a typo is not ignored.
export function parseKinds(v: string | string[] | undefined): Kind[] {
  if (v === undefined) return [];
  const words = (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = words.find((w) => !isKind(w));
  if (bad) throw new Error(`Unknown kind "${bad}". Kinds are ${KINDS.join(', ')}.`);
  return words as Kind[];
}

export interface BackfillInput {
  taskType: 'change' | 'planning' | 'diagnosis';
  changeType: ChangeType | null;
  changeAlso: string[];
  hasPreview: boolean;
}

// Existing tasks: planning, then the change type, otherwise a prediction from what the project can show.
// The brief-based prediction is a later part; this is the plan's final fallback.
export function backfillKind(i: BackfillInput): KindState {
  if (i.taskType === 'planning') return { kind: 'planning', source: 'detected', also: [] };
  if (i.taskType === 'diagnosis') return { kind: 'diagnosis', source: 'detected', also: [] };
  if (i.changeType) {
    const set = kindsFromChange({ type: i.changeType, also: i.changeAlso.filter((a): a is ChangeType => ['app', 'database', 'pipeline', 'repo'].includes(a)) });
    return { kind: set.kind, source: 'detected', also: set.also };
  }
  return { kind: i.hasPreview ? 'preview' : 'review', source: 'predicted', also: [] };
}

// --- Safety by kind -----------------------------------------------------------

export interface KindFacts { kind: Kind | null; kindAlso: Kind[] }

// The gate rules (heavy kinds, auto-deploy, bulk) are the table in gates.ts; these are the names callers already use.
export { isHeavy, autoDeployBlock, bulkBlock } from './gates.js';

// The owner's next step, by kind, for notifications.
export function kindAction(kind: Kind | null, fallback: string): string {
  switch (kind) {
    case 'database': return 'Read what changes in the database, then approve it.';
    case 'workflow': return 'Read the changes to how deploys run, then approve.';
    case 'review': return 'Read the changes, then approve.';
    case 'planning': return 'Answer the open questions.';
    case 'design': return 'Open the preview, then send notes or turn it into build tasks.';
    default: return fallback;
  }
}
