# One instance on openpocket.cloud (OP #726, part 2 of plan #690; replaces OP #503's separate hosted instance)

There is **one** OpenPocket instance, on Google Cloud Run. It runs in multi mode (`OPENPOCKET_MODE=multi`: GitHub sign-in, users and orgs, everyone brings their own AI key), is
converted from the owner's single instance in place (`docs/convert-to-multi.md`) and answers on `https://app.openpocket.cloud`.
Plan #481's separate hosted instance and its free `*.vercel.app` address are gone: no second deployment, no Vercel proxy in front of Cloud Run.
Switch day, step by step, with the rollback: `docs/switch-day-runbook.md`.

## Addresses

| What | Where |
|---|---|
| The app (`PUBLIC_URL`, GitHub App, OAuth issuer, connector) | `https://app.openpocket.cloud`, reached through a Cloudflare Worker that forwards to the Cloud Run address (the region has no Cloud Run domain mappings). |
| Landing page and legal pages | `site/` (Vercel project, Root Directory `site`), at its own Vercel address for now. The root `openpocket.cloud` is kept free for it to move there later. The app also serves `/terms` and `/privacy`. |
| Preview hosts | `<project code>.openpocket.cloud` and `t<n>--<code>.` / `f<n>--<code>.` (`TUNNEL_DOMAIN`, Cloudflare tunnel). Unchanged. |
| The old Cloud Run address | keeps answering as a second door (it cannot be turned off). Nothing is written with it any more once the switch is done. |

**Reserved project codes.** A project's preview address is `<code>.openpocket.cloud`, so `app`, `www`, `api`, `mail` and the other service names
(`RESERVED_PROJECT_CODES`, `orgrules.ts`) can never be a project code. Creating or renaming to one is refused with a plain message; a project that already has one
(none expected) gets `<code>-<id>` as its preview label, never the bare name.

**Cookies.** The session cookie (`openpocket_gh_session`) and the others the app sets carry no `Domain`, so they stay on `app.openpocket.cloud` and never reach a preview host.
The preview cookie (`op_preview`) is set by the preview proxy for the whole domain; the app never reads it, and the agent proxy strips it before a request reaches a preview app.
`domain.test.ts` fails if a `Domain=` cookie or a mention of `op_preview` appears in the app's code.

## When the address changes

`PUBLIC_URL` is remembered in `instance_settings` (`public_url`). When it differs at a start, the sweep step `public address` (every 5 minutes, `publicurlwire.ts`):

- **re-syncs every project**: the repo secret `OPENPOCKET_URL` (and the old-name alias), the workflow, the marked CLAUDE.md block and the repo webhook now point at the new address.
  Projects that fail are listed in a notification and retried; the address is recorded as moved only when all are done. The old address keeps receiving meanwhile.
- **OAuth issuer, `/.well-known` metadata and redirects** read `PUBLIC_URL` live, so they follow at once. Claude connectors are bound to the old address: **add the connector again**
  at `https://app.openpocket.cloud/mcp` (the `/mcp/<secret>` form is single mode only and stops working after the switch).
- **Machine agents** follow by themselves: the heartbeat carries `serverUrl` (production only, https only) and agent 1.9.4 stores it. An older agent keeps using the old Cloud Run address until it has self-updated.
- **Preview hosts** are unaffected: their names come from `TUNNEL_DOMAIN`, not `PUBLIC_URL`.

## Boot checks

`OPENPOCKET_MODE=multi` in production refuses to start (`modeguard.ts` `hostedProblems`) unless all of these are set, and the error names each missing one:

- `PUBLIC_URL` starting with `https://`
- `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`
- `GITHUB_WEBHOOK_SECRET`
- `STARTER_TEMPLATE` (`owner/name`, the repo "new project" copies)

Converting the existing single database also needs `OWNER_GITHUB_LOGIN` (see `docs/convert-to-multi.md`). Refused in multi mode: `CLAUDE_OAUTH_TOKEN`, `NTFY_TOPIC`, `NOTIFY_EMAIL`,
`ALLOW_SUBSCRIPTION_TOKEN=true` (each person sets their own coding key and ntfy topic after signing in). Previews (`OPENPOCKET_ENV=preview`) are exempt.

## Secrets and settings

