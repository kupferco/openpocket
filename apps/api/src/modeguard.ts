// Single-tenant vs hosted (OP T36). Pure checks, run once at boot by config.ts and db.ts.
// A single instance (OPENPOCKET_MODE=single, the default) has one implicit user (id 1), admin-password sign-in,
// the path-secret MCP URL and the owner's own tokens. A hosted instance (OPENPOCKET_MODE=multi) has many users,
// GitHub sign-in and no subscription tokens. Mixing the two is refused at boot, and the mode is written into the
// database the first time, so changing one env var can never turn a single instance's data into a hosted one.

export type Mode = 'single' | 'multi';

export function resolveMode(raw: string | undefined): Mode {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === '' || v === 'single') return 'single';
  if (v === 'multi') return 'multi';
  throw new Error(`OPENPOCKET_MODE must be "single" or "multi", not "${raw}".`);
}

// Settings that only make sense for one of the two modes.
export const HOSTED_ONLY = ['GITHUB_SIGNIN_CLIENT_ID', 'GITHUB_SIGNIN_CLIENT_SECRET', 'FREE_TIER_TASKS', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'] as const;
export const SINGLE_ONLY = ['CLAUDE_OAUTH_TOKEN', 'NTFY_TOPIC', 'NOTIFY_EMAIL'] as const;

type Env = Record<string, string | undefined>;
const set = (env: Env, k: string) => Boolean(env[k] && env[k]!.trim());

// Everything wrong with this environment for this mode, in plain words. Empty: fine to boot.
export function envProblems(mode: Mode, env: Env): string[] {
  const out: string[] = [];
  if (mode === 'single') {
    for (const k of HOSTED_ONLY) if (set(env, k)) out.push(`${k} is for hosted OpenPocket (OPENPOCKET_MODE=multi). Remove it: a single instance signs in with ADMIN_PASSWORD.`);
    // A preview has no GitHub and runs nothing: it needs neither the token nor an engine (OPENPOCKET_ENV=preview).
    const preview = env.OPENPOCKET_ENV === 'preview';
    if (!preview && !set(env, 'GITHUB_TOKEN')) out.push('GITHUB_TOKEN is missing. Single mode uses a GitHub fine-grained token (the setup page links to creating it).');
    if (!preview && !engineConfigured(env)) out.push('No coding engine: set CLAUDE_OAUTH_TOKEN (from `claude setup-token`), ANTHROPIC_API_KEY, or DEFAULT_ENGINE=copilot.');
    for (const k of ['ADMIN_PASSWORD', 'MCP_SECRET']) if (!set(env, k)) out.push(`${k} is missing.`);
  } else {
    for (const k of SINGLE_ONLY) if (set(env, k)) out.push(`${k} is for a single-user instance (OPENPOCKET_MODE=single). Hosted OpenPocket takes API keys per user and notifies per user.`);
    if (env.ALLOW_SUBSCRIPTION_TOKEN === 'true') out.push('ALLOW_SUBSCRIPTION_TOKEN=true is refused when OPENPOCKET_MODE=multi: hosted mode never accepts Claude subscription tokens.');
  }
  return out;
}

// A hosted production instance (multi mode, not a preview) needs more than a booting process: without the GitHub App
// nobody can sign up, and without a public https address the App's callback and the webhook cannot work (OP #503).
// Returned in plain words; config.ts refuses to start on any of them. Previews are exempt: they have no GitHub.
export const GITHUB_APP_VARS = ['GITHUB_APP_ID', 'GITHUB_APP_SLUG', 'GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY'] as const;

export function hostedProblems(env: Env): string[] {
  const out: string[] = [];
  const url = (env.PUBLIC_URL ?? '').trim();
  if (!url) out.push('PUBLIC_URL is missing. Set it to the hosted address, e.g. https://<name>.vercel.app (the GitHub App callback, setup and webhook URLs are built on it).');
  else if (!/^https:\/\/[^/\s]+/.test(url)) out.push(`PUBLIC_URL must start with https:// (got "${url}").`);
  const missing = GITHUB_APP_VARS.filter((k) => !set(env, k));
  if (missing.length) out.push(`Sign in with GitHub is off because ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set. Hosted OpenPocket cannot sign anyone up without the GitHub App (docs/hosted-deployment.md).`);
  if (!set(env, 'GITHUB_WEBHOOK_SECRET')) out.push('GITHUB_WEBHOOK_SECRET is missing: GitHub events (installs, pull requests, checks) would be refused.');
  if (!set(env, 'STARTER_TEMPLATE')) out.push('STARTER_TEMPLATE is missing: new users could not create their first project from the starter ("owner/name").');
  return out;
}

export function assertHosted(env: Env): void {
  const p = hostedProblems(env);
  if (p.length) throw new Error(`Hosted OpenPocket is not fully configured:\n- ${p.join('\n- ')}`);
}

export function engineConfigured(env: Env): boolean {
  return set(env, 'CLAUDE_OAUTH_TOKEN') || set(env, 'ANTHROPIC_API_KEY') || (env.DEFAULT_ENGINE ?? '') === 'copilot';
}

export function assertEnv(mode: Mode, env: Env): void {
  const p = envProblems(mode, env);
  if (p.length) throw new Error(`OpenPocket will not start in ${mode} mode:\n- ${p.join('\n- ')}`);
}

// The database remembers its mode. `recorded` is what instance_settings holds (null: new database),
// `users` the ids of the users that exist. Returns true when the mode should be written.
export function databaseModeProblem(mode: Mode, recorded: Mode | null, userIds: number[]): string | null {
  if (recorded && recorded !== mode) {
    return `This database was set up as a ${recorded} instance, and OPENPOCKET_MODE is ${mode}. Use a separate database for each deployment; the mode cannot be switched by setting the environment variable (a single database is converted to multi only by the one-time conversion, docs/convert-to-multi.md).`;
  }
  if (mode === 'single' && userIds.some((id) => id !== 1)) {
    return 'This database has more than one user, so it belongs to a hosted instance and cannot run in single mode.';
  }
  return null;
}

// The fine-grained token the self-hoster creates. GitHub pre-fills the form from the query string.
export const PAT_PERMISSIONS: Array<{ name: string; access: 'Read and write' | 'Read-only' }> = [
  { name: 'Contents', access: 'Read and write' },
  { name: 'Pull requests', access: 'Read and write' },
  { name: 'Actions', access: 'Read and write' },
  { name: 'Secrets', access: 'Read and write' },
  // Variables: the staging sync switch (OP #538) is the repo variable OPENPOCKET_STAGING_SYNC.
  { name: 'Variables', access: 'Read and write' },
  { name: 'Workflows', access: 'Read and write' },
  { name: 'Metadata', access: 'Read-only' },
];

export function patCreationUrl(name = 'OpenPocket'): string {
  const q = new URLSearchParams({
    name,
    description: 'Lets my OpenPocket instance run coding tasks on the repos I select',
    contents: 'write', pull_requests: 'write', actions: 'write', secrets: 'write', actions_variables: 'write', workflows: 'write', metadata: 'read',
  });
  return `https://github.com/settings/personal-access-tokens/new?${q.toString()}`;
}
