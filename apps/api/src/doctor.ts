import { engineConfigured, type Mode } from './modeguard.js';
import { findLeaks, PROTECTION_FALLBACK, STAGING_BRANCH } from './environments.js';
import { PRODUCTION_BRANCH } from './vercelapi.js';

// OP T37: `doctor`. Every check says what is wrong in plain words and how to fix it. Pure: the outside world
// (database, GitHub, Vercel, Neon, ntfy) is injected, so each fault is tested with a mock. Used by
// `npm run doctor` and GET /api/doctor (the setup page). Read-only: it verifies, it never creates.

export type Level = 'ok' | 'warn' | 'fail' | 'skip';
export interface Check { id: string; level: Level; title: string; detail: string; fix?: string }

type Env = Record<string, string | undefined>;
const set = (env: Env, k: string) => Boolean(env[k]?.trim());

export interface ProjectFacts {
  name: string;
  repo: string; // owner/name
  vercelProjectId: string | null;
  vercelConnectionId: number | null;
}

export interface DoctorPorts {
  /** Throws when the database cannot be reached. */
  pingDb(): Promise<void>;
  /** Number of users with an owner login (the single-mode owner counts). */
  ownerCount(): Promise<number>;
  /** The user the GitHub token belongs to, or the HTTP status GitHub answered. */
  githubUser(): Promise<{ login: string } | { status: number }>;
  /** Can the token read this repo and see its Actions secrets (needs the Secrets permission)? */
  githubRepoAccess(repo: string): Promise<{ repo: boolean; secrets: boolean }>;
  githubBranch(repo: string, branch: string): Promise<{ exists: boolean; protected: boolean }>;
  vercelWhoami(): Promise<{ name: string } | { status: number } | null>;
  vercelProject(p: ProjectFacts): Promise<{ productionBranch: string | null; domains: Array<{ name: string; gitBranch: string | null }>; envs: Array<{ key: string; target: string[]; gitBranch: string | null }> } | { status: number } | null>;
  neonWhoami(): Promise<{ name: string } | { status: number } | null>;
  /** Sends a test push. Throws when ntfy refuses. */
  ntfyTest(): Promise<void>;
  projects(): Promise<ProjectFacts[]>;
}

export interface DoctorOptions { mode: Mode; env: Env; ntfyConfigured: boolean; stagingDomain: (name: string) => string }