Secret Manager (`<prefix>-<name>`, the prefix is the one already in use), never in code, logs or the database. The production database and `ENCRYPTION_KEY` are the ones already in use:
**do not change `ENCRYPTION_KEY`** (sessions, the vault and every per-project webhook secret derive from it).

| Variable | Source |
|---|---|
| `DATABASE_URL`, `ENCRYPTION_KEY`, `ADMIN_PASSWORD`, `MCP_SECRET`, `HOOK_SECRET`, `GITHUB_TOKEN` | already there (admin password: command-line recovery only after the claim) |
| `GITHUB_APP_*` (5), `GITHUB_WEBHOOK_SECRET` | the one GitHub App, see below and `docs/github-app.md` (secrets `<prefix>-github-app-id`, `-slug`, `-client-id`, `-client-secret`, `-private-key`, `<prefix>-github-webhook-secret`) |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `TUNNEL_DOMAIN` | unchanged |
| `RESEND_API_KEY`, `NOTIFY_FROM` | org invite emails |

Plain settings, as **repo variables** of this repo (the deploy workflow passes them on `main`, so a push never undoes the switch): `OPENPOCKET_MODE=multi`, `PUBLIC_URL=https://app.openpocket.cloud`,
`STARTER_TEMPLATE`, `LANDING_URL`, `OWNER_GITHUB_LOGIN` (and `OWNER_GITHUB_ID`), `CONTACT_EMAIL` (the address shown on `/terms` and `/privacy`) and optionally `LEGAL_UPDATED`. Unset means the previous behaviour: single mode, the Cloud Run address.
`deploy.sh` refuses a production multi deploy without `PUBLIC_URL`, so the switch can never fall back to the `run.app` address by accident.
Remove `CLAUDE_OAUTH_TOKEN` (`<prefix>-claude-oauth-token`), `NTFY_TOPIC` (`<prefix>-ntfy-topic`) and the notify email (`<prefix>-notify-email`) after the switch; `deploy.sh` in multi mode does not mount them (nor a plain `NOTIFY_EMAIL` value), so an existing secret does not stop the service booting. `NOTIFY_FROM` is unaffected.

## The domain: a Cloudflare Worker in front of Cloud Run

Cloud Run domain mappings are not available in europe-west2, so the app is not mapped. `app.openpocket.cloud` is a proxied Cloudflare name with a Worker route
(`app.openpocket.cloud/*`) whose Worker forwards every request to the production Cloud Run address (`run.app`) and sends the app's own host as `X-Forwarded-Host`.
`PUBLIC_URL` is the `app.` address, never the `run.app` one.

1. Have `openpocket.cloud` active on your Cloudflare account (DNS by Cloudflare).
2. Add a proxied record for `app` (any placeholder content, the Worker answers first) and the Worker route `app.openpocket.cloud/*` to the app's Worker.
3. Open `https://app.openpocket.cloud/healthz`.
4. Preview addresses are a second Worker on `*.openpocket.cloud/*` (below). The `app.` route is more specific, so Cloudflare picks it first and the preview Worker never sees the app.
5. Check before and after that `op.openpocket.cloud` and a feature address (`f<n>--op.`) still open.

### The preview Worker (OP #798, plan #781)

One Worker on the preview wildcard serves every preview of every project at `t<n>--<code>.<domain>` and `f<n>--<code>.<domain>`, and the version switcher at `<code>.<domain>`.
It is deployed once and never redeployed to change where a preview goes: it asks `GET /preview-route?host=` on the app (signed with a key derived from `ENCRYPTION_KEY`, answer cached 30 s)
and routes to the machine or the https origin the `preview_routes` table names. Moving a preview between machine and cloud is a database write.

- Deploy (once, by hand): `CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_ZONE_ID=... TUNNEL_DOMAIN=openpocket.cloud ENCRYPTION_KEY=... APP_URL=https://app.openpocket.cloud npm run deploy:preview-worker`.
  It creates the proxied wildcard record `*.<domain>` if missing, uploads the Worker on `*.<domain>/*` and sets its two derived secrets (`SIGNING_KEY`, `ROUTE_SECRET`); it never needs the master key inside Cloudflare.
