# Machines

Where a coding run happens. GitHub Actions is always there. Your own computer can be added as a second place; it pulls jobs from OpenPocket, so no ports are opened.

## Add a machine (Machines page)
1. Machines, "Add machine", give it a name.
2. On that computer run the one command shown, for example `npx -y https://your.openpocket/agent.tgz pair --url https://your.openpocket --code ABCDE-12345`. The pairing code works once, for 15 minutes.
3. Everything else (capacity, login, allowed projects, app/simulator/browser) is set on the page.

What the install needs: Node.js 22 or newer, `git` with access to your repos (a credential helper, `gh auth login` or an ssh key), and Claude Code signed in (`claude login`) for the subscription, or `ANTHROPIC_API_KEY` in the agent's environment when the page says "API key". Nothing else: the command runs the agent from your OpenPocket itself (`/agent.tgz`, built with the app, one file, no packages, nothing from the npm registry; the older `curl .../runner/install.sh | sh -s -- <code>` still works), pairs it, and sets it to start by itself at login (systemd user service on Linux, launchd on macOS; elsewhere it runs in the window). It reports each heartbeat whether it ran on subscription or API key.

Self-hosted or cloud OpenPocket: same agent, only the URL in the command differs.

## What the agent does with a task
- Keeps one bare mirror per project (`~/.openpocket/mirrors`) and one git worktree per task (`~/.openpocket/work/<project>/<task>`). Your own working folders are never touched.
- Keeps a warm `node_modules` snapshot per project, rebuilt only when the lockfile changes.
- Runs Claude Code headless with the brief, the machine's own Claude login and git credentials, reporting progress per tool call.
- Merges the default branch in first, and again after the session with the shared script (`syncscript.ts`): the GitHub workflow and the agent run the same file, served to the agent at `GET /runner/sync-script`. What the script cannot fix mechanically is left for a person on a machine (the AI hand-off still exists only on GitHub).
- Pushes the task's `feat/` branch; OpenPocket opens the PR as before.

## Watching a run (OP #528)
- **In OpenPocket.** As soon as the machine takes the job, the task shows as running with the machine's name, when it started and the current phase (Get the code, Install dependencies, Run Claude Code, Sync with main, Push the branch, Build the preview). Every In progress task has a chip saying where it runs ("GitHub" or the machine's name). "Live log" on the task (or `/run-log?task=<id>&job=<job>`) shows the run log as it is written: what Claude Code says, the commands it runs and their output, install and sync output. The log stays readable after the run (newest 512 KB, 30 days) and "Find out what failed" reads it for the failing phase and error line. The Machines page lists what runs on each machine now, with links to the task and its log.
- **On the machine itself.** In Terminal:
  - `node ~/.openpocket/agent.mjs status`: paired as what, what runs now (job, task, phase, log path, live link) and the last few runs.
  - `node ~/.openpocket/agent.mjs logs --follow` (or `-f`): prints the newest run's log and follows it until the run ends. `logs <job>` prints one run's log; `logs --task <id>` the run of that task. Ctrl-C stops watching, not the run.
  - Files: each run's log is `~/.openpocket/runs/<job>/run.log` (the same text as the Live log), what runs now is `~/.openpocket/runs/current.json`, the agent's own log is `~/.openpocket/agent.log`.

