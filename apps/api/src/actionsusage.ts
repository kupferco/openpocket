// Records GitHub Actions minutes per run and builds the Actions spend report (plan #325 part 2).
import * as github from './github.js';
import { alternatives, budgetStatus, classifyRun, cycleOf, DEFAULT_ACTIONS_BUDGET_USD, estimateCostUsd, parseActionsMinutes, parseBillingUsage, parseBudget, parseTiming, pickSpend, taskFromTitle, type BillingActions, type BillingMinutes, type BudgetStatus, type SpendSource } from './actionsbilling.js';
import { ledgerJobs } from './actionsledger.js';
import { actionsBreakdown, costSnapshots, knownRunIds, ledgerRunIds, recordActionsRun, recordLedgerJobs, saveCostSnapshot, type ActionsBreakdown, type CostSnapshot } from './repos/actions.js';
import { collectCosts, periodOf } from './costs.js';
import { listProjects } from './repos/projects.js';

const LOOKBACK_DAYS = 3; // minimum; the first sync of a cycle goes back to the cycle's start (below)
const MAX_TIMINGS_PER_REPO = 60;

// Lists recent finished runs of every onboarded repo and records the timing of the ones not seen yet. Returns how many were recorded.
export async function syncActionsRuns(now: Date = new Date()): Promise<number> {
  let n = 0;
  // Back to the start of the billing cycle, so a fresh install or a long gap doesn't leave the estimate at $0.
  const back = Math.max(LOOKBACK_DAYS * 86400000, now.getTime() - cycleOf(now).start.getTime());
  const since = new Date(now.getTime() - back).toISOString();
  for (const p of await listProjects()) {
    if (!p.enabled || !p.onboardedAt) continue;
    const repo = { owner: p.repoOwner, name: p.repoName };
    try {
      const runs = (await github.completedRunsSince(repo, since)).filter((r) => r.startedAt && Date.parse(r.startedAt) >= Date.parse(since));
      const known = await knownRunIds(runs.map((r) => r.id));
      // The job ledger: runs whose jobs are not stored yet (a run seen before the ledger existed is filled too).
      const inLedger = await ledgerRunIds(runs.map((r) => r.id));
      for (const r of runs.filter((r) => !inLedger.has(r.id)).slice(0, MAX_TIMINGS_PER_REPO)) {
        const jobs = await github.runJobsRaw(repo, r.id);
        if (jobs) await recordLedgerJobs(ledgerJobs({ id: r.id, projectId: p.id, path: r.path, name: r.name, title: r.title, event: r.event, branch: r.branch, attempt: r.attempt, prNumber: r.prNumber }, jobs));
      }
      for (const r of runs.filter((r) => !known.has(r.id)).slice(0, MAX_TIMINGS_PER_REPO)) {
        const t = parseTiming(await github.runTiming(repo, r.id));
        if (!t) continue;
        const kind = classifyRun({ path: r.path, name: r.name, event: r.event });
        await recordActionsRun({
          runId: r.id, projectId: p.id, taskId: taskFromTitle(r.title), workflow: r.path.split('/').pop() ?? r.name, kind, event: r.event,
          ubuntuMs: t.ubuntuMs, windowsMs: t.windowsMs, macosMs: t.macosMs, costUsd: estimateCostUsd(t), startedAt: r.startedAt,
        });
        n++;
      }
    } catch (err) {
      console.error(`actions sync of ${p.repoOwner}/${p.repoName} failed`, err);
    }
  }
  return n;
}

export interface ActionsReport {
  cycle: { start: string; end: string; resetsOn: string; daysLeft: number };
  // Real numbers from GitHub billing when it can be read, then GitHub's minutes report, else our own recorded minutes at the published rate.
  source: SpendSource;
  sourceNote: string | null;
  budget: BudgetStatus & { budgetSource: 'github' | 'default' };
  billing: BillingActions | null;
  recorded: ActionsBreakdown & { byProject: (ActionsBreakdown['byProject'][number] & { name: string })[] };
  alternatives: ReturnType<typeof alternatives>;
  hosting: CostSnapshot[];
  note: string;
}

