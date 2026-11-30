// Copilot tasks and their checks (OP T23, plan 4.5 and 6.1 step 5). A Copilot PR gets no Actions run without a
// manual "Approve and run workflows" tap, so the checks (typecheck, tests, build) run as the Vercel BUILD COMMAND:
// the preview deployment is itself the check, and the task shows its state. GitHub Actions tests are an opt-in
// switch; when on, the PR needs the approve tap and the task links to it.
import { GithubAppError, type GithubApp, type RepoInfo } from './githubapp.js';
import { openFilesPr } from './githubsignin.js';
import type { VercelPreview } from './vercelpreview.js';

export const BUILD_CHECK_SCRIPT = 'build:check';
export const ACTIONS_CHECKS_FILE = '.github/workflows/openpocket-checks.yml';

// The command Vercel runs as the build: the repo's own `build:check`, else its typecheck, tests and build in that order.
export function buildCheckCommand(scripts: Record<string, string>): string | null {
  if (scripts[BUILD_CHECK_SCRIPT]) return `npm run ${BUILD_CHECK_SCRIPT}`;
  if (!scripts.build) return null;
  return [scripts.typecheck ? 'npm run typecheck' : null, scripts.test ? 'npm test' : null, 'npm run build'].filter(Boolean).join(' && ');
}

// vercel.json with the checks as its build command; null when it already is (or is not valid JSON, which is left alone).
export function withBuildCheck(vercelJson: string, command: string): string | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(vercelJson) as Record<string, unknown>; } catch { return null; }
  if (j.buildCommand === command) return null;
  return `${JSON.stringify({ ...j, buildCommand: command }, null, 2)}\n`;
}

// What the task shows for a Copilot PR with no Actions runs: the Vercel deployment is the check.
export function vercelChecks(v: VercelPreview | null): { checks: 'running' | 'passed' | 'failed'; detail: string | null } | null {
  if (!v) return null;
  if (v.state === 'building') return { checks: 'running', detail: null };
  if (v.state === 'ready') return { checks: 'passed', detail: null };
  return { checks: 'failed', detail: `The checks failed in the Vercel build (typecheck, tests or build)${v.inspectUrl ? `. Open the build log: ${v.inspectUrl}` : ''}` };
}

// Actions tests switched on, but the Copilot PR's workflows wait for someone to approve them.
export const approveChecksDetail = (prUrl: string): string => `The checks are waiting for you to approve them. Open the pull request and choose "Approve and run workflows": ${prUrl}`;

export function checksWorkflow(): string {
  return `# Written by OpenPocket (Copilot engine, optional Actions tests). Remove it from the OpenPocket settings.
name: openpocket-checks
on:
  pull_request:
permissions:
  contents: read
jobs:
  checks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run ${BUILD_CHECK_SCRIPT}
`;
}

// ---- Onboarding: vercel.json by PR ------------------------------------------------------------

const API = 'https://api.github.com';
async function read(app: GithubApp, token: string, repo: RepoInfo, path: string): Promise<string | null> {
  const res = await app.http(`${API}/repos/${repo.owner}/${repo.name}/contents/${path}?ref=${encodeURIComponent(repo.defaultBranch)}`, { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'openpocket' } });
  if (res.status === 404) return null;
  const b = (await res.json().catch(() => ({}))) as { content?: string };
  if (!res.ok || b.content === undefined) throw new GithubAppError(`http_${res.status}`, `Could not read ${path}`);
  return Buffer.from(b.content, 'base64').toString('utf8');
}

export interface ChecksSetup { prUrl: string | null; note: string }