## Keep available
Each machine has a **Keep available** switch on the Machines page, off by default. Only you switch it on.
- **On:** the agent keeps the computer awake (macOS `caffeinate -i -m -s -w <agent pid>`, so the hold ends with the agent; Linux `systemd-inhibit`) so it can always pick up jobs, and does not touch the screen: the display turns off and locks by the Mac's own settings (System Settings, Lock Screen), never because of the agent. Before agent 1.9.3 it ran `pmset displaysleepnow` each time a hold started, which blanked and locked the screen at random, also while you were typing or on a call. The machine card says "Being kept available" once the agent confirms it, or why it can't (for example on Windows, where this isn't done yet).
- **Off:** the agent keeps the machine awake only while it runs a job, then lets it sleep as usual.
- A sleeping Mac cannot be woken from the cloud: OpenPocket reaches the agent only when it pulls. If the machine sleeps, jobs wait up to a minute and then go to the next machine (or wait, per project). Closing a MacBook lid still sleeps it unless it is on power with an external display, so keep a MacBook plugged in; `caffeinate -s` only holds while on power. The agent reads the power source and the lid each heartbeat; on battery or with the lid closed the machine card says "This Mac will sleep when the lid closes or on battery." A leftover `caffeinate` from an agent that crashed is stopped at the next start.
- **After a sleep** (agent 1.9.2): every call to OpenPocket times out (30 s, the job poll 35 s). A timer that fires 30 s or more late counts as a wake: the agent drops the waiting call, beats at once and renews its leases. A stopped or lost run stops the whole process group (bash, npm, node), not only `claude`. Coding worktrees (with their `node_modules`) unused for 7 days and run folders older than 14 days are removed; a follow-up makes the worktree again from the pushed branch.

## Surviving restarts (nobody at the machine)
The one-time install (`npx -y <url>/agent.tgz pair ...`) registers the agent with the system's service manager, so it starts on boot, restarts itself if it crashes (`KeepAlive` / `Restart=always`) and reconnects to OpenPocket on its own. It remembers the last settings from the Machines page (`~/.openpocket/settings.json`), so **Keep available** is applied again at start, before the network is even up.
- **Linux:** a systemd user unit with `loginctl enable-linger`, so it starts at boot without a login. Check with `systemctl --user status openpocket-agent`.
- **macOS:** a LaunchAgent (`~/Library/LaunchAgents/com.openpocket.agent.plist`) that starts when the user logs in. Log: `~/.openpocket/agent.log`.
- **Start after a power failure (Mac):** tick "Start after power failure" on the machine card. The agent runs `sudo -n pmset -a autorestart 1`; if sudo asks for a password the card shows the one command to run once in Terminal: `sudo pmset -a autorestart 1`. (Linux/PC: set "restore on AC power loss" in the BIOS.)
- **Last restarted** on the card shows when the machine booted, when the agent started and how it starts.

### FileVault and the login screen (macOS caveat)
With FileVault on, a Mac that reboots stops at the pre-boot login screen until someone types the password, and a LaunchAgent only runs after a login. Nothing, the agent included, can run before that. Options:
1. **Automatic login** (System Settings > Users & Groups). macOS does not allow it while FileVault is on, so this means turning FileVault off. Fine for a machine that sits in a locked room; weigh it against disk encryption.
2. **LaunchDaemon:** `sudo node ~/.openpocket/agent.mjs install-service --daemon` installs the agent in `/Library/LaunchDaemons` running as your user. It starts at boot without a login, but only once the disk is unlocked: with FileVault on the Mac still waits at the pre-boot screen after a reboot (the daemon helps after a power failure only when FileVault is off or the machine is on "authenticated restart"). Some things that need the login session (the keychain, GUI simulators) are not available to a daemon, so the Claude login and git credentials must work without a signed-in desktop; test it once before you travel.
3. **Ask someone to log in** after a reboot. With the LaunchAgent that is all it takes.
So for a Mac you cannot reach: FileVault off plus automatic login (or the daemon) plus "Start after power failure", or accept that a reboot needs one person to type the password.

## Live preview (Cloudflare Tunnel)
Tick "The app" for a machine. The agent downloads `cloudflared` itself, starts the task's dev server in its worktree (`dev` or `start` script, hot reload works) and opens a tunnel to a small proxy on `127.0.0.1`. The task shows a **Live preview** button only while the tunnel and that task's dev server are up; otherwise it is disabled with the reason.
- **Stable hostname:** set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` and `TUNNEL_DOMAIN` on OpenPocket (see `.env.example`). OpenPocket then makes one tunnel and DNS name per machine and gives the agent only its run token. Without them the agent uses a temporary `trycloudflare.com` address, which changes when the tunnel restarts.
- **Setting them durably (production):** `scripts/deploy.sh` replaces every server setting on each deploy, so the values must live where the deploy reads them, never only in the Cloud Run console. Owner steps, once:
  1. In Cloudflare, have the preview domain (`openpocket.cloud`) active on your account, DNS by Cloudflare.
  2. Create an API token with "Account > Cloudflare Tunnel > Edit" and "Zone > DNS > Edit", limited to that account and zone.
  3. Copy the account id and the zone id (the domain's Overview page, right column).
  4. Store the token as Secret Manager secret `<prefix>-cloudflare-api-token` (prefix follows `servicePrefix`), and give the deploy service account access to read its metadata and the runtime service account `secretAccessor`.
  5. Add GitHub repository variables on the OpenPocket repo: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, and optionally `TUNNEL_DOMAIN` (default `openpocket.cloud`).
  6. Merge to `main`. Only the production deploy passes them, and only when the secret and both ids exist (else a notice in the deploy log says what is missing). Staging and preview copies get nothing.
  7. Open Admin, Machines: the project line should show a link instead of "No link yet". Do not create tunnels or DNS names by hand.
- **Who can open it:** the button's link carries a 10-minute signed token tied to the machine and the task; the agent's proxy checks it, swaps it for an 8-hour cookie and refuses everything else. Only a signed-in OpenPocket user gets a link.
- The dev server of a task nobody opened for 2 hours stops.
- **Start script for any project (OP #597, agent 1.8.0).** A project says how its preview starts with `.openpocket/dev.sh` in the repo. The agent runs it with `bash` in the version's folder, and it wins over the `dev` / `start` scripts of `package.json`. It gets `PORT` and `HOST=127.0.0.1` (serve the app there), `OPENPOCKET_API_PORT` (a free port, `PORT + 2000`, for a second process), `OPENPOCKET_PREVIEW_TASK` and the version's settings (preview secrets, `APP_ENV=preview`, `DATABASE_URL` of its preview database). A project with neither file nor script fails with a plain reason. When a start fails, the last 100 KB of its output are kept in `~/.openpocket/preview/<owner__repo>/<task id>.log` (7 days, outside the project); the tail is the reason on the Machines page, for people who can manage machines. OpenPocket's own script serves the web app on `PORT` and the API on `OPENPOCKET_API_PORT` in preview mode (the web app's dev proxy reads `OPENPOCKET_API_PORT`).
- A project can build the shareable preview on the machine itself (saves Actions minutes) by putting `.openpocket/preview.sh` in the repo: it runs in the worktree after the push and prints the preview URL as its last line, which the agent reports like a preview workflow would. The project's GitHub preview workflow is not switched off yet.

## Rules
- A new machine sees no project. Adding one asks you to confirm that the machine will see the code and briefs.
- Each machine uses its own logins. OpenPocket never sends your Claude token to another machine.
- Projects stay on "Always GitHub" until you pick "Cheapest first" or "Fastest finish".
- A sleeping machine is waited for at most a minute, then the next machine takes the run ("Wait for it" can be chosen per project).
- If a machine disappears mid-run and nothing was pushed, the run moves once to the next machine (or GitHub) and starts again; otherwise the task shows Stuck with a plain reason and a **Run again** button. Queued follow-ups are kept either way. Details below.

## When a machine restarts or goes away (OP #532)
A restart of the computer or of the agent loses the jobs it was running. OpenPocket notices by itself, nobody has to click anything:
- **Agent start.** Every heartbeat carries the job ids the agent runs now, a fresh boot id per agent start and the agent's uptime. Right after a (re)start the list is empty, so every job OpenPocket had leased to that machine before the agent started is released on that first heartbeat. The start time is worked out on OpenPocket's clock (now minus the uptime), so a wrong clock on the machine does not matter.
- **Every heartbeat.** A job leased to the machine that is missing from 2 heartbeats in a row (about 30 s) is released.
- **Silent machine.** No heartbeat for a minute (asleep, off, offline; the same minute as the wake wait) releases its jobs on the next sweep. The lease itself is 60 s and the agent renews it every 20 s, so a job whose agent stops renewing is released within about two minutes at most.
- **What a release does.**
  - Nothing was pushed: the run moves once to the next machine, or GitHub, and starts again. History says so in one line, for example "Demo Mac restarted, run moved to GitHub".
  - Something was pushed (or it already moved once, or nothing else can take it): the task shows **Stuck** with the reason ("Demo Mac restarted during the run") and a **Run again** button, which starts the same instructions again wherever placement sends them.
  - Queued follow-ups stay queued in both cases and start after the moved run, or after Run again.
- **Stop and pause.** Stopping a task whose machine no longer runs the job (it left it out of its last heartbeat, missed one, or has been quiet for 45 s), or that the machine never took, is done at once: Paused, never "Paused (finishing up)". A task already stuck on "finishing up" is cleared the same way by the next heartbeat or by tapping Stop again, and any follow-up queued behind it starts straight away.
- A late report from a released job (the agent was slow, not gone) is refused, so it can't land on the run that replaced it; the agent's next lease renewal gets "the lease is gone" and it stops that run.
- Agents older than 1.2.0 send no job list; for them only the silent-machine and lease rules apply. Running agents update themselves within 30 minutes while idle.

## Agent protocol (`/runner`)
`POST /register` (code -> credential), `POST /heartbeat` (sends version, login mode, tunnel and dev-server state, and since 1.2.0 `jobs` (ids it runs now), `bootId` and `uptime` in seconds; answers with settings, jobs to stop and the tunnel grant), `GET /next` (long poll, one leased job, 60 s lease), `POST /jobs/:id/renew` (every 20 s; 409 once the job was released), `/progress`, `/result`, `/preview`, `/log` (`{ text, phase? }`, the next part of the run log, every ~2 s and at each phase), `GET /sync-script`. `GET /install.sh` and `/agent.mjs` are public.
The last two take the payloads of `/hooks/progress` and `/hooks/run`. Quick workaround without the agent: a GitHub self-hosted runner on the machine.

## Publishing the agent

There is no npm publish step. `npm run build` packs `apps/agent` into `apps/agent/dist/agent.tgz` (`scripts/build-agent.mjs`); the server serves it at `GET /agent.tgz` and the version at `GET /agent/version`, always the build that matches the running server. To release a new agent, bump `version` in `apps/agent/package.json` and `VERSION` in `openpocket-agent.mjs` (the build checks they match) and deploy. Running agents check `/agent/version` every 30 minutes (when idle, under the autostart service), download `/agent.tgz`, check its checksum and restart on the new file. `apps/api/src/agentinstall.test.ts` fails the build if the Machines page command does not install and start the agent.

## Fixed preview address and switcher (OP #552)

A machine that serves previews (Machines page) gives each served project one fixed address, `<project code>.<TUNNEL_DOMAIN>`, with a
dropdown of the versions that need a preview and the picked one in an iframe. Each version is its own address,
`t<task number>--<project code>.<TUNNEL_DOMAIN>`. Needs the Cloudflare settings and a domain of its own (see `.env.example`).

- Opening the address signs you in through OpenPocket (project viewer and above); the machine then keeps you in for 8 hours.
- Share a version with `?task=<number>&path=/route`.
- A version that is not running starts when you pick it ("about 40 seconds"); a failed one says why and has Try again.
- The shared preview data is Neon `preview-shared` (made from `preview-seed`, never from main); a database task has its own branch.
  After a database task goes Live, main's schema is applied to the shared data; one that loses data waits for approval.
  Reset it to the fake seed with `POST /api/projects/:id/reset-preview-data` `{ "confirm": true }`.
- `GET /api/projects/:id/preview-data` lists who opened which version.

## Preview database on the machine (OP #679, plan #675)

Every project gets a working preview database on a preview machine with no special setup. For each version, the first rule that applies wins (`previewDatabaseSource` in `apps/api/src/taskrules.ts`, the only place that chooses):

1. **none**: the project says it needs no database.
2. **neon**: Neon is connected for the project (as before).
3. **server**: `PREVIEW_DATABASE_URL` is set on the instance (as before).
4. **local**: the machine's own Postgres.

**What the agent does (1.9.0).** It finds Postgres (PATH, then Homebrew). It starts one throwaway server per machine in `~/.openpocket/pg` (127.0.0.1 only, started on demand) and makes one database per version (`op_<repo>_<task>`). It loads the schema, then runs the seed, then starts `.openpocket/dev.sh` with `DATABASE_URL`. The database is dropped when the version is evicted or the task ends. Databases of versions that no longer exist are dropped when the agent starts. The server stops after 2 hours of no use. A changed schema or seed (digest) makes the database again; a plain agent restart keeps it. The heartbeat reports `capabilities.postgres`. Without Postgres the version fails with "Postgres is not installed on <machine>. Install it once with: `brew install postgresql@16`". A `DATABASE_URL` from the agent's environment, a repo's `.env` or its secrets is never passed to a preview.

**The contract** (`.openpocket/project.json`):

```json
{ "database": { "engine": "postgres", "schema": "db/schema.sql", "seed": "npm run seed" } }
```

- Defaults: engine `postgres`, `schema` = `db/schema.sql` if the file exists, `seed` = none.
- `"database": false` says none. A project with no declaration and no `db/schema.sql` gets none.
- `DATABASE_URL` is always set when a database is declared, never half-set: it is ready, or the version does not start and says what is missing. A project that declares none gets no `DATABASE_URL`.
- The seed runs after the schema in the version's folder (after the dependencies are installed) with `DATABASE_URL` and `APP_ENV=preview`. It must be safe on an empty database, use fake data only and finish in 60 seconds. Its output is in the version's log. A project that makes its own tables on start declares no schema; the seed or the app fills the data.
- `"health"` (optional, default `/`): the path the agent asks before it calls a version warm (agent 1.9.1). Any answer below 500 is healthy. A version whose app does not answer stays starting, then fails with the log tail, instead of showing Ready over a blank page.
- GitHub and Cloud previews have no machine: their workflow is left alone and the card says "No preview database here, use the machine preview.". It never fails the task.

## Warm slots (OP #720, plan #710 part 1)

A coding run no longer gets a fresh folder per task. The agent (1.10.0) keeps **slots**: `~/.openpocket/slots/<repo>/<n>`, a worktree of the project's mirror with its dependencies installed, and one marker file `<n>.json` beside it.

- **Taking a slot.** The slot the task used last, else the least recently used free one, else a new one (a run never waits for a slot). Before the run it is reset: an unfinished merge is aborted, uncommitted work is committed to the task's branch (never thrown away), `git clean -fdx` removes build output but keeps `node_modules` and the project's `keepPaths`, then the task's branch is checked out.
- **Dependencies.** Installed again only when the hash of the lockfile (or the declared key files) differs from the one the slot was installed for. npm, pnpm and yarn are automatic. Any other stack declares it in `.openpocket/project.json`: `"warm": { "install": "uv sync", "keyFiles": ["uv.lock"], "keepPaths": [".venv"] }` (all three optional; keep installed paths in `.gitignore`).
- **Hand-back.** The slot is cleaned and detached so the branch is free. A dev server started for the task keeps its slot until it stops.
- **One budget.** Task and preview worktrees share one disk budget and one eviction order (`apps/api/src/slots.ts`, the agent carries the same rules; a test runs both on the same cases): ended, idle for the set days, over the project's slot limit, then least recently used while over the disk budget. Defaults: 2 slots per project, 20 GB per machine, 7 days idle. Edit them on the Machines page ("Warm slots"). Preview worktrees count against the budget but are still stopped and removed by the preview host's own rules.
- **Old folders.** `work/<repo>/<task>` from before slots are removed at start when nothing is lost (clean and contained in a branch on GitHub); the rest are kept and logged.
- **Placement.** Each heartbeat reports `load.warm[<owner/name>]` (slots, last use, dependencies current, bytes). `warmState` (fresh: used within a day with current dependencies; stale; cold) is read when placing a run, and `fastest_finish` ranks a machine with a fresh slot first. Cheapest first keeps its order.
- **A machine is a machine.** No distinction between your own and a colleague's, no restricted default, no first-time tap.

Not in this part: one session per feature (resume), project memory, change-sized checks, signed agent updates, the prerequisite check in `pair`.

## Feature sessions (agent 1.11.0, OP #721)

On an owner's own machine, all tasks of a feature share one Claude Code session. The job carries `featureId` and `session` (`mode` resume, fresh or compact, `id`, `seed`, `header`, `keep`), decided by `featuresession.ts`; the agent only obeys: `--resume <id>` for a resume, `/compact` first for a compact, the seed in the prompt for a fresh session, one header line (task, branch, base) for a resumed one. The result reports `session { id, contextTokens, resumed }`; OpenPocket keeps it in `feature_sessions` (a cache: deleting a row costs one cold start). Size is the only reset: compact at 120,000 context tokens, a fresh session at 170,000 (settings `session_soft_tokens`, `session_hard_tokens`). A resume the CLI refuses runs once more fresh, with the seed. A feature's session is per machine; another machine, or a second task of the feature running while the first holds the session, starts fresh (the second does not write its id back). GitHub runs never resume.

**Signed agent updates** (OP #724, agent 1.12.0; `docs/agent-signing.md`, `scripts/agent-sign.mjs`). The agent installs an update only with an Ed25519 signature from a key in `TRUSTED_KEYS`; the private key stays off the server. No key set up = no updates accepted.

## Preview Worker and route table (OP #798, plan #781)

Preview addresses go through one Cloudflare Worker on `*.<TUNNEL_DOMAIN>`, not straight to a machine's tunnel (setup and deploy: `docs/hosted-deployment.md`, "The preview Worker").
The address of a version is always `t<n>--<code>.<domain>` (task) or `f<n>--<code>.<domain>` (feature), computed from names (`previewaddress.ts`, never from a reported URL).
Behind it the table `preview_routes` (one row per version, written with `setRoute`, rules in `previewroute.ts`) says where it runs: a machine (its tunnel name, `runners.tunnel_hostname`) or any https origin
(Cloud Run, Vercel). The Worker asks `GET /preview-route?host=` (signed, cached 30 s), checks the `op_preview` cookie, adds `noindex` and `frame-ancestors`, rewrites `Location` and cookie `Domain`, and shows a
"starting" page when no target is up. It also serves the version switcher for every project, built from the same rows, so a project with only cloud previews has one too.

- **Targets (OP #799, plan #781 steps 4 and 5).** A machine is fetched at its one stable tunnel name (`m<id>-...`) with the original address in `X-Forwarded-Host`. There is no DNS record or tunnel ingress per address any more: each heartbeat writes the machine's listed versions as `preview_routes` rows (`syncMachineRoutes`), and a tunnel that still had the old wildcard ingress is put back to its single-name rule once. A cloud or Vercel preview is a route target too: `/hooks/preview` (and the Vercel read in `refresh`) goes through `previewReady`, which fills the version's route (`routeForReport`, provider found from the address by the registry `PROVIDERS` in `previewroute.ts`) and stores the fixed address as the task's link. A new hosting provider becomes a target by one entry in that registry, the same moment onboarding offers it. The preview toggle only rewrites the route (`moveRoute`). `deploy.sh` gives a preview the fixed address as `PUBLIC_URL` (the workflow asks `GET /hooks/preview-address` first); its `run.app` address stays internal. At start open tasks' stored `run.app` / `vercel.app` links are moved to the fixed address once (`rewriteStoredLinks`); an old pasted address works as long as its service exists. **Vercel deployment protection:** OpenPocket derives a per-project automation bypass secret (never stored), sets it on the Vercel project through the API, and the route answer carries it as `x-vercel-protection-bypass`, which the Worker adds to the fetch. The Worker script gets that one header line once; routes never need a redeploy. No Firebase.
- The signed link from `/api/projects/:id/preview-open` goes to the Worker (key derived from `ENCRYPTION_KEY`) for a project that has routes, and to the agent's proxy as before for one that has none.
- A hosting provider is a route target by being in `ROUTE_PROVIDERS` (machine, Cloud Run, Vercel today), the same list onboarding offers; nothing is added by hand.
