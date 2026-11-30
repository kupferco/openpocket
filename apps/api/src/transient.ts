// Transient API errors in a coding run ("API Error: 529 Overloaded", a 5xx, a rate limit, a dropped connection) are
// retried by OpenPocket itself, with a growing wait, before the task is marked failed. Whether autopilot is on or not.
// Pure: the judgement here, the doing in service.ts (`retryTransientRun`, sweep step `transient retries`).

export const MAX_TRANSIENT_RETRIES = 2;
/** Wait before retry 1, 2, ...: a minute, then five. */
const BACKOFF_MS = [60_000, 5 * 60_000];

const TRANSIENT = [
  /API Error:?\s*(5\d\d|429)\b/i,
  /\b(529|503|502|504)\b.{0,40}(overloaded|unavailable|bad gateway|timeout)/i,
  /overloaded_error|\boverloaded\b/i,
  /rate[_ ]limit(ed)?_?error|too many requests/i,
  /\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up)\b/i,
  /(internal server error|service unavailable)/i,
];

/** True when the run's own words say the API, not the work, failed. */
export function isTransientApiError(...texts: (string | null | undefined)[]): boolean {
  const t = texts.filter(Boolean).join('\n');
  return !!t && TRANSIENT.some((r) => r.test(t));
}

/** The short reason shown to the owner, e.g. "API Error: 529 Overloaded". */
export function transientReason(...texts: (string | null | undefined)[]): string {
  const t = texts.filter(Boolean).join('\n');
  const m = /API Error:?\s*\d{3}[^\n]{0,40}/i.exec(t);
  return (m?.[0] ?? 'a temporary API error').trim();
}

/** Milliseconds to wait before retry number `attempt` (1-based); null when the retries are used up. */
export function retryDelayMs(attempt: number): number | null {
  return attempt >= 1 && attempt <= MAX_TRANSIENT_RETRIES ? (BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1] ?? null) : null;
}

/** A run is retried only if it failed (not cancelled), pushed nothing and said it was a transient error. */
export function shouldRetryRun(r: { outcome: string; pushed: boolean; pushError?: string; text: (string | null | undefined)[] }, used: number): boolean {
  if (r.outcome === 'success' || r.outcome === 'cancelled' || r.pushed || r.pushError) return false;
  return used < MAX_TRANSIENT_RETRIES && isTransientApiError(...r.text);
}

export const retryNote = (reason: string, attempt: number, delayMs: number): string =>
  `${reason}: a temporary error, not the task. Trying again automatically in ${Math.round(delayMs / 60_000)} minute${delayMs >= 120_000 ? 's' : ''} (retry ${attempt} of ${MAX_TRANSIENT_RETRIES}).`;
