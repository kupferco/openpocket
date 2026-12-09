# OpenPocket — working notes for Claude

Read `README.md` first for what OpenPocket is.

This file is the public, generic part. Personal rules (how to talk to the owner,
private projects, personal approval rules) live in `overlay/CLAUDE.private.md`, a
template you copy to `CLAUDE.private.md` (git-ignored) on your own instance. If that
file exists, read it too.

## Shape

```
apps/api/   Express + MCP endpoint + preview hook. Serves the built web app.
apps/web/   Vite + React admin UI: projects, tasks, setup.
templates/  copied into app repos: deploy-cloudrun.yml (checks, PR preview, gated prod), preview-callback
scripts/    deploy.sh — Cloud Run from source, secrets in Secret Manager
```

One Cloud Run service. Neon Postgres. Schema is `apps/api/src/schema.sql`,
applied on every start, so it must stay `IF NOT EXISTS` and additive.

## Decisions that are deliberate

- **Renamed from Viber (OP T4).** The old names still work for one release and live
  in one place, `apps/api/src/legacy.ts` (removed in plan step D2): `VIBER_ENV` and
  `VIBER_REPO` env vars (warning logged), the `viber.yml` workflow file (runs started
  under it are still found; apps get `openpocket.yml` before the next run), the
  `VIBER_URL` / `VIBER_HOOK_SECRET` / `VIBER_PUSH_TOKEN` repo secrets (onboarding writes
  both names; workflows read the new one first), the report action's `viber-url` input,
  `Viber #n` titles, `Viber-Task` / `Viber-Todo` / `Viber-Step` / `Viber-Safe` /
  `Viber-Preview-Path` lines, the `::viber-manual::` marker, the old CLAUDE.md block
  markers and the session cookie / theme key. Names of live infrastructure are
  unchanged on purpose: Cloud Run services and secrets (`servicePrefix`, default
  `viber`), the `viber-staging` environment, `viber_preview_<n>` databases and the
  `viber-preview` labels. `legacy.test.ts` fails if the old name shows up anywhere else.

- **Coding runs on the Claude subscription, in GitHub Actions.** OpenPocket
  dispatches each app's `openpocket.yml` with the brief; the workflow runs
  `claude-code-action` with an OAuth token (`claude setup-token`), never an
  API key. Routines were tried first and dropped: they can't be created by
  API, so every app needed a manual form.
- **OpenPocket owns onboarding.** `onboard.ts` writes the workflow, the marked
  `CLAUDE.md` block and the repo secrets. Idempotent; re-sync reruns it.
  The workflow file is re-checked before every run, so changes to it reach
  every app without a re-sync.
- **Follow-ups reuse the task.** `continue_task` runs on the same branch;
  the result is a comment on the same PR, and the instructions are appended
  to the task's plan so later rounds see the whole history.
- **OpenPocket opens the PR, not the workflow.** A PR opened with `GITHUB_TOKEN`
  triggers no workflows, so CI and previews would never run.
- **History is one row per round.** `task_rounds` holds the start, each
  follow-up or steer, each deploy to staging/prod and each stop/close, with
  that round's brief, summary, checks, files and preview. Written by
  `service.ts` as it happens; older tasks are backfilled on start from the
  plan (missing summaries show "No summary recorded"). Files are the PR's
  files when last read, not a per-round diff.
- **Projects report through an inline curl step, not an action** (public repos can't use a private repo's action;
  `onboard.ts` `hookRules`, `usesReportAction`; re-sync lists apps still using `.github/actions/report` as a Checklist line).
  The legacy `.github/actions/report` (`kind: preview`
  or `deploy`) stays for old apps and posts to `/hooks/preview` and `/hooks/deploy`; the contract is
  written into every app's CLAUDE.md (`HOOK_RULES`, `onboard.ts`) so sessions need
  not read other repos. Onboarding lists missing report steps as "Checklist:" lines.
  `mark_task_live` (MCP, web "Mark as live") clears a merged task whose deploy was
  confirmed by hand.
- **A confirmed deploy held back by a conflict resumes by itself.** `tasks.resume_deploy`
  (`resume.ts`) is set when a prod batch (or `deploy_to_staging`) leaves a task out for a
  merge conflict after the owner confirmed. When the send-back is done, checks pass and the PR's
  files are the same set, `refresh` puts it back in the batch (or on staging) without asking;
  History says "automatic, earlier approval". Failing checks or other changed files clear it
  and ask again.
- **Failures get a plain reason.** `explainFailure` (`failure.ts`) turns the failed step, log
  and conclusion into one sentence (timeout minutes, apt exit 100, permission denied, merge
  conflict); hiccups set `rerun` and say to re-run the failed jobs. `reconcileProd` reads the
  failed prod run (`taskDetailsFull` with `runId`), and a later successful attempt of that run
  makes the task Live even with a manual/owner failure recorded.
- **Notifications read: number, project, what happened, what to do.** Title `#n Project: status`
  (`formatTitle`), body one plain sentence then the short next step (`summary`/`action` on
  `announce`, `pushBody`); never brief text. Without them the push body is the first sentence.
