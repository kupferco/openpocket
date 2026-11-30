// Usage limits (part 4 of docs/plans/usage-and-analytics-view.md). Pure: money limit status, Actions budget
// status and the one reason new runs are paused for. The wording is fixed here so the banner, each paused
// task and the notification all say the same thing.
import type { BudgetStatus } from './actionsbilling.js';

// Always on (Q3): API-equivalent dollars per calendar month. The owner can raise it, never switch it off.
export const DEFAULT_MONTHLY_LIMIT_USD = 100;

export type PauseKind = 'monthly' | 'actions';
export const PAUSE_TEXT: Record<PauseKind, string> = {
  monthly: 'Paused: monthly usage limit reached',
  actions: 'Paused: GitHub Actions budget reached',
};
export const PAUSE_HINT: Record<PauseKind, string> = {
  monthly: 'New agent runs wait until you raise the limit or the month turns over.',
  actions: 'New agent runs wait until you raise the budget in GitHub billing.',
};

export interface MoneyStatus { usedUsd: number; limitUsd: number; percent: number; level: 'ok' | 'warn80' | 'over' }

export function moneyStatus(usedUsd: number, limitUsd: number): MoneyStatus {
  const percent = limitUsd > 0 ? (usedUsd / limitUsd) * 100 : 100;
  return { usedUsd: Math.round(usedUsd * 100) / 100, limitUsd, percent: Math.round(percent * 10) / 10, level: percent >= 100 ? 'over' : percent >= 80 ? 'warn80' : 'ok' };
}

// Valid limits: a positive number, at most $100,000, cents at most.
export function parseLimit(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 100000) return null;
  return Math.round(n * 100) / 100;
}

export interface Pause { kind: PauseKind; text: string; hint: string }

// The reason new runs are held, null when they may start. The money limit comes first: it can be raised here.
export function pauseReason(money: MoneyStatus, actions: Pick<BudgetStatus, 'level'> | null): Pause | null {
  if (money.level === 'over') return { kind: 'monthly', text: PAUSE_TEXT.monthly, hint: PAUSE_HINT.monthly };
  if (actions?.level === 'over') return { kind: 'actions', text: PAUSE_TEXT.actions, hint: PAUSE_HINT.actions };
  return null;
}

// Where a run goes decides which limit holds it (plan #480 part 8, Q9): GitHub runs both limits; a machine on an
// API key only the money limit; a machine on a subscription neither (no dollars, no Actions minutes).
export type RunTarget = 'github' | 'local_api_key' | 'local_subscription';
export function pauseReasonFor(target: RunTarget, money: MoneyStatus, actions: Pick<BudgetStatus, 'level'> | null): Pause | null {
  if (target === 'local_subscription') return null;
  return pauseReason(money, target === 'github' ? actions : null);
}

// Alerts to send, each once per period: a key per threshold, so a repeat sweep sends nothing new.
export interface Alert { key: string; status: string; summary: string; action: string }

export function moneyAlerts(m: MoneyStatus, period: string): Alert[] {
  const fmt = `$${m.usedUsd.toFixed(2)} of $${m.limitUsd.toFixed(2)}`;
  const out: Alert[] = [];
  if (m.level === 'warn80' || m.level === 'over') out.push({ key: `money:${period}:80`, status: 'Usage at 80%', summary: `The agents have used ${fmt} this month at API prices.`, action: 'Raise the limit if you want runs to keep starting.' });
  if (m.level === 'over') out.push({ key: `money:${period}:100`, status: PAUSE_TEXT.monthly, summary: `The agents have used ${fmt} this month. ${PAUSE_HINT.monthly}`, action: 'Open OpenPocket and raise the limit to resume.' });
  return out;
}

export function actionsAlerts(b: BudgetStatus, cycle: string): Alert[] {
  const fmt = `$${b.usedUsd.toFixed(2)} of $${b.budgetUsd.toFixed(2)}`;
  const out: Alert[] = [];
  const rank = { ok: 0, warn50: 1, warn80: 2, warn95: 3, over: 4 }[b.level];
  for (const [r, pct] of [[1, 50], [2, 80], [3, 95]] as const) {
    if (rank >= r) out.push({ key: `actions:${cycle}:${pct}`, status: `Actions budget at ${pct}%`, summary: `GitHub Actions has used ${fmt} this cycle.`, action: 'Raise the budget in GitHub billing, or use fewer minutes.' });
  }
  if (b.runsOutOn) out.push({ key: `actions:${cycle}:runout:${b.runsOutOn}`, status: 'Actions budget will run out', summary: `At this pace the GitHub Actions budget runs out on ${b.runsOutOn}.`, action: 'Raise the budget in GitHub billing before then.' });
  if (b.level === 'over') out.push({ key: `actions:${cycle}:100`, status: PAUSE_TEXT.actions, summary: `GitHub Actions has used ${fmt}. ${PAUSE_HINT.actions}`, action: 'Raise the budget in GitHub billing; runs resume by themselves.' });
  return out;
}
