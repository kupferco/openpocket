// The GitHub App sign-in flow (OP T11), against a small store (githubappstore.ts is Postgres,
// the tests use a memory one). Nothing here logs a token.
import { GithubApp, GithubAppError, type GithubUser, type Installation, type RepoInfo, type UserTokens } from './githubapp.js';
import { STACK_FILES, withStackBlock } from './stackrules.js';

export interface StoredConnection { accessToken: string; refreshToken: string | null; expiresAt: Date | null }

export interface AppStore {
  // True when an account for this GitHub user exists already (signing in to it is never a sign-up).
  userExists?(u: GithubUser): Promise<boolean>;
  // Creates or finds the user by GitHub id; `active` is false for users being deleted.
  upsertUser(u: GithubUser): Promise<{ userId: number; active: boolean }>;
  // Replaces the user's github connection (tokens encrypted by the store).
  saveConnection(userId: number, t: UserTokens, githubId: number): Promise<void>;
  loadConnection(userId: number): Promise<StoredConnection | null>;
  markConnection(userId: number, status: 'revoked' | 'error'): Promise<void>;
  saveInstallation(userId: number, i: Installation): Promise<void>;
  // Creates the project row; created is false when this user already has that repo.
  createProject(userId: number, repo: RepoInfo, installationId: number): Promise<{ id: number; created: boolean }>;
  projectCount(userId: number): Promise<number>;
  // The user's role in their org ('owner' | 'admin' | ...), null when none. Repo creation needs owner or admin.
  orgRole(userId: number): Promise<string | null>;
  audit?(userId: number, action: string, detail: string): Promise<void>;
  // Signed in again: resumes tasks that a revoked connection held (account.ts).
  reconnected?(userId: number): Promise<void>;
}

// ---- Tokens: refresh on expiry ----------------------------------------------------------------

const REFRESH_MARGIN_MS = 60_000;
const inflight = new Map<number, Promise<string>>();

// A usable user-to-server token. GitHub's refresh tokens rotate, so two refreshes at once would
// burn one: calls for the same user share one refresh.
export function userToken(app: GithubApp, store: AppStore, userId: number, now = Date.now()): Promise<string> {
  const running = inflight.get(userId);
  if (running) return running;
  const p = (async () => {
    const c = await store.loadConnection(userId);
    if (!c) throw new GithubAppError('not_connected', 'GitHub is not connected. Sign in with GitHub again.');
    if (!c.expiresAt || c.expiresAt.getTime() - REFRESH_MARGIN_MS > now) return c.accessToken;
    if (!c.refreshToken) {
      await store.markConnection(userId, 'error');
      throw new GithubAppError('not_connected', 'GitHub sign-in expired. Sign in with GitHub again.');
    }
    try {
      const next = await app.refresh(c.refreshToken);
      const user = await app.getUser(next.accessToken);
      await store.saveConnection(userId, next, user.id);
      return next.accessToken;
    } catch (err) {
      if (err instanceof GithubAppError && ['bad_refresh_token', 'bad_credentials', 'incorrect_client_credentials'].includes(err.code)) {
        await store.markConnection(userId, 'error');
        throw new GithubAppError('not_connected', 'GitHub sign-in expired. Sign in with GitHub again.');
      }
      throw err;
    }
  })().finally(() => inflight.delete(userId));
  inflight.set(userId, p);
  return p;
}

// ---- Callback ---------------------------------------------------------------------------------

export interface SignedIn { userId: number; installations: Installation[] }

// The code from GitHub's callback -> a user, a stored connection and the installations they can use.
// `newAccountGate` is asked only when this sign-in would create a NEW account; a message refuses it (OP #796).
export async function completeSignIn(app: GithubApp, store: AppStore, code: string, redirectUri: string, verifier?: string, newAccountGate?: () => Promise<string | null>): Promise<SignedIn> {
  const tokens = await app.exchangeCode(code, redirectUri, verifier);
  const gh = await app.getUser(tokens.accessToken);
  if (newAccountGate && store.userExists && !(await store.userExists(gh))) {
    const msg = await newAccountGate();
    if (msg) throw new GithubAppError('signup_limit', msg);
  }
  const { userId, active } = await store.upsertUser(gh);
  if (!active) throw new GithubAppError('inactive', 'This account cannot sign in');
  await store.saveConnection(userId, tokens, gh.id);
  await store.audit?.(userId, 'connect', 'github');
  await store.reconnected?.(userId);
  const installations = await app.listInstallations(tokens.accessToken);
  for (const i of installations) await store.saveInstallation(userId, i);
  return { userId, installations };
}

export interface RepoChoice { installationId: number; accountLogin: string; repos: RepoInfo[] }

export async function reposFor(app: GithubApp, store: AppStore, userId: number): Promise<RepoChoice[]> {
  const token = await userToken(app, store, userId);
  const out: RepoChoice[] = [];
  for (const i of await app.listInstallations(token)) {
    if (i.suspended) continue;
    await store.saveInstallation(userId, i);
    out.push({ installationId: i.installationId, accountLogin: i.accountLogin, repos: await app.listRepos(token, i.installationId) });
  }
  return out;
}