- **MCP OAuth server** (OP T10, `oauth.ts`, `oauthstore.ts`, `routes/oauth.ts`, `idp.ts`). OAuth 2.1 for the connector: metadata
  (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`), dynamic registration (public clients only,
  redirect URIs must exactly match the allow-list: Claude's `auth_callback` on claude.ai and claude.com, plus `OAUTH_REDIRECT_URIS`),
  S256 PKCE required, `/authorize` sign-in page with CSRF nonce, access tokens 1 h, refresh tokens rotate and reuse revokes the
  family; codes and tokens are stored as SHA-256 hashes (`oauth_clients/codes/tokens`). Sign-in goes through pluggable identity
  providers (`registerProvider`): the single-mode admin password now, GitHub in T11. `/mcp` takes a bearer token (bound to a user);
  `/mcp/<secret>` still works in single mode only. Session cookie is `SameSite=Lax`; `/api` writes are refused when Origin/Referer is another site.
- **Sign in with GitHub is a GitHub App** (OP T11, `githubapp.ts`, `githubsignin.ts`, `routes/githubauth.ts`, `docs/github-app.md`).
  Multi mode only, when all five `GITHUB_APP_*` values are set. It is a redirect identity provider for `/authorize`: the request is parked
  in a signed `state` plus a cookie nonce/PKCE verifier; the callback creates the `users` row by `github_id`, stores the user-to-server and
  rotating refresh tokens through the vault (`provider_connections`, refreshed on expiry, one refresh shared per user) and the installations.
  `/github/installed` is a small server-rendered "choose a project" page (signed session cookie, CSRF token) that creates the `projects` row and
  opens one PR with `.openpocket/project.json` and the stack rules, never a push. Tokens never reach logs or pages.
- **Per-project settings** (plan #366 S1, `settings.ts`, `repos/settings.ts`, table `settings`, `GET/PUT /projects/:id/settings`). One typed list of keys with code
  defaults (deadlines in minutes, risk limit, autopilot choices, durable train, `notify_live` per user, default off); a missing or invalid value falls back to the
  default and logs. Risk limit, autopilot and the train switch are read and written through it but still stored in their old project columns. Nothing reads the
  deadlines or `notify_live` yet; settings change how long or how much, never which transition exists.
- **One instance, converted from single to multi in place** (OP #725, part 1 of plan #690; `conversion.ts` pure rules, `conversionstore.ts`, `convert-cli.ts`, `docs/convert-to-multi.md`).
  Starting a single database with `OPENPOCKET_MODE=multi` and `OWNER_GITHUB_LOGIN` converts it once at boot (`db.ts` `assertDatabaseMode`), in one transaction: mode row `multi` plus an
  `instance_settings` `conversion` row (`converting`), checked inside the transaction (user 1 owns an org, every owned row is user 1's and has an org) and rolled back on any problem. Without the login or with other users it refuses and
  changes nothing. The claim (`pgAppStore.upsertUser`): the first GitHub sign-in whose login is `OWNER_GITHUB_LOGIN` (and numeric id `OWNER_GITHUB_ID` when set) takes user 1 and stores `github_id`; everyone else is a new user.
  After the claim the web password login is off (`/api/login` answers 403); `convert-cli recover` opens it for 30 minutes. Before the claim `convert-cli revert` goes back to single; after it only the backup. `convert-cli dry-run --copy`
  runs everything on a database copy and rolls back. Per-user coding key and ntfy topic were already the multi-mode rule; the instance values stay refused there and are not carried over (the owner sets both after signing in).
- **Owners on features and tasks** (OP #750; `owners.ts` pure rules shared by API and web, `repos/owners.ts`, tests in `owners.test.ts`). The owner is the user who created it
  (`tasks.created_by_user_id`, `releases.created_by_user_id`; old rows were backfilled to the project's user, user 1 on a converted instance). A task made without a feature gets one made by the same user,
  so they match; a colleague who adds a task to someone's feature owns that task, the feature stays with its creator. `owner` rides on `taskExtras` and `FeatureView`. Shown (avatar, name) in an Owner column
  after Project, on cards, the task window and the feature page, only when more than one person owns something, so a one-person instance looks as before. Owner filter in the top bar (All, Mine, one person),
  remembered per user in this browser; the default is Mine for people who are not org owner/admin. The one permission rule is `mayActOnOwned`: org owner/admin and project admin act on anything, a contributor only on
  their own (rows with no owner stay open), viewer and QA never; it guards approve, reject and take out of a task, deleting a feature (`featureapi.ts` `needOwn`), and close and archive of a task (`scope.ts` `ownOnly`). Everyone can still comment.
  Notifications go to the task's owner, or the feature's (`announce` `ownerUserId`), else the project's user. Not here: the MCP tools' own guards beyond these shared functions, archiving a feature.
- **Organisations own everything** (OP #438, part 1 of plan #434; `orgs.ts`, `permissions.ts`, end of `schema.sql`). The owning unit is the org
  (never "tenant"; a workspace is a grouping inside an org, see the next entry). Every user always has one, made by a trigger on `users` (solo user = org of one, owner); `org_id` sits on projects
  and every owned table, filled by trigger from `user_id` and checked by a test. `user_id` still means "who did it". Projects are unique per
  `(org_id, repo_owner, repo_name)`. Roles: org `owner`/`admin`, project `project_admin`/`contributor`/`viewer` (`project_members`); no approver role,
  approvers come from approval rules later. `can(role, action)` is the one table. Task refs are `OP-12` (`projects.code`, own counter
  `projects.task_counter`, `tasks.project_number`; `task.ref`), see the next entry for how they are shown. Attribution: `tasks.created_by_user_id`,
  `task_transitions.actor_user_id`, `task_comments.author_user_id`. Single mode boots only with one active org (`checkSingleModeOrg`).
  Reads still filter on `user_id`; switching `scope` to the org principal comes with the members page.
  Builds on 429's tables (`orgs`, `org_members`, `org_id` on projects and installations, the backfill, `repos/orgs.ts` `ensureOrg`): this part adds only `org_invites`,
  `project_members`, the roles and `can()`, `org_id` on the other owned tables, attribution, project codes and per-project numbers.
- **One number for people: the task ref** (OP #665, plan #657 steps 1, 2, 4, 5; `taskref.ts` pure rules shared with the web, `mcptaskarg.ts`, `codeswitch.ts`, `docs/plans/657-per-project-task-codes-like-op-2/plan.md`).
  People see and say `OP-625`, always with its code, never `#625`. The real rule: `tasks.id` is global and machine-read; `tasks.project_number` is per project: tasks that existed when
  the counters were made kept their old number (`COALESCE(user_task_number, id)`), every later task takes the project's next number (`assign_project_task_number`), so a new task
  has a ref that differs from its id (task 663 is OP-625). Nothing is renumbered. Typed forms `OP-12`, `op12`, `op 12`, `OP-012` resolve through `parseTaskRef`; a bare number
  is the global id (a JSON number never guessed; a string such as "12" asks which project when another project has a task 12). Every MCP tool takes a ref wherever it takes a task id
  (`taskIdArg`, resolved once in `build` of `mcp.ts`; a test fails when a tool keeps a raw numeric task id); `GET /refs/:ref` and `?task=OP-12` resolve it. Display: `Task.ref`, `Round.taskRef`,
  `idRef(id)` (a small id-to-ref cache filled whenever a task is read) for text that only holds an id, notifications (`formatTitle` `ref`), MCP replies (ref first, `(id N)` after), the preview
  host dropdown and page title (agent 1.8.1). Still the global id on purpose: URLs and `?task=` links written by OpenPocket, workflow dispatch inputs, webhook payloads, PR titles
  (`OpenPocket #n:`), commit subjects, run names, PR bodies and trailers, branch names, plan and diagnosis folders, preview folders and addresses (`t<id>--`), brief lines. The task code is
  a project setting (project modal "Task code", Create project, first-run "Task code", `add_project` `code`): 2 to 8 letters or digits, unique per org (`codeClashMessage`), changed with
  `renameProjectCode`, which keeps NO alias. `codeswitch.ts` renamed OpenPocket's own `VIB` to `OP` once at start (activity entry "Task code changed from VIB to OP").
- **One customer-facing id per kind of thing** (OP #686; `taskrules.ts` `taskHref` / `featureRef` / `parseFeatureRef` / `canonicalSearch`, `taskref.ts` `idParam`, `web/src/links.ts`, re-exported from `web/src/tasks.ts`).
  A task is `OP-644`, a feature is `OP-F31` (project code, `F`, the feature number shown in the app; feature numbers are per project). `?task=`, `?feature=`, the preview switcher link (`?task=OP-644`),
  the preview address (`t<project number>--label`, the internal id stays as the agent's `legacy` match), run-log and viewer/shot links, plan and diagnosis headers, MCP `feature_id` (ref, resolved once in `featureTool`) and
  `list_features` all carry it. `tasks.id` and `releases.id` stay in the database, workflow inputs and branches. An old link with an internal id (`?task=682`, `?feature=56`) is resolved
  (`GET /refs/:ref`, `GET /feature-refs/:ref`, which also accept internal ids) and the address is rewritten to the ref with `history.replaceState` (`openFromAddress`). Agent 1.9.1 finds a version by ref, number or legacy id.
- **Workspaces, org selection and profile** (OP #496, part 2 of plan #482; `orgapi.ts`, `scope(userId, orgId)`, `web/src/team.tsx`, end of `schema.sql`). `workspaces`
  sit between an org and its projects: every org gets one default workspace named like it (trigger on `orgs`), `projects.workspace_id` is filled by trigger, existing
  projects were backfilled. No moving projects between workspaces or orgs yet (button disabled, "Coming later", `docs/roadmap.md`). The current org is the
  `openpocket_org` cookie, accepted only for an active member (`requireAdmin`); `scope(userId, orgId)` then shows the org's projects the user owns, all of them for org
  owner/admin, and for others only the ones they were added to (`visibleProjects`); without an `orgId` (hooks, background) reads stay per user. A guest is an
  `org_members` row with role `guest`: no org reach, no new table. `scope().orgs`: my orgs, create (multi mode; makes its default workspace), rename, members,
  project members, workspaces, profile name. Web: avatar menu with org switcher (popover closes on outside click and Escape, tooltip hidden while open),
  Create organisation, workspace modal, profile page.
- **Approvals core** (OP #439, part 2 of plan #434; `approvals.ts` pure rules, `repos/approvals.ts`, tables `approval_policies`, `task_approvals`,
  `approval_decisions`, `member_approval_settings`). Approvers are named by policies per leg (Tech/Design/Business, renamable, up to 3) and environment
  (staging default 1 leg, prod as set); a task gets its approvers on creation (`resolveTaskApprovers`), the org owner is the fallback. Member limits (risk,
  kinds, legs, override permission) are the same for humans and the agent; autopilot on adds the agent member (`syncAgentMember`, limit <= project risk limit,
  never owner/admin, never the never-bypass list: it hands over, no timeout approvals). `approval_four_eyes`, `approval_no_self`, `approval_*_legs` are layered
  settings (org locks work). Only owners switch on zero-human approval (`orgs.zero_human_approval`). Merges carry `Approved-by:` trailers (`mergeTrailers`).
  Not yet wired: web screens, MCP tools, the PR comment post, the weekly summary job (functions exist), gating deploys on `approveTask`.
- **Project contract, webhooks and learned durations** (OP #612, `contract.ts`, `webhooksetup.ts`, `contractwire.ts`, `stagerun.ts`, `durations.ts`, `webhooklog.ts`,
  `docs/project-contract.md`). Onboarding declares the production (and staging) deploy workflow and job per project and creates the repo webhook (four events, per-project
  secret derived from `ENCRYPTION_KEY`, `/hooks/github` accepts it or the instance secret); `reconcileProd` reads the declared workflow. Live needs the declared run for the merge commit
  green; the run's check job shows as Checking (`prod_state` `checking`), Going live is the deploy job. Mark as live is refused while a run is active (confirmed `override` for a stuck
  deploy); in-flight merged cards have Stop the deploy. Every delivery is in `webhook_log`. `stage_durations` gives the typical time per stage; twice that triggers one live read in
  `checkStuck` (`liveReadIfSlow`), fixed deadlines stay as upper bounds. Contract check: `GET /contract`, MCP `check_project_contract`, sweep `project contracts` (repairs the webhook itself).
- **Direct deploy, train off by default** (OP #648, part 2 of plan #645; `directdeploy.ts` pure rules, `enqueueProd` / `supersedeDeploys` / `releaseProdLock` in `service.ts`,
  setting `train_enabled`, MCP `set_project_train` / `release_prod_lock`). Off for every project (and Viber): an approved task boards its own batch with window 0 and goes through the same merge step
  (`durableMerge`), so History, `deploy_sha` and Live read the same rows. In turn, one deploy each (waiting tasks are held as "deploy after"); a new task while a CODE deploy runs replaces it (batch
  released as `superseded`, push runs cancelled, its tasks go Live with the newer deploy of main); a database or workflow deploy is never stopped midway and the next one waits for it (heaviness is task
  kind, the same gate as `heavyDeployBlockers`; a Cloud Run app applies its database change inside the same workflow run, a Vercel app through `promote`). With features on, a solo task goes through the engine's
  `approveIntoFeature` + `goOut`. A train waiting for a lock says why (`waiting_lock`). Flipping the switch is refused while a batch is in flight or has tasks on board (`setSettings`). "Release the prod lock"
  (top of Going live; `prod.release_lock`: anyone who can approve) reads GitHub first and refuses while a run is active. The train code stays until the soak is over; plan #369 and decision 9 of #554 are superseded.
- **Webhooks reply first, then run in order** (OP #642, `webhookqueue.ts` pure rules, `webhookqueuewire.ts`, `routes/githubhook.ts`). After the signature and JSON checks the
  delivery is saved in `webhook_log` (new columns `status`, `payload`, `attempts`, `next_attempt_at`, `claimed_at`; unique per delivery id) and GitHub gets 200 `{ok, queued}` at once.
  `drain` processes saved deliveries per repo, one at a time in arrival order (a retry pause holds back later ones of that repo); failures retry 3 times (10 s, 30 s, 2 min), then
  `failed`. Startup and a 1-minute timer pick up unprocessed or abandoned (5 min claim) rows; a failed delivery redelivered by hand queues again. `handleGithubDelivery`'s own
  `webhook_deliveries` claim stays. Ping and preview are answered inline as before. Cloud Run CPU is throttled after a reply, so the 1-minute timer and the sweep remain the net.
- **Sign-up limits, kill switch and health** (OP #727, part 3 of plan #690; `userlimits.ts`, `userlimitsdb.ts`, `health.ts`, `healthwire.ts`, `signupview.ts`, `docs/limits-and-monitoring.md`). Limits resolve defaults, instance, org (`user_limits:org:<id>`), user; first numbers 2 runs, 20 tasks a day, 5 projects, 2 warm preview versions per user (`warmRoomFor` in `previewslots.ts`), 10 sign-ups an hour per address (429 on `/signup`, `/auth/github`, `/account/signin`). No `signups_open` flag: Sign up simply has no link until `APP_URL` is set. Kill switch (`KILL_SWITCH=1` or `POST /api/owner/kill-switch`) refuses new tasks, projects and runs, stops nothing. `/healthz/deep` gives 503 with reasons; the sweep step `health alerts` posts to `ALERT_WEBHOOK_URL`. Owner view `GET /api/owner/signups`; only user 1 may change limits for others. Screens are task 5.
- **Rules are tables** (plan #366 M2, task #420). `lifecycle.ts`: task type, state, event -> next state(s), owner ask, deadline setting keys,
  read by XState through `move()`; diagram in `docs/plans/366-central-task-rules-audit/lifecycle-diagram.md` (`npm run lifecycle:diagram -w @openpocket/api`).
  `transition.ts` / `repos/tasks.ts` `guardState`: every state write is judged; unlisted moves are bugs (`lifecycle_bugs`), refused only when the
  setting `transitions_enforce` is on (default off = log mode). `stuck.ts` + `service.checkStuck`: 10-minute net, 20 min past the deadline, one quiet
  retry, then `tasks.stuck` shown as Needs action "Stuck: ..." (button Retry = `retry_stuck_task`). `notifyrules.ts`: quiet states never push,
  `notify_live` per user, budget always. `gates.ts`: heavy/exclusive/auto-deploy/bulk/deploy-after gates as data; `gates.test.ts` greps for copies.
  `trainlifecycle.ts`: batch and member states, guards, deadlines, and the planned #369 queue states. `settingslayers.ts`: `resolve(key, scope)` over
  org, project and task (`settings.scope/scope_id/locked`); an org lock lets lower layers tighten, never loosen; the layer is logged on each transition.
- **Hosted front door** (plan #481 part 1, OP #500; `firstrun.ts`, `routes/firstrun.ts`, `firstrunwire.ts`, `setuppr.ts`, `routes/welcome.ts`,
  web `FirstRunPage.tsx`, `firstrun.ts`). Multi mode: the web UI (`/api`) accepts the signed GitHub session cookie (`sessionUserId` in
  `routes/admin.ts`), so hosted users get the full board scoped to their projects; `/api/me` returns the user and `needsSetup` (no project yet),
  which sends them to `/welcome`. `/signup` (public, open to everyone, no allow-list, bring your own AI key, no free trial) leads to GitHub
  sign-in with `next=/welcome`. `/welcome` is the first-run journey on the #519 design (sketch 3VGNfD53PuGr): four steps on a timeline, read
  from real state by `GET /api/firstrun` (signed out too): sign in with GitHub, install the App (back through `/github/installed`), choose the AI
  (Copilot and/or the Anthropic key: checked once, written to the repos as a secret, only the last four kept; the page holds the key until the
  new repo exists), start a project (new: website or mobile app, name, suggested repo name and task key, a private repo from the starter; or an
  existing repo) with hosting (Vercel token, or Skip for now), then "Start project" with a progress bar that moves after each real call, the
  setup PR, and the board with the tooltip tour (`?tour=1`, `BoardTour`; "Setup guide" in the avatar menu replays it; a target missing on the
  page gets a centred tip). The old checklist and its guided demo are gone; `/mock/first-run` keeps the same screens on made-up data. On a
  preview the same screens run on the fresh test user without GitHub (stand-in install, no repo or PR, the reply says so). The setup PR is
  judged by the marker file on the default branch; `startTask` refuses with a plain reason until it is merged (multi mode only).
  The App's Setup URL `/github/installed` is served on every instance (`routes/githubinstall.ts`): it records the installation (read from
  GitHub, fake on previews), then `/welcome`; signed out it signs in and comes back. Production relays installs started on a preview
  back to it (`state=return_<origin>`, own preview hosts only). Without the App, the chooser and `/account/signin` answer instead of 404.

- **Runner machines** (OP #504, part 1 of plan #480; `placement.ts` pure rules, `machines.ts`, `routes/runner.ts`, tables `runners`, `runner_enrollments`,
  `runner_jobs`, web `Machines.tsx`, `docs/machines.md`). GitHub Actions is the built-in machine (one per org, made on demand); an owner's own computer is a
  `local_agent` paired with a 15-minute single-use code and a hashed credential. `dispatchClaudeActions` asks `placeRun` where a run goes; every project stays
  on the preset `always_github` until changed (`cheapest_first`, `fastest_finish`). A local run is a leased `runner_jobs` row the agent pulls (`GET /runner/next`);
  progress and result go through the existing `/hooks/progress` and `/hooks/run` handlers, with repo and task taken from the job. Asleep machine: wait at most a
  minute, then the next one (`wait` / `fall_through` per project and task). Lost lease: one retry on the next machine if nothing was pushed, else Stuck
  (`checkMachines`). Empty `allowed_projects` means none; adding one needs `confirmSeesCode`. `can(role, 'machine.manage')` is owner/admin. Test copies never place on
  real machines. **Live progress of machine runs** (OP #528, `machinerun.ts`, `RunLog.tsx`): the lease makes the task `working` at once
  (`machineRunStarted`), `refresh` and `taskProgress` read the open job as the run, `reconcileRun` leaves it to the lease; the agent
  streams its run log to `POST /runner/jobs/:id/log` (kept in `runner_jobs.log`, newest 512 KB, 30 days), shown live at `/run-log`
  and read by "Find out what failed" (`diagnoseMachineRun`); `runsOn` on `/tasks` names the machine for the In progress chip
  (`runsOnLabel`, else "GitHub"). On the machine: `agent.mjs status`, `logs --follow`, `~/.openpocket/runs/<job>/run.log`. **Released after a restart** (OP #532,
  `machinerelease.ts` pure rules, `service.handleLostJobs`): each heartbeat lists the agent's jobs with a boot id and uptime; a job
  leased before the agent started is released at once, one missing from 2 heartbeats too, and a machine silent for a minute (or a
  60 s lease not renewed) by the sweep. Nothing pushed: moved once to the next machine or GitHub (History round kind `machine`,
  "Demo Mac restarted, run moved to GitHub"); otherwise Stuck with "Run again" (`stuck.missingEvent` `machine.lost`, `retryStuck`).
  A stop whose machine no longer runs the job is Paused at once and starts what was queued; late reports of a released job get 409. Not yet: the agent itself, usage per machine, colleague machines' notifications, preview built by the machine, wake-on-network.
- **Preview host core** (OP #551, phases 1, 2 and 5 of plan #475; `previewhost.ts` pure rules, `previewslots.ts`, `previewsecrets.ts`, tables `preview_slots`,
  `preview_secrets`, `runners.serves_previews` / `preview_projects` / `preview_max_slots` / `preview_key`, setting `preview_warm_slots`, agent 1.4.0). Opt-in per
  machine and project: a machine "serves previews" for the listed projects (a subset of what it may see); nothing changes for any other project. The rules
  (listed versions, warm count = project limit and host cap, eviction: ended, idle 2 h, then least recently used only for a version someone asked for, never
  one opened in the last 10 minutes; link `?task=&path=`) are pure. The heartbeat answers with `previews`: versions to start, stop, follow and remove; the agent
  keeps a detached worktree per version (`~/.openpocket/preview/<repo>/<task>`) from the project mirror, one shared dependency cache per project, a dev server per
  version, follows a moved branch with a reset (reinstall and restart only when the lockfile changed) and reports `load.slots`. Preview-only secrets are stored
  encrypted (`preview_secrets`, names that look like prod's are refused), sealed to the machine's own x25519 key (the agent keeps the private half in a 0600 file
  and the bundle sealed at rest) and sent once per change; a slot always runs with `APP_ENV=preview`. Not yet: the fixed address and switcher, hostname routing,
  databases per slot, task links and Ready from the host, the Machines page screens.
- **Fixed preview address, shared preview data and switcher** (OP #552, phases 3 and 4 and the switcher of plan #475; `previewaddress.ts` pure names/tokens/headers, `tunnels.ts`
  `ensurePreviewRoutes`, `sharedpreview.ts` pure rules, `sharedpreviewwire.ts` jobs, tables `preview_databases`, `preview_opens`, agent 1.5.0). Needs the Cloudflare settings
  and `TUNNEL_DOMAIN` (a domain of its own); without them a preview host serves nothing new. Address: `<label>.<domain>` per served project (label = project code, made unique
  if two orgs share one) is the switcher; `t<n>--<label>.<domain>` is one version, its own origin. The host's tunnel carries one `*.<domain>` ingress and one proxied DNS name
  per address; the agent proxy routes by hostname and a host that is not a project's address keeps the #513 behaviour. Sign-in: no cookie on the switcher redirects to
  `/api/projects/:id/preview-open`, which signs a 10-minute token (machine, project, user) and sends the browser back; the proxy swaps it for an 8-hour `op_preview` cookie on
  the whole domain, never forwarded to the app. Every response is `noindex` with `frame-ancestors` for the switcher and OpenPocket only (the app's `X-Frame-Options` is dropped).
  Opens are logged (`preview_opens`, `GET /projects/:id/preview-data`). Switcher page (served by the agent, `switcherHtml`): dropdown of listed versions with state, iframe, starting
  ("about 40 seconds") and failed ("Try again") states, `?task=&path=` shareable; picking a cold version reports a `cold` slot with `openedAt`, which is how the server learns it was asked
  for. Data: the shared copy is Neon `preview-shared` made from `preview-seed` (never main), or `<app>_preview` on `PREVIEW_DATABASE_URL` without Neon; a database task (kind or
  change type `database`) gets `preview/pr-<n>`. URLs go to slots sealed (`slotDb`, digest per version; a running version on another digest restarts). After a database task goes Live
  `preview.db.migrate` applies main's `db/schema.sql` to the shared copy (Atlas; a plan that loses data is kept as `pending_plan` and applied only through
  `POST /projects/:id/approve-preview-migration`). `POST /projects/:id/reset-preview-data` (`confirm: true`) recreates it from the seed. Not yet: the `main (live code)` entry,
  web screens and MCP tools for reset and the open log, a notification for a pending migration, the task card link, Ready from the host.
- **Task links and Ready from the preview host** (OP #553, phases 5 and 6 of plan #475; `previewtasklink.ts` pure rules, `previewtasklinkwire.ts`, repo variable
  `OPENPOCKET_PREVIEW_HOST`, `preview_slots.stop_requested_at`, `tasks.preview_host_note`, `projects.preview_host_var`). A preview is built in one place. Each heartbeat
  `syncHostPreviews` gives a task whose version is warm on the branch head the fixed address `?task=&path=` as its preview link (through `previewReady`, so Ready, notices
  and `link_rev` work as before; `withPreviewPath` keeps the route in `path`); not up yet it says why ("starting on <machine>") as `No preview yet`, a GitHub preview that
  exists still counts as Ready. Pre-warm is `planHost`'s: Ready and Needs-action tasks are warmed first. `syncPreviewHostVariables` (sweep, 1 min) writes the repo variable
  `1` while a machine serves the project and is online (tunnel up, heartbeat under 3 min), else `0`; the `visual` job in `deploy.yml` and `templates/deploy-cloudrun.yml`
  builds no preview for `1` and keeps task 534's rules otherwise. Going `0` removes the host link from tasks and asks GitHub for a preview (`dropHostLinks`). Onboarding
  sets the variable (`0` for a project nobody serves). Admin Machines page: "Serves previews", projects, versions at once, warm versions per project, address, Reset preview data,
  and the running versions with Stop (stays stopped until someone opens it). Not yet: the cloud VM host.
- **Local preview database on the machine** (OP #679, task 1 of plan #675; `previewDatabaseSource` in `taskrules.ts` is the one rule: none, neon, server, local; `status.ts` `previewDatabaseReason`;
  agent 1.9.0 `LocalPostgres`, `databaseContract`, `docs/machines.md`). Every project gets a throwaway Postgres on the preview machine (`~/.openpocket/pg`, one database per version, schema then seed, idle stop after 2 h,
  dropped on eviction/task end and for orphans at start, recreated on a schema/seed digest change), declared in `.openpocket/project.json` `database`. `DATABASE_URL` is set whole or not at all, never inherited.
  `holdForDatabase` holds only for neon/server urls. `answerDatabase` no longer says "link it first". Not yet: Machines page and card UI (task 3), Neon without Vercel (task 2).
- **Start script for previews** (OP #597, part 3 of plan #590; agent 1.8.0 `startCommand`, `.openpocket/dev.sh`, `docs/machines.md`). A project says how its preview starts with
  `.openpocket/dev.sh` in the repo (bash, in the version's folder, `PORT`/`HOST`/`OPENPOCKET_API_PORT`/`OPENPOCKET_PREVIEW_TASK` plus the slot's settings); it wins over the `dev`/`start` scripts.
  Viber has one, so it is served from the Mac like any project. Failed starts keep the existing log (#596, `~/.openpocket/preview/<repo>/<task id>.log`) as the reason. Not yet: a project setting instead of a file.
- **Coding runs use Sonnet unless Opus is picked** (OP #536, `models.ts`). Before, no model was pinned, so runs took Claude Code's
  default (Opus on a Max subscription) and burned the limits. `dispatchClaudeActions` picks the model: the machine's `runners.model`
  if set (Machines page; null = follow the project), else the project setting `run_on_opus` (default off), else Sonnet. GitHub runs get
  it as the workflow's `model` input (the 10th, GitHub's maximum; default Sonnet) passed as `--model` to every session; machine jobs
  carry `payload.model` and the agent (1.3.0, picked up by self-update, no re-pairing) passes `--model`, Sonnet when a job has none.
  The round stores the model asked for (`task_rounds.model`); History shows the run's reported model (`run_usage.model`, the
  costliest entry of `modelUsage`, not the first key, which is often Haiku) or else that. Usage has "By model this month".
- **Guides: one markdown source** (plan #481 part 2, OP #501; `guides.ts`, `docs/guides/<id>.md`, web `GuideLink` in `FirstRunPage.tsx`). Each guide has
  front matter (`title`, `summary`), numbered steps, "Check it worked" and "If it did not work". The in-app "How do I get this?" modal reads
  `GET /api/guides/:id` (public) and the public page `/guides` / `/guides/<id>` renders the same file, so they cannot drift. `FIELD_GUIDES` lists every field
  that asks for a key or token; `guides.test.ts` fails when one has no guide, a guide is unlisted, or a `GuideLink` points at nothing. The Dockerfile copies `docs/guides`.
  Terms: org > workspace > project. Not yet: the Codex tick box and key field in the first run (guide written), screenshots inside the guides.
- **Features engine** (OP #555, part 1 of plan #554; `releases.ts` pure rules, `releaseengine.ts`, `releasewire.ts`, `repos/releases.ts`, tables `releases`, `release_tasks`, `release_events`,
  `tasks.release_id`). The UI says Feature, code and tables say release. **Always on for every project, no switch (OP #669, `backfillFeatures`).** Every
  task is in a feature, diagnosis and planning too (OP #696, plan #694, `featureFor`): one made without a choice gets a feature named after it, listed like any other; its PR targets the feature branch (`retargetPull`), tasks from a plan share the plan's feature, empty features stay until the owner acts. Approving a task into a feature merges its branch into
  `release/<n>-<slug>` with a merge commit (a real PR task branch to feature branch, never squash); reject keeps the task listed (greyed, Put back in); Take out reverts the merge commit
  (exact only when it is the branch head, else the conflict resolver, then the owner); the whole-feature revert adds a revert commit and reopens the feature as Building. Several features
  may be open, one goes out at a time (`claimGoingOut`, queue in request order, `releaseLive` starts the next). Every approve/reject takes an optional reason; a comment is one history row and
  one `feature.comment` event into `announce`, the existing dispatch. Settings: `use_staging`, `require_qa`, `checks_mode` (choice type). `can(role, 'feature.comment')`
  is every role. Not yet (parts 2 to 4): staging and QA stages (going out refuses with staging on), fast mode, warm-host versions, UI, MCP tools, the train carrying the feature PR.
- **Feature overlaps and bring in main before going out** (OP #757, part 2 of plan #752; `conflictengine.ts` pure rules, `conflictenginewire.ts`, `releaseengine.ts` `bringIn` / `bringInNow` / `bringInForReady`,
  `EngineDeps.mergeFirst`, `POST /features/:id/bring-in-main`, `FeatureDetail.overlap`). Per project only. A feature's files are the union of its tasks' files. Verdict per open feature: `free` (with warn-only
  "Shares a.ts with OP-F31" lines between features still being built, first come first served), `merge_first` (main changed files the feature also changes, read with `changedOnBase`; or a feature that is already
  going out) or `conflict`. Unknown main files never ask for a merge. `goOut` merges the `merge_first` branches into the feature branch first (merge commits); a clean merge makes it wait for the checks of the merged
  head (`checking`), so the checks run once, after the merge; a conflict is told to the owner with the files and nothing goes out. The sweep (`healProdLocks`) does the same early for a feature whose tasks are all
  approved and that has not asked to go out. "Bring in main now" is the same merge by hand. Not yet: the conflict resolver for a feature-side conflict (the owner resolves it on the feature branch), screens, the
  task-level hold (part 1/3 of the plan).
- **Fewer tests per change** (OP #637, part 2 of plan #633; `scripts/affected-tests.mjs`, `scripts/always-run-tests.mjs`, `nightly.ts`, `deploy.yml` jobs `unit` / `browser` / `check` / `nightly`).
  One selector: a test is affected when it imports a changed file (directly or through others) or names it as a path; the always-run list (guards, one file, a test fails when a
  repo-scanning test is missing) is added; everything runs when the list is missing, a lockfile/workflow/unknown file changed, or 70% is selected anyway. Used for the in-between
  round, the push to main (Q3, this repo only) and a merged group (`workflow_dispatch` input `merge_group_base`, Q4: nothing deploys; the server side that builds the group branch
  and dispatches it is not built yet). The final PR round and the template's pushes stay full. `unit` and `browser` (ui:check) run side by side; `check` is the required gate and writes
  the record: `checks-ok-<tree>` only after a full pass, `checks-affected-<tree>` for a selection, JSON with tests mode, selected/total and seconds (inputs for #423, not a new metric).
  The full run on main is the repo variable `OPENPOCKET_FULL_TESTS` (`nightly` default = scheduled 20:00 UTC, `deploy`/`feature` = full on every push to main); a failure posts to
  `/hooks/nightly` and `announce`s the failing test names. Not yet: the project setting that writes the variable (part 3), a "feature deploy" marker, the failing-test reporter (part 1).
- **Fast mode and feature versions** (OP #557, part 3 of plan #554; `fastmode.ts` pure rules, `fastmodewire.ts`, `featureversions.ts`, `docs/fast-mode.md`, `tasks.checks_choice`,
  `tasks.host_offline_*`, `preview_slots.release_id`, agent 1.6.0). `checks_mode` full/cheap/none per project with a per-task choice (chip "cheap checks" / "no checks"); database and
  workflow tasks ignore it; the full run before staging or prod can never be switched off; autopilot never approves a `none` task. A machine run gets `payload.checks`. Machine offline in
  fast mode: a prompt, never a silent fallback ("Use GitHub now" / "Wait for the machine", one answer per round, History line); the repo variable `OPENPOCKET_PREVIEW_HOST` stays `1`
  until someone picks GitHub (`fastHostVariable`). A feature branch is a version on the host (slot id `1e9 + release id`, number `1e8 + feature number`, address `f<n>--<label>`),
  listed first, warmed from its second merged task, evicted when Live. Not yet: the Features tab, feature screen and "Preview whole feature" chip (part 4), staging and QA (part 2).

- **Features always on, no deploy lock of ours** (OP #669; `featurechecks.ts`, `prodlock.ts` `goingOutDecision`, `releaseengine.ts` `startWaitingFeatures`, `prodconcurrency.test.ts`).
  `features_enabled` is gone. A feature goes to `main` after its branch's checks passed (`prod_state` `checking` while it waits; the sweep sends it on); a conflict merges `main` into
  the feature branch once. There is no going-out lock, queue or supersede/cancel path any more: GitHub's `deploy-production` concurrency group (`cancel-in-progress: false`) is the only
  serialiser, and the test fails if either workflow changes that. A going-out feature frees itself (no sha after 3 min, no run after 20 min and nothing active), a run cancelled by a newer
  push follows the later run, a failed run gets its failed jobs re-run once. **Nothing to deploy** (OP #760, `goingOutDecision` `nothing`): when GitHub shows runs for the merge commit (`runsForSha`), none is the production deploy, none is active and 2 minutes have passed (docs- or script-only change skipped by the workflow's path filters), the feature goes Live with the History line "Nothing to deploy: the change does not touch the app" and its tasks follow; the queue moves on. The opt-in train (`train_enabled`, off) and its batch tables stay until its soak is over. The older entries below that talk
  about one feature going out at a time, `claimGoingOut` as a project lock, direct deploy waiting or replacing a deploy, or `features_enabled` are superseded by this one.
- **Staging, QA and approvals** (OP #556, part 2 of plan #554; `staging.ts` pure rules, `releaseengine.ts` `requestStaging` / `qaApprove` / `qaSendBack` / `moveBack`,
  `repos/releases.ts` `claimStagingSlot`, role `qa` in `permissions.ts`). Settings `use_staging` and `require_qa` (QA needs staging, both default off).
  Staging off: Building, Live, `staging` is not maintained. Staging holds ONE feature (`releases.staging_state` `on_staging`, partial unique index); others queue
  (`queued`, request order, "Staging is busy with feature #n"). Slot frees on QA approve, send back, Back, or when the feature goes to prod; the next goes in. Send back and Back
  revert the feature's merge off `staging` (exact only when it is the head, else the owner is told). Prod is locked until QA approves; staging on and QA off may skip
  staging (`skipStaging`: prod first, then `main` is merged into `staging`). Prod merges the feature PR (what QA tested), not `staging`, so a freed slot never leaks the next feature
  into prod. QA (`feature.qa_approve`: qa, project_admin, admin, owner) views, approves or sends back, optional reason; everyone comments. One `feature.stage` event per stage into
  `announce`. Not yet: web screens, MCP tools, the full-run gate before staging.
- **Features UI and tools** (OP #558, part 4 of plan #554; `featureapi.ts` / `scope.features`, `web/src/features.tsx`, `docs/features.md`). Tasks / Features tab bar on the board (Type greyed on
  Features, "New feature"), feature screen from the sketch (Progress, Back/Next/Revert, tasks with Approve into feature / Reject / Take out / Put back in, History with comments, Project rules,
  Checks), an optional Reason sheet on every decision, Feature picker in New task (`featureId`), Feature selector in the task drawer, Add task, New feature. REST under `/features` and
  `/tasks/:id/feature/*`; MCP `list_features`, `create_feature`, `add_task_to_feature`, `remove_task_from_feature`, `approve_into_feature`, `reject_from_feature`, `move_feature`, `revert_feature`,
  `comment_on_feature`, `set_project_checks_mode`, `set_project_rules`. Roles go through `can()` (`feature.manage`/`approve`/`comment`). `deploy_to_prod`, `put_on_staging` and `deploy_to_staging` refuse a task
  that is in an open feature and say the feature goes out. The seed turns features on for the bakery with one feature (`seed.ts`). Not yet: staging and QA stages, the QA role, offline-host prompt, fast-mode
  checks, the whole-feature preview link, a Back that does anything before staging exists.
- **Untracked pull requests** (OP #582, `untracked.ts` pure rules, `untrackedrows.ts` shape shared with the web, `untrackedwire.ts`, `repos/untracked.ts`, table `untracked_prs`,
  web `untracked.tsx`). An open PR in an onboarded repo whose description has no `OpenPocket-Task:` (or old-name) line and that no task points at is untracked. The webhook
  (`pull_request`) and a 2-minute sweep step re-read each project's open PRs and keep the table current (files, merge conflict and checks are read per PR; a failed GitHub read keeps
  what is stored). They show in Needs action (List, Board, phone) with Type "Taskless PR" (kind `untracked` in the API) in the filter, no tab or pill: compact rows in the same table columns (tags in Status, actions where the links are).
  Open on GitHub, Close PR (closes the PR, keeps the branch) and Create task (`trackUntracked`: a normal task on the same branch and PR, task line and `OpenPocket #n:` title written to
  the PR, round "Tracked from pull request #n", then `refresh`). A PR from a fork cannot be tracked. REST `GET /untracked`, `POST /untracked/:id/track|close`; MCP `list_tasks`
  lists them as kind `untracked` (`kind: untracked` shows only them), `track_pull_request`, `close_untracked_pull_request`. Previews and `OPENPOCKET_ENV` test copies read nothing.
- **Hosted deployment and end-to-end test** (OP #503, part 4 of plan #481; `docs/hosted-deployment.md`, `docs/e2e-signup-checklist.md`, `scripts/e2e-signup.mjs`, `modeguard.ts` `hostedProblems`).
  Multi mode in production refuses to boot without `PUBLIC_URL` (https), the five `GITHUB_APP_*`, `GITHUB_WEBHOOK_SECRET` and `STARTER_TEMPLATE` (previews exempt). `deploy.sh` with
  `OPENPOCKET_MODE=multi` skips the subscription token and ntfy topic and takes `HOSTED_PUBLIC_URL`. Signup is open, no allow-list. The hosted address is a free `*.vercel.app` name the owner claims
  (it must proxy to Cloud Run, an open point in the doc). Not yet: a run against a real staging with a fresh GitHub account.
- **Public site: landing page and legal pages in `site/`** (plan #481 part 3, OP #502; `site/`, `site/README.md`, `LANDING_URL`). One Vite site in this monorepo (OP #670, `landing/` is gone), deployed as its own Vercel project with Root Directory `site`: `site/index.html` is the landing page, `site/landing/style.css` its styles, `build.mjs` runs Vite and then adds the legal pages. The file `routes/landing.ts` serves the legal pages from `site/src`, not the landing page (name kept on purpose). The landing links to `/guides` on the app, no docs section on the site.
  `/terms`, `/privacy`, also served by the app without sign-in (`routes/landing.ts`), linked from `/signup` and the org admin. Do not invent another site. `routes/landing.ts` keeps its name although it serves only the legal pages (OP #663 Q3). Domain: `openpocket.cloud` is bought; landing at the root, app on `app.openpocket.cloud`; the DNS and URL changes (`LANDING_URL`, `PUBLIC_URL`, GitHub App URLs) are a later step, not done. `node site/build.mjs` (after `npm ci` in `site/`) fills `APP_URL`, `CONTACT_EMAIL`, `LEGAL_UPDATED`. A signed-out visitor at the root `/` is redirected (302, server side, `index.ts`) to `LANDING_URL` (default `https://getopenpocket.vercel.app`, the existing landing site; empty turns it off); `/?login=1` stays the sign-in screen and `/signup` works as before. Legal text is a plain-language draft for the owner to review. Domain setup and the `*.vercel.app` name are the owner's manual steps; `openpocket.vercel.app` is not ours and is left alone.
- **Diagnosis tasks** (OP #602, part of plan #510; `diagnosis.ts` pure rules, `diagscript.ts`, `scripts/diag-logs.sh`, `docs/task-types.md`). `task_type = 'diagnosis'` follows
  the planning path (`rowsFor`, `diagnosisStatus`, status key `diagnosis` "Findings ready", no preview, merged = Live at once). The session writes only
  `docs/diagnoses/<n>-<slug>/`; the workflow detects the brief's `OpenPocket-Task-Type: diagnosis` line, removes push credentials from the session, denies write commands and
  fails the run with "Diagnosis changed app files" (`diagnosisPaths`) before the push. Autopilot and auto-deploy never act on one (later an autopilot setting).
  Owner side (OP #603): MCP `start_task` `kind: "diagnosis"` with `symptom`/`since`, `turn_diagnosis_into_task`, kind `diagnosis` and its chip/filter, "Find out why" in the Create sheet,
  the findings card (`DiagnosisPanel`, `diagnosisView`, `tasks.diagnosis_confidence/fixes`) with Turn into fix task / Ask more / Close / Merge findings. Not yet: Google Cloud auth step (`id-token`).
- **Live file tracking, foundation** (OP #634, plan #614; `filetrack.ts` pure rules, `filetrackwire.ts`, `repos/taskfiles.ts`, tables `task_files` and `business_rules`). A session
  declares the files it plans to touch (`POST /hooks/files`, helper `openpocket-files` in the run's progress folder) and a `PreToolUse` edit hook reports each file it edits
  (repo-relative path only, never contents); rows are kept with the task and removed 14 days after it ends (with the progress events). Nothing reported: the PR's files, as before.
  The "Touches files that task N is also changing" heads-up (`overlap.ts`) reads these lists, so it shows while both tasks run; files stay live until the task is Live, Closed or
  Paused (`holdsFiles`). The never-mechanical list is `neverauto.ts` (fixed in code, shared with the resolver). `business_rules` is empty and read by nothing. Warn only: no
  ordering, pausing or reaction. **Display and measures** (OP #635, `filemeasure.ts` pure rules, `repos/filemeasures.ts`, `filetrackwire.ts` `fileView` / `fileLines`, table `file_events`,
  `task_files.declared_at`, `tasks.overlap_with`): the board row chip "Same files as #n", a Files section in the task modal (`GET /tasks/:id/files`: declared / edited, declared first or not,
  overlaps by task number), "Working on" and "Overlaps" lines in `task_status`, the full list in `task_details`. Each overlap is recorded once when it first appears (`early`: both tasks
  running and both reported; `late`: found on the PR or after a run ended). History shows (`GET /file-measures`, 12 weeks): early vs late, conflicts probably avoided, overlaps that still
  conflicted (against `conflict` rounds), conflicts on files never reported, share of edits declared first and of tasks that never reported. Not yet: waiting time of ordering (nothing waits),
  machine-run (local agent) edit reports.
- **Move a project to another repository** (OP #652, part 2 of plan #650; `projectmove.ts` pure rules, `projectmovewire.ts`, `scope.projects.move`, `POST /projects/:id/move`, MCP `move_project_to_repository`,
  project modal "Move to another repository", `projects.previous_repos`, permission `move_project` = org owner/admin). `confirm: true` required. Refused while any task is running, queued, awaiting, queued for prod, on staging or merged but not Live. The new repo is re-synced first
  (`onboard`), only then the row is repointed (a failed re-sync changes nothing); the old repo goes on `previous_repos`, `tasks.pr_url` stays as written, the old webhook is removed best effort (else a Checklist line), the contract is checked and one activity entry says who moved it. Not here: switching the project code.
- **Fresh-copy export and public CI** (OP #653, part 3 of plan #650; `scripts/export-fresh.sh`, `scripts/cutover-check.mjs`, `docs/move-to-openpocket.md`, `.github/workflows/gitleaks.yml`,
  `scripts/pre-commit-config.example.yaml`). `export-fresh.sh` makes a one-commit copy of `main` (no overlay file, no screenshots) with the GitHub no-reply identity and scans it; it pushes only with `--push`.
  `cutover-check.mjs` reads variables, environments, branch protection, secrets, the workload-identity binding, token access and the webhook (pure checks are tested); App and connector are manual lines.
  `openpocket.yml` tells every session that commit messages state the change and never quote the brief. The landing page lives in `site/` (copied from the old public repo); `LICENSE` is exempt from the term guard.
  The pre-commit config ships as an example file and is copied to `.pre-commit-config.yaml` by the export.
- **Plan and findings documents never contain instance addresses** (OP #677, `docscrub.ts`). Headers carry the relative `/?task=n`; the workflow step `Scrub instance addresses` rewrites any task link or Cloud Run instance host in changed `docs/plans` and `docs/diagnoses` markdown before the push. `scrub.test.ts` is unchanged.
- **Archive is automatic and manual.** 7 days after Live or Closed (never Paused),
  or by hand, for any task with nothing running or queued (failed ones too;
  merged-but-not-live warns first, and is recorded). Archived tasks keep their
  stage, can still turn Live, and send no notifications. By hand (`archive_override`: `archived` / `active`); Unarchive keeps a
  task out of the archive. The tabs are Needs action, In progress (agent work), Going live (merged or queued, nothing for the owner to do), Awaiting, Backlog, Paused, Live
  (non-archived only); Archived is a small button beside refresh that opens
  an archive view with "← Back to tasks". Project and search work in both.
- **One UI, no switch** (OP #499, part 5 of plan #482). The team UI is the only UI: top bar (`TopBar`), the board has two tabs (Tasks, History), and
  everything else is the Admin area behind the avatar menu (`AdminShell` in `team.tsx`: Overview, People, Projects, AI and keys, Planning, Usage,
  Machines, History, Organisation; a side menu on desktop, an iOS-style stack on phones). Never called "Settings". Projects (`adminprojects.tsx`: workspaces and
  projects tables, project modal with tabs) and AI and keys / Planning (`adminsetup.tsx`) are built only from `ui/ui.tsx`; no old inputs or checkbox columns. The `/mock/team` mock and the old tab row are gone; `/mock/first-run` stays.
  `ui:check` and `scripts/screenshots.mjs` reach those pages through the account menu.
- **Theme is per browser**: System (default), Light or Dark, in localStorage;
  colours are CSS variables, text on pills and buttons is checked to 4.5:1 by
  `ui:check`.
- **Stopped is Paused.** `stop_task` ends in state `stopped`, shown everywhere as
  "Paused" (status key `paused`). It has its own tab and stays there until
  continued (Continue, note optional, = `continue_task`), closed or archived. It is
  in `list_tasks` `active_only`. A closed PR with code is key `closed`.
- **Tasks can wait for other tasks.** `start_task` takes `depends_on`
  (`{task_id, criterion}`, default `after_live`; `after_ready` builds on the
  blocker's branch via the workflow's `base` input; one per task, same
  project, no loops: `deps.ts`). Such a task is created in state `awaiting`
  and the sweep (`checkAwaiting`) starts it when every dependency is met. A
  blocker that is closed, failed, made no changes, failed in prod or was
  archived sets `dep_block` and the task shows as Needs attention: never
  started silently. `start_awaiting_task` (and the web buttons) start it now or
  change what it waits for; close works as usual.
- **Existing tasks can be scheduled after others** (`schedule.ts`, `scheduleTask`, MCP `schedule_task`, web
  "Run after…" and the bulk "Chain in this order"). A task with nothing running on it (Needs action, Ready,
  Failed, merge conflict, Paused) moves to `awaiting` with `depends_on` and `schedule_prev_state` (where it
  came from) and an optional `schedule_instruction`. When the dependencies are met `releaseScheduled` claims it
  in one statement (`claimScheduled`, so the follow-up goes out once) and sends a follow-up on its own branch:
  by default merge main, resolve conflicts keeping both sides, run the checks, commit. Removing the schedule
  (`unscheduleTask`) puts it back in its previous state.
- **Deploy after** (`deployafter.ts`, `tasks.deploy_after`, MCP `deploy_to_prod` `after`, `cancel_deploy_after`, web: "Deploy to prod" opens one sheet, "Deploy now" / "Deploy after…", with the goes-live-for-everyone line and no separate
  confirm; with a run-alone deploy in progress "Deploy after #n" is highlighted).
  A ready task is approved up front (4-digit code, or the sheet's choice) and waits in `awaiting`
  with `deploy_after` until every picked task is Live. Then `checkDeployAfter` re-checks (PR open, same head, checks,
  `syncWithMain`) and joins the prod batch; a failed, closed, archived or prod-bounced picked task, failing checks or a
  conflict put the task back in its previous stage (Needs action) with a note. Database/workflow deploys that must run alone
  are queued the same way after the one in progress (`heavyDeployBlockers`) instead of going into the batch. Cancel
  restores the previous stage. Run after is unchanged.
- **Tasks have plain comments** (`task_comments`, `comments.ts`, `repos/comments.ts`, `scope.comments`, MCP `add_task_comment`, web
  "Comments" on the expanded card). Any stage; adding one never starts a run. The next run's brief (`brief`, `followUpBrief`) carries them
  under "Owner comments"; `task_status` / `task_details` list them.
- **Wait for merged, not only live** (`after_merged`, `deps.ts`, `deployafter.ts`). `depends_on` criteria are `after_live` (default), `after_merged` (earlier PR merged into main, prod deploy not waited for) and `after_ready`. "Go live after" and "send after" take `criterion` too (`DeployAfter.criterion` / `SendAfter.criterion`; MCP `after_criterion`, web `afterCriterion`). The waiting task starts from main (the workflow merges main first) and deploy-after re-syncs with main before it deploys; a closed, failed or archived blocker still sends it to Needs action. Card text: "Waits for #N to be merged".
- **Backlog is a parked task.** State `backlog`: created (`start_task` with
  `backlog: true`, or "Add to backlog" in the web Create task sheet) but not
  started and not checked by the sweep. Its `depends_on` is kept and only
  takes effect on start: starting a backlog task with dependencies makes it
  `awaiting`, without them it runs now (`startBacklogTask`, MCP
  `start_backlog_task`, web Start). Backlog tasks can be edited
  (`editBacklogTask`: brief, title, project, dependency), closed (removed) or
  archived; nothing runs or deploys for them. The History start round is
  written on start, not on creation.
- **Any idle task can be parked in the Backlog** (`moveToBacklog`, MCP `move_to_backlog`, web "Move to backlog" per task
  and in the multi-select). Allowed in the schedulable stages with nothing running or queued (`cannotParkInBacklog`).
  State `backlog` with `tasks.backlog_prev_state` / `backlog_reason`; branch, PR and history stay. `start_backlog_task`
  (web Start) on a parked task returns it to that stage (`claimParked`), no new run; parked tasks can't be edited or closed.
- **Tasks have a type: change or planning** (`tasks.task_type`, `plan.ts`, `docs/task-types.md`).
  A planning task writes `docs/plans/<name>.md` with `## Open questions` (Q-blocks with
  `Assumed:` / `Answer:`), has no preview and is never "No preview yet" (status key `plan`).
  The card shows answerable question cards; answers are committed into the plan on the task's
  branch (the document is the source of truth, `plan_answered`/`plan_total` are a cache).
  When all are answered it offers editable change tasks (`spawnTasksFromPlan`) or merging the plan.
- **Previews only for visual changes** (`previewrule.ts`, `tasks.needs_preview`, #392). A preview is built only when the PR
  touches web/UI/styles/pages/site/CAD renders and models (or the owner chose kind preview). Backend, API, database, tests,
  docs, plans and pipeline changes get checks only: the `visual` job in `deploy.yml` and `templates/deploy-cloudrun.yml` gates
  the `preview` job (the check job always runs). With `needsPreview === false` the task is Ready the moment checks pass (so
  `after_ready` dependants start then), says approve/merge, never "try the preview". `GET /usage/preview-savings` reports
  skipped preview runs and Actions minutes per week from history.
- **Smarter checks and previews** (OP #534, `previewrule.ts`, `docs/faster-task-runs.md`). A task is a preview task or not:
  the guess (files, or a chosen preview/design kind; a chosen review/workflow never) or the owner's one-tap switch on the card
  (`tasks.preview_choice`, `setPreviewChoice`, MCP `set_task_preview`, `POST /tasks/:id/preview-choice`). `refresh` puts the
  label `op-preview` / `op-no-preview` on the PR (`syncPreviewLabel`, only on change); the pipelines' `visual` job follows it and
  falls back to the file rule without one. Preview tasks get a preview on every code-changing round, in-between rounds too
  (`op-light` no longer skips it); a label event (final round, switch on) builds it only when `preview-built-<sha>` is missing.
  Light passes are recorded as `checks-light-<tree>`: the switch reuses them, and the final round runs only the full tests and
  ui:check; only `checks-ok-<tree>` counts as the full check. Reports to `/hooks/preview` carry `sha` (`tasks.preview_sha`,
  else the branch head); `previewStale` keeps a preview task out of Ready while the preview is from another commit than
  `tasks.head_sha` (not for firebase/cad).
- **Every task shows a kind** (`planning`, `preview`, `review`, `database`, `workflow`; `kind.ts`,
  `docs/task-types.md`): chosen, predicted from the brief ("guessed") or detected from the diff, which
  only raises it. Needs action is sorted by kind, heaviest first (database, workflow, planning,
  preview, review; `sortNeedsActionFirst`); the kind filter works in every tab.
- **Parallel by kind, one at a time for the heavy ones** (`serial.ts`). Preview, review and
  planning tasks run in parallel, no file locking. A database or workflow task waits (automatic
  `after_live` dependency, `Dep.auto`) for the previous open task of those kinds. A task whose brief says
  rename/move/reformat, or whose PR has more than 40 files, is `tasks.exclusive`: it waits for every other
  open task and others wait for it; `set_task_exclusive` (false) is the override. `tasks.wait_reason` shows
  on the card and in `task_status`. Planning sessions read the other open plans first.
- **Conflicts are measured, not gated.** Each conflict with main is a `task_rounds` row of kind
  `conflict` (`conflicts.ts`, `recordConflict`): files (the PR's, GitHub doesn't name the conflicting
  ones), type from the paths, resolution `open` / `mechanical` / `ai` / `dani`. The History page shows the count.
  Part 1 of docs/plans/plan-conflict-strategy.md; nothing waits on it.
- **Sync with main before Ready, mechanical part** (part 2 of the conflict strategy). After the
  session, the workflow's `Sync with main before Ready` step merges main once more (only when the
  run changed something). Conflicts go to `resolver-script.ts` (plain Node, embedded in the
  workflow, tested against real git repos in `resolver.test.ts`): lockfiles (npm regenerated),
  generated files and `openpocket.yml` (main's copy), pure-addition union merges in CSS, markdown
  bullets and single-line imports/list entries/calls. Never schema/Atlas/migrations, auth, secrets
  or deploy config (`risky`, the owner is notified). Checks (`typecheck`, `test`, `build` scripts)
  re-run after a resolution; failure or leftovers drop the merge. Result is `tasks.sync_note`
  ("Synced with main, fixed a conflict in a.ts"), a `mechanical` conflict round.
  **AI resolution (part 3).** What the script leaves, without risky files, goes to a focused
  `claude-code-action` step (`Resolve conflicts with AI`) that sees the open merge and may only resolve the
  conflicted files; `Check the AI resolution` refuses edits elsewhere, leftover markers and risky files, commits
  `resolve conflicts with main`, re-runs the checks and otherwise drops the merge. Limit: one attempt per run,
  2 rounds per branch (counted from those commits; `ai_resolve: false` input turns it off). Result: `sync_note`
  "Resolved by AI, look at it", an `ai` conflict round with the hunks and token count (`ConflictEvent.ai`), the
  `resumeDeploy` approval cleared (asks again). A failed AI attempt is a `dani` round and a notification.
- **Sync again at deploy time, bulk order (part 4).** Every merge in a prod batch first updates the branch from
  main (`processBatch`); a conflict or out-of-date branch sends the task back through the same session
  (mechanical, then AI resolver, `autoRetryConflict`, 2 rounds), and `resumeHeldDeploy` puts it back in if checks
  pass. Mechanical resolutions keep the owner's approval; an AI one clears `resumeDeploy` and asks again, while the
  rest of the batch carries on. Several approved tasks in one batch are merged in the order `orderBatch` picks
  (most file overlap with the others first, ties in request order), stated in one quiet line in the notice and
  History. Single deploys keep the owner's choice; nothing unapproved is ever merged.
- **Autopilot engine (part 3 of plan 303)** (`autopilotengine.ts`, `service.runAutopilot`, sweep step `autopilot`). Per project, only
  when its autopilot settings are on. One action per task per sweep: re-run a hiccup once, send failing checks back
  (2 per task, with the failing step and error), re-run a cancelled preview once, approve low-risk work that the settings
  allow (`tasks.autopilot_approved_at`; with `goLive` and a docs/plan/review kind it is queued for prod). Limits: 2 send-backs,
  3 re-runs per task, 10 automatic runs a day per project, 30 total; then one push "Autopilot gave up" (an `announce`, so the
  notification settings apply). Every action is a `task_rounds` row of kind `autopilot` with `auto_action`, origin auto; the counters
  are those rows since the owner's last follow-up, steer or start, so autopilot never resets them. Not yet: plan question auto-answers,
  stuck-PR detection, lowering risk, tasks waiting on a fixing task, and handing the older automations over to the engine.
- **Usage limits hold new runs, with the reason shown** (`usagelimits.ts`, `usagepause.ts`, plan #325 part 4). Always-on monthly
  money limit in API-equivalent dollars (`usage_settings`, default $100, can be raised, never off) and the real GitHub Actions
  budget (read from billing, cached 5 min). Warnings once each (`usage_alerts`): money 80% and 100%; Actions 50/80/95%, projected
  run-out and 100%. At 100% `dispatchRun` throws `RunsPausedError` and `holdForLimit` puts the task in Paused with
  `tasks.usage_pause` ("Paused: monthly usage limit reached" / "Paused: GitHub Actions budget reached"), a banner on the board
  (`UsageBanner`) and a notification. `raiseMonthlyLimit` (web banner, `POST /usage/limit`) raises it and `resumeHeldRuns` restarts
  held tasks; the sweep (`checkUsageLimits`) resumes them too when the month turns over or the Actions budget is raised.
- **Branches stay current with main.** Every coding run (first, follow-up, send
  back, backlog or dependent start) first merges the latest default branch into
  the task branch (`Bring in the latest default branch` step in the workflow); a
  conflict is left in the tree and the session resolves it first. Before
  staging, `syncWithMain` updates the branch from main and waits for the checks
  that re-run; prod batches already update each branch first. `refresh` also
  tries that update when GitHub reports conflicts, so "Merge conflicts / send
  back to fix" shows only when GitHub can't merge it cleanly.
- **Overlap warning.** `tasks.overlap` (`overlap.ts`): when a task's PR files
  share paths with another active task on the project, a short warning shows on
  the card and in `task_status`. Warning only; computed on refresh once files
  are known.
- **Files and full answers are readable over MCP.** `read_file` (`readfile.ts`) reads a
  file from an onboarded repo at a ref (task branch with `task_id`), by markdown `section`,
  paged with `offset`/`limit`; binary and out-of-repo paths are refused. The workflow sends
  the session's final message to `/hooks/run` as `finalAnswer`; `task_details` shows it per
  round and the last 5 PR comments in full (`finalanswer.ts`), `task_status` a short version.
  A no-change follow-up's PR comment and notification carry it instead of only "finished
  without changing anything".
- **Sketches are viewed on a sandboxed public route** (`routes/sketch.ts`, `sketchview.ts`). `/sketch/<id>/<version>`
  is a script-free page with the version strip; UI and copy sketches sit in an iframe (`/frame`) whose own CSP blocks
  network and outside scripts and sandboxes it (no `allow-same-origin`); CAD shows the stored renders and a GLB download
  (the 3D viewer is part 4). The unguessable id is the only secret; `shot.png` makes and caches a screenshot when
  `playwright-core` is installed, otherwise 404.
- **Put it on staging for Vercel apps** (OP T30, `putonstaging.ts`, `service.putOnStaging`, MCP `put_on_staging` / `reset_staging_data`, web staging button).
  Plan first (a destructive database plan needs its approved hash before anything merges), merge the PR into `main`, apply the plan to the Neon
  `staging` branch only, wait for Vercel's deployment of the merge commit to be READY, report the stable `staging_subdomain` link (state `on_staging`).
  Projects without a Vercel link fall back to `deployToStaging`. The database port is absent until T28/T29 exist (feature check). Reset is request-only.
- **Neon, Atlas and production schema** (OP T28/T29/T32/T35). Preview databases (`neonpreview.ts`, `neonpreviewwire.ts`): the PR webhook queues `neon.preview.create` / `.delete`
  jobs (branch `preview/pr-<n>` from `preview-seed` only, never `main`; the Vercel variable for that git branch; `tasks.neon_branch`), a throttled sweep deletes orphans,
  `reset_staging_data` recreates `staging` from the seed. Atlas (`atlasplan.ts`, `atlasrun.ts`, `docs/spikes/atlas.md`, env `ATLAS_BIN` / `ATLAS_DEV_URL`; off without the latter):
  plan to plain words, `destructive`, sha256 hash, apply only when the hash is unchanged; previews apply automatically. Production (`prodschema.ts`, `prodschemawire.ts`):
  `promote` holds on an unapproved plan (`schema_waits` env `prod`), approval is stored by the existing approve flow, the plan is applied to `main` right before the fast-forward after a hash re-check.
  Just-in-time prompts (`justintime.ts`, `scope.jit`, MCP `answer_database_prompt`): Vercel asked for at first preview/publish, Neon recommended when `needs_database`, nothing at task start, never again after a no (`tasks.jit_declined`).
- **Task one is the project's setup** (OP #576, `setuptask.ts`). Starting a project in the first-run journey also makes a real task, `Set up <name>`, on the
  setup branch (`openpocket/setup`) with the setup PR (`pr_open`, then the normal refresh, preview, approve and Live). On a preview instance, which has no GitHub, it is a
  stand-in with a stand-in PR link and its summary says so. Made once per project, best effort. It gives the first-run tour a real task: the tour opens the first task
  for the Preview and Approve steps (`data-tour` on the first row, the modal's first link and its approve button); `ui:check` asserts steps 1 to 7 each highlight their target.
- **Fire and forget.** `start_task` returns once the run is dispatched.
  Progress comes from the run and GitHub; `/hooks/run` reports the end,
  `/hooks/preview` marks "ready".
- **Progress is reported by the session and read on request.** Claude Code
  hooks in `openpocket.yml` post each step to `/hooks/progress` (fire and forget,
  always exit 0); OpenPocket redacts, keeps 500 events per task and drops them 14
  days after the task ends. `task_status` summarises them (more with
  `detail`), the web card shows a feed. Never pushed as notifications.
- **MCP tools are spoken to in voice mode.** Answers lead with one plain
  sentence that reads well aloud; links and detail after.
- **Three environments per project, deployed only by GitHub pipelines.**
  Any other branch → viber-staging, `staging` → staging, `main` → production;
  `wip/*` deploys nowhere. Branches start from `main`. `deploy_to_staging`
  merges a task branch into `staging`; `deploy_to_prod` merges its PR into
  `main` (merge commit) and the pipeline then merges `main` into `staging`.
- **PR = preview, `main` = prod.** Prod is never one unconfirmed voice
  command away. `deploy_to_prod`'s first call never merges: it describes what
  would ship (checks, preview link), asks whether the owner checked the preview and
  returns a four-digit code bound to the task, its commit and the hour; only
  the second call with the code merges. Both deploy tools refuse on failing or
  running checks unless forced; forcing prod still needs the code. (The brief
  called this `merge_to_prod` with `confirm: true`; the spoken code is the
  same two steps and was already in place, so the name and mechanism stay.)
- **The prod train is durable, for every project** (plan #368, `prodtrain.ts`, `service.ts` "the durable train"). The
  in-memory `ProdQueue`, `timerFns`, the `prod.timer` jobs and the `projects.train_durable` flag are gone (part 7; the
  column stays, unused). `enqueueProd` boards the task on the project's open `prod_batches` row and enqueues the
  `prod.batch` job; `tickBatch` (any instance, lease) merges via `durableMerge`, `onTrainEvents` marks tasks and
  announces, the deploy report (`setProdState`) finishes the batch and wakes the next. `ensureTrainJobs` (sweep, start)
  re-creates a lost job; `watchProdQueue` / `repairDurableTask` rejoin a queued task with no row; `checkProdInvariant`
  logs any difference between `prod_queued` tasks and live member rows. Queue status is read from the rows. Old
  `prod.timer` jobs still in the table are drained by a handler that only wakes the project's open train (removed with
  the legacy names).
- **Self-healing prod lock and fresh approvals** (OP #647, part 1 of plan #645; `prodlock.ts` pure rules, `service.healProdLocks`, `releaseProdLock`, `followApproval`).
  The sweep step `prod lock` frees a deploying or stalled batch from its tasks' verdicts (read from the declared run by `reconcileProd`) and a going-out feature from its
  run for the merge commit (Live, or back to Building when the run failed); `setProdState` releases even when the state does not change. The queue line is `why` ("Waiting for #n's
  deploy to finish"), never "0 s"; a train held behind another deploy says so once after 5 minutes (`blocked` event, batch note). "Release the prod lock" (top of Going live, MCP
  `release_prod_lock`, `POST /projects/:id/release-prod-lock`, permission `release_prod_lock` = everyone who is not a viewer or QA) refuses while a run is active and writes who
  tapped it into History. Refresh never merges main into an approved or queued task unless GitHub reports a conflict; when OpenPocket merges main itself (`recordBranchUpdated`,
  refresh) the approval follows the new head (`prodApprovedSha` and the train member). No scheduler ping: the server may sleep, a webhook wakes it.
- **Smart wait** (plan #368 part 5). A prod approval may be given while checks run
  (`readyToDeploy` `pendingOk`, `smartWaits`): the task boards as `waiting_checks` and holds the train past its window,
  never past `projects.train_max_wait_seconds` (default 300, `0` = off, then pending checks are refused as before). Pass on the approved sha
  and it goes with the train; fail, PR closed or a new commit leave it out (Needs action, with the reason). Still running
  at the cap: it stays approved and moves to a new open train made on demand (`carried`, no new tap), which looks again every
  15–30 s. One quiet notice and History line when a train is held and when a task is carried. The deploy report deadline is
  `projects.train_deploy_deadline_seconds` (default 1200), read per batch in `tickBatch`.
- **Prod deploys are batched per project.** A confirmed `deploy_to_prod` (or
  the web button, one tap, no code) puts the task in `prod_queued` and opens a
  window (`projects.prod_window_seconds`, default 10 s, each request extends it,
  capped at 60 s). Then `runProdBatch` (`service.ts`) merges the PRs in request
  order, updating each branch with main first; a conflict or failing checks
  skips that task (`prod_skipped`, shown as Send back to fix, ntfy per task) and
  the rest carry on. All tasks get the batch's final main sha as `deploy_sha`
  and become `merged` with `prod_state` deploying; superseded push runs of `deploy.yml` are cancelled
  so prod deploys once. `deployReported` and `reconcileProd` (below) make them Live only on a
  successful prod deploy for that sha (or a descendant of their merge commit).
  A failure sets `prod_state` failed on all of them. The project's queue is busy until
  that report (45 min safety timeout), so two prod deploys of one project never
  overlap; projects are independent. The batch is a database row (see the durable train above). One database-change
  approval and one GitHub approval cover the batch, because there is one deploy.

- **The task number shows on GitHub.** PR titles are `OpenPocket #n: title`
  (`tasktitle.ts`, never doubled), commit subjects start the same way (the
  workflow tells the session), a batch's final merge subject lists every
  number, and `run-name:` in `deploy.yml` and the app template reads the PR
  title or commit message. Re-sync adds the run-name to an app's deploy.yml
  if it has none and prefixes its open PRs.
- **No server to deploy to is not a dead end.** A task whose project has no preview
  workflow (`projects.has_preview` false) or whose PR changes only docs/notes is Ready
  for you once checks pass, with Deploy to prod like any other. Its "preview" is
  `task.reviewUrl`, the PR's files view; the summary says "Nothing to deploy to a
  server". This replaced the "Findings ready" stage and the per-project docs
  workaround as the default path (`appPaths` still decides `codeChanged`).
- **Every change has one of four types**, decided by OpenPocket for all projects
  (`changetype.ts`, stored in `tasks.change_type` / `change_also`, set by `refresh` from
  the PR's files). Riskiest wins: database > app > pipeline > repo-only; the lesser parts
  show as "Also updated the README." App/database: "Try the preview", "Deploy to prod"
  (database adds the existing approval). Repo-only (docs, licence, nothing runs) and
  pipeline (workflows, Dockerfile, deploy config): no preview, "Review changes" link to the
  PR files, button "Merge to main", never the word deploy; pipeline adds a warning that it
  changes how deploys run. Both are Ready for you once checks pass. `projects.app_paths`
  still marks docs that are the app.
- **Links open where the change is** (`deeplink.ts`). App changes: the preview URL plus
  the route the session reports as a last line `OpenPocket-Preview-Path: /route` in its final
  message (`tasks.preview_path`, same-site paths only, applied in the task mapping; the
  workflow prompt asks for it). Repo-only and pipeline changes: `tasks.review_url`, the most
  relevant changed file on the branch (README first) at its first changed lines
  (`?plain=1#L..` for markdown), set by `refresh`. Plain preview URL or the PR files view
  only when nothing more specific is known.
- **Links never load a stale build.** Every preview and review link carries `v=<rev>`
  (`cacheBust`, `deeplink.ts`); `tasks.link_rev` changes on each preview report and run end,
  so the browser fetches the new page. OpenPocket's own `index.html` is served `no-cache`. Apps'
  hosting is theirs: the rev is the only lever OpenPocket has there.
- **Session notes lead the summary.** The workflow asks for `OpenPocket-Todo: <sentence>` lines at the
  end of the final answer; `parseAgentNote` stores them in `tasks.agent_note` (latest run) and
  `plainSummary` puts them first in "What you need to do".
- **Outside-the-browser steps are in the summary.** The workflow also asks for `OpenPocket-Step:` lines
  (commands in backticks) and one `OpenPocket-Safe:` line; `parseAgentSteps`/`parseAgentSafe` store them in
  `tasks.agent_steps` / `agent_safe`. "What you need to do" shows numbered steps, each command with a
  copy button, and says whether merging is safe (the session's line, else by change type) before the button.
- **Never Ready for you without a link.** An open PR with no preview URL is
  "No preview yet" (`nopreview`, `status.ts`), never `ready`: it says why and
  what to do, with the PR and changed render files as fallback (`previewlink.ts`).
  `projects.preview_kind`: `cloudrun` (default; the app reports the URL to
  `/hooks/preview`), `firebase` (OpenPocket reads the channel URL from the PR's
  comments) or `static` (`templates/static-preview.yml` publishes to a
  per-PR path). `deploy_to_prod` says when there was no preview.
- **Merged is not Live.** After `deploy_to_prod` merges, the task is "Deploying
  to prod" (`tasks.prod_state`: deploying, approval, schema, failed, live).
  Live only when the app's `deploy.yml` run for the merge commit SHA finished
  successfully. Two sources, same `setProdState`: the `/hooks/deploy` report,
  and `reconcileProd`, which the sweep runs for every merged task that is not
  live and which reads GitHub's runs (a `waiting` run is the Environment
  approval: pill links to the run, ntfy says it needs approving). A finished
  run while a database change waits is the pause, not a result. Runs are
  matched on the SHA (`proddeploy.ts`); a re-run after a manual step or a
  database approval counts only if started after the restart.
- **Prod also waits for GitHub approval, for every project.** Per-project
  `prod_approval`: `github_approval` (default, existing and new) means the
  app's prod deploy job uses the Environment `production` with the owner as
  required reviewer; `voice_confirm` is the per-project opt-out. The
  `deploy_to_prod` reply says the deploy is waiting for approval. OpenPocket's own
  `deploy.yml` and `templates/deploy-cloudrun.yml` both carry the gate.
- **Enhanced security, per project (default off).** Off: the deploy code is in
  the tool reply and the assistant reads it out. On: the code goes only to
  the owner's phone through ntfy (title `#n Project: Code: ####`),
  never into a tool result, log or history. MCP can switch it on
  (`enable_enhanced_security`) but never off; off is the web Projects page
  behind a confirm. Changes land in the activity feed. Every ntfy title is
  built by `formatTitle` in `notify.ts`: `#n Task title: status`.
- **Cost guards on deploys.** Cloud Run min instances 0, Artifact Registry
  keeps 5 images (`deploy:ci-setup`), one deploy per environment at a time,
  `*.md`-only pushes deploy nothing, PR previews of apps are deleted on close.
  Previews never use prod data.
- **Database changes need a spoken approval on prod**, and on staging when
  they lose data. The app's pipeline stops, reports the plan to
  `/hooks/deploy` (kept in `schema_waits`), and `approve_database_change`
  re-dispatches it with the plan's hash, which it checks before applying.
  The web app can approve too (`Approve database change`, `SchemaSheet`, `/tasks/:id/schema*`): the
  sheet shows what the change does and whether it loses data, then the same single-use,
  5-minute code (`codes.ts`): shown in the sheet with enhanced security off, sent only to the phone
  with it on. The history round records who approved and when. `tasks.schemaWait` marks the wait.
- **OpenPocket's own PRs get one preview each**, `viber-preview-<task number>`,
  with its own database `viber_preview_<n>` on the viber-staging Neon server,
  reseeded with fake data per deploy (`seed.ts`) and dropped with the service
  when the PR closes. `OPENPOCKET_ENV=preview` blocks all GitHub access and
  notifications.
- **OpenPocket's test copies only read GitHub.** `OPENPOCKET_ENV` other than
  `production` makes every GitHub write throw, so staging and viber-staging
  OpenPocket can't re-point app repos at themselves or start real runs.
- **Previews get a one-tap test login.** One fixed test user per app,
  never one per preview; credentials shown on the login screen only when the
  build is a preview AND `PREVIEW_TEST_PASSWORD` is set (`previewlogin.ts`,
  tested off for every other environment). Onboarding sets that repo secret
  (derived from `ENCRYPTION_KEY` per repo, never stored) and writes the rules
  into the app's CLAUDE.md. `enable_preview_login` rolls it out to existing
  apps with one task each; OpenPocket itself gets it through
  `viber-preview-test-password`, mounted by `deploy.sh` for previews only.
  Preview URLs stay unique per preview.
- **Two fix stages, named by who fixes.** "Send back to fix" (id `fixing`):
  OpenPocket's coding session can fix it. "Fix on the computer" (id `manual`):
  only the owner can. The task list shows them with different colours and icons.
- **"Fix on the computer" is its own stage**, not Failed. An app's
  deploy reports a step only the owner can do (permission denied, an
  owner-only script) with a `::openpocket-manual::` log line or a `manual` field on
  `/hooks/deploy` (`manual.ts`); onboarding writes the rule into each app's
  CLAUDE.md. OpenPocket stores it on the task, shows a ready-to-paste Claude Code
  prompt (web copy button, `task_status`, `task_details`) and never suggests
  sending it back to fix. "Done, re-run deploy" (web, `manual_step_done`)
  clears it and re-dispatches `deploy.yml`. Apps that don't emit the marker
  behave as before.
  Its exact commands (from the report's `commands`, or the failed log's
  "Owner, once per project:" lines, also for tasks stuck before this existed) show on
  the task page as a copyable block and come back from `task_status` and `list_tasks`.
- **Failures say why.** `tasks.failure` (`failure.ts`): failing step, key error
  line, category (code bug, owner action, merge conflict, infrastructure or
  cancelled, unknown) and run link, read from the failed job log by `refresh`
  or from the deploy report. Owner-action failures become "Fix on the
  computer", never "Send back to fix". The same step and error again after a
  follow-up that changed nothing is flagged "Same failure again, sending it
  back won't help". Follow-up briefs start with the last step and error.
  `/hooks/deploy` accepts `outcome: needs_manual` (with `manual`, and `branch`
  for previews) and names the bad field in a 400.
- **A real production app is out of this for now.** Real users: its
  pipelines get done later, deliberately.
- **Secrets** live in Secret Manager and repo Actions secrets, never in the
  database or the browser. The MCP URL carries its secret in the path, the hooks use
  a bearer secret that onboarding copies into each repo. OAuth for the connector can replace the path
  secret later.
- **Branches are `feat/<feature>`**, one per task, named from the title.
- **Adding an app needs one manual step:** ticking the repo on the GitHub
  token. That was chosen over an all-repos token.

## Commands

```bash
npm run api        # API on :8080 (reads ../../.env)
npm run web        # Vite on :5180, proxies /api
npm run typecheck
npm run build
npm run deploy        # by hand, emergencies only; GitHub deploys on push
                      # deploy:init, deploy:secrets, deploy:envs, deploy:ci-setup: one-time setup
npm test              # api tests
npm run ui:check      # builds, runs a seeded preview, checks Tasks/History in Chromium at phone and desktop width, light and dark, and writes docs/screenshots/ (needs local Postgres, see scripts/ui-check.mjs); runs in the CI check job
```

## Sessions started by OpenPocket

When the prompt says it comes from OpenPocket, the owner is away from their computer and
will review through a preview link, so these rules replace any local ones
about waiting for them before committing:

- You are already on the task's `feat/` branch. Commit your work there.
  Don't push, open a pull request or merge: the workflow does that.
- Don't run the app or start servers. Do run the repo's checks (typecheck,
  tests, build) before your last commit, and fix what they find.
- Never deploy, never touch production, and never change a deployed
  database.
- To post on the PR use `gh pr comment <number> --body-file f.md`, to edit its
  description `gh pr edit <number> --body-file f.md` (the workflow has
  `pull-requests: write` and `issues: write`, and `GH_TOKEN` is set). There is no PR
  during the first run: OpenPocket opens it afterwards. Your final message is kept as the
  run's "Final answer" (`task_rounds.final_answer`, up to 8,000 characters).
- If the brief is unclear or would break a rule in this file, change nothing
  and explain why in the pull request description.
<!-- openpocket:end -->
- **Send back after** (`deployafter.ts`, `tasks.send_after`, MCP `continue_task` `after`, `cancel_send_after`, web: the
  send-back box's "Send after other tasks are live…"). The follow-up text is stored on the task, which waits in
  `awaiting` ("Follow-up waits for #302", cancellable) until every listed task is Live; then `checkSendAfter`
  claims it once and sends it on the task's own branch. A listed task that fails, is closed, bounced from prod or
  archived sends nothing: the task returns to its previous stage (Needs action) with a plain note and a notification.
- **Failures offer the honest next step** (#470, `lifecycle.ts` `failureSteps`, status keys `diagnose` / `redeploy`). Cause unknown: "Find out what failed"
  (`find-out`, reads the run, never Send back). Failure in the prod deploy: "Retry deploy" (`rerun-failed`) and "Deploy after another task" (`goes-live`,
  `goes_live_with`). "Send back to fix" only for the task's own code, checks or conflicts. Every agent tool for these has a web button.
  A known cause is what failed (the failing test, assertion or compile error, `knownCause` in `failure.ts`), never only the step: it is the
  status line and What happened, said once with a quiet "Log ↗", and the button is Send back to fix (the cause goes into the brief). Unknown:
  "Find out what failed" (`findOutWhatFailed`, #527) reads the log again (GitHub, or the machine's stored run log) and, if that names no cause,
  starts an investigate-only run (`startInvestigation`, `failure.investigating`, "Agent is investigating…") that changes no code and ends
  with `OpenPocket-Cause:`; `investigationFinished` stores it (`failure.cause`, `diagnosed`) and the button becomes Send back to fix. The chip
  only says "Failed"; no raw log lines or run URLs on the card. The key error line (`errorRank` / `keyError`,
  `details.ts`) skips Node deprecation warnings and other noise and prefers Playwright, test and compiler lines over "failed (N)" and exit codes.

<!-- openpocket:start -->
## Sessions started by OpenPocket

When the prompt says it comes from OpenPocket, the owner is away from the computer and
will review through a preview link, so these rules replace any local ones
about waiting for them before committing:

- You are already on the task's `feat/` branch. Commit your work there.
  Don't push, open a pull request or merge: the workflow does that.
- Don't run the app or start servers. Do run the repo's checks (typecheck,
  tests, build) before your last commit, and fix what they find.
- Never deploy, never touch production, and never change a deployed
  database.
- Never write the owner's name, email or real project names in code, tests, docs or comments; use neutral
  placeholders ('Alex', 'the owner'). Before committing a change that adds or edits test files, run
  `cd apps/api && npx tsx --test src/scrub.test.ts`.
- You can post to the pull request with `gh` (the workflow allows pull-requests
  and issues write): `gh pr comment <number> --body-file notes.md` to add a
  comment, `gh pr edit <number> --body-file body.md` to change its description.
  Find the number with `gh pr view --json number`. Before the first run ends there
  is no PR yet (OpenPocket opens it), so use `openpocket-pr.md` then. Your final message is
  stored by OpenPocket as the task's "Final answer", so answer questions there too.
- If the brief is unclear or would break a rule in this file, change nothing
  and explain why in the pull request description.

## Preview test login

Every preview build offers a one-tap sign-in as a shared test user, so the
reviewer never types credentials on a throwaway URL. When you touch login,
auth or seed data, keep these rules:

- **Preview only.** Show the credentials (prefilled, or a "Sign in as test
  user" button) only when the app runs as a preview (`APP_ENV=preview` or
  the equivalent) AND the secret `PREVIEW_TEST_PASSWORD` is set. Decide it
  on the server, or in a build flag that production builds cannot set. Never
  derive it from the URL or a query parameter. It must be off in staging and
  production, and a test must prove that.
- **The real login still runs.** The button fills in or submits the normal
  form. Do not add a bypass, a magic token or a second auth path.
- **One fixed user, never one per preview.** Email `preview-test@openpocket.invalid`,
  password from `PREVIEW_TEST_PASSWORD`. Create it in the preview seed, not
  at runtime, and never in production or staging.
- **Never in code.** The password is the repo Actions secret
  `PREVIEW_TEST_PASSWORD`, which OpenPocket manages. The preview deploy passes
  it to the preview service as an environment variable; do not commit it,
  log it, or add it to a non-preview deploy.
- **Marked as a test account.** Give the user an `is_test` flag (or claim)
  and leave it out of analytics, metrics, user counts and exports.
- **Only its own sample data.** The test user sees only seeded fake data in
  the preview database, never real user data, never prod or staging data.
  Where an app holds personal, health or billing data, scope every query by
  the user so the test user cannot see anyone else's rows.

## Screenshots for visual changes

When a task changes something you look at in a browser, the owner reviews it from screenshots first. Rules:

- Required whenever the requested change is visual: screenshots of the specific screens and states the task changed. Run the project's screenshot command for the pages the change touched (all if unsure). Skip them for non-visual tasks (docs, licence, workflows, deploy config, backend only).
- When the change adds a screen or a state, add it to `pages` in `.openpocket/screenshots.json` in the same commit.
- Screenshots are taken only from the app running locally on fake seeded data and the test login, never a real account or real personal or financial data. If you can't, say so and capture nothing.
- The contract is `.openpocket/screenshots.json`: `command` (the repo's Playwright script), `viewports` (phone, desktop), `themes` (light, dark; all four combinations by default), `pages` (`name`, `path`, optional `states`).
- Name images `<page>-<state>-<viewport>-<theme>.png` (no state: `<page>-<viewport>-<theme>.png`). Freeze animations and the clock so captures are stable.
- Never commit the PNGs, not on the task branch and not on main: write them outside the repo (for example `$RUNNER_TEMP/openpocket-screenshots/`). OpenPocket stores them in a bucket with an expiry.
- If the file or the script is missing, capture what you can with plain Playwright using the same names and say so in the final answer.
- CAD projects are different: they commit renders and a GLB, as their brief says.

## Steps only the owner can do

OpenPocket has a stage "Do it" for failures that no coding
session can fix. When a script or pipeline step fails because it needs owner
or human action (permission denied, a missing IAM role, a secret only the
owner can set, a one-time owner-only setup script), print one line before it
exits, so OpenPocket doesn't offer "Send back to fix" for it:

`::openpocket-manual::{"reason":"...","action":"...","commands":["..."],"verify":"..."}`

- `reason`: why it stopped, one plain sentence ("the deploy account lacks storage.buckets.create").
- `action`: the exact thing to do, who must do it and where.
- `commands`: what to run, in order (empty if it is a console step).
- `prerequisites` (optional): what must be set up first, e.g. `gcloud auth login`
  and `gcloud config set project <id>` for a GCP step.
- `verify`: how to tell it worked.

Text fields (`reason`, `action`, `verify`) and lists (`commands`,
`prerequisites`) each accept either a string or an array of strings; arrays
are shown one item per line.

Never write a vague "run X as owner" in a pull request or a summary. If a task
can't continue without the owner doing something by hand, use this marker (or the
`manual` field of the deploy report) so OpenPocket shows the full request: the
workspace to open, the branch to be on, the prerequisites and a prompt for
Claude Code. Say in `action` on which branch the script lives.

The deploy report works the same way. In the step "Tell OpenPocket how the deploy
went", POST to `$OPENPOCKET_URL/hooks/deploy` with the bearer secret:

```json
{"repo":"owner/name","env":"staging","sha":"<commit>","branch":"<branch>","outcome":"needs_manual",
 "runUrl":"<run page>","manual":{"reason":"...","action":"...","commands":["..."],"verify":"..."}}
```

- `outcome` is `deployed`, `failed` or `needs_manual` (an owner step; send `manual` with it).
- `env` is `staging` or `prod`; for a PR preview send `preview` and the `branch`.
- `plan`, `planHash`, `manual` and `log` may be left out or null. Too-long text is cut.
- A rejected report answers 400 with the bad fields named.

A coding session that finishes with something only the owner can do (add a secret,
run a one-time script) lists it in its final answer, one per line, so the task
shows under "Do it" until the owner taps Done:

`OpenPocket-Manual: <one short step, commands in backticks>`
`OpenPocket-Secret: <NAME of a repo secret that is missing>`

Only list steps the merge and deploy need. Do not ask for a step merging does not need (trying it on a
device, a job for a server that is not live yet): put it in the pull request description instead.

Every step you list blocks the task until the owner taps Done.

Plain text after the marker works too and becomes the reason. Use it only
for steps a person must do by hand, never for ordinary errors or test
failures. The deploy pipeline sends the log with its report to OpenPocket.

### Drafts from sketches

A `drafts/<id>-<slug>/` folder holds a sketch the owner kept (source, renders, `SKETCH.md`). It lives on a
`drafts/*` branch that deploys nowhere. When a task starts from one:

- Read `SKETCH.md` first: what was asked, which version, assumptions (such as constants copied into a CAD script).
- Integrate the draft into the real code, wire it into shared files and add tests. Don't ship the draft as it is.
- Delete the `drafts/<id>-<slug>/` folder in your commits, so it never reaches the default branch.
- Never create `drafts/*` branches or folders yourself; OpenPocket does.

### Diagnosis tasks

When the brief says `OpenPocket-Task-Type: diagnosis`, find out what is wrong and change nothing:

- Read only: code, `git log`, GitHub runs (`gh run list`, `gh run view --log`) and logs through `$DIAG_LOGS` (or `scripts/diag-logs.sh`). It reads GitHub runs, Google Cloud / Cloud Run logs and Vercel logs, never writes, and says "NOT AVAILABLE" when a source is not set up. No live data.
- Write only `docs/diagnoses/<task number>-<slug>/` (`findings.md` and files beside it). Any other changed file fails the run ("Diagnosis changed app files") and nothing is pushed.
- Never deploy, merge, close, re-run or edit app code, config, workflows or data. Suggest fixes, never make them.
- `findings.md` has the sections Summary (two plain sentences), Timeline, Root cause (ending with `Confidence: confirmed|likely|guess`), Could not confirm, Suggested fixes (numbered, `(size: small, risk: low, kind: preview)`), Ruled out. Redact secrets and personal data.
- Merging a diagnosis keeps the document on main; nothing deploys.

### Project memory

`.openpocket/memory.md` is the project's curated map (architecture, glossary, gotchas, file index). Read it first.

- Only a memory refresh task (brief says `OpenPocket-Task-Type: memory`) may change it, and it may write only `.openpocket/memory.md` and `.openpocket/memory/`. Any other changed file fails the run ("Memory task changed app files") and nothing is pushed.
- Any other task never edits it. If it was wrong or missing something, add one line `OpenPocket-Memory: <what is wrong>` to your final answer.
- Keep it under about 4,000 tokens; mark each item that points at a file with `source: <repo path>`; never put secrets or an earlier task's conversation in it.


## Telling OpenPocket about previews and deploys

OpenPocket learns a preview is ready, and that a production deploy finished, only
from steps in the app's own workflows. Both use the repo secrets `OPENPOCKET_URL`
and `OPENPOCKET_HOOK_SECRET`. Use a plain inline `curl` step, as below. Do not
use `uses: <repo>/.github/actions/report`: GitHub shares a private repo's actions only
with other private repos, so it fails at setup in public repos and in anyone else's.
The step skips when the secrets are unset and never fails the job:

```yaml
# after the preview deploy
- name: Report preview to OpenPocket
  env:
    OPENPOCKET_URL: ${{ secrets.OPENPOCKET_URL }}
    OPENPOCKET_HOOK_SECRET: ${{ secrets.OPENPOCKET_HOOK_SECRET }}
    BRANCH: ${{ github.head_ref || github.ref_name }}
  run: |
    [ -n "$OPENPOCKET_URL" ] && [ -n "$OPENPOCKET_HOOK_SECRET" ] || { echo "OpenPocket secrets not set; skipping."; exit 0; }
    jq -n --arg repo "${{ github.repository }}" --arg branch "$BRANCH" --arg url "<preview url>" --arg sha "${{ github.event.pull_request.head.sha || github.sha }}" '{repo:$repo,branch:$branch,url:$url,sha:$sha}' |
      curl -sS --retry 3 --retry-all-errors --connect-timeout 5 -m 20 -X POST "$OPENPOCKET_URL/hooks/preview" -H "Authorization: Bearer $OPENPOCKET_HOOK_SECRET" \
        -H "Content-Type: application/json" --data-binary @- || echo "::warning::Could not tell OpenPocket the preview is ready. Re-run this job to send it again."
# after the production deploy, on success and on failure
- name: Report deploy to OpenPocket
  if: always()
  env:
    OPENPOCKET_URL: ${{ secrets.OPENPOCKET_URL }}
    OPENPOCKET_HOOK_SECRET: ${{ secrets.OPENPOCKET_HOOK_SECRET }}
    OUTCOME: ${{ job.status == 'success' && 'deployed' || 'failed' }}
  run: |
    [ -n "$OPENPOCKET_URL" ] && [ -n "$OPENPOCKET_HOOK_SECRET" ] || { echo "OpenPocket secrets not set; skipping."; exit 0; }
    jq -n --arg repo "${{ github.repository }}" --arg sha "${{ github.sha }}" --arg outcome "$OUTCOME" \
      --arg run "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}" \
      '{repo:$repo,env:"prod",sha:$sha,outcome:$outcome,runUrl:$run}' |
      curl -sS -X POST "$OPENPOCKET_URL/hooks/deploy" -H "Authorization: Bearer $OPENPOCKET_HOOK_SECRET" \
        -H "Content-Type: application/json" --data-binary @- || true
```

The calls themselves, header `Authorization: Bearer $OPENPOCKET_HOOK_SECRET`, JSON body:

```sh
# preview ready (branch = the PR's head branch, sha = the commit the preview was built from; a preview task
# is Ready only when its preview is from the PR's latest commit)
curl -sS -X POST "$OPENPOCKET_URL/hooks/preview" -H "Authorization: Bearer $OPENPOCKET_HOOK_SECRET" \
  -H "Content-Type: application/json" -d '{"repo":"owner/name","branch":"feat/x","url":"https://...","sha":"<head sha>"}'
# production deploy result: outcome is deployed or failed, sha the deployed commit
curl -sS -X POST "$OPENPOCKET_URL/hooks/deploy" -H "Authorization: Bearer $OPENPOCKET_HOOK_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"repo":"owner/name","env":"prod","sha":"<sha>","outcome":"deployed","runUrl":"<run page>"}'
```

A workflow that deploys to production without the deploy report leaves its
tasks stuck on "Going live". Add the step when you touch that workflow.
<!-- openpocket:end -->
