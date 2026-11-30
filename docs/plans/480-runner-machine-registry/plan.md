# Plan: Runner machine registry

- Task: #480
- Title: Runner machine registry
- Date: 2026-11-24
- Link: OpenPocket task 480

## Goal

OpenPocket manages the work. WHERE a coding run happens becomes a choice. Today every run is a GitHub Actions
workflow (`openpocket.yml`, dispatched by `service.dispatchRun`). The owner wants the same thing as pasting the brief
into Claude Code on his own machine, without sitting there, in an environment that matches his computer: warm repo,
dependencies installed, able to run the app, a simulator or a browser.

GitHub Actions stays, as one machine among others.

## What exists already

- `dispatchRun` sends the brief to the app's `openpocket.yml`; the workflow merges main into the branch, runs
  `claude-code-action` with the subscription OAuth token, posts progress to `/hooks/progress`, ends with `/hooks/run`.
  OpenPocket (not the workflow) opens the PR, so CI and previews still run on GitHub.
- Usage limits (#325, `usagelimits.ts`) already hold new runs when the Actions budget or money limit is reached
  (`RunsPausedError`, `holdForLimit`). A machine registry is the natural "cheaper place to run" answer to that.
- Task lifecycle and the sweep (`lifecycle.ts`, `stuck.ts`) already cope with "run dispatched, nothing came back"
  (10-minute net, then Stuck). A machine that falls asleep mid-run fits that path.
- Orgs and roles (#438, #434) give "who may use which machine" a place to live (org owner/admin, project members).
- Self-hosting (#431 in plan #434) is one instance, one org. The agent below must work for both without a fork.

## Model

### Machine
A row in a registry (`runners`), owned by an org, optionally by a user:

| Field | Meaning |
|---|---|
| `name`, `kind` | "Mac mini", `local_agent` or `github_actions` |
| `owner_user_id` | who it belongs to (null for the org's own / GitHub) |
| `status` | `online`, `busy`, `asleep` (no heartbeat), `offline`, `disabled` |
| `capacity` | parallel runs (Mac mini 1, GitHub effectively many) |
| `profile` | speed, cost, warm/cold start, can run app/simulator/browser, OS |
| `allowed_projects` | explicit list; empty means none, never "all" by default |
| `last_seen_at`, `agent_version` | from heartbeats |

GitHub Actions is a built-in machine of kind `github_actions` that always exists, is always `online`, has
parallel capacity and a money cost. Dispatching to it is exactly today's `dispatchRun`; nothing changes for projects
that never add a machine.

### Placement (the priority list)
Per project, an ordered list of machines plus a policy. To place a run:

1. Walk the list top to bottom.
2. Skip a machine that is disabled, not allowed for the project, or at capacity (busy).
3. If the machine is asleep or offline: apply the **asleep choice**, `wait` (hold the task, say "Waiting for Mac
   mini") or `fall_through` (go to the next). Project default, override per task (start/continue option).
4. First machine that can take it gets the run. If none can, the task waits with a plain reason
   (`tasks.wait_reason`, like the serial rules) or, if GitHub is on the list, GitHub takes it.

Simple presets generate the list, so most owners never edit it: **Cheapest first** (free machines, then GitHub),
**Fastest finish** (warm machines with free capacity, then GitHub; GitHub first when every warm machine is busy),
**Always GitHub** (today). The list can then be edited by hand.

Placement is a pure function (`placement.ts`: machines + project policy + task options -> machine or wait reason),
tested as a table, like `gates.ts` and `lifecycle.ts`. It is the only place that decides where a run goes.

### Machine profile and trade-off
Shown on the machine card and used by the presets. Example: Mac mini: fast, free, warm, one at a time, owner only.
GitHub Actions: costs minutes (read from billing, #325), cold start of 1 to 3 minutes, always available, parallel.
Cost for local machines is "free" by default; the owner may enter a cost per hour if they want it counted.

## Architecture

### The agent
A small program (Node, same language as the API, shipped as an npm package and a single-file build) installed on each
machine. It connects OUT to OpenPocket over HTTPS, so there are no open ports and it works behind home networks.
Like a GitHub self-hosted runner:

1. **Register**: the owner creates a machine in the web UI and gets a one-time enrollment token (short-lived,
   single use). `openpocket-agent register --url <server> --token <t>` exchanges it for a long-lived machine
   credential (stored as a SHA-256 hash on the server, like OAuth tokens in `oauthstore.ts`, revocable).
2. **Heartbeat** every ~15 s with free/busy, version, disk, load. No heartbeat for ~60 s = `asleep`/`offline`.
3. **Pull**: long-poll `GET /runner/next` (or a held connection) for a job. Pull, not push, so nothing is exposed.
   A job is leased (like `prod.batch` jobs): if the agent stops renewing it, the lease expires and the task goes
   through the existing stuck path.
4. **Run**: the agent prepares the workspace, runs Claude Code headless with the brief, streams progress events
   (same payload as `/hooks/progress`) and posts the final result (same payload as `/hooks/run`).
5. **Cancel/steer**: the next heartbeat response can say "stop" (for `stop_task`) or deliver a steer.

The same agent works for the cloud OpenPocket (agent points at the hosted server) and for self-hosted OpenPocket
(agent points at your own server, even on the same Mac mini). Only the URL differs.

### Where the code and secrets live
Only the task (brief), status and results travel to OpenPocket. The repo checkout, `node_modules` and the project's
own secrets stay on the machine. Git access uses the machine's own credentials (deploy key or the user's `gh` login),
so OpenPocket does not need to hand out repo tokens for these machines. The Claude subscription login is the one on
the machine, which also means the machine's owner's subscription pays, which matters for colleagues (see Q6).

### Workspace
Each machine keeps one bare mirror per project plus one `git worktree` per task (`~/.openpocket/work/<project>/<task>`),
never the user's working folder. Dependencies are installed in a warm per-project cache (install on first use, then
refresh when the lockfile changes), so a run starts in seconds. After the run the worktree is removed; the branch is
pushed by the agent as the task's `feat/` branch. Before the session the agent does the same "bring in the latest
default branch" step as the workflow, and the same sync-with-main and resolver steps afterwards, so results are the
same whichever machine ran the task. The shared steps in `openpocket.yml` move into a script the workflow and the
agent both call, so there is one copy (see the conflict strategy plans, mechanical resolver).

Running the app, a simulator or a browser happens on the machine (the owner's environment), but it is the machine
policy that allows it; the session rules in CLAUDE.md ("don't run the app") stay the default and the project can lift
them for machines that are allowed to.

### Results: PR, checks, previews
Unchanged: the agent pushes the branch and reports done; OpenPocket opens the PR (as today), so GitHub CI, the
`visual` gate and the PR preview run on GitHub whichever machine wrote the code. A local preview served from the machine is
out of scope for the first phases (a Mac mini is not reachable from outside); the PR preview is the way to look at it.
Deploy, the prod train, approvals and Live detection do not know or care where the code was written.

### How today's flow maps on
| Today | With machines |
|---|---|
| `dispatchRun` dispatches `openpocket.yml` | `dispatchRun` asks `placement` for a machine; GitHub machine = today's dispatch |
| Workflow steps (merge main, session, sync, resolver) | Shared script run by the workflow and by the agent |
| `/hooks/progress`, `/hooks/run` | Same payloads, sent by the agent with the machine credential |
| Stuck net | Lease expiry on the job feeds the same net |
| Usage limits hold runs | Limits apply to GitHub only; a free machine can still take runs when the budget is out |
| `task_rounds` | Gets a `machine_id` so History says where a round ran |

## Security and trust

- **Least privilege per machine.** A machine only receives jobs for projects in `allowed_projects`; a colleague's
  machine is attached to specific projects by an org owner/admin, never "all".
- **Repo access is the machine's own.** OpenPocket does not push GitHub tokens or project secrets to the agent by
  default. If a project needs secrets to run (env files), they are stored on the machine, by hand.
- **Colleague machines see the code of the projects they are allowed**, and run an AI session with their own
  credentials on it. That is the trust decision; it needs an explicit confirmation when the machine is added.
- **Result integrity.** The result is a branch and a PR: it goes through the same checks, approvals and review as
  any other work. A machine can never merge or deploy; the OpenPocket server does that.
- **Credential handling.** Enrollment tokens single-use and 15 minutes; machine credentials hashed, rotatable,
  revoked on disable; every agent call is authenticated and scoped to its own machine and leased jobs only.
- **Prompt exposure.** The brief and comments travel to the machine, so sensitive briefs on a colleague's
  machine are a visible fact: the placement list shows which machine will see the task.
- **Audit.** Register, enable/disable, allowed-project changes and each placement are logged (activity feed,
  `task_rounds.machine_id`).
- **Roles.** Org owner/admin add or remove machines and set allowed projects (`can(role, 'machine.manage')`);
  a user can add and remove a machine of their own for projects they already administer.
- **Not for `OPENPOCKET_ENV` test copies**: preview and staging instances of OpenPocket must never dispatch to real machines.

## Comparison with Replit's warm workspace

Replit keeps a long-lived container per project: the repo is cloned, dependencies installed and the dev server can
be started at once, so "start" is near-instant and the environment equals what the user sees. Lessons taken:

1. **Keep environments warm.** The per-project bare mirror and dependency cache on each machine is the same idea,
   and the main reason a Mac mini beats a 1 to 3 minute cold GitHub start.
2. **The environment is the product.** What runs the code should equal what the owner uses (toolchain versions,
   simulators), so a machine profile records the toolchain, and drift is shown.
3. **Where we differ.** Replit also hosts the app and serves a live URL. OpenPocket keeps deploys and previews on
   GitHub and Cloud Run; machines only write code and run checks. A hosted warm workspace could later be one
   more machine kind (cloud VM running the agent), which this model allows without change.

## Phased rollout

1. **Registry and placement, GitHub only.** Tables, built-in GitHub machine, `placement.ts`, project priority list
   and preset in settings (the #366 settings table). Behaviour identical to today. `machine_id` on rounds.
2. **Agent protocol on the server.** Enrollment, heartbeat, leased job pull, progress/result endpoints, cancel,
   all reusing the existing hook handlers. Fake-agent tests; no real agent yet.
3. **The agent, for the owner's own Mac.** Register, worktrees, warm cache, headless Claude Code, shared sync
   script. One project first. Asleep choice (wait or fall through).
4. **Web UI.** Machines page (status, profile, add machine with token, allowed projects), project priority list and
   preset, per-task override, "Ran on <machine>" in History and cards. MCP tools to match.
5. **Colleague machines.** Trust confirmation, per-project allow list, roles, audit, notifications to the machine's
   owner when it is offline and a task is waiting for it.
6. **Polish.** Cost profile, "fastest finish" smarter estimate from history, machine auto-update, laptop sleep hints,
   optional cloud VM machine kind, local preview tunnels if wanted.

## Overlaps with other plans

- **#325 usage and analytics.** It reads the real Actions budget and mentions self-hosted runners as a cheaper option
  (Q1 answer). This plan is that option, but a different mechanism (our agent, not GitHub self-hosted runners). Usage
  must count runs per machine and treat local runs as no Actions minutes. See Q9.
- **#434 team data model / #431 self-hosting.** Machines are org-owned and use the same roles and one-org self-host
  mode. Same agent for both, see Q8.
- **#366 central rules.** Placement and the asleep wait become table rows (settings keys, a `wait_reason`, a lease
  deadline), not scattered code.
- **#369 merge queue and #368 prod train.** Not touched: they act after the branch exists.
- **Conflict strategy plans.** The sync-with-main steps must be the same script on every machine (see Workspace).
- **Autopilot (#303).** Autopilot send-backs and re-runs go through `dispatchRun`, so they are placed like any run;
  the "10 automatic runs a day" limit stays per project, not per machine.
- No plan found that contradicts this one.

## Open questions

### Q1. Should the first version be a pull-based agent of our own, or GitHub self-hosted runners on the Mac mini?
Context: GitHub's own runner on the Mac would reuse `openpocket.yml` as is and be much less work, but it still needs GitHub to queue the job, gives no free/busy view or sleep choice, and keeps the Actions dependency.
Assumed: Our own small agent that pulls jobs from OpenPocket. GitHub self-hosted runners are only mentioned in docs as a quick workaround.
Type: technical
Answer: Our own small agent that pulls jobs from OpenPocket: more flexible and scalable (machine choice, fallback, per-project allow lists). GitHub self-hosted runners are only mentioned in docs as a quick workaround.

### Q2. Is the default for a sleeping machine "fall through to the next", with "wait" as an option per project and per task?
Context: Waiting keeps work free and on the warm machine but can stall a task for hours; falling through is fast and costs minutes.
Assumed: Project default is fall through to the next machine; "wait for it" can be chosen per project and per task.
Type: business
Answer: If the chosen machine is asleep, first try to wake it (e.g. wake-on-network; Macs need "wake for network access" on). Wait at most 1 minute for it to come online; if it doesn't, fall through to the next machine. "Wait for it" can still be chosen per project and per task.

### Q3. Which presets should exist, and which is the default for new projects?
Context: Presets turn the trade-off into one choice instead of an ordered list.
Assumed: Three presets: Cheapest first, Fastest finish, Always GitHub. New and existing projects stay on Always GitHub until the owner picks another.
Type: business
Answer: Three presets: Cheapest first, Fastest finish, Always GitHub. New and existing projects stay on Always GitHub until the owner picks another.

### Q4. Should a machine run one task at a time, or may the owner set a higher parallel count?
Context: A Mac mini can run several sessions but they compete for CPU and the same simulator or port.
Assumed: Capacity defaults to 1 and the owner may raise it per machine.
Type: technical
Answer: Capacity is a per-machine setting, and machines should be able to run more than one task at a time. Default to 2 parallel tasks; the owner can raise or lower it per machine.

### Q5. May a run on a local machine run the app, a simulator or a browser, which today's session rules forbid?
Context: This is what makes the machine "like your computer", but it means servers on the owner's Mac and a bigger risk of a run that hangs or hits real data.
Assumed: Off by default; the owner switches it on per project and machine, and the production database is never reachable from a task.
Type: business
Answer: Allowed via a setting: off by default, the user can turn on running the app, simulator or browser per project and machine (for testing, clicking through and screenshots). The production database is never reachable from a task.

### Q6. Whose Claude subscription and Git credentials does a colleague's machine use?
Context: The agent uses the logins on the machine. A colleague's runs would then use their subscription and their GitHub access, which is simple but the cost and the commit author are theirs.
Assumed: Yes, the machine's own logins; the machine's owner is shown as the runner in History. No sharing of the owner's OAuth token with colleagues.
Type: business
Answer: Each machine uses its own logins (its owner's Claude subscription and Git credentials); the machine's owner is shown as the runner in History. Never share the org owner's OAuth token with colleagues' machines. Which login or API key a machine uses is a per-machine setting. Hands-free goal: the owner touches the machine only once, to install the agent with one command and pair it with a code; after that everything (keys, capacity, projects, settings) is configured from OpenPocket. A Claude subscription login may need a one-time sign-in on the machine; API keys can be pushed from OpenPocket.

### Q7. Do colleagues' machines see only the projects an org owner or admin allows, with a confirm step when it is added?
Context: A colleague's machine receives the task brief and the code of every project it is attached to.
Assumed: Yes. Empty allow list means no projects; adding a project needs an org owner/admin and an explicit "this machine will see this code" confirm.
Type: business
Answer: Yes. Empty allow list means no projects; adding a project needs an org owner/admin and an explicit "this machine will see this code" confirm.

### Q8. Should the cloud and self-hosted versions share one agent, and is the cloud one the priority?
Context: One agent keeps the work small, and plan #434 says cloud is the priority and self-host gets the minimum.
Assumed: One agent for both; only the server URL differs; built and tested against the cloud server first.
Type: technical
Answer: One agent for both; only the server URL differs; built and tested against the cloud server first.

### Q9. Should local runs count towards the usage view and limits (#325)?
Context: Local runs use no Actions minutes but do use Claude subscription capacity. #325 plans a money limit and an Actions budget.
Assumed: Show them in the usage view per machine as "free runs", count them towards the money limit (API-equivalent dollars) but not the Actions budget, and let them continue when only the Actions budget is out.
Type: business
Answer: Track each cost separately, per machine. The agent reports whether the machine runs Claude with a subscription or an API key. Subscription runs: show them labelled "Subscription" with usage only (runs, time, tokens if available), no dollar cost, and don't count them toward the money limit. API key runs: show the actual API spend in dollars and count it toward the money limit. Own-machine runs never count toward the GitHub Actions budget, and keep running when only the Actions budget is out.

### Q10. Should the first machine be only the owner's Mac mini for one project, before any UI?
Context: A thin first slice proves warm worktrees and the pull protocol before the web screens are built.
Assumed: Yes: phases 1 to 3 on the Mac mini with one project, configured by a settings value; the web page comes in phase 4.
Type: business
Answer: Build the Machines page in OpenPocket together with the first machine support, not later: machines are just processors and OpenPocket is their UI, so pairing, settings (login/key, capacity, allowed projects) and status are managed from the page from the start. First test machine: the owner's old Mac mini if it still works, headless, on one project.

### Q11. If a machine disappears in the middle of a run, should the task retry on the next machine automatically?
Context: A lost lease could re-run the same brief elsewhere (cost, risk of double work on one branch) or ask the owner.
Assumed: Retry once on the next machine in the list if no commits were pushed; otherwise show Stuck and ask.
Type: technical
Answer: Retry once on the next machine in the list if no commits were pushed; otherwise show Stuck and ask.

### Q12. Is a locally served preview (tunnel from the machine) wanted, or is the GitHub PR preview enough?
Context: A tunnel would show the exact local environment but adds an exposed endpoint and a tool to maintain.
Assumed: PR preview on GitHub only; no tunnels for now.
Type: business
Answer: No tunnels for now. Previews stay hosted the normal way (Vercel/Firebase PR previews). To save GitHub Actions minutes, when a task runs on a local machine, that machine builds and uploads the preview itself instead of a GitHub Action. Revisit tunnels only if costs become a problem.

### Q13. Should a hosted warm workspace (like Replit, a cloud VM running the agent) be planned now?
Context: It would give always-on warm environments for everyone, but it is a second infrastructure and a bill.
Assumed: Not now. Keep the model open to it as another machine kind and revisit after the Mac mini phase.
Type: business
Answer: Not now: an always-on hosted warm workspace is just constant cost until there are enough business customers to justify it. Keep the model open to it. A company's own server (e.g. self-hosted for B4A) is simply another machine added via OpenPocket like any other, so no special kind is needed for that.

## Suggested tasks

1. Machine registry tables and placement: `runners` table, built-in GitHub machine, `placement.ts` pure rules, project priority list and presets in settings, `machine_id` on task rounds; behaviour unchanged.
2. Agent protocol on the server: enrollment tokens, machine credentials, heartbeat, leased job pull, progress/result/cancel endpoints reusing the hook handlers (after 1).
3. Shared run script: move the sync-with-main, resolver and check steps out of `openpocket.yml` into one script that the workflow and the agent both call (after 1).
4. Local agent for the owner's Mac: register, bare mirror and per-task worktrees, warm dependency cache, headless Claude Code, wait-or-fall-through for sleep (after 2, 3).
5. Machines page and project settings UI: machine list with status and profile, add machine with token, priority list and preset, per-task override, "Ran on" in History (after 2).
6. Machine tools for agents: MCP tools to list, add, disable machines and set the project list (after 2).
7. Colleague machines: trust confirm, per-project allow list, roles, audit log, notifications to a machine's owner (after 4).
8. Usage per machine: count local runs in the usage view and limits, let local runs continue when the Actions budget is out (after 4).
