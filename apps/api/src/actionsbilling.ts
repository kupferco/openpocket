// GitHub Actions spend (part 2 of docs/plans/usage-and-analytics-view.md). Pure: classifies runs, prices
// run timing, reads GitHub's billing usage report and works out used / budget / projection. No network here.

import { LEGACY_WORKFLOW_FILE, NAME } from './legacy.js';

export const JOB_KINDS = ['task', 'check', 'preview', 'deploy', 'other'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const JOB_KIND_LABEL: Record<JobKind, string> = { task: 'Task runs', check: 'Checks', preview: 'Previews', deploy: 'Deploys', other: 'Other' };

// What kind of job a workflow run is, from its file, name and trigger.
export function classifyRun(r: { path?: string | null; name?: string | null; event?: string | null }): JobKind {
  const file = (r.path ?? '').split('/').pop()?.toLowerCase() ?? '';
  const name = (r.name ?? '').toLowerCase();
  const has = (...w: string[]) => w.some((x) => file.includes(x) || name.includes(x));
  if (file === 'openpocket.yml' || file === LEGACY_WORKFLOW_FILE) return 'task';
  if (has('preview')) return 'preview';
  if (has('deploy', 'release', 'publish')) return 'deploy';
  if (has('ci', 'check', 'test', 'lint', 'build', 'typecheck')) return 'check';
  if (r.event === 'pull_request') return 'check';
  return 'other';
}

// The task a run belongs to: its title starts "OpenPocket #12:" (or the pre-rename prefix; a batch lists several, the first counts).
export function taskFromTitle(title: string | null | undefined): number | null {
  const m = new RegExp(`^\\s*${NAME}\\s*#(\\d+)`, 'i').exec(title ?? '');
  return m ? Number(m[1]) : null;
}

// Published GitHub-hosted runner prices per minute (USD). Used only to estimate when billing can't be read.
export const RUNNER_RATE: Record<'ubuntu' | 'windows' | 'macos', number> = { ubuntu: 0.008, windows: 0.016, macos: 0.08 };
export interface Billable { ubuntuMs: number; windowsMs: number; macosMs: number }

// `billable` of GET /actions/runs/{id}/timing: { UBUNTU: { total_ms }, WINDOWS: ..., MACOS: ... }.
export function parseTiming(body: unknown): Billable | null {
  const b = (body as { billable?: Record<string, { total_ms?: number }> } | null)?.billable;
  if (!b || typeof b !== 'object') return null;
  const ms = (k: string) => (typeof b[k]?.total_ms === 'number' && b[k]!.total_ms! >= 0 ? b[k]!.total_ms! : 0);
  return { ubuntuMs: ms('UBUNTU'), windowsMs: ms('WINDOWS'), macosMs: ms('MACOS') };
}

export const billableTotalMs = (b: Billable): number => b.ubuntuMs + b.windowsMs + b.macosMs;

// GitHub rounds each job up to a whole minute; per run we only have the sum, so this is slightly low.
export function estimateCostUsd(b: Billable): number {
  const min = (ms: number) => Math.ceil(ms / 60000);
  return Math.round((min(b.ubuntuMs) * RUNNER_RATE.ubuntu + min(b.windowsMs) * RUNNER_RATE.windows + min(b.macosMs) * RUNNER_RATE.macos) * 10000) / 10000;
}

// --- GitHub's billing usage report (GET /users/{u}/settings/billing/usage, or the organisation's).
export interface BillingActions {
  minutes: number;
  grossUsd: number;
  discountUsd: number;
  netUsd: number; // what is actually charged against the budget
  byRepo: Record<string, { minutes: number; netUsd: number; grossUsd: number }>;
  bySku: Record<string, { minutes: number; netUsd: number }>;
}

export function parseBillingUsage(body: unknown): BillingActions | null {
  const items = (body as { usageItems?: unknown[] } | null)?.usageItems;
  if (!Array.isArray(items)) return null;
  const out: BillingActions = { minutes: 0, grossUsd: 0, discountUsd: 0, netUsd: 0, byRepo: {}, bySku: {} };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  for (const raw of items) {
    const i = raw as Record<string, unknown>;
    if (String(i.product ?? '').toLowerCase() !== 'actions') continue;
    // Storage lines are not minutes; they still cost, so they count in money but not in minutes.
    const unit = String(i.unitType ?? '').toLowerCase();
    const minutes = unit.startsWith('minute') ? num(i.quantity) : 0;
    const gross = num(i.grossAmount), disc = num(i.discountAmount), net = i.netAmount == null ? gross - disc : num(i.netAmount);
    out.minutes += minutes; out.grossUsd += gross; out.discountUsd += disc; out.netUsd += net;
    const repo = String(i.repositoryName ?? '');
    if (repo) {
      const r = (out.byRepo[repo] ??= { minutes: 0, netUsd: 0, grossUsd: 0 });
      r.minutes += minutes; r.netUsd += net; r.grossUsd += gross;
    }
    const sku = String(i.sku ?? 'Actions');
    const s = (out.bySku[sku] ??= { minutes: 0, netUsd: 0 });
    s.minutes += minutes; s.netUsd += net;
  }
  return out;
}

// GitHub's older per-owner minutes report (GET /users/{u}/settings/billing/actions): minutes already multiplied by
// runner type (Linux 1x, Windows 2x, macOS 10x). Used when the usage report can't be read. `paidMinutes` are the
// ones past the free allowance, which is what the budget counts; priced at the Linux rate they are the spend.
export interface BillingMinutes { totalMinutes: number; paidMinutes: number; includedMinutes: number; usdPaid: number; byRunner: Record<string, number> }

export function parseActionsMinutes(body: unknown): BillingMinutes | null {
  const b = body as { total_minutes_used?: unknown; total_paid_minutes_used?: unknown; included_minutes?: unknown; minutes_used_breakdown?: Record<string, unknown> } | null;
  if (!b || typeof b !== 'object' || typeof b.total_minutes_used !== 'number') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const byRunner: Record<string, number> = {};
  for (const [k, v] of Object.entries(b.minutes_used_breakdown ?? {})) if (num(v) > 0) byRunner[k] = num(v);
  const paid = num(b.total_paid_minutes_used);
  return { totalMinutes: num(b.total_minutes_used), paidMinutes: paid, includedMinutes: num(b.included_minutes), usdPaid: Math.round(paid * RUNNER_RATE.ubuntu * 100) / 100, byRunner };
}

export type SpendSource = 'github' | 'github_minutes' | 'estimate';

// Which number is shown: the real usage report, else GitHub's minutes report, else our own recorded runs.
export function pickSpend(billing: BillingActions | null, minutes: BillingMinutes | null, recordedUsd: number): { source: SpendSource; usedUsd: number } {
  if (billing) return { source: 'github', usedUsd: billing.netUsd };
  if (minutes) return { source: 'github_minutes', usedUsd: minutes.usdPaid };
  return { source: 'estimate', usedUsd: recordedUsd };
}

// The Actions budget out of GitHub's budgets list: the one for Actions, in dollars.
export function parseBudget(body: unknown): number | null {
  const list = (body as { budgets?: unknown[] } | null)?.budgets;
  if (!Array.isArray(list)) return null;
  for (const raw of list) {
    const b = raw as Record<string, unknown>;
    const scope = `${b.budget_product_sku ?? ''} ${b.budget_product_skus ?? ''} ${b.budget_type ?? ''} ${b.product ?? ''}`.toLowerCase();
    if (!scope.includes('actions')) continue;
    const amount = b.budget_amount ?? b.amount;
    if (typeof amount === 'number' && amount > 0) return amount;
  }
  return null;
}

// The billing cycle is the calendar month on GitHub: it starts on the 1st (UTC).
export function cycleOf(now: Date): { start: Date; end: Date; daysLeft: number; dayOfCycle: number; days: number } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const days = Math.round((end.getTime() - start.getTime()) / 86400000);
  const dayOfCycle = Math.min(days, Math.max(1, Math.floor((now.getTime() - start.getTime()) / 86400000) + 1));
  return { start, end, days, dayOfCycle, daysLeft: days - dayOfCycle };
}

