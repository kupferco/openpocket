# Hosted deployment (OP #503, part 4 of plan #481)

How to run OpenPocket for strangers: `OPENPOCKET_MODE=multi`, open signup, everyone brings their own AI key.
Pages and flow already exist (`/signup`, `/welcome`, guides, legal pages). This page is the configuration, the owner's manual steps and the test.

## Addresses

| What | Where |
|---|---|
| Landing page | `getopenpocket` (the existing landing site, `LANDING_URL`). Only the landing page uses that name. |
| Legal pages | `site/` (Vercel project, Root Directory `site`) and the app's own `/terms` and `/privacy`. |
| Hosted app | a free `*.vercel.app` name the owner claims (e.g. `open-pocket.vercel.app`). This is `PUBLIC_URL` and the GitHub App's address. |
| User projects | each gets its own free Vercel domain for the app it builds. |

`openpocket.vercel.app` belongs to someone else: do not use, redirect or delete it.

**Open point.** The server is an Express app (Cloud Run, `scripts/deploy.sh`). A `*.vercel.app` name can only front it as a Vercel project that
proxies every path to the Cloud Run service (`vercel.json` `rewrites`, `destination` = the Cloud Run URL, nothing cached). The webhook body
must pass untouched (`/hooks/github` checks the signature on the raw body). Test that once with a GitHub "Redeliver" before registering the App for real.

## Boot checks

`OPENPOCKET_MODE=multi` in production refuses to start (`modeguard.ts` `hostedProblems`, called from `config.ts`) unless all of these are set,
and the error names each missing one:

- `PUBLIC_URL` starting with `https://`
- `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`
- `GITHUB_WEBHOOK_SECRET`
- `STARTER_TEMPLATE` (`owner/name`, the repo "new project" copies)

Already refused in multi mode: `CLAUDE_OAUTH_TOKEN`, `NTFY_TOPIC`, `NOTIFY_EMAIL`, `ALLOW_SUBSCRIPTION_TOKEN=true`, and a database first used in single mode.
Previews (`OPENPOCKET_ENV=preview`) are exempt: they have no GitHub.

## Secrets and settings

Secret Manager (`<prefix>-<name>`), never in code, logs or the database.

| Variable | Source |
|---|---|
| `DATABASE_URL` | a new Neon database, **never** the personal instance's |
| `ENCRYPTION_KEY` | `openssl rand -base64 32` (signs sessions, seals the vault) |
| `ADMIN_PASSWORD`, `MCP_SECRET`, `HOOK_SECRET` | random; still required by the config, used only by the owner |
| `GITHUB_TOKEN` | fine-grained token, the owner's, for OpenPocket's own repo reads |
| `GITHUB_APP_*` (5), `GITHUB_WEBHOOK_SECRET` | the GitHub App, see `docs/github-app.md` |
| `RESEND_API_KEY`, `NOTIFY_FROM` | org invite emails (Team UI #498, not built here) |

Plain settings: `OPENPOCKET_MODE=multi`, `OPENPOCKET_ENV=production`, `PUBLIC_URL`, `STARTER_TEMPLATE`, `LANDING_URL`.
Not set: `CLAUDE_OAUTH_TOKEN`, `ALLOW_SUBSCRIPTION_TOKEN`, any allow-list (signup is open).

Deploy with the same script, in hosted mode:

```bash
OPENPOCKET_MODE=multi HOSTED_PUBLIC_URL=https://<name>.vercel.app STARTER_TEMPLATE=<owner>/<starter> npm run deploy
```

(`deploy.sh` then skips the subscription token and the ntfy topic and sets the public address.)

## Register the hosted GitHub App

Owner steps, once, against the Vercel address (not Cloud Run). Full table: `docs/github-app.md`.

1. Copy `docs/github-app-manifest.json`, replace `https://openpocket.example.com` with `https://<name>.vercel.app`.
2. Create the App from it at `https://github.com/settings/apps/new` (name `OpenPocket`, installable by any account).
3. Save the shown App id, slug, client id, client secret, private key and webhook secret as the secrets above.
4. Callback `…/auth/github/callback`, Setup URL `…/github/installed`, webhook `…/hooks/github`.
5. Redeploy; the boot check passes only when everything is set.

## Owner's manual steps (nothing here is automated)

1. Claim the hosted `*.vercel.app` name and set up the proxy to Cloud Run (see Open point).
2. Point `openpocket.cloud` (bought) at the landing page and legal site in `site/` (`site/README.md`), and put the app on a subdomain (`app.openpocket.cloud`). Then change `LANDING_URL`, `PUBLIC_URL` and the GitHub App URLs together.
3. Create the hosted Neon database and the secrets.
4. Register the GitHub App and store its secrets.
5. Read and approve the terms and privacy drafts.
6. Make `STARTER_TEMPLATE` a public template repo.
7. Run the end-to-end test below with a fresh GitHub account.

## End-to-end test

Script: `node scripts/e2e-signup.mjs https://<hosted-app>` checks everything reachable without a login: landing redirect, `/healthz`,
`/signup`, `/terms`, `/privacy`, `/api/firstrun` (signed out), the OAuth metadata, the sign-in start, the webhook refusing an unsigned
body, and the guides. It exits 1 on any failure and prints the manual list for the rest.
Checklist (a fresh GitHub account, against staging first): `docs/e2e-signup-checklist.md`.