// For a project that will use Copilot: its Vercel build command becomes the checks. Only edits an existing vercel.json
// (adding one to an existing repo is asked about, T13), and by pull request.
export async function setupBuildChecks(app: GithubApp, token: string, repo: RepoInfo): Promise<ChecksSetup> {
  const vercel = await read(app, token, repo, 'vercel.json');
  if (vercel === null) return { prUrl: null, note: 'This repo has no vercel.json, so the checks cannot run as its Vercel build. Add one (the starter has it) and choose Copilot again.' };
  let scripts: Record<string, string> = {};
  try { scripts = (JSON.parse((await read(app, token, repo, 'package.json')) ?? '{}') as { scripts?: Record<string, string> }).scripts ?? {}; } catch { /* no usable package.json */ }
  const command = buildCheckCommand(scripts);
  if (!command) return { prUrl: null, note: 'This repo has no build script, so there is nothing to run as its Vercel build.' };
  const next = withBuildCheck(vercel, command);
  if (next === null) return { prUrl: null, note: 'The Vercel build already runs the checks.' };
  const prUrl = await openFilesPr(app, token, repo, {
    branch: 'openpocket/build-checks',
    title: 'OpenPocket: run the checks as the Vercel build',
    body: `Sets \`buildCommand\` in \`vercel.json\` to \`${command}\`, so every preview deployment runs the typecheck, tests and build. A failing check fails the build; no GitHub Actions run (and no approval tap) is needed for Copilot pull requests.`,
    files: [{ path: 'vercel.json', text: next }],
  });
  return { prUrl, note: 'Pull request opened: the Vercel build now runs the checks.' };
}

// ---- The optional Actions tests switch ---------------------------------------------------------

export async function setActionsChecks(app: GithubApp, token: string, repo: RepoInfo, on: boolean): Promise<string | null> {
  if (on) {
    return openFilesPr(app, token, repo, {
      branch: 'openpocket/actions-checks', title: 'OpenPocket: run the checks in GitHub Actions',
      body: `Adds \`${ACTIONS_CHECKS_FILE}\`, which runs \`npm run ${BUILD_CHECK_SCRIPT}\` on pull requests. Pull requests from Copilot wait for "Approve and run workflows" (a repo setting); OpenPocket links to it.`,
      files: [{ path: ACTIONS_CHECKS_FILE, text: checksWorkflow() }],
    });
  }
  return removeFilePr(app, token, repo, { path: ACTIONS_CHECKS_FILE, branch: 'openpocket/actions-checks-off', title: 'OpenPocket: stop running the checks in GitHub Actions', body: `Removes \`${ACTIONS_CHECKS_FILE}\`. The checks still run as the Vercel build.` });
}

// A branch that deletes one file, and the PR. Null when the file is not there.
async function removeFilePr(app: GithubApp, token: string, repo: RepoInfo, o: { path: string; branch: string; title: string; body: string }): Promise<string | null> {
  const base = `${API}/repos/${repo.owner}/${repo.name}`;
  const h = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'openpocket', 'Content-Type': 'application/json' };
  const cur = await app.http(`${base}/contents/${o.path}?ref=${encodeURIComponent(repo.defaultBranch)}`, { headers: h });
  if (cur.status === 404) return null;
  const sha = ((await cur.json().catch(() => ({}))) as { sha?: string }).sha;
  const head = (await (await app.http(`${base}/git/ref/heads/${encodeURIComponent(repo.defaultBranch)}`, { headers: h })).json().catch(() => ({}))) as { object?: { sha: string } };
  if (!sha || !head.object) throw new GithubAppError('no_branch', 'Could not read the default branch');
  const made = await app.http(`${base}/git/refs`, { method: 'POST', headers: h, body: JSON.stringify({ ref: `refs/heads/${o.branch}`, sha: head.object.sha }) });
  if (made.status !== 201 && made.status !== 422) throw new GithubAppError(`http_${made.status}`, 'Could not create the branch');
  const del = await app.http(`${base}/contents/${o.path}`, { method: 'DELETE', headers: h, body: JSON.stringify({ message: `OpenPocket: remove ${o.path}`, branch: o.branch, sha }) });
  if (del.status !== 200) throw new GithubAppError(`http_${del.status}`, `Could not remove ${o.path}`);
  const pr = await app.http(`${base}/pulls`, { method: 'POST', headers: h, body: JSON.stringify({ title: o.title, head: o.branch, base: repo.defaultBranch, body: o.body }) });
  const b = (await pr.json().catch(() => ({}))) as { html_url?: string };
  if (pr.status === 201) return b.html_url ?? null;
  if (pr.status === 422) return null;
  throw new GithubAppError(`http_${pr.status}`, 'Could not open the pull request');
}
