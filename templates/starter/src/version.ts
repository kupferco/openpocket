// Detects a newer build: the page polls /build-version.json every 10 s.
export const POLL_MS = 10_000;

export function isNewVersion(current: string | null, latest: string | null): boolean {
  return !!current && !!latest && current !== latest;
}

// Preview hosts refresh by themselves; production only shows the toast.
export function isPreviewHost(host: string): boolean {
  return /(^|[.-])git-[^.]+\.vercel\.app$/.test(host) || /-[a-z0-9]{9}-[^.]+\.vercel\.app$/.test(host);
}

export async function fetchVersion(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(`/build-version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: unknown };
    return typeof body.version === 'string' ? body.version : null;
  } catch {
    return null;
  }
}
