// Health and alert hooks (OP #727). Pure rules here; the reads and the post are in healthwire.ts.
// `/healthz` stays a cheap "the process is up". `/healthz/deep` says whether the instance does its work,
// so an uptime check can alert on a 503: the database answers, the sweep ran lately, no webhook delivery failed.

export const SWEEP_STALE_MS = 5 * 60_000;

export interface HealthInput {
  dbOk: boolean;
  /** Milliseconds since the last finished sweep, null when none ran yet since start. */
  sweepAgeMs: number | null;
  /** Webhook deliveries that ended `failed` in the last hour. */
  failedWebhooks: number;
  killSwitchOn: boolean;
  /** The instance has been up for this long (a fresh start has no sweep yet). */
  uptimeMs: number;
}

export interface HealthReport { ok: boolean; problems: string[]; notes: string[] }

export function evaluateHealth(i: HealthInput): HealthReport {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!i.dbOk) problems.push('The database does not answer.');
  if (i.sweepAgeMs === null ? i.uptimeMs > SWEEP_STALE_MS : i.sweepAgeMs > SWEEP_STALE_MS)
    problems.push(`The background sweep has not finished in the last ${Math.round(SWEEP_STALE_MS / 60_000)} minutes.`);
  if (i.failedWebhooks > 0) problems.push(`${i.failedWebhooks} webhook ${i.failedWebhooks === 1 ? 'delivery' : 'deliveries'} failed in the last hour.`);
  if (i.killSwitchOn) notes.push('The kill switch is on: new work is refused.');
  return { ok: problems.length === 0, problems, notes };
}

// One alert per change: the same set of problems is not sent twice; recovery is sent once.
export function alertText(prev: string | null, report: HealthReport): { key: string; text: string | null } {
  const key = report.problems.join('|');
  if (key === (prev ?? '')) return { key, text: null };
  if (!key) return { key, text: 'OpenPocket is healthy again.' };
  return { key, text: `OpenPocket needs a look: ${report.problems.join(' ')}` };
}
