import { VercelApi } from './vercelapi.js';
import { PRODUCTION_BRANCH } from './vercelapi.js';

// The fixed environment set on every project (OP T26, plan 2.1 and 5.6 option A):
//   preview     = one per PR (Vercel does that by itself),
//   staging     = `main` as a Preview with the branch domain <app>-staging.vercel.app,
//   production  = the `production` branch, protected so only the OpenPocket App can push.
// No option for fewer or more. Everything here is idempotent: a second run changes nothing.
// GitHub and Vercel are injected so this is tested with mocks and no database.

export const STAGING_BRANCH = 'main';
export const PROTECTION_FALLBACK =
  "GitHub doesn't allow protecting the production branch on this plan, so only your spoken code stands between a change and production. Anyone with write access to the repo could push to it directly. Upgrading the repo's plan, or making it public, turns protection on.";
export const LEAK_MESSAGE =
  'A production DATABASE_URL is visible to previews. Previews and staging must never see production data, so remove production from that variable\'s Preview scope in Vercel.';

export interface GitPort {
  headSha(branch: string): Promise<string | null>;
  ensureBranch(branch: string, from: string): Promise<void>;
  protectForApp(branch: string): Promise<'protected' | 'unavailable'>;
}

export interface EnvState {
  preview: { ready: boolean };
  staging: { ready: boolean; branch: string; domain: string | null; envScoped: boolean };
  production: { ready: boolean; branch: string; protected: boolean };
  protectionWarning: string | null;
  leaks: string[];
  checkedAt: string;
}

export interface EnvResult {
  stagingSubdomain: string;
  productionBranch: string;
  state: EnvState;
}

/** `<app>-staging.vercel.app`, from the Vercel project name (lowercase letters, digits, dashes). */
export function stagingDomain(app: string): string {
  const slug = app.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 52);
  return `${slug || 'app'}-staging.vercel.app`;
}

/** Variables that put a production DATABASE_URL where previews can read it. */
export function findLeaks(envs: Array<{ key: string; target: string[]; gitBranch: string | null }>): string[] {
  return envs
    .filter((e) => /^(DATABASE_URL|POSTGRES_URL|POSTGRES_PRISMA_URL|DATABASE_URL_UNPOOLED)$/.test(e.key)
      && e.target.includes('production') && e.target.includes('preview'))
    .map((e) => `${e.key} is shared by Production and Preview`);
}

export async function ensureEnvironments(
  git: GitPort,
  vercel: VercelApi,
  o: { vercelProjectId: string; appName: string; stagingEnv?: Record<string, string> },
): Promise<EnvResult> {
  // Production branch: created from main when absent, never moved when present.
  if (!(await git.headSha(PRODUCTION_BRANCH))) await git.ensureBranch(PRODUCTION_BRANCH, STAGING_BRANCH);
  const project = await vercel.getProject(o.vercelProjectId);
  if (project.productionBranch !== PRODUCTION_BRANCH) await vercel.setProductionBranch(o.vercelProjectId, PRODUCTION_BRANCH);

  // Staging: main as a Preview with a branch-assigned domain and branch-scoped variables.
  const domain = stagingDomain(o.appName);
  const domains = await vercel.listDomains(o.vercelProjectId);
  if (!domains.some((d) => d.name === domain && d.gitBranch === STAGING_BRANCH)) await vercel.addBranchDomain(o.vercelProjectId, domain, STAGING_BRANCH);
  let envScoped = false;
  if (o.stagingEnv && Object.keys(o.stagingEnv).length) { await vercel.setBranchEnv(o.vercelProjectId, STAGING_BRANCH, o.stagingEnv); envScoped = true; }

  // Protection: only the App can push to production. Plain words when not possible (Q5: never blocks).
  const prot = await git.protectForApp(PRODUCTION_BRANCH);

  const leaks = findLeaks(await vercel.listEnv(o.vercelProjectId));
  return {
    stagingSubdomain: domain,
    productionBranch: PRODUCTION_BRANCH,
    state: {
      preview: { ready: true },
      staging: { ready: true, branch: STAGING_BRANCH, domain, envScoped },
      production: { ready: true, branch: PRODUCTION_BRANCH, protected: prot === 'protected' },
      protectionWarning: prot === 'protected' ? null : PROTECTION_FALLBACK,
      leaks,
      checkedAt: new Date().toISOString(),
    },
  };
}

/** The safety check alone (also run by `doctor`): fails with a plain sentence when production data is reachable from Preview. */
export async function checkNoProductionLeak(vercel: VercelApi, vercelProjectId: string): Promise<{ ok: boolean; leaks: string[]; message: string }> {
  const leaks = findLeaks(await vercel.listEnv(vercelProjectId));
  return leaks.length ? { ok: false, leaks, message: LEAK_MESSAGE } : { ok: true, leaks: [], message: 'No production database URL is visible to previews.' };
}
