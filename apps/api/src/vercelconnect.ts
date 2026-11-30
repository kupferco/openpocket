import { ApiError } from './spikehttp.js';
import { VercelApi, type DeploymentState } from './vercelapi.js';

// Connect Vercel (OP T25): pasted token, project linked to the repo, preview state
// for a PR head SHA, "Preview ready" when READY, connection `revoked` on a 401.
// Storage, audit and notification are injected so this is tested without a database.

export const HOBBY_NOTICE = "Vercel's free Hobby plan is for non-commercial use. If this app earns money you need Vercel Pro.";

export interface ConnStore {
  save(userId: number, token: string, externalId: string): Promise<{ id: number }>;
  token(userId: number, id: number): Promise<string | undefined>;
  revoke(userId: number, id: number): Promise<boolean>;
}
export interface Deps {
  store: ConnStore;
  audit(userId: number, action: 'connect' | 'disconnect' | 'token_use', detail: string): Promise<void>;
  api(token: string, teamId?: string): VercelApi;
}

export async function connectVercel(d: Deps, userId: number, token: string, teamId?: string) {
  const t = token.trim();
  if (t.length < 8) throw new Error('Paste the Vercel token');
  const me = await d.api(t, teamId).whoami(); // a bad token fails here, nothing is stored
  const conn = await d.store.save(userId, t, teamId || me.id);
  await d.audit(userId, 'connect', `vercel ${teamId || me.id}`);
  return { id: conn.id, account: me.name, notice: HOBBY_NOTICE };
}

// Runs fn with the stored token; a 401/403 marks the connection revoked and says so.
export async function withVercel<T>(d: Deps, userId: number, connId: number, teamId: string | undefined, fn: (api: VercelApi) => Promise<T>): Promise<T> {
  const token = await d.store.token(userId, connId);
  if (!token) throw new Error('The Vercel connection is revoked. Connect Vercel again.');
  try {
    return await fn(d.api(token, teamId));
  } catch (err) {
    if (err instanceof ApiError && err.unauthorized) {
      await d.store.revoke(userId, connId);
      await d.audit(userId, 'disconnect', 'vercel token rejected (401), marked revoked');
      throw new Error('Vercel rejected the token, so the connection is marked revoked. Connect Vercel again.');
    }
    throw err;
  }
}

export function linkProject(d: Deps, userId: number, connId: number, teamId: string | undefined, name: string, repo: string, env: Record<string, string> = {}) {
  return withVercel(d, userId, connId, teamId, async (api) => {
    const p = await api.createProject(name, repo);
    if (Object.keys(env).length) await api.setEnv(p.id, env);
    return p;
  });
}

export interface PreviewState { state: DeploymentState | 'NOT_FOUND'; url: string | null; ready: boolean }

export async function previewForSha(d: Deps, userId: number, connId: number, teamId: string | undefined, projectId: string, sha: string): Promise<PreviewState> {
  const dep = await withVercel(d, userId, connId, teamId, (api) => api.deploymentForSha(projectId, sha));
  if (!dep) return { state: 'NOT_FOUND', url: null, ready: false };
  return { state: dep.state, url: dep.url, ready: dep.state === 'READY' };
}

// Called when a task's PR has a new head SHA: when its deployment is READY, hand the URL to
// `onReady` (previewReady posts it to the task and notifies "Preview ready"), once per SHA.
const announced = new Set<string>();
export async function checkPreview(d: Deps, o: { userId: number; connId: number; teamId?: string; projectId: string; sha: string; onReady(url: string): Promise<void> }): Promise<PreviewState> {
  const s = await previewForSha(d, o.userId, o.connId, o.teamId, o.projectId, o.sha);
  const key = `${o.projectId}:${o.sha}`;
  if (s.ready && s.url && !announced.has(key)) {
    announced.add(key);
    await o.onReady(s.url);
  }
  return s;
}