export interface BudgetStatus {
  usedUsd: number;
  budgetUsd: number;
  percent: number;
  projectedUsd: number; // at the pace so far this cycle
  runsOutOn: string | null; // YYYY-MM-DD, only when it runs out before the cycle ends
  level: 'ok' | 'warn50' | 'warn80' | 'warn95' | 'over';
}

export function budgetStatus(usedUsd: number, budgetUsd: number, now: Date): BudgetStatus {
  const c = cycleOf(now);
  const elapsedDays = Math.max(0.5, (now.getTime() - c.start.getTime()) / 86400000);
  const perDay = usedUsd / elapsedDays;
  const projectedUsd = perDay * c.days;
  const percent = budgetUsd > 0 ? (usedUsd / budgetUsd) * 100 : 0;
  let runsOutOn: string | null = null;
  if (budgetUsd > 0 && usedUsd < budgetUsd && projectedUsd > budgetUsd && perDay > 0) {
    const t = new Date(c.start.getTime() + (budgetUsd / perDay) * 86400000);
    if (t < c.end) runsOutOn = t.toISOString().slice(0, 10);
  }
  const level = percent >= 100 ? 'over' : percent >= 95 ? 'warn95' : percent >= 80 ? 'warn80' : percent >= 50 ? 'warn50' : 'ok';
  return { usedUsd: round2(usedUsd), budgetUsd, percent: Math.round(percent * 10) / 10, projectedUsd: round2(projectedUsd), runsOutOn, level };
}
const round2 = (n: number) => Math.round(n * 100) / 100;

// The fallback when the token can't read billing or the budget: GitHub's current budget.
export const DEFAULT_ACTIONS_BUDGET_USD = 60;

// A short, honest comparison of ways to spend less. Figures use the recorded minutes by kind.
export interface Alternative { title: string; saves: string; detail: string }
export function alternatives(minutesByKind: Partial<Record<JobKind, number>>): Alternative[] {
  const total = Object.values(minutesByKind).reduce((a, b) => a + (b ?? 0), 0);
  const share = (k: JobKind) => (total > 0 ? Math.round(((minutesByKind[k] ?? 0) / total) * 100) : 0);
  const usd = (m: number) => `$${(m * RUNNER_RATE.ubuntu).toFixed(2)}`;
  return [
    { title: 'Self-hosted runner', saves: `up to ${usd(total)} of the Linux minutes so far this cycle`, detail: 'Minutes on your own machine are free on GitHub, but you run and secure it, and it must be on whenever a run starts. Public repos are already free.' },
    { title: 'Fewer checks per push', saves: `checks are ${share('check')}% of the minutes`, detail: 'Cancel superseded runs (concurrency), skip docs-only pushes with path filters, and run the heavy checks once per PR instead of on every push.' },
    { title: 'Lighter previews', saves: `previews are ${share('preview')}% of the minutes`, detail: 'Build a preview only when a task is ready, not on every commit, and delete it when the PR closes.' },
    { title: 'Cache installs and builds', saves: 'a few minutes per run', detail: 'npm and Docker layer caches cut the longest steps in task runs and deploys.' },
  ];
}
