import { idRef } from './taskref.js';
// The Usage page and the voice summary (plan #325 part 3). Counts agent work only: what each run reported.
import { pool } from './db.js';
import { usageByCoder, usageByDay, usageByMachine, usageByModel, usageGrouped, usageTotals, type CoderUsage, type MachineUsage, type ModelUsage, type UsageGroup, type UsageRow } from './repos/usage.js';
import { claudeEquivalent, coderText, expectedRoundCost, isCoder, CODER_LABEL } from './coder.js';
import { config } from './config.js';
import { listProjects } from './repos/projects.js';
import { actionsReport, type ActionsReport } from './actionsusage.js';
import { modelLabel } from './models.js';

// Q3: there is always a money limit, API-equivalent dollars per month. Enforcing it is part 5.
export const DEFAULT_MONTHLY_LIMIT_USD = 100;

export const totalTokens = (u: Pick<UsageRow, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number =>
  u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;

export function startOfDay(now: Date): Date { return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())); }
export function startOfWeek(now: Date): Date { const d = startOfDay(now); return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000); }
export function startOfMonth(now: Date): Date { return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); }

export const fmtTokens = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
export const fmtUsd = (n: number): string => `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`;

// One sentence that reads well aloud.
export function usageSentence(period: string, u: UsageRow, running: number): string {
  const now = running === 0 ? 'nothing is running now' : `${running} agent${running === 1 ? ' is' : 's are'} running now`;
  if (u.runs === 0) return `${period} the agents have no recorded runs; ${now}.`;
  return `${period} the agents used about ${fmtTokens(totalTokens(u))} tokens over ${u.runs} run${u.runs === 1 ? '' : 's'}, about ${fmtUsd(u.costUsd)} at API prices; ${now}.`;
}

export interface UsageReport {
  today: UsageRow; week: UsageRow; month: UsageRow;
  limit: { usd: number; usedUsd: number; percent: number; level: 'ok' | 'warn80' | 'over' };
  days: { day: string; total: number; byProject: Record<number, number> }[];
  projects: (UsageGroup & { name: string })[];
  tasks: (UsageGroup & { title: string })[];
  actions: ActionsReport | null;
  // Per machine this month (null name = GitHub Actions). Subscription runs: usage only, costUsd 0 and not counted to the limit.
  machines: (MachineUsage & { name: string })[];
  // Per coding agent this month (OP #535): runs, tokens and dollars, what the same tokens would cost on Claude, and dollars per run.
  coders: CoderLine[];
  // What one typical small round costs on each agent, at API prices.
  expectedRound: { claude: number; grok: number; grokModel: string };
  // Coding sessions per Claude model this month (OP #536); label "Not reported" when the run did not say.
  models: (ModelUsage & { label: string })[];
  note: string;
}

export interface CoderLine { coder: string; label: string; models: string[]; runs: number; tokens: number; costUsd: number; claudeEquivalentUsd: number; perRunUsd: number }

// One line per agent; its models listed, money summed. Pure.
export function coderLines(rows: CoderUsage[]): CoderLine[] {
  const by = new Map<string, CoderLine>();
  for (const r of rows) {
    const key = isCoder(r.coder) ? r.coder : 'claude';
    const l = by.get(key) ?? { coder: key, label: CODER_LABEL[key], models: [], runs: 0, tokens: 0, costUsd: 0, claudeEquivalentUsd: 0, perRunUsd: 0 };
    l.runs += r.runs;
    l.tokens += totalTokens(r);
    l.costUsd += r.costUsd;
    l.claudeEquivalentUsd += key === 'claude' ? r.costUsd : claudeEquivalent(r);
    if (r.model && !l.models.includes(r.model)) l.models.push(r.model);
    by.set(key, l);
  }
  return [...by.values()].map((l) => ({ ...l, costUsd: round3(l.costUsd), claudeEquivalentUsd: round3(l.claudeEquivalentUsd), perRunUsd: l.runs ? round3(l.costUsd / l.runs) : 0 }))
    .sort((a, b) => b.runs - a.runs);
}
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

