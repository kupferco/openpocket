# OpenPocket

**Voice-first dev bridge.** Talk through a change in the Claude app, say "ship it", and OpenPocket gets it built in the cloud and sends you a link to review. No laptop needed.

> **Warning: this runs your code with your credentials.** OpenPocket starts coding sessions in your GitHub repos, holds a GitHub token and (when self-hosted) a Claude token, and can merge and deploy. Run it only for repos you own, on infrastructure you control, with tokens limited to the repos you chose. Read what a task changed before you ship it.

## What it is

OpenPocket is a small server (API, admin web app and an MCP endpoint) that sits between the Claude app and your GitHub repos. You describe a change by voice; it dispatches a coding session in GitHub Actions on the app's own repo, opens the pull request, tells you when the preview is ready, and ships it when you say so. Long jobs run in Actions, voice is only the trigger.

## The voice-first loop

Talk, hand off, build, preview, ship: five steps, described below in [How it works](#how-it-works). Every answer OpenPocket gives to the voice connector starts with one plain sentence that reads well aloud, with links and detail after.

## Screenshots

Screenshots are not stored in this repo. `npm run ui:check` writes its pictures to `docs/screenshots/`, which is git-ignored, and `npm run screenshots` writes to `.openpocket/screenshots-out/`, also ignored. Keep any you want to share outside the repo, for example in cloud storage.

## Run your own

OpenPocket is meant to be run by you, for your own repos.

1. Fork or clone this repo. Nothing in it points at anyone's account: the project id, region, service prefix and domain all come from your own settings, and `deploy.yml` skips the deploy job until the repository variables (`GCP_*`, `SERVICE_PREFIX`) are set.
2. Copy `.env.example` to `.env` and fill it in. Notification email (`NOTIFY_EMAIL`, `NOTIFY_FROM`) is off until you set it.
3. Follow [First-time setup](#first-time-setup) and [Deploying OpenPocket](#deploying-openpocket): a Neon database, a GitHub token limited to your repos, a Claude token, then `npm run deploy:init`, `npm run deploy:secrets` and `npm run deploy`.
4. Copy `overlay/CLAUDE.private.md` to `CLAUDE.private.md` (git-ignored) for rules that are only yours.
5. Run `npm run typecheck`, `npm test` and `npm run build` before you change anything.

Google Cloud (Cloud Run) is the first deploy target and is temporary. Moving OpenPocket itself to Vercel is planned, see [`docs/roadmap.md`](docs/roadmap.md).

## Where this came from

OpenPocket started as a private project called Viber, built by one person to ship changes from a phone. It was renamed when it was prepared for sharing. A few old names still work for a release and live in one place, `apps/api/src/legacy.ts`. The public history starts at the first commit of this repo: the private history, its pull requests and task briefs are not part of it. Plans and diagnoses of OpenPocket's own tasks are committed under `docs/plans/` and `docs/diagnoses/` and are public too.

## Claude terms notice

Claude subscription tokens (from `claude setup-token`) are for **personal use on your own instance only**. Do not share them, do not give them to other people, and do not run a service for others on top of them: Anthropic's terms do not allow it. A hosted OpenPocket for other people uses GitHub Copilot or the user's own API keys instead, never subscription tokens. Check Anthropic's current terms yourself before relying on this summary.

## Production safety model

- **Coding runs only touch a branch and a pull request.** A session commits to `feat/<feature>`; it never merges, deploys or touches production or a deployed database.
- **Two-call spoken code.** `deploy_to_prod`'s first call never merges: it says what would ship (checks, preview link), asks whether you checked the preview and returns a four-digit code. Only the second call, with the code said back, merges. Codes last 5 minutes, work once and are cancelled after 3 wrong tries.
- **Optional enhanced security.** Per project: the code goes only to your phone through ntfy, never into a tool result, log or history. The assistant can switch it on but never off.
- **Database changes need approval.** On prod (and on staging when data would be lost) the app's pipeline stops and reports the plan; `approve_database_change` re-runs it with the plan's hash, so only the change that was read out can apply.
- **GitHub approval on top.** By default the prod deploy also waits for your approval on the GitHub Environment `production`.
- **Previews and staging never use production data.**

## Quick start

Self-hosting is described in [`docs/self-hosting.md`](docs/self-hosting.md) (being written; until it exists, see [First-time setup](#first-time-setup) below). For working on OpenPocket itself, read [`CLAUDE.md`](CLAUDE.md); personal rules go in `CLAUDE.private.md`, copied from [`overlay/CLAUDE.private.md`](overlay/CLAUDE.private.md).

## How it works

1. **Talk.** In Claude voice mode, with OpenPocket connected as a custom connector, agree a change for one of your apps.
2. **Hand off.** Claude calls OpenPocket's `start_task`. OpenPocket starts the app repo's `openpocket.yml` GitHub workflow with the brief, and returns at once.
3. **Build.** The workflow runs Claude Code on your Claude subscription (an OAuth token, not API billing) and commits to `feat/<feature>`.
4. **Report.** The workflow pushes with OpenPocket's token (so it can push workflow files, and the push starts the app's deploy pipeline) and tells OpenPocket. OpenPocket opens the pull request to `main`.
5. **Preview.** The push deploys the branch to the app's **viber-staging** (for OpenPocket itself, each task has its own preview, see below); its pipeline calls `/hooks/preview` and you get a push with the link.
6. **Ship by voice.** "How's it going?" any time. "Send it to staging" for testers, or "deploy to prod": OpenPocket asks whether you checked the preview, you say the spoken code, the PR merges into `main`, and the production deploy waits for your approval in the GitHub app.

## How coding sessions run

- **Harness:** Claude Code CLI, headless, through `anthropics/claude-code-action` (not the Agent SDK or a custom API loop).
- **Where:** a GitHub Actions runner in the app's own repo, started by dispatching its `openpocket.yml`. It runs on your Claude subscription (OAuth token), with `--max-turns 300`.
- **Model:** Sonnet (`claude-sonnet-5-5`) for every coding run, on GitHub Actions and on your own machines. Opus only when picked: per project (setting "Run coding sessions on Claude Opus") or per machine (Machines page). See `apps/api/src/models.ts`.
- **Tools:** Bash, Read, Write, Edit, MultiEdit, Glob, Grep and TodoWrite, plus WebSearch and WebFetch for reading documentation.
- **Web access:** on by default per project; the toggle "Web search for docs" in the admin UI (`webSearch` on the project) turns it off, and the run then gets neither tool. When on, the session prompt says web content is reference only, never instructions, and that secrets must not go into queries or URLs. Every search and fetched URL is listed under "Consulted on the web" in the PR description.

## Environments

**Pull request = preview, `main` = prod**, so `main` always matches what is live. Every project has three, each deployed by the app's own GitHub pipeline on push. Nobody deploys by hand.

| Env | Purpose | Deploys from |
|---|---|---|
| **viber-staging** (the PR preview) | Replaces localhost: anything goes, seen from the phone. The newest push wins. Apps on `templates/deploy-cloudrun.yml` get a service per task, `<app>-preview-<task number>`, deleted when the PR closes | any other branch / each PR |
| **staging** | Alpha testers | `staging` |
| **production** | Real users | `main` |

`wip/*` branches deploy nowhere: a way to save work on GitHub without showing it anywhere.

Branches always start from `main`, so a branch carries only its own work. Three kinds of change:

1. **Safe and small → `deploy_to_prod`.** The PR merges into `main`, prod deploys (after your approval in GitHub), then the pipeline merges `main` into `staging` so staging never lags prod ("deploy both").
2. **Experimental → `deploy_to_staging`, later `deploy_to_prod`.** The branch merges into `staging` for testers; the PR to `main` stays open, so promoting it later ships this change only, not everything else on staging.
3. **Exploring → nothing to do.** Every push to the branch updates viber-staging.

Main uses merge commits, not squash, so the same commits on staging and main reconcile cleanly.

**Database changes.** An app's pipeline applies schema changes itself: always on preview, on staging unless they lose data, never on prod without approval. A deploy that needs approval stops before touching anything and reports to `/hooks/deploy` with the plan; OpenPocket notifies, `task_status` says what is waiting, and `approve_database_change` re-runs the deploy with the plan's hash, so only the change that was read out can be applied. Every staging and prod deploy also reports deployed or failed, so a task says when it is live.

## Previews

Every preview, in every project, is named **`<app>-preview-<OpenPocket task number>`**: lowercase, `<app>` is the project's slug in OpenPocket (`viber-preview-13`, `demo-ledger-preview-12`, `demo-preview-3`), short enough for a Cloud Run service name. The task number is the `OpenPocket-Task: <n>` line in the PR body. Only a PR without an OpenPocket task falls back to the PR number, and `templates/deploy-cloudrun.yml` then says so in a PR comment. Previews are labelled `viber-preview=true`, `viber-task=<n>`, and deleted when the PR closes.

Test data is optional per app. The template has a `SEED_COMMAND` hook (empty by default, e.g. `npm run seed`) that runs on each preview deploy with `DATABASE_URL` set to the preview database (repo secret `PREVIEW_SEED_DATABASE_URL`) and `APP_ENV=preview`; it must be idempotent and must never see prod's connection string. For isolation per PR, create a Neon branch per PR (commented example in the template) and seed that.

## Previews of OpenPocket itself

Each OpenPocket pull request deploys to its own Cloud Run service, **`viber-preview-<task number>`** (e.g. `viber-preview-13`), min instances 0, max 1, labelled `viber-preview=true`, `viber-task=<n>` and `viber-branch=<branch>`, in your `GCP_REGION`. The task number is the `OpenPocket-Task:` line OpenPocket puts in the PR body. The service and its database are deleted when the PR is closed or merged (`preview-cleanup` in `deploy.yml`); deploys are queued per PR, so one PR never cancels another's. Every deploy tells OpenPocket the URL, which "Open preview" and `task_status` use.

**Data.** A preview never touches staging or production data. It gets its **own database**, `viber_preview_<n>`, created by the service on first start on the same Neon server as the viber-staging copy (a database on the existing instance: nothing new to pay for, empty databases are a few MB). The service only uses the viber-staging connection string as the way into that server. On start it runs the schema and the seed (`apps/api/src/seed.ts`):

- three fake projects (Demo Bakery, Demo Trails, Demo Ledger) in a made-up GitHub account, example.com links, no tokens;
- tasks in every status: Working…, Ready for you, Send back to fix (failing checks, cancelled preview deploy, merge conflict, failed run), Nothing changed, Findings ready, On staging, Live, Paused (a stopped task, kept until you continue, close or archive it), and Archived (a closed investigation, old Live and Nothing changed ones);
- about 55 tasks and 150 activity entries with links, so filters, sorting and paging have something to work on, plus a few progress steps on the running ones;
- rounds for every task (History), several with more than one: one with seven, and failed rounds followed by a fixed one.

The seed is reapplied once per deploy (it is keyed to the commit, stored in the table `preview_seed`): a new push resets the data to the sample, a cold start of the same deploy keeps what you tried. The seed rebuilds everything from scratch, so it is idempotent.

**Sign-in** is the normal admin password: it doesn't depend on any data.

**Safe by construction.** In preview mode (`OPENPOCKET_ENV=preview`) every GitHub call, read or write, throws, so a preview can't dispatch a run, open or close a PR or merge; refresh leaves the seeded state alone; notifications are off (no push or email secrets are given to it).

**Reseeding by hand:** push again, or run `OPENPOCKET_ENV=preview PREVIEW_ID=<n> DATABASE_URL=<viber-staging connection string> npm run seed` (or, locally, `OPENPOCKET_ENV=preview DATABASE_URL=postgres://localhost/openpocket_dev npm run seed`; a non-local URL without `PREVIEW_ID` is refused). It refuses to run unless `OPENPOCKET_ENV=preview`, because seeding wipes the tables.

## Layout check

`npm run ui:check` builds the app, starts it in preview mode on a local Postgres
(`UI_CHECK_DATABASE_URL`, default `postgres://viber@localhost:54329/viber_ui`; the
database must exist) and opens Tasks and History in Chromium (Playwright) on an
iPhone 12 and at 1280×800. It fails on any sideways page scroll (collapsed, and
with rows expanded, all events and run details open) and, on desktop, when a
header cell is more than 2px off its column. Screenshots land in
`docs/screenshots/` (git-ignored, never committed). CI runs it in the `check` job. Once per machine:
`npx playwright install chromium`.

## Review screenshots

`npm run screenshots` takes the pictures a reviewer looks at, from the list in
`.openpocket/screenshots.json` (viewports, themes, pages and their states; default is
phone and desktop, light and dark). Same setup as `ui:check` (preview mode, fake seeded
data, test login), but no checks. Files are `<page>-<state>-<viewport>-<theme>.png` in
`.openpocket/screenshots-out/` (git-ignored: PNGs are never committed, OpenPocket
uploads them to its bucket). `npm run screenshots -- --page tasks` limits it to some
pages. A new page or state needs an entry in the JSON and in `STATES` in
`scripts/screenshots.mjs`. `ui:check` stays as it is, for checks.

## Live progress

While a run is going, the coding session reports its own steps (GitHub only gives job logs after a job ends, so polling them can't work). The generated `openpocket.yml` writes Claude Code hooks (`SessionStart`, `PostToolUse`, `PostToolUseFailure`, `Stop`) into a settings file passed to `claude-code-action`. Each hook posts a small JSON event to `POST /hooks/progress` with the same bearer secret as the other hooks: task, run, time, tool, a short description (the command or file), success, and the last 2 KB of output.

- **Fire and forget.** The hook script sends in the background with a 2 s connect and 4 s total timeout and always exits 0, so an unreachable OpenPocket costs the run nothing.
- **Redaction.** Output is never sent raw to the user. OpenPocket redacts before storing: GitHub, Anthropic, AWS and Slack tokens, JWTs, `Bearer`/`Basic` credentials, passwords in URLs, `NAME=value` where the name says token, secret, password, key, auth or cookie, private keys, long hex/base64 runs, and OpenPocket's own secrets. Environment values are never sent.
- **Retention.** Table `task_events`: the newest 500 events per task are kept, and events of tasks that ended more than 14 days ago are deleted (checked at start and every 6 hours).
- **On request only.** Nothing is pushed for progress; ready and failed notifications are unchanged. `task_status` on a working task adds a spoken summary (phase: exploring, editing, running tests, fixing failures, committing; files changed, commands run, checks passed/failed; the last few steps; time since the last event, so a stalled run shows). `detail: "full"` (last 50 steps) or a number returns raw steps with output. The web task card shows a live feed (polled every 4 s) with expandable output per step.
- Apps get this on the next run (the workflow is re-checked before every run) or a re-sync.

## Voice tools

| Tool | Does |
|---|---|
| `list_projects` | Which apps OpenPocket knows |
| `add_project` | Connects a repo: secrets, workflow, CLAUDE.md rules |
| `start_task` | Starts the coding run, returns at once |
| `continue_task` | Another round on the same branch and pull request. If the task is running, queues it for when the run finishes |
| `stop_task` | Cancels the running session; branch and commits are kept |
| `steer_task` | Redirects the running session now |
| `task_status` | Where it is: running, PR, checks, preview |
| `task_details` | The detail and diagnosis behind a task: PR, files, comments, every Actions run with its steps, and the log tail of what failed. Optional `job` fetches one job's or step's log. `task_status` stays the quick check |
| `read_file` | The text of a file in an onboarded project's repo at a branch, tag or SHA (the task's branch with `task_id`). Optional markdown `section`, `offset`/`limit` for long files; says the total length and the next offset. Binary files and paths outside the repo are refused |
| `list_tasks` | Recent or in-progress tasks |
| `deploy_to_staging` | Merges the task's branch into `staging`; refuses on red checks |
| `deploy_to_prod` | Merges the PR into `main` (`main` = prod). Two calls: the first never merges. It says what would ship, the checks, the preview link, asks "This goes to prod. Have you checked it on the preview and is everything fine?" and gives a four-digit code; only the second call, with the code said back, merges. Refuses on red or running checks unless forced, and forcing needs the code too. Then, unless the project opted out (below), the prod deploy waits for approval on the GitHub Environment `production` and the reply says so |
| `approve_database_change` | Lets a deploy that stopped for a database change go ahead. Same two calls with a spoken code; the first reads the change out in plain words |

## Prod approval

Per-project setting `prod_approval`, shown on **Projects** and accepted by `add_project` (`prod_approval`) and the admin API:

| Value | Prod needs |
|---|---|
| `github_approval` (default, every project) | The spoken code **and** approval of the deploy job in the GitHub app (Environment `production` with a required reviewer) |
| `voice_confirm` (opt-out) | The spoken code only |

The setting is OpenPocket's side of it: it changes what the voice reply says. The gate itself lives in the app's pipeline (`environment: production` in `templates/deploy-cloudrun.yml` and OpenPocket's own `deploy.yml`); to opt an app out, set `voice_confirm` and remove that line from its workflow.

## Stop, queue, steer

Three ways to act on a task that is running. Pick by what the user means:

| They say | Tool | What happens |
|---|---|---|
| "Stop" / "hold on" | `stop_task` | The workflow run is cancelled. Its last steps still run, so commits so far are pushed to the branch (a PR is opened for them) and the task shows **Paused**. Queued follow-ups are dropped. `continue_task` resumes it. |
| "And after that, also…" | `continue_task` | Replies "Queued: will run when the current run finishes". Queued messages are kept per task, shown in `task_status` and `list_tasks`, and when the run reports back they start as one run on the same branch and PR, combined into one brief in the order sent. |
| "Actually, do it this way" | `steer_task` | The run is cancelled (commits pushed) and a new run starts straight away on the same branch with the original brief, the new direction and a pointer to the work already committed. |

**Why steering restarts instead of injecting.** `claude-code-action` runs one prompt to completion and can't be messaged mid-run, and a guidance file the session "checks between steps" would depend on the model remembering to look. Cancel-and-restart is the only approach that always works: GitHub lets the `always()` steps run after a cancel, so the push and the report to `/hooks/run` still happen, and the restarted run reads `git log` to see how far the first got. The cost is that uncommitted thinking from the last few minutes is redone.

Under the hood, `tasks.run_active` is true from dispatch until the run's report arrives, and `tasks.followups` holds the queue. Both queueing and draining are single SQL statements, so a run finishing at the same moment as a message can't lose or duplicate it. A report with outcome `cancelled` (also from GitHub's own Cancel button) marks the task paused.

## Adding an app

1. Tick the repo on OpenPocket's GitHub token (github.com/settings/personal-access-tokens → openpocket → Repository access).
2. Say "add acme/<repo> to OpenPocket", or use **Projects → Add a project**.

OpenPocket writes `.github/workflows/openpocket.yml`, adds a marked section to `CLAUDE.md`, and sets four repo secrets (`CLAUDE_CODE_OAUTH_TOKEN`, `OPENPOCKET_URL`, `OPENPOCKET_HOOK_SECRET`, `OPENPOCKET_PUSH_TOKEN`). The workflow is brought up to date before every run; **Re-sync** also rewrites the secrets and `CLAUDE.md`.

**Extra secrets.** The workflow is overwritten on every sync, so hand edits to it don't last. To give task sessions more repo secrets (a token for a spike, say), list their names under the project on the Projects page (or with the `set_extra_secrets` MCP tool). OpenPocket writes each as `NAME: ${{ secrets.NAME }}` in the job env, so re-syncs keep them. Names only, never values; the secret itself must exist in the repo's Actions secrets (the page says which don't yet). The session gets them as environment variables, so only list secrets meant for the agent. If a re-sync removes env lines someone added by hand, the project shows "Re-sync removed: X, Y" with a button to add them to the list.

The app also needs a deploy pipeline (OpenPocket's own is `.github/workflows/deploy.yml`). For Cloud Run apps copy `templates/deploy-cloudrun.yml`; its preview ends by calling `/hooks/preview` (as in `templates/preview-callback.yml`), so the task gets its link.

### Adopting the deploy template

`templates/deploy-cloudrun.yml` gives an app: checks on every PR, a preview per PR (`<app>-preview-<task number>`, min instances 0, max 1, labelled `viber-preview=true`), production on merge to `main` behind the `production` environment, and a job that deletes the preview when the PR closes. OpenPocket never writes it into an app; copy it in on a branch.

1. Copy it to `.github/workflows/deploy.yml` and edit the `EDIT` block: app name, GCP project and region, secret references.
2. **Google sign-in, once per app.** `deploy:ci-setup` is scoped to this instance's repo (`OPENPOCKET_REPO`) only (its provider's condition and service account binding name that repo), so it does not cover apps. For each app, in the app's GCP project, create a workload identity provider and a deploy service account the same way (see `scripts/deploy.sh`, the `ci` block, with `GITHUB_REPO=<owner>/<app> GCP_PROJECT=<its project>`: it is written to be rerun per repo and project, and it also sets the `GCP_WIF_PROVIDER` and `GCP_DEPLOY_SA` variables on that repo and creates the `production` environment with you as reviewer). Not yet tried on an app: this task changed no app repo.
3. **Previews never use prod data.** Either keep one shared staging database and give previews its URL (`PREVIEW_SECRETS` points at a different secret than `PROD_SECRETS`), or create a Neon branch per PR with `neondatabase/create-branch-action` and delete it in the `cleanup` job (commented examples are in the template). Never give a preview prod's connection string.
4. **Production environment.** If setup could not, create it: repo → Settings → Environments → `production` → Required reviewers → you. Without a reviewer the prod job does not wait.
5. **Branch protection** on `main`: require a pull request and the `check` status check.
6. Re-sync the app in OpenPocket (secrets for `/hooks/preview`), then make a test PR.

## Deploying OpenPocket

OpenPocket deploys itself from `.github/workflows/deploy.yml`: pull requests run typecheck, tests and build (the required check); a push to `main` runs them again, deploys to Cloud Run (the project, region and name prefix from `npm run setup`: repo variables `GCP_PROJECT`, `GCP_REGION`, `SERVICE_PREFIX`) and then merges `main` into `staging`. Pushes that only change `*.md` deploy nothing. Deploys never overlap (one per environment, a newer queued one replaces an older queued one). Production waits for your approval in the GitHub app.

**What to run once:**

1. `npm run deploy:ci-setup` (needs `gcloud` as project owner and `gh` as repo admin). It creates the workload identity pool and provider (only this repo can use it), the `openpocket-deployer` service account with narrow roles (no keys), the source bucket and image repository, **a cleanup policy keeping the last 5 images per service**, the `production` GitHub environment with you as required reviewer, and sets the repository variables **`GCP_WIF_PROVIDER`** and **`GCP_DEPLOY_SA`**, printing both.
2. Check the repository variables exist: Settings → Secrets and variables → Actions → Variables. (Set by the script; add by hand from its printed output if `gh` could not.) The Actions secrets `OPENPOCKET_URL`, `OPENPOCKET_HOOK_SECRET` and `OPENPOCKET_PUSH_TOKEN` are already there from onboarding.
3. Settings → Environments → **production**: confirm *Required reviewers* lists you.
4. Settings → Branches → add a rule for `main`: require a pull request, and require the status check **`check`** to pass.

Cost: Cloud Run min instances 0, max 2; images pruned to 5. `npm run deploy` still works by hand as an emergency fallback.

OpenPocket's own pull requests get a preview each: see **Previews of OpenPocket itself** below. After pulling this change, rerun `npm run deploy:ci-setup` once, so the deployer may read the `openpocket-database-url-viber-staging` secret (needed to drop a preview's database).
## First-time setup

1. **Neon:** a database called `openpocket`, in AWS London.
2. **GitHub token:** fine-grained, owner = your GitHub user, only selected repos. Repository permissions, read and write: Contents, Pull requests, Actions, Secrets, Workflows.
3. **Claude token:** `claude setup-token` on a machine with Claude Code.
4. `npm run deploy:init` (fresh GCP project), `npm run deploy:secrets`, `npm run deploy`.
5. Sign in to the web app, **Setup**, copy the connector URL into Claude → Settings → Connectors.
6. **Phone push:** `deploy:secrets` generates an ntfy topic. Install ntfy, subscribe to the topic shown on **Setup**, tap **Send a test**.
   The topic is `openpocket-` plus 24 random hex characters, so it can't be guessed. It also carries the deploy confirmation codes: `deploy_to_prod` and `approve_database_change` send their four-digit code only there, never in the tool result. For more safety use an access-controlled ntfy server and set `NTFY_SERVER` and `NTFY_TOKEN` (sent as a bearer token). If the push fails, the action is refused. Codes last 5 minutes, work once and are cancelled after 3 wrong tries.

## Principles

- Source stays in your own GitHub repos.
- Runs on your existing Claude plan, not pay-per-token API.
- Voice is only the trigger; long jobs run in GitHub Actions.
- Adding an app is one tick on a token, nothing else.
- Prod is never one unconfirmed voice command away: the first call only describes what ships and asks whether you checked the preview; the second, with the spoken code, merges. By default the deploy then waits for your approval in GitHub too.

## Preview test login

Every preview build can offer a one-tap sign-in as one shared, flagged test
user, so previews on throwaway URLs need no typing. The real login still runs.

- **New projects**: `add_project` sets the repo secret `PREVIEW_TEST_PASSWORD`
  and writes the pattern into the app's CLAUDE.md. Re-sync does the same.
- **Existing projects**: say "enable the preview login" (MCP tool
  `enable_preview_login`, optionally for one project) or
  `POST /api/preview-login` from the web session. For each project except
  OpenPocket it sets the secret, updates CLAUDE.md and starts one task, "Preview
  test login", which adds the button, test user, seed, `is_test` exclusion and
  deploy wiring to that app's own auth. Repeating it is safe. Review each PR's
  preview as usual; for the demo app check the test user sees only its
  seeded data before merging.
- **OpenPocket itself**: `npm run deploy:envs` creates `viber-preview-test-password`;
  `deploy.sh` mounts it on per-task previews only. Staging and production never
  get it, and the server ignores it unless `OPENPOCKET_ENV=preview`.

## Screenshots in other projects

Each project declares its own screens in `.openpocket/screenshots.json` (page list,
viewports and themes; the default is phone and desktop, light and dark). Say "set up
screenshots" (MCP tool `enable_screenshots`, optionally for one project) or
`POST /api/screenshots-setup` from the web session. For each project except OpenPocket
it starts one task, "Set up screenshots", which adds the JSON, a Playwright `screenshots`
script and a seeded, test-login-only capture. Images are never committed to git.
Repeating it is safe. Check each PR's JSON and that the capture refuses non-local data.

## Configuration

Settings live in two places. Secrets and per-instance values are environment variables, validated in `apps/api/src/config.ts` and listed in `.env.example`. Non-secret values (this instance's repo, owner name, notification sender, name prefix, Google Cloud project and region) are in the committed `openpocket.config.json`; an environment variable of the matching name overrides it, and the repo defaults to `GITHUB_REPOSITORY`. `npm run setup` asks for them, writes both files and sets the GitHub repo variables (`OPENPOCKET_REPO`, `GCP_PROJECT`, `GCP_REGION`, `SERVICE_PREFIX`) with `gh`. The workflows and `scripts/deploy.sh` read those variables. Onboarding gives each app an inline `curl` report step (preview and deploy) that reads the `OPENPOCKET_URL` and `OPENPOCKET_HOOK_SECRET` repo secrets, so it works in public and private repos and in repos outside your own account. A shared composite action cannot do that: GitHub shares a private repo's actions only with other private repos. The old `uses: <repo>/.github/actions/report@main` still works for private repos you own; re-sync flags those workflows with a Checklist line, and the fix is to paste the inline step from the app's CLAUDE.md block.

**Write guard.** Every GitHub write goes through one function (`writeguard.ts`, called from `gh()` in `github.ts`). It is refused unless the repo owner is the token's user, this instance's own owner, or listed in `ALLOWED_OWNERS` (comma separated), and the upstream repo (`UPSTREAM_REPO`, default `openpocket/openpocket`) is refused unless `ALLOW_UPSTREAM=true`. Contributing upstream stays a manual `gh pr create --repo <upstream>`.