- Check: open a version once in the browser, then `PREVIEW_COOKIE='op_preview=...' node scripts/preview-worker-spike.mjs https://t<n>--<code>.<domain>` (target reached, headers, Set-Cookie, WebSocket).
- Plan: it starts on the Workers free plan (100,000 requests a day, shared with the app's Worker). The sweep step `preview worker usage` posts to `ALERT_WEBHOOK_URL` once a day when requests pass 60 percent of the cap.
  It only alerts: moving to the paid plan (about 5 dollars a month) is the owner's decision.
- Not here: previews private by default and a way to make one public (OP-758).

## The GitHub App: reuse "Open Pocket Cloud", rename it

No new App. Edit the existing one at `https://github.com/settings/apps` (the one already installed on several of the owner's repos):

| Setting | Value |
|---|---|
| GitHub App name | `OpenPocket` (the product's one App) |
| Homepage URL | `https://app.openpocket.cloud` |
| Callback URL | `https://app.openpocket.cloud/auth/github/callback` |
| Setup URL | `https://app.openpocket.cloud/github/installed`, redirect on update on |
| Request user authorization during installation, expire user tokens | on |
| Webhook URL | `https://app.openpocket.cloud/hooks/github` (secret: keep the stored one, or set a new one and update `<prefix>-github-webhook-secret`) |
| Where installable | any account |
| Permissions and events | as in `docs/github-app.md` (compare, add what is missing; a new permission asks each installation to accept it) |

An App has one callback and setup address: change them **at the switch**, not before, because the old address stops signing people in once they are changed. Renaming changes the slug;
update `GITHUB_APP_SLUG` (the install link uses it). `docs/github-app-manifest.json` stays as the reference for a new App if one is ever needed (replace its `openpocket.example.com`).
If a client secret or private key is not at hand, generate new ones on the App page and store them as the secrets above.

## Keeping strangers out until ready

No flag and no allow-list. Nothing links to `/signup`: the landing page's Sign up button points nowhere until the repo variable `APP_URL` is set on the **landing** Vercel project, which is the last step
of the switch and happens only after the instance has been live and calm for a week. `/signup` stays reachable by address only. Early sign-ups by guessers do not matter (limits per user apply:
2 concurrent runs, 20 tasks a day, 5 projects, 2 warm preview slots, sign-ups 10 per hour per address, overridable per org; part 3 of plan #690).
Rollback after the first outside sign-up means restoring the Neon backup and losing what happened since.

## Owner's manual steps

Numbered, in order, with the commands: `docs/switch-day-runbook.md`. Short list: backup, the app's Worker route and DNS, edit the App, store its secrets, set the repo variables,
dry run on a copy, switch, claim with GitHub, re-sync (automatic), add the connector again, check machines, read the legal pages, fresh-account test, `APP_URL` last.

## End-to-end test

Script: `node scripts/e2e-signup.mjs https://app.openpocket.cloud` checks everything reachable without a login: landing redirect, `/healthz`, `/signup`, `/terms`, `/privacy`, `/api/firstrun` (signed out),
the OAuth metadata, the sign-in start, the webhook refusing an unsigned body, and the guides. It exits 1 on any failure and prints the manual list for the rest.
Checklist (a fresh GitHub account): `docs/e2e-signup-checklist.md`.

## Where a user sets their own coding key and ntfy topic (OP #787)

Both are on the **Profile** screen (avatar menu, Profile), under "Notifications and coding". Hosted instance only; a personal (single mode) instance keeps `NTFY_TOPIC` and its own key and shows neither field.

- **ntfy topic**: every user gets a random private topic on first use. Profile shows it, lets them type their own (12 to 64 letters, digits, dashes or underscores) or draw a new random one, and says to subscribe to it in the ntfy app (tap +, enter the topic). Stored in `notify_channels.ntfy_topic` (`notifychannels.ts`).
- **Claude API key**: pasted once, checked with Anthropic, written to the user's repositories as the Actions secret `ANTHROPIC_API_KEY` (`apikey.ts`, `routes/profilekey.ts`). Only its last four characters are kept (`user_settings.api_key_last4`); it is never logged, never in a URL and never returned. The user can replace or remove it. A Claude subscription token is refused. Coding runs of that user read the repo secret. Subscription use works another way: the user's own paired machine, logged in to Claude on that computer.
- **Monthly free-task limit**: a user with their own key is not stopped by it (`checkStart` `ownKey`); every other limit (daily, concurrent, open tasks, backlog) still applies.

