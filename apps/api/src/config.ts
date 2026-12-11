import { previewLoginEnabled, previewTestPassword } from './previewlogin.js';
import { parseOwners } from './writeguard.js';
import { pick, readFileConfig } from './fileconfig.js';
import { envWithAlias } from './legacy.js';
import { assertEnv, assertHosted, resolveMode } from './modeguard.js';
import { isLocalUrl, previewDatabaseName, withDatabase } from './previewdb.js';

// Every setting comes from the environment. On Cloud Run the secrets are
// mounted from Secret Manager by scripts/deploy.sh.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const instanceMode = resolveMode(process.env.OPENPOCKET_MODE);
// A single instance cannot take hosted settings and the reverse; refused here, before anything else reads the config.
assertEnv(instanceMode, process.env);

const file = readFileConfig();
const environment = envWithAlias(process.env, 'OPENPOCKET_ENV') ?? 'production';
// A hosted instance that cannot sign anyone up is refused at boot, with the missing names (docs/hosted-deployment.md). Previews are exempt.
if (instanceMode === 'multi' && environment !== 'preview') assertHosted(process.env);
// A per-task preview (OPENPOCKET_ENV=preview, PREVIEW_ID=<task number>) gets its
// own database next to viber-staging's. DATABASE_URL is then only the way in
// to that server. Without PREVIEW_ID (local use) it must be a local database.
const previewId = process.env.PREVIEW_ID ?? '';
const isPreview = environment === 'preview';
const givenDatabaseUrl = required('DATABASE_URL');
if (isPreview && !previewId && !isLocalUrl(givenDatabaseUrl)) {
  throw new Error('A preview needs PREVIEW_ID, or a local DATABASE_URL. Refusing to use a shared database.');
}

const testPassword = previewTestPassword(environment, process.env.PREVIEW_TEST_PASSWORD, process.env.ENCRYPTION_KEY ?? '', previewId);
if (environment === 'preview' && !process.env.PREVIEW_TEST_PASSWORD) {
  console.warn('PREVIEW_TEST_PASSWORD is not mounted on this preview (secret viber-preview-test-password missing?). Using the password derived from ENCRYPTION_KEY instead.');
}

const ownRepoOwner = (pick(envWithAlias(process.env, 'OPENPOCKET_REPO'), file.repo, process.env.GITHUB_REPOSITORY ?? '')).split('/')[0];

function allowSubscriptionToken(multi: boolean, given: string | undefined): boolean {
  const want = given === undefined || given === '' ? !multi : given === 'true';
  if (multi && want) throw new Error('ALLOW_SUBSCRIPTION_TOKEN=true is refused when OPENPOCKET_MODE=multi: hosted mode never accepts Claude subscription tokens.');
  return want;
}

