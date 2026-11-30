// Reads the current usage against the limits and says whether new runs may start (plan #325 part 4).
// The money limit comes from our own run records; the Actions budget from GitHub billing (cached a few minutes).
import { actionsReport } from './actionsusage.js';
import type { BudgetStatus } from './actionsbilling.js';
import { getMonthlyLimit, usageTotals } from './repos/usage.js';
import { moneyStatus, pauseReason, pauseReasonFor, type MoneyStatus, type Pause, type RunTarget } from './usagelimits.js';

const monthStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export const monthKey = (now: Date) => now.toISOString().slice(0, 7);

export async function currentMoney(now: Date = new Date()): Promise<MoneyStatus> {
  const used = await usageTotals({ since: monthStart(now), until: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) });
  return moneyStatus(used.costUsd, await getMonthlyLimit());
}

let cached: { at: number; budget: (BudgetStatus & { budgetSource: string }) | null; cycle: string } | null = null;
const TTL_MS = 5 * 60_000;

// The Actions budget; null when nothing could be read. Never throws.
export async function currentActions(now: Date = new Date(), fresh = false): Promise<{ budget: (BudgetStatus & { budgetSource: string }) | null; cycle: string }> {
  if (!fresh && cached && now.getTime() - cached.at < TTL_MS) return cached;
  try {
    const r = await actionsReport(now);
    cached = { at: now.getTime(), budget: r.budget, cycle: r.cycle.start };
  } catch (err) {
    console.error('actions budget read failed', err);
    cached = { at: now.getTime(), budget: null, cycle: now.toISOString().slice(0, 7) };
  }
  return cached;
}

export interface UsageState { money: MoneyStatus; actions: ({ cycle: string } & BudgetStatus) | null; pause: Pause | null }

export async function usageState(now: Date = new Date(), fresh = false): Promise<UsageState> {
  const money = await currentMoney(now);
  const a = await currentActions(now, fresh);
  return { money, actions: a.budget ? { ...a.budget, cycle: a.cycle } : null, pause: pauseReason(money, a.budget) };
}

export class RunsPausedError extends Error {
  constructor(readonly pause: Pause) {
    super(pause.text);
  }
}

// Throws RunsPausedError when a limit holds new runs.
export async function assertRunsAllowed(target: RunTarget = 'github'): Promise<void> {
  const { money, actions } = await usageState();
  const pause = pauseReasonFor(target, money, actions);
  if (pause) throw new RunsPausedError(pause);
}
