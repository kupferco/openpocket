// OP #726 (part 2 of plan #690): the instance moves to its own address (`app.openpocket.cloud`). Everything that was written with the
// old `PUBLIC_URL` must follow: each app repo's `OPENPOCKET_URL` secret and its webhook (a re-sync of every project), the OAuth issuer
// and the connector (they read `PUBLIC_URL` live, so they follow by themselves; the owner adds the connector again), and the machine
// agents (the heartbeat carries `serverUrl`). Pure rules here; `publicurlwire.ts` does the work.

export type PublicUrlRecord = { url: string; target?: string; done?: number[] };

export const normalizeUrl = (u: string | null | undefined): string => String(u ?? '').trim().replace(/\/+$/, '').toLowerCase();

/** What to do at this start: nothing, remember the address (first time), or bring the projects over to it. */
export type PublicUrlPlan =
  | { action: 'none' }
  | { action: 'remember'; url: string }
  | { action: 'resync'; from: string | null; to: string; done: number[] };

export function planPublicUrl(record: PublicUrlRecord | null, current: string, projectIds: number[]): PublicUrlPlan {
  const to = normalizeUrl(current);
  if (!to) return { action: 'none' };
  if (!record) return { action: 'remember', url: to };
  if (normalizeUrl(record.url) === to) return { action: 'none' };
  // A half-finished move to the same target keeps the projects already done; a different target starts over.
  const done = normalizeUrl(record.target) === to ? (record.done ?? []).filter((id) => projectIds.includes(id)) : [];
  return { action: 'resync', from: normalizeUrl(record.url) || null, to, done };
}

/** The address a machine agent should use: the configured one in production, nothing in a test copy or a preview. */
export function advertisedUrl(publicUrl: string, environment: string, isPreview: boolean): string | undefined {
  if (isPreview || environment !== 'production') return undefined;
  const u = normalizeUrl(publicUrl);
  return u.startsWith('https://') ? u : undefined;
}