function githubAppConfig(env: NodeJS.ProcessEnv): { appId: string; slug: string; clientId: string; clientSecret: string; privateKey: string } | null {
  const c = { appId: env.GITHUB_APP_ID ?? '', slug: env.GITHUB_APP_SLUG ?? '', clientId: env.GITHUB_APP_CLIENT_ID ?? '', clientSecret: env.GITHUB_APP_CLIENT_SECRET ?? '', privateKey: env.GITHUB_APP_PRIVATE_KEY ?? '' };
  return Object.values(c).every(Boolean) ? c : null;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  // production, staging or viber-staging. Only production may change GitHub:
  // the test copies share the GitHub token and would otherwise re-point app
  // repos at themselves or start real coding runs.
  environment,
  // Previews are throwaway copies with fake data: no GitHub at all, no
  // notifications, no real runs.
  isPreview,
  previewId,
  serverUrl: givenDatabaseUrl,
  databaseUrl: isPreview && previewId ? withDatabase(givenDatabaseUrl, previewDatabaseName(previewId)) : givenDatabaseUrl,
  // 32 bytes, base64. Signs the web session cookie.
  encryptionKey: required('ENCRYPTION_KEY'),
  // The web UI has one user. A password is enough for that.
  adminPassword: required('ADMIN_PASSWORD'),
  // The connector URL is <PUBLIC_URL>/mcp/<MCP_SECRET>. Long and random.
  mcpSecret: required('MCP_SECRET'),
  // One-tap test login on the login screen: previews only, and only when the
  // deploy gave this preview the secret. Off everywhere else, by construction.
  previewTestPassword: previewLoginEnabled(environment, testPassword) ? testPassword! : null,
  // Shared with each repo's preview workflow, so only it can report a preview.
  hookSecret: required('HOOK_SECRET'),
  // Optional: GitHub's webhook secret (X-Hub-Signature-256) for POST /hooks/github. Empty = webhook off, the workflow callbacks and the sweep carry on.
  githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET ?? '',
  // The GitHub App used for "Sign in with GitHub" in multi mode (docs/github-app.md). Null until all five are set.
  githubApp: githubAppConfig(process.env),
  // The GitHub template repo "Create a new repo for me" copies from (T13/T14), "owner/name". Empty = "Create a new repo for me" is off.
  starterTemplate: process.env.STARTER_TEMPLATE ?? '',
  // Cloud Storage bucket (with an expiry rule) for task screenshots. Empty = no screenshots.
  screenshotBucket: process.env.SCREENSHOT_BUCKET ?? '',
  // Fine-grained PAT on the onboarded repos only: contents, pull requests,
  // actions, secrets and workflows read/write. Repo access is the one
  // per-app manual step, by design. Onboarding also copies it into each
  // repo as OPENPOCKET_PUSH_TOKEN, so task runs can push workflow files.
  githubToken: required('GITHUB_TOKEN'),
  // From `claude setup-token`. OpenPocket copies it into each repo's secrets, so
  // the coding runs use the Claude subscription, not API billing.
  claudeOauthToken: process.env.CLAUDE_OAUTH_TOKEN ?? '',
  // Or an Anthropic API key (single mode): copied into each repo as ANTHROPIC_API_KEY instead.
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
  // xAI API key for Grok rounds (OP #535, coder.ts): copied into each repo as XAI_API_KEY. Empty = every round runs on Claude.
  xaiApiKey: process.env.XAI_API_KEY ?? '',
  // The Grok model opencode drives (xai/<model>).
  grokModel: process.env.GROK_MODEL || 'grok-code-fast-1',
  // The Claude subscription token may drive coding runs only on a single-user instance (plan section 6): on by
  // default there, off in multi-user mode, and refused at boot if switched on there. Hosted mode takes API keys only.
  allowSubscriptionToken: allowSubscriptionToken(instanceMode === 'multi', process.env.ALLOW_SUBSCRIPTION_TOKEN),
  // Engine for projects that have none (engine.ts).
  defaultEngine: process.env.DEFAULT_ENGINE || 'claude_actions',
  // Cloudflare (OP #513): when all four are set, each machine gets a named tunnel with a stable hostname. Without them
  // the agent falls back to a quick tunnel (random trycloudflare.com address, still behind the signed link).
  cloudflare: {
    apiToken: process.env.CLOUDFLARE_API_TOKEN ?? '',
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '',
    zoneId: process.env.CLOUDFLARE_ZONE_ID ?? '',
    domain: (process.env.TUNNEL_DOMAIN ?? '').replace(/^\./, ''),
  },
  // A Postgres server for `<app>_preview` shared databases of projects without Neon (OP #552); empty = none.
  previewDatabaseUrl: process.env.PREVIEW_DATABASE_URL ?? '',
  publicUrl: (process.env.PUBLIC_URL ?? '').replace(/\/$/, ''),
  // The landing page (a separate Vercel site). A signed-out visitor at the root goes there; set LANDING_URL empty to turn that off.
  landingUrl: (process.env.LANDING_URL ?? 'https://getopenpocket.vercel.app').replace(/\/$/, ''),
  // Notifications are optional; each channel is used only if configured.
  resendApiKey: process.env.RESEND_API_KEY,
  notifyEmail: process.env.NOTIFY_EMAIL,
  notifyFrom: pick(process.env.NOTIFY_FROM, file.notifyFrom) || undefined,
  // How user-facing text and the CLAUDE.md block written into apps refer to the person who runs this instance.
  // The GitHub login (and optionally numeric id) whose first sign-in claims user 1 when a single instance is converted to multi (conversion.ts).
  ownerGithubLogin: (process.env.OWNER_GITHUB_LOGIN ?? '').trim() || undefined,
  ownerGithubId: Number(process.env.OWNER_GITHUB_ID) > 0 ? Number(process.env.OWNER_GITHUB_ID) : null,
  ownerName: pick(process.env.OWNER_NAME, file.ownerName, 'the owner'),
  // single (default): one implicit user, id 1, admin auth. multi: hosted, many users (later tasks).
  mode: instanceMode,
  // This instance's own repo ("owner/name"). Names this instance in
  // app repos; it must be
  // the instance's own fork, never upstream. Env > openpocket.config.json > GITHUB_REPOSITORY.
  openpocketRepo: pick(envWithAlias(process.env, 'OPENPOCKET_REPO'), file.repo, process.env.GITHUB_REPOSITORY ?? ''),
  // Cloud Run service / secret name prefix (OpenPocket's own hosting).
  servicePrefix: pick(process.env.SERVICE_PREFIX, file.servicePrefix, 'viber'),
  gcpProject: pick(process.env.GCP_PROJECT, file.gcpProject),
  gcpRegion: pick(process.env.GCP_REGION, file.region),
  // GitHub writes are refused unless the repo owner is the token's user or listed here (comma separated).
  // The instance's own owner (from OPENPOCKET_REPO / the config file) is always included.
  allowedOwners: [...parseOwners(process.env.ALLOWED_OWNERS), ...parseOwners(file.owner), ...parseOwners(ownRepoOwner)],
  // The upstream public repo, "owner/name": never written to unless ALLOW_UPSTREAM=true.
  upstreamRepo: pick(process.env.UPSTREAM_REPO, undefined, 'openpocket/openpocket'),
  allowUpstream: process.env.ALLOW_UPSTREAM === 'true',
  // Cloud Storage bucket for sketch images and GLB files (sketch.ts). Unset: sketches keep sources only.
  sketchBucket: process.env.SKETCH_BUCKET ?? '',
  // CAD render connector OpenPocket calls itself for CAD sketches (cadrender.ts). Unset: the agent must pass renders in.
  cadRenderUrl: process.env.CAD_RENDER_URL ?? '',
  cadRenderToken: process.env.CAD_RENDER_TOKEN ?? '',
  ntfyTopic: process.env.NTFY_TOPIC,
  // Optional: a self-hosted server and an access token (ntfy auth), on top of the secret topic.
  ntfyServer: (process.env.NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/$/, ''),
  ntfyToken: process.env.NTFY_TOKEN,
  webDist: process.env.WEB_DIST ?? new URL('../../web/dist', import.meta.url).pathname,
};
