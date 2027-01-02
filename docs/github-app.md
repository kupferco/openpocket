# The OpenPocket GitHub App

OpenPocket signs people in with a **GitHub App** (not an OAuth App) and acts on their repos through it.
This page is the registration, exactly (plan section 4.1). Code: `apps/api/src/githubapp.ts`
(GitHub client), `githubsignin.ts` (the flow), `routes/githubauth.ts` (callback, install return, project chooser).

Needed only for `OPENPOCKET_MODE=multi`. Single mode keeps its admin password and a personal token.
There is **one App for the one instance** (OP #726): the existing "Open Pocket Cloud" App, renamed `OpenPocket`, with its addresses pointed at `https://app.openpocket.cloud` (see `docs/hosted-deployment.md`).
A test copy of OpenPocket needs an App of its own only if it signs people in: an App has one callback and setup address, and the URLs below differ per deployment.

## Register it

### One click, from the manifest

1. Copy `docs/github-app-manifest.json` and replace every `https://openpocket.example.com` with your deployment's public URL (`PUBLIC_URL`).
2. Open `https://github.com/settings/apps/new` (or the organisation's equivalent), or POST the manifest to GitHub's
   [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest) from a small form.
3. Confirm. GitHub shows the App id, client id, client secret, webhook secret and private key **once**.
4. Store them as the secrets below, then install the App on a test repo.

### By hand

| Setting | Value |
|---|---|
| GitHub App name | `OpenPocket` (a name per deployment, e.g. `OpenPocket (staging)`) |
| Homepage URL | `https://<openpocket>` |
| **Callback URL** | `https://<openpocket>/auth/github/callback` |
| **Request user authorization (OAuth) during installation** | **On.** Sign-in and install in one flow, and the user-to-server token the Copilot assignment API needs. GitHub then sends people to the callback URL after installing (and ignores the setup URL); the callback accepts that return without a `state` only when it carries `installation_id` and `setup_action=install\|update`. |
| **Setup URL** | `https://<openpocket>/github/installed` |
| Redirect on update | On |
| **Expire user authorization tokens** | **On** (access token 8 hours, refresh token 6 months, rotating). OpenPocket refreshes before expiry and stores each new refresh token. |
| **Webhook URL** | `https://<openpocket>/hooks/github` |
| **Webhook secret** | a long random value, also `GITHUB_WEBHOOK_SECRET` |
| Webhook active | On |
| Where can it be installed | Any account |

Leave the device flow off.

## Permissions

Set when registering. Everything is on selected repositories only (people pick them in GitHub's install page).

| Permission | Level | In the manifest | Why |
|---|---|---|---|
| Repository: **Contents** | Read & write | yes | Read code, create branches, merge PRs, write the `.openpocket/` marker and rules files. |
| Repository: **Pull requests** | Read & write | yes | Open, update and merge the PR (also the setup PR). |
| Repository: **Issues** | Read & write | yes | The issue assigned to Copilot, and its comments. |
| Repository: **Actions** | Read | yes | Check runs and logs, for failure reasons. (Read & write only with the `claude_actions` engine.) |
| Repository: **Checks** | Read | yes | Show check state on the task. |
| Repository: **Commit statuses** | Read | yes | Same. |
| Repository: **Metadata** | Read | yes (mandatory) | Mandatory for every App. |
| Repository: **Workflows** | Read & write | yes | Writes `.github/workflows/openpocket.yml` (the `claude_actions` and Claude API-key engines, T22). Copilot users never trigger it. |
| Repository: **Secrets** | Read & write (write-only use) | yes | Only with the Claude API key engine: stores `ANTHROPIC_API_KEY` as a repo secret, never read back and never kept in OpenPocket's database. |
| Repository: **Administration** | Read & write | yes | Creating a repo from the starter template (T14) and branch protection on the production branch. GitHub asks owners to approve the added permission when it changes. |
| Account: **Email addresses** | Read | no (optional) | Contact for security notices; without it OpenPocket uses the GitHub noreply id. |

## Events

Subscribed events (the receiver is `POST /hooks/github`, `githubwebhook.ts`): `installation`, `installation_repositories`, `pull_request`,
`issue_comment`, `check_suite`, `workflow_run`, `workflow_job`, `deployment_status`, `github_app_authorization` (fires when someone revokes the App).

## Secrets

Set on the deployment (Secret Manager on Cloud Run), never in code, logs or the database:

| Variable | From |
|---|---|
| `GITHUB_APP_ID` | the App's settings page |
| `GITHUB_APP_SLUG` | the name in `github.com/apps/<slug>` |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | the App's OAuth credentials |
| `GITHUB_APP_PRIVATE_KEY` | the generated `.pem` (use `\n` for line breaks if it must sit on one line) |
| `GITHUB_WEBHOOK_SECRET` | the webhook secret above |

"Sign in with GitHub" appears on `/authorize` only when `OPENPOCKET_MODE=multi` and all five `GITHUB_APP_*` values are set.

## The flow

1. Claude opens `/authorize`. The page offers **Sign in with GitHub** (a form with a CSRF nonce).
2. OpenPocket parks the request in a signed `state` (the MCP authorize parameters, a nonce, a 10 minute expiry) and in a cookie
   (the nonce and a fresh PKCE verifier), and sends the person to GitHub with `code_challenge` (S256).
3. `/auth/github/callback` checks the state signature, expiry and that its nonce matches the cookie (so only the browser that
   started can finish), exchanges the code with the verifier, reads the GitHub user, creates or finds the `users` row by
   `github_id` and stores the connection: user-to-server token and rotating refresh token, encrypted by the vault
   (`provider_connections`). Installations visible to the person are stored in `github_installations`.
4. No installation yet: the person goes to GitHub's install page. Back at the callback (or `/github/installed`) they get the
   **choose a project** screen: the repos they selected, "Use this repo" creates the `projects` row (with `installation_id`)
   and opens **one pull request** with `.openpocket/project.json` and the stack rules (`CLAUDE.md`, `AGENTS.md`,
   `.github/copilot-instructions.md`, section 5.1), written with an installation token. Nothing is pushed to the default branch.
5. **Continue to Claude** (or straight away for a person who already has a project) issues the OpenPocket authorization code
   for the parked request; Claude exchanges it for its own tokens (T10).

**Install return** (`routes/githubinstall.ts`, mounted on every instance, whatever the mode). `/github/installed?installation_id=..&setup_action=..`
re-reads the signed-in person's installations from GitHub with their token (the query's id is never trusted), stores them and
sends them to `/welcome` (step 2 Done, step 3 Next), or to the chooser when a Claude connection is waiting. Signed out: sign in
first (`/account/signin?next=` that same URL; without GitHub sign-in, a 15-minute `openpocket_return` cookie and the web login)
and back. Without the query it is the chooser. Where there is no GitHub App the chooser and `/account/signin` answer with a plain
page / the web login instead of a 404.

**One Setup URL, many previews.** The App has a single Setup URL and callback URL: production's. An install started anywhere
else carries `state=return_<origin>` on the install link; production's `/github/installed` (and a stateless install callback)
send the person back to `<origin>/github/installed` with the same `installation_id` and `setup_action`, but only for
OpenPocket's own previews (`https://<servicePrefix>-preview-<n>-….run.app`). Previews have no GitHub App and never talk to
GitHub, so their install button simulates the install (`/github/installed?setup_action=install`) and records a fake
installation for the signed-in test user.

The chooser is a small server-rendered page behind a one hour signed, HttpOnly, SameSite=Lax cookie; its forms carry a CSRF token.
The repo in the form is checked against GitHub's list for that installation, never trusted.

## Tokens

- Stored only through `repos/connections.ts` (vault, per-record data key). Never returned by an API or MCP tool.
- Refreshed when within a minute of expiry; concurrent calls share one refresh (refresh tokens rotate, so two at once would burn one).
  GitHub refusing the refresh marks the connection `error` and asks the person to sign in again.
- Errors and logs carry GitHub's error code only, never a response body, token or the client secret.
- The App private key signs a 9 minute JWT only to mint installation tokens, which are used for one request sequence and dropped.

## Owner: manual steps

1. Register the App from the manifest (one per deployment).
2. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` as secrets.
3. Install the App on a test repo and run the flow once.

## Webhooks (T12)

`POST /hooks/github` checks `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET` (bad signature: 401), then claims
`X-GitHub-Delivery` in `webhook_deliveries` (a replay answers `duplicate`; a handler that fails frees the id so GitHub's redelivery runs again).

| Event | What OpenPocket does |
|---|---|
| `installation` created / suspend / unsuspend | Stores or updates `github_installations` (owned by the installer's org). |
| `installation` deleted | Deletes the installation, revokes the installer's GitHub connection, pushes "Reconnect GitHub". |
| `installation_repositories` | Updates the selection; warns the owner when a project's repo was removed. |
| `github_app_authorization` revoked | Revokes the sender's connection (tokens deleted), pushes "Reconnect GitHub". |
| `pull_request`, `check_suite`, `workflow_run`, `workflow_job`, `deployment_status` | In multi mode only for a repo that is a project of that installation (`projects.installation_id` + repo, which names the org); then the same task-event intake as single mode. A delivery from the repo webhook OpenPocket made carries no installation: it is accepted when it was signed with that repo's per-project secret, and the repo names the project. Any other delivery without an installation, or for a repo that is no project, fails loudly (error result, retried, then `failed` in the webhook log) instead of being ignored. |
| `issue_comment` on a PR | Re-reads the task that owns the PR. |

Single mode (no installation id) keeps the repo-webhook behaviour and the sweep as the net underneath.
**Existing repo webhook:** when the App is installed on the instance's own repo, delete the old repository webhook (id 714633774) so events are not
delivered twice. The App and that webhook share one secret.

## Organisations

Installations and projects belong to an org (`orgs`, `org_members`, `github_installations.org_id`, `projects.org_id`; plan 434), never to one
user. Every user has an org of one, created on first sign-in (and backfilled on start). `user_id` stays as "who did it". GitHub actions done
through OpenPocket show as the App's bot; the approver is recorded in the merge commit's `Approved-by:` trailer and a PR comment.
