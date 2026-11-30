// The first-run journey's JSON API (OP #500): what the web FirstRun screens read and do. Behind the same
// session as /api (the signed GitHub session, or the preview's fresh test user) and the same-site check.
// GET answers signed out too, so step 1 (Sign in with GitHub) can be shown from real state.
import { Router, type RequestHandler, type Request, type Response } from 'express';
import { csrfGuard, sessionUserId } from './admin.js';
import { checkProjectInput, type FirstRunState, type NewProjectInput } from '../firstrun.js';

export interface StartedProject { projectId: number | null; prUrl: string | null; note: string | null; link: string | null }

export interface FirstRunDeps {
  preview: boolean;
  signInUrl: string | null;
  canCreateRepo: boolean;
  installUrl(origin: string): string;
  login(userId: number): Promise<string | null>;
  installed(userId: number): Promise<boolean>;
  ai(userId: number): Promise<FirstRunState['ai']>;
  /** Checks the key once and writes it as a secret to the user's repos (none yet before step 4). Never stored. */
  saveKey(userId: number, key: string): Promise<void>;
  setCopilot(userId: number, on: boolean): Promise<void>;
  /** Does the user's GitHub sign-in already give Copilot access? Read-only; `reason` says why not, in plain words. */
  copilotCheck(userId: number): Promise<{ found: boolean; reason: string | null }>;
  repos(userId: number): Promise<FirstRunState['repos']>;
  vercel(userId: number): Promise<boolean>;
  connectVercel(userId: number, token: string): Promise<void>;
  startProject(userId: number, input: NewProjectInput): Promise<StartedProject>;
  linkVercel(userId: number, projectId: number): Promise<void>;
  hasProject(userId: number): Promise<boolean>;
}

// Only our own plain messages reach the page; anything else is logged by name and said plainly.
const PLAIN = ['GithubAppError', 'ApiKeyError', 'LimitError', 'FirstRunError'];
export class FirstRunError extends Error { constructor(msg: string) { super(msg); this.name = 'FirstRunError'; } }

export function firstRunRoutes(deps: FirstRunDeps, origin: (req: Request) => string, session: (req: Request) => number | null = sessionUserId): Router {
  const r = Router();

  const user = (req: Request, res: Response): number | null => {
    const id = session(req);
    if (id === null) res.status(401).json({ error: 'Sign in first' });
    return id;
  };
  const run = (fn: (userId: number, body: Record<string, unknown>, req: Request) => Promise<unknown>): RequestHandler[] => [csrfGuard, async (req, res) => {
    const userId = user(req, res);
    if (userId === null) return;
    try {
      res.json(await fn(userId, (req.body ?? {}) as Record<string, unknown>, req));
    } catch (err) {
      const name = err instanceof Error ? err.name : 'error';
      if (!PLAIN.includes(name)) console.error('first run action failed', name);
      const status = (err as { status?: number }).status;
      res.status(typeof status === 'number' && status >= 400 && status < 500 ? status : 400).json({ error: PLAIN.includes(name) ? (err as Error).message : 'Something went wrong. Nothing was changed.' });
    }
  }];

  r.get('/firstrun', async (req, res) => {
    const userId = session(req);
    const base = { signInUrl: deps.signInUrl, preview: deps.preview, canCreateRepo: deps.canCreateRepo, installUrl: deps.installUrl(origin(req)) };
    const login = userId === null ? null : await deps.login(userId);
    if (userId === null || login === null) {
      return void res.json({ ...base, signedIn: false, login: null, installed: false, ai: { copilot: false, key: false, last4: null }, repos: [], vercel: false, hasProject: false } satisfies FirstRunState);
    }
    try {
      const [installed, ai, vercel, hasProject] = await Promise.all([deps.installed(userId), deps.ai(userId), deps.vercel(userId), deps.hasProject(userId)]);
      const repos = installed ? await deps.repos(userId).catch(() => []) : [];
      res.json({ ...base, signedIn: true, login, installed, ai, repos, vercel, hasProject } satisfies FirstRunState);
    } catch (err) {
      console.error('first run state failed', err instanceof Error ? err.name : 'error');
      res.status(502).json({ error: 'Could not read your setup. Try again in a minute.' });
    }
  });

  // Step 3: { copilot?, key? }. A key is checked and written to the user's repos; only its last four are kept.
  r.post('/firstrun/ai', run(async (userId, b) => {
    if (typeof b.key === 'string' && b.key.trim()) await deps.saveKey(userId, b.key);
    if (typeof b.copilot === 'boolean') await deps.setCopilot(userId, b.copilot);
    return deps.ai(userId);
  }));

  // Copilot: what the GitHub sign-in already gives (read only), and Connect, which verifies it and only then chooses Copilot.
  r.get('/firstrun/copilot', async (req, res) => {
    const userId = session(req);
    if (userId === null) return void res.status(401).json({ error: 'Sign in first' });
    try { res.json(await deps.copilotCheck(userId)); } catch (err) {
      console.error('copilot check failed', err instanceof Error ? err.name : 'error');
      res.json({ found: false, reason: "We couldn't check Copilot just now. Try again in a minute." });
    }
  });
  r.post('/firstrun/copilot/connect', run(async (userId) => {
    const c = await deps.copilotCheck(userId).catch(() => ({ found: false, reason: "We couldn't check Copilot just now. Try again in a minute." }));
    if (!c.found) throw new FirstRunError(c.reason ?? 'Copilot is not available on your GitHub account.');
    await deps.setCopilot(userId, true);
    return { found: true, reason: null };
  }));

  r.post('/firstrun/vercel', run(async (userId, b) => {
    if (typeof b.token !== 'string' || b.token.trim().length < 8) throw new FirstRunError('Paste the Vercel token.');
    await deps.connectVercel(userId, b.token);
    return { ok: true };
  }));

  r.post('/firstrun/project', run(async (userId, b) => {
    const input = checkProjectInput(b);
    if ('error' in input) throw new FirstRunError(input.error);
    return deps.startProject(userId, input);
  }));

  r.post('/firstrun/project/:id/vercel', run(async (userId, _b, req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new FirstRunError('Which project?');
    await deps.linkVercel(userId, id);
    return { ok: true };
  }));

  return r;
}
