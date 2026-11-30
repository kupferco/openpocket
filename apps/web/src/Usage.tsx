import { idRef } from '../../api/src/taskref';
import { useEffect, useState } from 'react';
import { api, type UsageLine, type UsageReport, type UsageRow } from './api';

export const tokensText = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
export const usdText = (n: number): string => `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`;
// "2026-12-01" -> "1 Dec" (UTC, so the date doesn't shift with the viewer's zone).
export const resetDate = (iso: string): string => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const rowTokens = (u: UsageRow): number => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;

// One fetch shared by every card and project on the page.
let taskCache: Promise<Record<number, UsageLine>> | null = null;
let projectCache: Promise<Record<number, UsageLine>> | null = null;
function useLines(kind: 'task' | 'project'): Record<number, UsageLine> | null {
  const [lines, setLines] = useState<Record<number, UsageLine> | null>(null);
  useEffect(() => {
    let stop = false;
    const p = kind === 'task' ? (taskCache ??= api.taskUsage()) : (projectCache ??= api.projectUsage());
    p.then((l) => { if (!stop) setLines(l); }, () => { if (kind === 'task') taskCache = null; else projectCache = null; });
    return () => { stop = true; };
  }, [kind]);
  return lines;
}

// Small usage line on a task card (all runs) or a project (this month). Nothing recorded says so, never "0".
export function UsageLineText({ kind, id }: { kind: 'task' | 'project'; id: number }) {
  const lines = useLines(kind);
  if (!lines) return null;
  const l = lines[id];
  return (
    <p className="muted small usage-line" data-usage={kind}>
      {l ? `Agent usage${kind === 'project' ? ' this month' : ''}: ${l.runs} run${l.runs === 1 ? '' : 's'}, ${tokensText(l.tokens)} tokens, about ${usdText(l.costUsd)} at API prices${l.minutes ? `, ${l.minutes} min` : ''}` : 'Agent usage: not recorded'}
    </p>
  );
}

function Meter({ percent, level, label }: { percent: number; level: string; label: string }) {
  return (
    <div className={`meter meter-${level}`} role="img" aria-label={label}>
      <div className="meter-fill" style={{ width: `${Math.min(100, Math.max(2, percent))}%` }} />
    </div>
  );
}