export async function actionsReport(now: Date = new Date(), userId?: number): Promise<ActionsReport> {
  const projects = await listProjects(userId);
  const c = cycleOf(now);
  const recorded = await actionsBreakdown(c.start, c.end, userId);
  const owners = [...new Set(projects.map((p) => p.repoOwner))];

  let billing: BillingActions | null = null;
  let budgetUsd: number | null = null;
  const reasons: string[] = [];
  for (const o of owners) {
    const u = await github.billingUsage(o, now.getUTCFullYear(), now.getUTCMonth() + 1);
    const parsed = u.ok ? parseBillingUsage(u.body) : null;
    if (parsed) {
      billing = billing ? mergeBilling(billing, parsed) : parsed;
      const b = await github.billingBudgets(o);
      budgetUsd ??= b.ok ? parseBudget(b.body) : null;
    } else if (!u.ok) reasons.push(`${o}: ${u.reason}`);
  }
  // The usage report is the real thing; when the token can't read it, GitHub's minutes report (already multiplied by runner type).
  let minutes: BillingMinutes | null = null;
  if (!billing) {
    for (const o of owners) {
      const m = await github.billingActionsMinutes(o);
      const parsed = m.ok ? parseActionsMinutes(m.body) : null;
      if (parsed) {
        minutes = minutes ? { totalMinutes: minutes.totalMinutes + parsed.totalMinutes, paidMinutes: minutes.paidMinutes + parsed.paidMinutes, includedMinutes: minutes.includedMinutes + parsed.includedMinutes, usdPaid: minutes.usdPaid + parsed.usdPaid, byRunner: minutes.byRunner } : parsed;
        const b = await github.billingBudgets(o);
        budgetUsd ??= b.ok ? parseBudget(b.body) : null;
      }
    }
  }
  const spend = pickSpend(billing, minutes, recorded.recordedUsd);
  const status = budgetStatus(spend.usedUsd, budgetUsd ?? DEFAULT_ACTIONS_BUDGET_USD, now);
  const minutesByKind = Object.fromEntries(recorded.byKind.map((k) => [k.kind, k.minutes]));

  const period = periodOf(now);
  const hosting = await collectCosts(projects.map((p) => p.previewKind), period);
  for (const h of hosting) await saveCostSnapshot(h).catch(() => undefined);

  return {
    // GitHub's cycle is the calendar month (UTC); it resets on `resetsOn`.
    cycle: { start: c.start.toISOString().slice(0, 10), end: c.end.toISOString().slice(0, 10), resetsOn: c.end.toISOString().slice(0, 10), daysLeft: c.daysLeft },
    source: spend.source,
    sourceNote: spend.source === 'github' ? null
      : spend.source === 'github_minutes' ? `GitHub's usage report could not be read (${reasons.join('; ') || 'no access'}). Showing GitHub's own minutes total for the account (all repos, Windows and macOS already multiplied), paid minutes at the Linux rate.`
      : `GitHub billing could not be read (${reasons.join('; ') || 'no repos'}). Showing only the runs OpenPocket recorded at the published rate: an estimate that can be well below the real spend, because it misses other repos, runs before recording started and the free-allowance split.`,
    budget: { ...status, budgetSource: budgetUsd != null ? 'github' : 'default' },
    billing,
    recorded: { ...recorded, byProject: recorded.byProject.map((p) => ({ ...p, name: projects.find((x) => x.id === p.projectId)?.name ?? `Project ${p.projectId}` })) },
    alternatives: alternatives(minutesByKind),
    hosting: hosting.length ? hosting : await costSnapshots(period),
    note: 'Counts agent and pipeline work in the repos OpenPocket manages, not your own use of the same accounts.',
  };
}

function mergeBilling(a: BillingActions, b: BillingActions): BillingActions {
  const sum = <T extends Record<string, { minutes: number; netUsd: number }>>(x: T, y: T): T => {
    const out: Record<string, { minutes: number; netUsd: number }> = { ...x };
    for (const [k, v] of Object.entries(y)) out[k] = { ...(out[k] ?? { minutes: 0, netUsd: 0 }), minutes: (out[k]?.minutes ?? 0) + v.minutes, netUsd: (out[k]?.netUsd ?? 0) + v.netUsd };
    return out as T;
  };
  return { minutes: a.minutes + b.minutes, grossUsd: a.grossUsd + b.grossUsd, discountUsd: a.discountUsd + b.discountUsd, netUsd: a.netUsd + b.netUsd, byRepo: { ...a.byRepo, ...b.byRepo }, bySku: sum(a.bySku, b.bySku) };
}