const statusWords = (s: number) => (s === 401 || s === 403 ? 'rejected the token' : `answered ${s}`);
const guard = async <T>(f: () => Promise<T>): Promise<T | { error: string }> => {
  try { return await f(); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
};
const isErr = (x: unknown): x is { error: string } => Boolean(x) && typeof x === 'object' && 'error' in (x as object);
const isStatus = (x: unknown): x is { status: number } => Boolean(x) && typeof x === 'object' && 'status' in (x as object);

export async function runDoctor(p: DoctorPorts, o: DoctorOptions): Promise<Check[]> {
  const out: Check[] = [];
  const add = (c: Check) => out.push(c);

  // Database
  const db = await guard(() => p.pingDb());
  if (isErr(db)) add({ id: 'database', level: 'fail', title: 'Database', detail: 'OpenPocket cannot reach its database.', fix: 'Check DATABASE_URL (Neon: copy the pooled connection string from the Neon console) and that the database is running.' });
  else add({ id: 'database', level: 'ok', title: 'Database', detail: 'The database answers.' });

  // At least one owner (plan 434 section 5.3 rule 4)
  if (!isErr(db)) {
    const n = await guard(() => p.ownerCount());
    if (isErr(n) || n < 1) add({ id: 'owner', level: 'fail', title: 'Owner', detail: 'No owner exists in this instance.', fix: 'Restart OpenPocket so it creates the owner on first start, then sign in with ADMIN_PASSWORD.' });
    else add({ id: 'owner', level: 'ok', title: 'Owner', detail: 'This instance has an owner.' });
  }

  // Engine
  if (engineConfigured(o.env)) {
    const sub = set(o.env, 'CLAUDE_OAUTH_TOKEN') && o.mode === 'single';
    add({ id: 'engine', level: 'ok', title: 'Coding engine', detail: sub
      ? 'A Claude subscription token is set. It is for personal use on your own instance only: do not share it or run a service on it.'
      : 'A coding engine is configured.' });
  } else add({ id: 'engine', level: 'fail', title: 'Coding engine', detail: 'No way to run coding sessions.', fix: 'Set CLAUDE_OAUTH_TOKEN (run `claude setup-token`), or ANTHROPIC_API_KEY, or DEFAULT_ENGINE=copilot.' });

  // GitHub token
  const gu = await guard(() => p.githubUser());
  let githubOk = false;
  if (isErr(gu)) add({ id: 'github', level: 'fail', title: 'GitHub token', detail: 'GitHub could not be reached.', fix: 'Check the network and GITHUB_TOKEN.' });
  else if (isStatus(gu)) add({ id: 'github', level: 'fail', title: 'GitHub token', detail: `GitHub ${statusWords(gu.status)}.`, fix: 'Create a new fine-grained token from the setup page (the form is pre-filled) and set it as GITHUB_TOKEN.' });
  else { githubOk = true; add({ id: 'github', level: 'ok', title: 'GitHub token', detail: `The token belongs to ${gu.login}.` }); }

  // Notifications
  if (!o.ntfyConfigured) add({ id: 'ntfy', level: 'warn', title: 'Phone notifications', detail: 'No ntfy topic is set, so nothing can reach your phone (including prod deploy codes with enhanced security).', fix: 'Pick a long random topic, set NTFY_TOPIC and subscribe to it in the ntfy app.' });
  else {
    const n = await guard(() => p.ntfyTest());
    if (isErr(n)) add({ id: 'ntfy', level: 'fail', title: 'Phone notifications', detail: 'The test push was refused.', fix: 'Check NTFY_TOPIC, NTFY_SERVER and NTFY_TOKEN.' });
    else add({ id: 'ntfy', level: 'ok', title: 'Phone notifications', detail: 'A test push was sent.' });
  }

  // Vercel and Neon tokens
  const vw = await guard(() => p.vercelWhoami());
  if (vw === null) add({ id: 'vercel', level: 'warn', title: 'Vercel token', detail: 'Vercel is not connected, so apps have no previews, staging or production on Vercel.', fix: 'Paste a Vercel token on the Projects page (vercel.com/account/tokens).' });
  else if (isErr(vw)) add({ id: 'vercel', level: 'fail', title: 'Vercel token', detail: 'Vercel could not be reached.', fix: 'Check the network and try again.' });
  else if (isStatus(vw)) add({ id: 'vercel', level: 'fail', title: 'Vercel token', detail: `Vercel ${statusWords(vw.status)}.`, fix: 'Create a new token at vercel.com/account/tokens and paste it again on the Projects page.' });
  else add({ id: 'vercel', level: 'ok', title: 'Vercel token', detail: `Connected as ${vw.name}.` });

  const nw = await guard(() => p.neonWhoami());
  if (nw === null) add({ id: 'neon', level: 'warn', title: 'Neon key', detail: 'Neon is not connected, so apps cannot get a preview and staging database.', fix: 'Paste a Neon API key on the Projects page (console.neon.tech, Account settings, API keys).' });
  else if (isErr(nw)) add({ id: 'neon', level: 'fail', title: 'Neon key', detail: 'Neon could not be reached.', fix: 'Check the network and try again.' });
  else if (isStatus(nw)) add({ id: 'neon', level: 'fail', title: 'Neon key', detail: `Neon ${statusWords(nw.status)}.`, fix: 'Create a new API key in the Neon console and paste it again on the Projects page.' });
  else add({ id: 'neon', level: 'ok', title: 'Neon key', detail: `Connected as ${nw.name}.` });

  // Per project: all three environments, protection, leak
  const projects = await guard(() => p.projects());
  if (isErr(projects)) return out;
  for (const pr of projects) {
    const t = (what: string) => `${pr.name}: ${what}`;
    if (githubOk) {
      const acc = await guard(() => p.githubRepoAccess(pr.repo));
      if (isErr(acc) || !acc.repo) add({ id: `repo:${pr.repo}`, level: 'fail', title: t('repo access'), detail: `The GitHub token cannot see ${pr.repo}.`, fix: `Edit the token's repository access and tick ${pr.repo}.` });
      else if (!acc.secrets) add({ id: `repo:${pr.repo}`, level: 'fail', title: t('repo access'), detail: `The token cannot read or write Actions secrets on ${pr.repo}.`, fix: 'Give the token Secrets: Read and write (and Workflows, Actions, Contents, Pull requests).' });
      else add({ id: `repo:${pr.repo}`, level: 'ok', title: t('repo access'), detail: 'The token has the access it needs.' });
    }
    if (!pr.vercelProjectId || !pr.vercelConnectionId) {
      add({ id: `env:${pr.repo}`, level: 'warn', title: t('environments'), detail: 'Not linked to Vercel, so preview, staging and production are not all set up. All three are required.', fix: 'Link the project to Vercel on the Projects page; OpenPocket then creates the three environments.' });
      continue;
    }
    const v = await guard(() => p.vercelProject(pr));
    if (v === null || isErr(v) || isStatus(v)) { add({ id: `env:${pr.repo}`, level: 'fail', title: t('environments'), detail: 'The Vercel project could not be read.', fix: 'Reconnect Vercel on the Projects page and check the project still exists.' }); continue; }
    const missing: string[] = [];
    if (v.productionBranch !== PRODUCTION_BRANCH) missing.push(`production (Vercel's production branch is ${v.productionBranch ?? 'unset'}, not ${PRODUCTION_BRANCH})`);
    if (!v.domains.some((d) => d.name === o.stagingDomain(pr.name) && d.gitBranch === STAGING_BRANCH)) missing.push('staging (no staging domain on main)');
    const prodBranch = await guard(() => p.githubBranch(pr.repo, PRODUCTION_BRANCH));
    if (!isErr(prodBranch) && !prodBranch.exists) missing.push(`production (no ${PRODUCTION_BRANCH} branch in GitHub)`);
    if (missing.length) add({ id: `env:${pr.repo}`, level: 'fail', title: t('environments'), detail: `Not all three environments exist. Missing: ${missing.join('; ')}. Preview comes with Vercel itself.`, fix: 'Re-run the environment step for this project from the Projects page. None of the three can be skipped.' });
    else add({ id: `env:${pr.repo}`, level: 'ok', title: t('environments'), detail: 'Preview, staging and production all exist.' });

    if (!isErr(prodBranch) && prodBranch.exists && !prodBranch.protected) add({ id: `protect:${pr.repo}`, level: 'warn', title: t('production branch protection'), detail: PROTECTION_FALLBACK, fix: 'Make the repo public or upgrade its plan, then run the environment step again.' });
    else if (!isErr(prodBranch) && prodBranch.protected) add({ id: `protect:${pr.repo}`, level: 'ok', title: t('production branch protection'), detail: `${PRODUCTION_BRANCH} is protected.` });

    const leaks = findLeaks(v.envs);
    if (leaks.length) add({ id: `leak:${pr.repo}`, level: 'fail', title: t('production data'), detail: `${leaks.join('; ')}. Previews and staging could read production data.`, fix: "In Vercel, open the project's Environment Variables and remove Preview from the production database variable's scope." });
    else add({ id: `leak:${pr.repo}`, level: 'ok', title: t('production data'), detail: 'No production database URL is visible to previews.' });
  }
  return out;
}

export const doctorFailed = (checks: Check[]) => checks.some((c) => c.level === 'fail');

/** Plain text for the terminal. */
export function formatDoctor(checks: Check[]): string {
  const mark: Record<Level, string> = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL', skip: 'SKIP' };
  const lines = checks.map((c) => `${mark[c.level]} ${c.title}: ${c.detail}${c.fix && c.level !== 'ok' ? `\n     Fix: ${c.fix}` : ''}`);
  const fails = checks.filter((c) => c.level === 'fail').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  lines.push('', fails ? `${fails} problem${fails > 1 ? 's' : ''} to fix${warns ? `, ${warns} warning${warns > 1 ? 's' : ''}` : ''}.` : warns ? `All good, ${warns} warning${warns > 1 ? 's' : ''}.` : 'All good.');
  return lines.join('\n');
}