// "Grok did 12 runs for about $0.90; the same work on Claude would be about $14."
export function coderSentence(l: CoderLine): string {
  const base = `${coderText(l.coder)} did ${l.runs} run${l.runs === 1 ? '' : 's'} for about ${fmtUsd(l.costUsd)}`;
  return l.coder === 'grok' && l.claudeEquivalentUsd > l.costUsd ? `${base}; the same tokens on Claude would be about ${fmtUsd(l.claudeEquivalentUsd)}.` : `${base}.`;
}

export async function usageReport(now: Date = new Date(), userId?: number): Promise<UsageReport> {
  const today = await usageTotals({ since: startOfDay(now), userId });
  const week = await usageTotals({ since: startOfWeek(now), userId });
  const month = await usageTotals({ since: startOfMonth(now), userId });
  const projects = await listProjects(userId);
  const days30 = new Date(startOfDay(now).getTime() - 29 * 86400000);
  const byDay = new Map<string, { day: string; total: number; byProject: Record<number, number> }>();
  for (let i = 0; i < 30; i++) {
    const day = new Date(days30.getTime() + i * 86400000).toISOString().slice(0, 10);
    byDay.set(day, { day, total: 0, byProject: {} });
  }
  for (const r of await usageByDay(days30, userId)) {
    const d = byDay.get(r.day);
    if (d) { d.total += r.costUsd; d.byProject[r.projectId] = (d.byProject[r.projectId] ?? 0) + r.costUsd; }
  }
  const grouped = await usageGrouped('task', startOfMonth(now), 20, userId);
  const titles = grouped.length ? await pool.query('SELECT id, title FROM tasks WHERE id = ANY($1::bigint[])', [grouped.map((g) => g.id)]) : { rows: [] as { id: string; title: string }[] };
  const percent = (month.costUsd / DEFAULT_MONTHLY_LIMIT_USD) * 100;
  return {
    today, week, month,
    limit: { usd: DEFAULT_MONTHLY_LIMIT_USD, usedUsd: month.costUsd, percent: Math.round(percent * 10) / 10, level: percent >= 100 ? 'over' : percent >= 80 ? 'warn80' : 'ok' },
    days: [...byDay.values()],
    projects: (await usageGrouped('project', startOfMonth(now), 500, userId)).map((g) => ({ ...g, name: projects.find((p) => p.id === g.id)?.name ?? `Project ${g.id}` })),
    tasks: grouped.map((g) => ({ ...g, title: String(titles.rows.find((t) => Number(t.id) === g.id)?.title ?? idRef(g.id)) })),
    actions: await actionsReport(now, userId).catch(() => null),
    machines: await machineUsage(now, userId),
    coders: coderLines(await usageByCoder(startOfMonth(now), userId)),
    expectedRound: { ...expectedRoundCost(config.grokModel), grokModel: config.grokModel },
    models: (await usageByModel(startOfMonth(now), userId)).map((m) => ({ ...m, label: modelLabel(m.model) ?? 'Not reported' })),
    note: 'Counts agent work only, not your own use of the same membership. Dollars are API-equivalent: what the runs would cost at API prices, not a charge. Runs before this shipped are not recorded.',
  };
}

export interface TaskUsageLine { runs: number; tokens: number; costUsd: number; minutes: number }

// The small line on each task card, per task, all time.
export async function taskUsageLines(userId?: number): Promise<Record<number, TaskUsageLine>> {
  const out: Record<number, TaskUsageLine> = {};
  for (const g of await usageGrouped('task', new Date(0), 5000, userId)) out[g.id] = { runs: g.runs, tokens: totalTokens(g), costUsd: g.costUsd, minutes: Math.round(g.durationMs / 60000) };
  return out;
}

async function machineUsage(now: Date, userId?: number): Promise<(MachineUsage & { name: string })[]> {
  const rows = await usageByMachine(startOfMonth(now), userId);
  const ids = rows.map((r) => r.machineId).filter((x): x is number => x != null);
  const names = ids.length ? await pool.query<{ id: string; name: string }>('SELECT id, name FROM runners WHERE id = ANY($1::bigint[])', [ids]) : { rows: [] };
  return rows.map((r) => ({ ...r, name: r.machineId == null ? 'GitHub Actions' : names.rows.find((n) => Number(n.id) === r.machineId)?.name ?? `Machine ${r.machineId}` }));
}
