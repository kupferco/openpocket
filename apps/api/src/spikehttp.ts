// Shared JSON client for the Vercel/Neon spike (T24). `fetch` is injectable so tests
// run against recorded fixtures. Tokens are never put in errors or logs.
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export class ApiError extends Error {
  constructor(public provider: string, public status: number, message: string) {
    super(message);
  }
  /** 401/403: the pasted token was revoked or lacks scope. */
  get unauthorized() { return this.status === 401 || this.status === 403; }
  get retryable() { return this.status === 429 || this.status === 423 || this.status >= 500; }
}

export async function callJson<T>(
  provider: string, f: FetchLike, token: string, method: string, url: string, body?: unknown, retries = 4,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await f(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) {
      const t = await res.text();
      return (t ? JSON.parse(t) : {}) as T;
    }
    // 423: Neon rejects a create while another operation runs on the project (seen live with concurrent creates).
    if ((res.status === 429 || res.status === 423 || res.status >= 500) && attempt < retries) { await new Promise(r => setTimeout(r, 500 * (attempt + 1))); continue; }
    // Status only: response bodies can echo request data.
    throw new ApiError(provider, res.status, `${provider} API ${method} failed with status ${res.status}`);
  }
}
