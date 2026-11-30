// Autopilot settings: what the single autopilot engine (a later part) may do in place of the owner.
// Per project, or kept as a named template that is applied to projects. Pure functions only: the
// engine, the audit rows and the notifications come later and read these settings.
import type { Kind } from './kind.js';
import { KIND_RULES } from './taskrules.js';
import { HIGH_AT, riskLevel } from './risk.js';

// Job categories the owner can allow one by one. `visual` is a change someone looks at in a browser.
export const CATEGORIES = ['docs', 'plans', 'review', 'tests', 'visual', 'database', 'workflow'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  docs: 'Docs and notes',
  plans: 'Plans: technical questions only',
  review: 'Review-only',
  tests: 'Tests only',
  visual: 'Visual changes',
  database: 'Database',
  workflow: 'Workflow and deploy config',
};

export interface AutopilotSettings {
  // The engine may act on this project's tasks at all.
  enabled: boolean;
  // Auto-approve changes whose risk score is at or below this (0 to 1, see risk.ts).
  riskThreshold: number;
  // Which categories it may do for the owner.
  categories: Record<Category, boolean>;
  // Low-risk work it approved (docs, plans, review-only) goes live by itself, without a deploy approval.
  // Off: it stops and asks the owner to review before it goes live.
  goLive: boolean;
}

// What everyone starts with: off. Switched on, it is careful: low risk only, no visual, database or workflow.
export const DEFAULT_AUTOPILOT: AutopilotSettings = {
  enabled: false,
  riskThreshold: 0.35,
  categories: { docs: true, plans: true, review: true, tests: true, visual: false, database: false, workflow: false },
  goLive: false,
};

// The owner's own template: on, everything except visual changes, which always come to him.
export const OWNER_AUTOPILOT: AutopilotSettings = {
  enabled: true,
  riskThreshold: 1,
  categories: { docs: true, plans: true, review: true, tests: true, visual: false, database: true, workflow: true },
  goLive: true,
};

const clamp01 = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;

// Read settings from anything (a JSON column, a request body). Unknown or missing values take the default.
export function normalizeAutopilot(raw: unknown, base: AutopilotSettings = DEFAULT_AUTOPILOT): AutopilotSettings {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const cats = o.categories && typeof o.categories === 'object' ? (o.categories as Record<string, unknown>) : {};
  const categories = { ...base.categories };
  for (const c of CATEGORIES) if (typeof cats[c] === 'boolean') categories[c] = cats[c] as boolean;
  return {
    enabled: typeof o.enabled === 'boolean' ? o.enabled : base.enabled,
    riskThreshold: typeof o.riskThreshold === 'number' && Number.isFinite(o.riskThreshold) ? clamp01(o.riskThreshold) : base.riskThreshold,
    categories,
    goLive: typeof o.goLive === 'boolean' ? o.goLive : base.goLive,
  };
}

// A change to settings: only the fields given, merged over the current ones.
export const mergeAutopilot = (cur: AutopilotSettings, patch: unknown): AutopilotSettings => normalizeAutopilot(patch, cur);

// Warnings shown beside the controls. They recommend against, they never block.
export function autopilotWarnings(s: AutopilotSettings): string[] {
  if (!s.enabled) return [];
  const w: string[] = [];
  if (s.riskThreshold >= HIGH_AT) w.push(`A risk threshold of ${s.riskThreshold.toFixed(2)} lets high-risk changes (money, payments, customer data, privacy, security) be approved without you. Not recommended once you have customers.`);
  if (s.categories.database) w.push('Database changes can lose data. Not recommended.');
  if (s.categories.workflow) w.push('Workflow changes alter how deploys run. Not recommended.');
  if (s.categories.visual) w.push('Visual changes will be approved without you looking at them.');
  if (s.goLive) w.push('Approved docs, plans and review-only tasks go live without a deploy approval.');
  return w;
}

export interface JobInput { kind: Kind | null; kindAlso: Kind[]; changeType?: string | null; files?: string[] }

const TEST_FILE = /(^|\/)(__tests__|tests?|e2e|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;

// The categories a change falls in. Riskiest parts all count: a preview change that also touches the workflow needs both.
// Unknown kind is visual (fail safe).
export function categoriesOf(j: JobInput): Category[] {
  const out = new Set<Category>();
  for (const k of [j.kind ?? 'preview', ...j.kindAlso]) {
    // The category comes from KIND_RULES (taskrules.ts); only a preview-kind change is refined by what it touched.
    const c = KIND_RULES[k].category;
    if (c !== 'visual') out.add(c);
    else if (j.changeType === 'repo') out.add('docs');
    else if (j.files?.length && j.files.every((f) => TEST_FILE.test(f))) out.add('tests');
    else out.add('visual');
  }
  return [...out];
}

export interface AutopilotVerdict { allowed: boolean; why: string }

// May autopilot approve this change for the owner? Every category must be allowed and the score within the threshold.
export function autopilotAllows(s: AutopilotSettings, j: JobInput, score: number | null): AutopilotVerdict {
  if (!s.enabled) return { allowed: false, why: 'Autopilot is off for this project.' };
  const cats = categoriesOf(j);
  const no = cats.find((c) => !s.categories[c]);
  if (no) return { allowed: false, why: `${CATEGORY_LABEL[no]} are not allowed for autopilot, so this comes to you.` };
  if (score === null) return { allowed: false, why: 'The change has no risk score yet, so it comes to you.' };
  if (score > s.riskThreshold) return { allowed: false, why: `Risk ${score.toFixed(2)} (${riskLevel(score)}) is above the threshold ${s.riskThreshold.toFixed(2)}.` };
  return { allowed: true, why: `Within the settings: ${cats.map((c) => CATEGORY_LABEL[c]).join(', ')}, risk ${score.toFixed(2)} at most ${s.riskThreshold.toFixed(2)}.` };
}

// One plain sentence for voice and lists.
export function autopilotSentence(s: AutopilotSettings): string {
  if (!s.enabled) return 'off';
  const on = CATEGORIES.filter((c) => s.categories[c]).map((c) => CATEGORY_LABEL[c].toLowerCase());
  const off = CATEGORIES.filter((c) => !s.categories[c]).map((c) => CATEGORY_LABEL[c].toLowerCase());
  return `on, risk up to ${s.riskThreshold.toFixed(2)}, may do ${on.length ? on.join(', ') : 'nothing'}${off.length ? `; always comes to you: ${off.join(', ')}` : ''}${s.goLive ? '; approved low-risk work goes live by itself' : ''}`;
}
