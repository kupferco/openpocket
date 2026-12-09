import { pool } from './db.js';
import { alertText, evaluateHealth, type HealthReport } from './health.js';
import { getKillSwitch } from './userlimitsdb.js';

const startedAt = Date.now();
let lastSweepAt: number | null = null;
export const markSweepDone = (): void => { lastSweepAt = Date.now(); };

export async function healthReport(now = Date.now()): Promise<HealthReport> {
  let dbOk = true;
  let failed = 0;
  try {
    failed = Number((await pool.query(`SELECT count(*) AS n FROM webhook_log WHERE status = 'failed' AND received_at > now() - interval '1 hour'`)).rows[0]?.n ?? 0);
  } catch {
    dbOk = false;
  }
  return evaluateHealth({
    dbOk, failedWebhooks: failed, uptimeMs: now - startedAt,
    sweepAgeMs: lastSweepAt === null ? null : now - lastSweepAt,
    killSwitchOn: dbOk ? (await getKillSwitch().catch(() => ({ on: false }))).on : false,
  });
}

// The alert hook: POSTs `{ text }` (Slack-compatible) to ALERT_WEBHOOK_URL. Never throws; without a URL it only logs.
let lastKey: string | null = null;
export async function sendHealthAlert(post: typeof fetch = fetch): Promise<void> {
  const { key, text } = alertText(lastKey, await healthReport());
  lastKey = key;
  if (!text) return;
  console.warn(`health: ${text}`);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  } catch (err) {
    console.error('health alert post failed', (err as Error).message);
  }
}