// ---- Choose a project -------------------------------------------------------------------------

export const SETUP_BRANCH = 'openpocket/setup';

export function markerText(repo: RepoInfo): string {
  return `${JSON.stringify({ openpocket: 1, repo: repo.fullName, defaultBranch: repo.defaultBranch }, null, 2)}\n`;
}

export interface ChooseResult { projectId: number; created: boolean; prUrl: string | null }

// The repo must be one the user's installation can see (read again from GitHub, never trusted from
// the form). Then the project row, and the marker and rules files by pull request, never a push.
export async function chooseProject(app: GithubApp, store: AppStore, userId: number, installationId: number, fullName: string): Promise<ChooseResult> {
  const choices = await reposFor(app, store, userId);
  const repo = choices.find((c) => c.installationId === installationId)?.repos.find((r) => r.fullName.toLowerCase() === fullName.toLowerCase());
  if (!repo) throw new GithubAppError('not_found', 'That repo is not one of the repos you gave OpenPocket access to.');
  const { id, created } = await store.createProject(userId, repo, installationId);
  let prUrl: string | null = null;
  if (created) {
    const token = await app.installationToken(installationId);
    prUrl = await openSetupPr(app, token, repo);
    await store.audit?.(userId, 'connect', `project ${repo.fullName}`);
  }
  return { projectId: id, created, prUrl };
}

async function call<T>(app: GithubApp, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await app.http(`https://api.github.com${path}`, {
    method,
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'openpocket', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

// Writes .openpocket/project.json and the stack rules files on a branch and opens a PR. Returns
// the PR url, or null when the repo already has everything.
export async function openSetupPr(app: GithubApp, token: string, repo: RepoInfo): Promise<string | null> {
  return openFilesPr(app, token, repo, {
    branch: SETUP_BRANCH,
    title: 'OpenPocket: project marker and stack rules',
    body: `Adds \`.openpocket/project.json\` and the OpenPocket stack rules (${STACK_FILES.map((f) => `\`${f}\``).join(', ')}) for coding agents. Only documentation and a marker file; nothing runs. Safe to merge.`,
    files: [
      { path: '.openpocket/project.json', text: markerText(repo) },
      ...STACK_FILES.map((path) => ({ path, text: (cur: string | null) => withStackBlock(cur, path) })),
    ],
  });
}

export interface PrFile { path: string; text: string | ((cur: string | null) => string) }

// Files on a branch and one pull request, never a push to the default branch. Null when nothing differs.
export async function openFilesPr(app: GithubApp, token: string, repo: RepoInfo, o: { branch: string; title: string; body: string; files: PrFile[] }): Promise<string | null> {
  const base = `/repos/${repo.owner}/${repo.name}`;
  const files = o.files;
  const branch = o.branch;
  const read = async (path: string, ref: string) => {
    const r = await call<{ content?: string; sha?: string }>(app, token, 'GET', `${base}/contents/${path}?ref=${encodeURIComponent(ref)}`);
    return r.status === 200 && r.body?.content !== undefined ? { text: Buffer.from(r.body.content, 'base64').toString('utf8'), sha: r.body.sha! } : null;
  };
  const edits: { path: string; text: string }[] = [];
  for (const f of files) {
    const cur = await read(f.path, repo.defaultBranch);
    const next = typeof f.text === 'string' ? f.text : f.text(cur?.text ?? null);
    if (next !== cur?.text) edits.push({ path: f.path, text: next });
  }
  if (edits.length === 0) return null;
  const head = await call<{ object?: { sha: string } }>(app, token, 'GET', `${base}/git/ref/heads/${encodeURIComponent(repo.defaultBranch)}`);
  if (head.status !== 200 || !head.body?.object) throw new GithubAppError('no_branch', 'Could not read the default branch');
  const made = await call(app, token, 'POST', `${base}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.body.object.sha });
  if (made.status !== 201 && made.status !== 422) throw new GithubAppError(`http_${made.status}`, 'Could not create the setup branch');
  for (const e of edits) {
    const cur = await read(e.path, branch);
    const put = await call(app, token, 'PUT', `${base}/contents/${e.path}`, {
      message: `OpenPocket: add ${e.path}`, branch, content: Buffer.from(e.text).toString('base64'), ...(cur ? { sha: cur.sha } : {}),
    });
    if (put.status !== 200 && put.status !== 201) throw new GithubAppError(`http_${put.status}`, `Could not write ${e.path}`);
  }
  const pr = await call<{ html_url?: string }>(app, token, 'POST', `${base}/pulls`, {
    title: o.title,
    head: branch,
    base: repo.defaultBranch,
    body: o.body,
  });
  if (pr.status === 201) return pr.body!.html_url ?? null;
  if (pr.status === 422) {
    // Already open from an earlier try.
    const open = await call<{ html_url: string }[]>(app, token, 'GET', `${base}/pulls?head=${encodeURIComponent(`${repo.owner}:${branch}`)}&state=open`);
    return open.body?.[0]?.html_url ?? null;
  }
  throw new GithubAppError(`http_${pr.status}`, 'Could not open the pull request');
}
