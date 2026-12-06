import { useEffect, useState } from 'react';
import { api, type UsageCombined, type UsageLedger, type UsageLimits, type UsageTagRow } from './api';
import { Modal } from './ui/ui';
import { idRef } from '../../api/src/taskref';
import { tokensText, usdText } from './Usage';
import { clampPercent, minutesText, providerLabel, purposeLabel, ringDash, ringLabel, ringLevel, RING_C } from './usagemeter';

// One circle that fills with the percentage in the middle (OP #717, part 2 of plan #701).
function Ring({ what, percent, tip }: { what: string; percent: number | null; tip: string }) {
  const lvl = ringLevel(percent);
  return (
    <span className={`um-ring um-${lvl}`} role="img" aria-label={ringLabel(what, percent)} data-tip={tip}>
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
        <circle cx="12" cy="12" r="10" className="um-track" />
        <circle cx="12" cy="12" r="10" className="um-fill" strokeDasharray={`${ringDash(percent)} ${RING_C}`} transform="rotate(-90 12 12)" />
      </svg>
      <b>{percent == null ? '–' : clampPercent(percent)}</b>
    </span>
  );
}

interface Data { lim: UsageLimits; week: UsageCombined | null; providers: UsageTagRow[]; purposes: UsageTagRow[]; ledger: UsageLedger | null }

async function load(): Promise<Data> {
  const [lim, week, providers, purposes, ledger] = await Promise.all([
    api.usageLimits(),
    api.usageCombined(7).catch(() => null),
    api.usageByTag('provider', 7).catch(() => []),
    api.usageByTag('purpose', 7).catch(() => []),
    api.usageLedger(7).catch(() => null),
  ]);
  return { lim, week, providers, purposes, ledger };
}

export function UsageMeter({ onOpenPage }: { onOpenPage?: () => void }) {
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let stop = false;
    const go = () => load().then((x) => { if (!stop) setD(x); }, () => undefined);
    void go();
    const t = setInterval(go, 5 * 60000);
    return () => { stop = true; clearInterval(t); };
  }, []);
  if (!d) return null;
  const ai = d.lim.money.percent;
  const act = d.lim.actions ? d.lim.actions.percent : null;
  return (
    <>
      <button type="button" className="um-btn" data-usage-meter aria-label="Usage: open the usage table" onClick={() => setOpen(true)}>
        <Ring what="AI usage" percent={ai} tip={`AI usage ${clampPercent(ai)}%`} />
        <Ring what="Actions usage" percent={act} tip={act == null ? 'Actions usage unknown' : `Actions usage ${clampPercent(act)}%`} />
      </button>
      {open && (
        <Modal title="Usage" onClose={() => setOpen(false)}>
          <div className="um-table" data-usage-table>
            <table>
              <thead><tr><th>Meter</th><th>Used</th><th>Plan</th><th>%</th></tr></thead>
              <tbody>
                <tr>
                  <td>AI model usage, this month</td>
                  <td>{usdText(d.lim.money.usedUsd)}</td>
                  <td>{usdText(d.lim.money.limitUsd)} (API-equivalent)</td>
                  <td>{clampPercent(ai)}%</td>
                </tr>
                <tr>
                  <td>GitHub Actions, this cycle</td>
                  <td>{d.lim.actions ? usdText(d.lim.actions.usedUsd) : 'not available'}</td>
                  <td>{d.lim.actions ? usdText(d.lim.actions.budgetUsd) : '–'}</td>
                  <td>{act == null ? '–' : `${clampPercent(act)}%`}</td>
                </tr>
              </tbody>
            </table>
            {d.week && (
              <>
                <h3>AI usage this week, all together</h3>
                <table>
                  <thead><tr><th>Where</th><th>Tokens</th><th>API price</th></tr></thead>
                  <tbody>
                    <tr><td>OpenPocket runs</td><td>{tokensText(d.week.openpocket.tokens)}</td><td>{usdText(d.week.openpocket.costUsd)}</td></tr>
                    <tr><td>Outside OpenPocket (ccusage)</td><td>{d.week.outside.tokens ? tokensText(d.week.outside.tokens) : 'not reported'}</td><td>{d.week.outside.tokens ? usdText(d.week.outside.costUsd) : '–'}</td></tr>
                    <tr className="um-total"><td>Total</td><td>{tokensText(d.week.total.tokens)}</td><td>{usdText(d.week.total.costUsd)}</td></tr>
                  </tbody>
                </table>
                {d.week.outside.tokens === 0 && <p className="muted small">Nothing from outside OpenPocket yet: run <code>ccusage daily --json</code> on the Mac and send it, so the total counts it.</p>}
              </>
            )}
            {d.providers.length > 0 && (
              <>
                <h3>By provider, last 7 days</h3>
                <table>
                  <thead><tr><th>Provider</th><th>Runs</th><th>Tokens</th></tr></thead>
                  <tbody>{d.providers.map((p) => <tr key={p.key}><td>{providerLabel(p.key)}</td><td>{p.runs}</td><td>{tokensText(p.tokens)}</td></tr>)}</tbody>
                </table>
              </>
            )}
            {d.purposes.length > 0 && (
              <>
                <h3>By what the run was for</h3>
                <table>
                  <thead><tr><th>Purpose</th><th>Runs</th><th>Tokens</th></tr></thead>
                  <tbody>{d.purposes.map((p) => <tr key={p.key}><td>{purposeLabel(p.key)}</td><td>{p.runs}</td><td>{tokensText(p.tokens)}</td></tr>)}</tbody>
                </table>
              </>
            )}
            {d.ledger && d.ledger.jobs > 0 && (
              <>
                <h3>Actions minutes, last 7 days: {minutesText(d.ledger.minutes)} ({minutesText(d.ledger.wastedMinutes)} cancelled or failed)</h3>
                <table>
                  <thead><tr><th>Workflow · job</th><th>Jobs</th><th>Minutes</th></tr></thead>
                  <tbody>{d.ledger.byWorkflowJob.slice(0, 8).map((r) => <tr key={`${r.workflow}/${r.job}`}><td>{r.workflow} · {r.job}</td><td>{r.jobs}</td><td>{r.minutes}</td></tr>)}</tbody>
                </table>
                {d.ledger.byTask.length > 0 && (
                  <table>
                    <thead><tr><th>Task</th><th>Jobs</th><th>Minutes</th></tr></thead>
                    <tbody>{d.ledger.byTask.slice(0, 5).map((r) => <tr key={r.taskId}><td>{idRef(r.taskId)}</td><td>{r.jobs}</td><td>{r.minutes}</td></tr>)}</tbody>
                  </table>
                )}
                {d.ledger.byFeature.length > 0 && (
                  <table>
                    <thead><tr><th>Feature</th><th>Jobs</th><th>Minutes</th></tr></thead>
                    <tbody>{d.ledger.byFeature.slice(0, 5).map((r) => <tr key={r.releaseId}><td>Feature {r.releaseId}</td><td>{r.jobs}</td><td>{r.minutes}</td></tr>)}</tbody>
                  </table>
                )}
              </>
            )}
            <p className="muted small">The circles show use against your plan: the monthly AI limit and the GitHub Actions budget. Providers without a known limit show a dash. Nothing is blocked from here.</p>
            {onOpenPage && <button type="button" className="um-more" onClick={() => { setOpen(false); onOpenPage(); }}>Open the full usage page</button>}
          </div>
        </Modal>
      )}
    </>
  );
}
