// Hosting and database cost, provider-generic (plan #325 part 2, Q5). One snapshot per provider and month.
// Read from the provider's billing API where there is a usable one, estimated where only usage is known, and
// "unavailable" (amount null) where neither is possible: never a made-up number. Pure parts first, then the fetchers.
import type { CostSnapshot } from './repos/actions.js';

export type HostProvider = 'cloudrun' | 'vercel' | 'firebase' | 'static' | 'neon';

// The host a project's previews run on, from its preview kind. CAD and static previews cost no server.
export function hostOf(previewKind: string): HostProvider | null {
  return previewKind === 'cloudrun' || previewKind === 'vercel' || previewKind === 'firebase' ? previewKind : null;
}

// Neon's published compute price per compute-unit hour on the usage-based plan, used only for the estimate.
export const NEON_USD_PER_CU_HOUR = 0.106;

// GET /consumption_history/projects (monthly): { projects: [{ project_id, periods: [{ consumption: [{ compute_time_seconds }] }] }] }.
export function parseNeonConsumption(body: unknown): { computeHours: number; projects: number } | null {
  const projects = (body as { projects?: unknown[] } | null)?.projects;
  if (!Array.isArray(projects)) return null;
  let seconds = 0;
  for (const p of projects as { periods?: { consumption?: { compute_time_seconds?: number }[] }[] }[]) {
    for (const per of p.periods ?? []) for (const c of per.consumption ?? []) seconds += typeof c.compute_time_seconds === 'number' ? c.compute_time_seconds : 0;
  }
  return { computeHours: seconds / 3600, projects: projects.length };
}

export function neonSnapshot(period: string, read: { computeHours: number; projects: number } | null, reason?: string): CostSnapshot {
  if (!read) return { provider: 'neon', projectId: 0, period, amountUsd: null, source: 'unavailable', note: reason ?? 'Neon usage could not be read (set NEON_API_KEY).' };
  const usd = Math.round(read.computeHours * NEON_USD_PER_CU_HOUR * 100) / 100;
  return { provider: 'neon', projectId: 0, period, amountUsd: usd, source: 'estimate', note: `${read.computeHours.toFixed(1)} compute hours across ${read.projects} Neon projects at the published rate; storage not included.` };
}

// Providers with no billing API OpenPocket can call with what it has. Said plainly on the Usage page.
const UNAVAILABLE: Record<'cloudrun' | 'vercel' | 'firebase', string> = {
  cloudrun: 'Cloud Run cost lives in Google Cloud Billing, which needs a billing export. Not connected; min instances are 0 and previews are deleted on close.',
  vercel: 'Vercel billing needs a team token with billing access. Not connected.',
  firebase: 'Firebase cost lives in Google Cloud Billing. Not connected.',
};

export function unavailableSnapshot(provider: 'cloudrun' | 'vercel' | 'firebase', period: string): CostSnapshot {
  return { provider, projectId: 0, period, amountUsd: null, source: 'unavailable', note: UNAVAILABLE[provider] };
}

export const periodOf = (d: Date): string => d.toISOString().slice(0, 7);

// Reads Neon's consumption for the month. Never throws.
export async function readNeon(period: string, fetcher: typeof fetch = fetch): Promise<CostSnapshot> {
  const key = process.env.NEON_API_KEY;
  if (!key) return neonSnapshot(period, null);
  const from = `${period}-01T00:00:00Z`;
  const [y, m] = period.split('-').map(Number) as [number, number];
  const to = new Date(Date.UTC(y, m, 1)).toISOString();
  try {
    const res = await fetcher(`https://console.neon.tech/api/v2/consumption_history/projects?from=${from}&to=${to}&granularity=monthly&limit=100`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    if (!res.ok) return neonSnapshot(period, null, `Neon answered ${res.status}; usage could not be read.`);
    return neonSnapshot(period, parseNeonConsumption(await res.json()));
  } catch (err) {
    return neonSnapshot(period, null, `Neon could not be reached: ${(err as Error).message}`);
  }
}

// One snapshot per provider that the given projects use, plus Neon.
export async function collectCosts(previewKinds: string[], period: string, fetcher?: typeof fetch): Promise<CostSnapshot[]> {
  const hosts = new Set(previewKinds.map(hostOf).filter((h): h is 'cloudrun' | 'vercel' | 'firebase' => h != null && h !== 'static' && h !== 'neon'));
  return [...[...hosts].map((h) => unavailableSnapshot(h, period)), await readNeon(period, fetcher)];
}
