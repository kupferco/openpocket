// Risk score of a change: 0 (nothing can go wrong) to 1 (needs the closest look).
// From the kind and the files of the diff. Paths that touch money, payments, customer data,
// privacy or security score high by themselves. There is no ceiling here: autopilot's settings
// (a later part) decide what a score allows. Scoring only; nothing waits on it yet.
import type { Kind } from './kind.js';
import { isHeavy } from './gates.js';

export type RiskLevel = 'low' | 'medium' | 'high';

export interface Risk { score: number; reasons: string[] }

// Base score by kind: planning writes a document, review changes files that run nowhere.
const BASE: Record<Kind, number> = { planning: 0.05, diagnosis: 0.05, design: 0.2, review: 0.1, preview: 0.35, workflow: 0.7, database: 0.8 };

// Sensitive areas, matched on path segments and file names. Any hit lifts the score to at least HIGH.
const SENSITIVE: { area: string; re: RegExp }[] = [
  { area: 'money or payments', re: /(^|[/._-])(payments?|billing|invoices?|checkout|stripe|paypal|subscriptions?|refunds?|pricing|wallet|ledger)([/._-]|$)/i },
  { area: 'customer data or privacy', re: /(^|[/._-])(gdpr|privacy|pii|consent|customers?|personal[-_]?data|erasure)([/._-]|$)/i },
  { area: 'security', re: /(^|[/._-])(auth|authn|authz|oauth|login|passwords?|sessions?|crypto|encryption|secrets?|tokens?|permissions?|rbac|acl|csp|cors)([/._-]|$)|(^|\/)\.env/i },
];
export const HIGH = 0.85;
export const HIGH_AT = 0.7;

export const clamp = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;
export const riskLevel = (score: number): RiskLevel => (score >= HIGH_AT ? 'high' : score >= 0.35 ? 'medium' : 'low');

export function sensitiveAreas(files: string[]): string[] {
  return SENSITIVE.filter((s) => files.some((f) => s.re.test(f))).map((s) => s.area);
}

// An AI-resolved conflict changed code nobody wrote on purpose: each one adds points, so a task that was under the
// project's risk limit can end up over it and become Review and approve.
export const AI_FIX_POINTS = 0.15;

export interface RiskInput { kind: Kind | null; kindAlso: Kind[]; files: string[]; aiFixes?: number }

// Score a diff. Unknown kind is scored as preview (fail safe: not lower than an app change).
export function scoreRisk(i: RiskInput): Risk {
  const kinds = [i.kind ?? 'preview', ...i.kindAlso];
  const reasons: string[] = [];
  let score = Math.max(...kinds.map((k) => BASE[k]));
  reasons.push(`${i.kind ?? 'unknown'} change`);
  if (i.kind && i.kindAlso.length) reasons[0] = `${i.kind} change, also ${i.kindAlso.join(' and ')}`;
  // Size nudges a change up, a little: more files, more that can go wrong.
  const n = i.files.length;
  if (n > 40) { score += 0.1; reasons.push(`${n} files changed`); } else if (n > 10) { score += 0.05; reasons.push(`${n} files changed`); }
  const areas = sensitiveAreas(i.files);
  if (areas.length) { score = Math.max(score, HIGH); reasons.push(`touches ${areas.join(', ')}`); }
  const fixes = Math.max(0, i.aiFixes ?? 0);
  if (fixes) { score += AI_FIX_POINTS * fixes; reasons.push(`${fixes === 1 ? 'an AI fix' : `${fixes} AI fixes`} (+${(AI_FIX_POINTS * fixes).toFixed(2)})`); }
  return { score: clamp(score), reasons };
}

export interface RiskUpdate extends Risk { lowered: boolean }

// Apply a new score to an earlier one. A score may be lowered when the finished diff is simpler than
// guessed, but only for preview, review and planning; once a task is database or workflow
// (now, or in `also`) it never goes down.
export function updateRisk(prev: Risk | null, next: Risk, kind: Kind | null, kindAlso: Kind[]): RiskUpdate {
  if (!prev) return { ...next, lowered: false };
  if (next.score >= prev.score) return { ...next, lowered: false };
  const heavy = isHeavy({ kind, kindAlso });
  if (heavy) return { score: prev.score, reasons: prev.reasons, lowered: false };
  return { ...next, lowered: true };
}

export const riskText = (r: Risk): string => `Risk ${r.score.toFixed(2)} (${riskLevel(r.score)}): ${r.reasons.join('; ')}`;