export function UsagePage() {
  const [r, setR] = useState<UsageReport | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => void api.usage().then(setR, (e: Error) => setErr(e.message)), []);
  if (err) return <p className="error" role="alert">{err}</p>;
  if (!r) return <p className="muted">Loading usage…</p>;
  const a = r.actions;
  const max = Math.max(0.01, ...r.days.map((d) => d.total));
  const periods: [string, UsageRow][] = [['Today', r.today], ['This week', r.week], ['This month', r.month]];
  return (
    <div className="usage">
      <p className="muted usage-note">{r.note}</p>

      {a && (
        <section className="card" aria-labelledby="u-actions">
          <h2 id="u-actions">GitHub Actions</h2>
          <p><strong>{usdText(a.budget.usedUsd)}</strong> of {usdText(a.budget.budgetUsd)}{a.budget.budgetSource === 'default' ? ' (assumed)' : ''} budget used ({Math.round(a.budget.percent)}%), {a.cycle.daysLeft} days left in the cycle; resets on {resetDate(a.cycle.resetsOn ?? a.cycle.end)}</p>
          <Meter percent={a.budget.percent} level={a.budget.level} label={`${Math.round(a.budget.percent)} percent of the Actions budget used`} />
          <p className="muted small">
            <strong>{a.source === 'estimate' ? 'Estimate.' : a.source === 'github' ? 'From GitHub billing.' : 'From GitHub minutes.'}</strong>{' '}
            {a.source === 'github' ? 'Real usage for the whole account: all repos and workflows, minutes priced by runner type.' : a.sourceNote} At this pace about {usdText(a.budget.projectedUsd)} by the end of the cycle
            {a.budget.runsOutOn ? `; the budget runs out on ${a.budget.runsOutOn}` : ''}.
          </p>
          {a.recorded.byKind.length > 0 && (
            <>
              <h3>By kind of job</h3>
              <ul className="usage-rows">{a.recorded.byKind.map((k) => <li key={k.kind}><span>{k.kind}</span><span>{k.minutes} min · {k.runs} runs · {usdText(k.usd)}</span></li>)}</ul>
              <h3>By project</h3>
              <ul className="usage-rows">{a.recorded.byProject.map((p) => <li key={p.projectId}><span>{p.name}</span><span>{p.minutes} min · {usdText(p.usd)}</span></li>)}</ul>
            </>
          )}
          <h3>Ways to spend less</h3>
          <ul className="usage-alt">{a.alternatives.map((x) => <li key={x.title}><strong>{x.title}</strong> <span className="muted">({x.saves})</span><br /><span className="muted small">{x.detail}</span></li>)}</ul>
        </section>
      )}

      <section className="card" aria-labelledby="u-agents">
        <h2 id="u-agents">Agents</h2>
        <p>
          <strong>{usdText(r.limit.usedUsd)}</strong> of the {usdText(r.limit.usd)} monthly limit ({Math.round(r.limit.percent)}%), API-equivalent dollars
        </p>
        <Meter percent={r.limit.percent} level={r.limit.level} label={`${Math.round(r.limit.percent)} percent of the monthly limit used`} />
        <div className="usage-periods">
          {periods.map(([name, u]) => (
            <div key={name}>
              <span className="muted small">{name}</span>
              <strong>{u.runs ? `${tokensText(rowTokens(u))} tokens` : 'not recorded'}</strong>
              {u.runs > 0 && <span className="small">about {usdText(u.costUsd)} · {u.runs} runs</span>}
            </div>
          ))}
        </div>
        <h3>Last 30 days</h3>
        <div className="usage-bars" role="img" aria-label="Agent cost per day over the last 30 days">
          {r.days.map((d) => <div key={d.day} className="usage-bar" title={`${d.day}: ${usdText(d.total)}`} style={{ height: `${Math.max(2, (d.total / max) * 100)}%` }} />)}
        </div>
        {r.projects.length > 0 && (
          <>
            <h3>By project this month</h3>
            <ul className="usage-rows">{r.projects.map((p) => <li key={p.id}><span>{p.name}</span><span>{tokensText(rowTokens(p))} tokens · {usdText(p.costUsd)}</span></li>)}</ul>
          </>
        )}
        {r.machines && r.machines.length > 0 && (
          <>
            <h3>By machine this month</h3>
            <ul className="usage-rows">{r.machines.map((m) => (
              <li key={`${m.machineId}-${m.billing}`}>
                <span>{m.name}{m.billing === 'subscription' ? ' · Subscription' : m.billing === 'api_key' ? ' · API key' : ''}</span>
                <span>{m.runs} run{m.runs === 1 ? '' : 's'} · {Math.round(m.durationMs / 60000)} min{rowTokens(m) ? ` · ${tokensText(rowTokens(m))} tokens` : ''}{m.billing === 'subscription' ? '' : ` · ${usdText(m.costUsd)}`}</span>
              </li>
            ))}</ul>
          </>
        )}
        {r.models && r.models.length > 0 && (
          <>
            <h3>By model this month</h3>
            <ul className="usage-rows" data-usage-models>{r.models.map((m) => (
              <li key={m.model ?? 'none'}>
                <span title={m.model ?? undefined}>{m.label}</span>
                <span>{m.runs} run{m.runs === 1 ? '' : 's'}{rowTokens(m) ? ` · ${tokensText(rowTokens(m))} tokens` : ''}{m.costUsd > 0 ? ` · ${usdText(m.costUsd)}` : ''}</span>
              </li>
            ))}</ul>
          </>
        )}
        {r.tasks.length > 0 && (
          <>
            <h3>Biggest tasks this month</h3>
            <ul className="usage-rows">{r.tasks.map((t) => <li key={t.id}><span>{idRef(t.id)} {t.title}</span><span>{tokensText(rowTokens(t))} tokens · {usdText(t.costUsd)}</span></li>)}</ul>
          </>
        )}
        {r.month.runs === 0 && <p className="muted">No agent runs recorded yet this month.</p>}
      </section>

      {a && a.hosting.length > 0 && (
        <section className="card" aria-labelledby="u-host">
          <h2 id="u-host">Hosting and databases</h2>
          <ul className="usage-rows">
            {a.hosting.map((h) => (
              <li key={`${h.provider}${h.projectId}`}>
                <span>{h.provider}</span>
                <span>{h.amountUsd == null ? 'not available' : `${usdText(h.amountUsd)} (${h.source === 'api' ? 'from billing' : 'estimate'})`}</span>
                {h.note && <span className="muted small usage-hostnote">{h.note}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
