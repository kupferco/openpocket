# Plan: Warm machine and shared context

- Task: OP-672
- Title: Warm machine and shared context
- Date: 2026-12-03
- Link: /?task=OP-672

## Summary

Most of a warm machine already exists: the agent (`apps/agent/openpocket-agent.mjs`) keeps a bare mirror per project, a warm `node_modules` snapshot per lockfile and a preview worktree per version. What is missing is not the machine but three things on top of it: (1) a **task worktree that is reused and cleaned** instead of copied and never removed, (2) a **curated project memory** that every session starts from, so no session re-reads the whole repo, and (3) **checks that scale with the change**, decided by one rule table. The owner has decided the context rule (round 3): **one agent session per feature, resumed across all of that feature's tasks; a new feature starts a fresh session; the only reset trigger is size.** It is built as a thin policy layer on what the coding CLI already has (session resume, automatic compaction, project memory files, prompt caching), not as a context engine, and it is still headless (`claude -p --resume`), not a typed-into terminal. A small versioned project memory file seeds a fresh session. Today every task starts a new CLI session, so section 3 lists what has to change, for the owner's own machine first and for cloud runs second. The connector is the agent that already exists (`npx -y <url>/agent.tgz pair`); the plan hardens it, it does not invent a second one.

Recommended slice: bigger tasks (warm workspace in the agent, feature sessions plus project memory in the framework, change-sized checks), plus pipeline tasks for the workflow side. Everything stays in central rules files (`taskrules.ts`, `placement.ts`, a new `projectmemory.ts`); screens only read from them.

## 0. Correction of this round: what already exists and is NOT planned again

Verified in the code, so the rest of this plan only covers the gaps listed after each item.

- **One-command install: exists.** `installCommandFor` (`apps/api/src/machines.ts:182`) gives `npx -y <url>/agent.tgz pair --url <url> --code <code>`; the Machines page shows it (`addMachine`, `repairMachine`). `pair` (`openpocket-agent.mjs:343`) registers the machine, installs the service (launchd, systemd user unit with linger, `--daemon` on macOS; `install-service`), keeps restarting itself (`KeepAlive`/`Restart=always`), stores its settings in `~/.openpocket/settings.json` and self-updates with a checksum check (`:1676`). The pairing code is single use and valid 15 minutes. **Still missing:** a prerequisite check inside `pair` (Node version, `git` access, `claude` login) with one plain line per problem. Nothing else to build for install.
- **Checks that scale: partly exists.** `fastmode.ts` gives `full` / `cheap` / `none` per project and per task, database and workflow tasks always full, the full run before staging or prod can never be turned off, and the choice reaches the machine session as `payload.checks`. `affected-tests.mjs` (OP #637) selects tests by import graph, and previews only run for visual changes (`previewrule.ts`). **Still missing:** `fastmode.ts` is a manual choice (a setting and a chip); nothing picks the level **from the size of the change**, the GitHub workflow does not read the level, and nothing measures minutes per merge. That is tasks 4 to 6, and they build on `fastmode.ts`, not beside it.
- **Connector security that exists:** hashed credential, single-use pairing code, `allowed_projects` empty = none with `confirmSeesCode`, `machine.manage` = owner/admin, disable cancels queued and leased jobs, credential rotation (`repairMachine` makes the old credential fail), pull-only protocol (no inbound port), per-machine own logins, `ANTHROPIC_API_KEY` stripped in subscription mode.
- **Security gaps, in order (second batch, Q5 and Q6):** (1) audit is a `console.log`, not stored; (2) the agent trusts the server about project scope (no agent-side refusal); (3) the session inherits the agent's full environment; (4) no tool profile; (5) no first-use approval per project on a machine; (6) updates are verified by a checksum from the same server (no signature); (7) "revoke" does not remove the credential and slots on the machine.
- **Not existing, so planned:** warm task workspace reuse and cleanup (task worktrees are copied from a `node_modules` snapshot and never removed) and any context carried across tasks (each job is a fresh `claude -p`, no `--resume`, no memory file). `claudeArgs` (`openpocket-agent.mjs:1662`) is `-p <prompt> --model --output-format stream-json --verbose --allowedTools --max-turns 300`; the GitHub workflow runs `anthropics/claude-code-action@v1` with `claude_args` per step, also with no session carried. The job payload has no feature or session field.

## 1. Gap analysis: what exists versus what the model needs

### What exists today (read from the code)

| Need | Exists? | Where | Detail |
|---|---|---|---|
| A machine of the owner's own | Yes | `machines.ts`, `routes/runner.ts`, `docs/machines.md`, `runners` / `runner_enrollments` / `runner_jobs` | Pairing code (15 min, single use), hashed credential, heartbeat, long-poll `GET /runner/next`, 60 s lease renewed every 20 s, release after a restart (`machinerelease.ts`). Installed by one command, `npx -y <url>/agent.tgz pair --url ... --code ...`, from OpenPocket itself, no npm registry; self-updates every 30 min. |
| Capacity and placement | Yes | `placement.ts`, `runners.capacity` (1 to 16), project presets `always_github` / `cheapest_first` / `fastest_finish`, asleep choice, `exclude` for a lost lease | All projects default to `always_github`. A machine counts as `busy` when `running >= capacity`. Placement knows speed and cost only by preset order; it does **not** know whether a machine is *warm for this project* (checkout fresh, deps current). |
| Project scoping | Yes | `runners.allowed_projects` (empty means none), `confirmSeesCode` | A new machine sees nothing. |
| Persistent checkout | Partly | `prepareWorkspace` in the agent: bare mirror `~/.openpocket/mirrors/<repo>.git`, `git fetch origin --prune` per run | The **mirror** is persistent and fast. The **working tree is per task**: `~/.openpocket/work/<project>/<task>` made with `git worktree add`. |
| Dependencies kept installed | Partly | `installDeps`: snapshot at `~/.openpocket/cache/<repo>/node_modules` keyed by the lockfile hash; each new worktree **copies** it (`cp -r`) | Right idea, but the copy of a large `node_modules` is the slow step (tens of seconds, GBs), and it is repeated for every task. Only npm / pnpm / yarn; no Python, Go, native or system dependencies. |
| Cleanup between tasks | **No** | Preview worktrees are removed when a version ends (`removeVersion`); **task worktrees are never removed** | `work/<project>/<task>` and its copied `node_modules` stay forever. Disk grows with every task. Nothing resets a reused worktree either, because a worktree is only reused for a follow-up of the same task. |
| How a session starts | Yes | `runClaude` -> `claude -p <prompt> --model ... --output-format stream-json --max-turns 300` in the worktree, machine's own login, `buildPrompt` (brief, conflict hint, `checks` fast mode) | A **fresh headless session per job**, no `--resume`, no session id kept. |
| Context between tasks | **None** | `CLAUDE.md` block written by `onboard.ts` (rules, hooks), `docs/plans/*`, `.openpocket/project.json` | Each session re-reads the repo and CLAUDE.md from nothing. A follow-up on the same task has the branch and the brief history appended to the plan (`continue_task`), but not the previous *conversation*. Nothing carries across tasks. |
| Local checks | Partly | Fast mode (OP #557): `payload.checks` `full` / `cheap` / `none` is passed to the machine session as a sentence in the prompt (`buildPrompt`) | The session obeys by instruction, not by a measured rule. GitHub-side checks are a separate system (see section 5). |
| Security of a remote-controlled computer | Partly | Credential hashed, `allowed_projects`, `machine.manage` = owner/admin, a `machine audit:` line written to the server console only (`audit` in `machines.ts`, not stored), disable cancels queued/leased jobs, `OPENPOCKET_ENV` test copies never place on real machines | Good bones. Gaps: no per-machine allow-list of **what a session may run**, audit is a console line (not stored) and does not record each prompt sent or its result, the agent does not itself refuse a job for a project outside `allowed_projects` (checked on the server only), the session inherits the agent's whole environment (`{ ...process.env }`, only `ANTHROPIC_API_KEY` removed in subscription mode), revoke has no "wipe the credential on the machine" step, and the session runs with the machine user's full rights. |
| Cost and time measurement | Partly | `run_usage` (tokens, model, cost), `stage_durations`, `actionsbilling.ts`, `/usage/preview-savings`, `docs/actions-usage-baseline.md` (says "not measured yet") | Actions spend reads $0 of $60 because it is an estimate from billing that does not include the free minutes correctly (see Q9). No per-stage "minutes per merge" view. |

### Old plan OP-F2 "Run jobs on your own machine" (plan #480, Runner machine registry)

I could not find a plan with the literal title "OP-F2" in `docs/plans/`; the content matches `docs/plans/480-runner-machine-registry/plan.md` (and OP #504 built part 1). If OP-F2 is a different document, say so in Q8. What from #480 **still holds and is reused unchanged**: the registry model, pull-based jobs (no inbound ports), placement presets, the asleep choice, the colleague-machine rule ("each machine uses its own logins, OpenPocket never sends your Claude token"), the empty `allowed_projects` default, and the sync script shared between the workflow and the agent. What **is superseded or extended**: #480's "warm repo" was a bare mirror per project; this plan adds a reused task workspace and a project memory. #480 said session rules ("don't run the app") stay the default; the local-grade model wants a project to be able to lift that on a trusted machine, which #480 Q5 already allowed.

### What the model needs, in short

1. A **warm slot** per project on a machine: a worktree that stays checked out and installed, is reset (not recreated) per task, and is cleaned safely.
2. **One session per feature**, resumed across its tasks (policy in `featuresession.ts`), with a **project memory** that seeds fresh sessions, rebuilt when main changes.
3. A connector with a **narrow, audited, revocable** command surface.
4. **Checks sized to the change**, one rule, measured.

## 2. Warm machine

### Design: slots, not per-task folders

A **slot** is a long-lived worktree of the project's mirror on a machine: `~/.openpocket/slots/<project>/<n>`, `n` below the machine's capacity for that project. A task takes a free slot, runs, and gives it back.

- **Persistent checkout.** The mirror stays (it already is). A slot is `git worktree add` once, then reused for tasks.
- **Dependencies kept installed.** The slot keeps its own `node_modules`. Per task, compare the lockfile hash between the old and the new commit: unchanged means do nothing (0 s), changed means `npm ci` in the slot (incremental, from the shared package cache `npm_config_cache`, not a 2 GB copy). The per-project snapshot is dropped once slots exist, or kept only to seed a new slot (the existing `cache/` copy happens once per slot, not once per task).
- **Fast task start.** Steps per task on a warm slot: `git fetch` (seconds), `git checkout -B feat/x origin/<base>`, merge main (as today), lockfile compare, start the session. Target: under 10 s before the session starts, versus a cold copy plus install today. Measure it (section 5, "time to first tool call").
- **Safe cleanup between tasks.** On hand-back, in this order: `git merge --abort`/`rebase --abort` if mid-operation, `git reset --hard`, `git clean -fdx -e node_modules -e <declared warm paths>` (never `-x` blindly: keep installed dependencies, drop build output and stray files), detach HEAD to the default branch, delete the local task branch when it is pushed, kill any process still holding the slot (dev server, test watcher). A slot that fails cleanup, or whose lockfile changed in a way `npm ci` cannot fix, is **deleted and recreated**: a slot is a cache, never state. Unpushed commits are pushed by the agent first (this already exists for orphaned worktrees at start) or the slot is held and the task goes Stuck as today.
- **Disk budget.** Cap slots per project (default 2, at most the machine's capacity), evict the least recently used slot idle for 7 days, and a global cap (default 20 GB, a Machines-page setting). Today the budget is unlimited because task worktrees are never removed; the first step of the build is a one-off cleanup of ended tasks' worktrees.
- **Warm awareness in placement.** `placement.ts` gets one more input: `warm: { projectId -> fresh | stale | cold }` reported in the heartbeat (`capabilities`/`load`, the same channel as `load.slots`). `fastest_finish` ranks a machine with a *fresh* slot above one that must clone. Pure rule, tested in `placement.test.ts`.
- **Other stacks.** `.openpocket/project.json` gets an optional `warm` block: `install` (command), `keyFiles` (what to hash, default the lockfiles), `keepPaths` (what `git clean` keeps). Default is today's npm/pnpm/yarn behaviour. Python (`uv`, venv), Go (module cache) and system packages are declared, not guessed, so the framework works for every stack. The same declaration lets preview slots (OP #551) and task slots share one dependency cache per project instead of two.
- **Slot per feature (from the session rule, section 3).** A resumed CLI session is found by working directory, so while a feature is open its tasks run in one slot path; the slot is released when the feature is Live. Cleanup between tasks resets the tree (`reset --hard`, `clean`), never the CLI's session store.
- **Do not do.** Do not use the owner's own working folder (rule from #480 stays), and do not keep a dev server running per slot by default (previews already do that).

### What to reuse

`mirrorDir`, `workDir`, `gitRetry`, the project mirror fetch, `installDeps`' lockfile hash (`lock.sha`), the preview host's "reset, reinstall only when the lockfile changed" (`PreviewSlots`, `agent.mjs` around lines 857 to 893) and its eviction rules (`previewhost.ts`, pure). A slot manager should be the **same code** as the preview slot manager, with `kind: task | preview`, so there is one eviction rule and one disk budget.

## 3. Shared project context

### Decided rule: one session per feature, size is the only reset

Decided by the owner (round 3):

- **One agent session per feature**, resumed for every task in that feature. Five tasks in a feature are one session, not five cold starts.
- **A new feature starts a fresh session.**
- **The only reset trigger is size.** When the context gets heavy: compact it, or start a fresh session seeded with a short project and feature summary.
- **There is no "unrelated task" trigger.** A feature is by definition a group of related tasks. A task in the wrong feature is a human mistake, fixed by moving the task to the right feature (`add_task_to_feature`, `remove_task_from_feature`), not something the context policy handles. Moving a task simply means its next run resumes the other feature's session.
- **No context engine.** Lean on what the coding CLI provides: session resume (`--resume <id>`), automatic compaction, project memory files (`CLAUDE.md`, `.openpocket/memory.md`) and prompt caching. OpenPocket owns only the thin policy layer: when to resume versus start fresh, what summary carries over, the size threshold, tuned from real token numbers.
- It stays **headless** (`claude -p --resume <id> --output-format stream-json`). Typing into an interactive terminal is not needed for this: resume gives the same continuity and keeps the structured stream (progress hooks, usage, exit signal) that the lease, stuck and billing code rely on.

### The policy layer (all OpenPocket owns)

A pure file `featuresession.ts` (next to `releases.ts`, tested like it), one function `sessionPlan(state, usage, settings) -> resume | fresh | compact`:

- **Key:** `(feature id, machine)` for the owner's machine (a CLI session lives in `~/.claude` on one computer), `(feature id, runner = github)` for cloud. No feature means the task's own feature (every task has one, OP #696 `featureFor`), so the key always exists.
- **Resume** when a stored session id exists for the key, is not marked heavy, and the machine is the same.
- **Fresh** when the feature is new (no id), the machine changed, the stored id is gone or refused by the CLI (resume failed), or the context is over the hard limit and compaction did not bring it under.
- **Compact** at the soft threshold: the next job starts with the CLI's own `/compact` equivalent (or a one-line instruction in the resumed prompt) before the brief. If compaction fails, fall to fresh.
- **Size signal:** the CLI's own result already reports usage per run (`run_usage`: input, cache read and creation tokens). The context size of the session is the last run's input plus cache-read tokens, a number OpenPocket already stores per round. No new measurement tool.
- **Thresholds** are settings with code defaults (`settings.ts`): `session_soft_tokens` (default 120,000, compact) and `session_hard_tokens` (default 170,000, go fresh). **These are guesses.** They are tuned from the real numbers in `run_usage` after the first weeks (task 2 writes them to a view), per model; a different default can come from the data, not from this plan.
- **Seed for a fresh session** (what carries over, kept short, about 500 tokens): the feature's name and goal, the list of its tasks with one-line outcomes and states (from `task_rounds` summaries, which exist), decisions the owner made in comments on the feature, and the pointer to `.openpocket/memory.md`. Never the previous conversation, error output or secrets. Built by one function from rows OpenPocket already has.
- **Where state lives:** a new table `feature_sessions` (`release_id`, `runner_id` null for GitHub, `session_id`, `last_context_tokens`, `rounds`, `state` fresh/active/heavy, `started_at`, `updated_at`). It is a cache: deleting a row only costs one cold start. The session itself stays in the CLI's own store.

### What has to change today (it starts a new session per task)

Facts: `claudeArgs` has no `--resume`; `runClaude` reads the stream but keeps no session id; `runner_jobs.payload` has no feature or session field; the workflow starts `claude-code-action` fresh in every run. So:

**On the owner's own machine, first (the agent controls the CLI, so this is the easy case):**

1. **Carry the feature in the job.** `dispatchClaudeActions` adds `payload.featureId` and `payload.session = { mode: resume | fresh | compact, id?, seed? }` from `sessionPlan`. The server decides; the agent only obeys.
2. **Agent passes it to the CLI.** `claudeArgs` adds `--resume <id>` for `resume`/`compact`. For `fresh` it passes nothing and the seed goes into the prompt (`buildPrompt`). Version bump, self-updates.
3. **Agent reports the session id back.** The CLI's `stream-json` `init` and `result` events carry `session_id` and usage; `readStreamLine` already parses the result, it needs to keep `session_id` and report `{ sessionId, contextTokens }` in the existing result payload. The server writes `feature_sessions`. If the CLI says the session cannot be resumed, the agent runs fresh once with the seed and says so.
4. **A resumed session must land in the right folder.** `claude --resume` finds sessions by the working directory. Today each task has its own worktree (`work/<project>/<task>`), so a resumed session in another folder would not find it. This is the **link to the warm slots task**: tasks of one feature must run in the same slot path (or the agent keeps the feature's session under one stable folder, e.g. `slots/<project>/f<feature>`). So warm slots (section 2) become **a slot per feature**, not per task, while the feature is open: all its tasks check out their branch inside that slot. Feature slot is evicted when the feature is Live (as preview versions already are, `featureversions.ts`).
5. **Concurrency.** A session can hold one run at a time. Two tasks of one feature running in parallel cannot share one session: the second waits or goes fresh with the seed. Recommended: **wait** while the first runs (tasks in a feature already tend to be ordered), but if the wait exceeds the stuck window the second runs fresh and does not write back its id (so the main thread stays clean). Measured as a `session_wait` stat.
6. **Branch changes inside one session.** The resumed conversation knows an earlier task's branch. The prompt for each resumed job states the new task, branch and base explicitly (`buildPrompt`), and the agent does `git checkout` before the session starts, so the context may mention old files but the tree is right. A one-line "current state" header is part of every resumed prompt.
7. **Project memory still matters:** it seeds fresh sessions and survives size resets, so a reset is cheap.
8. **Security:** a stored session id is not a credential, but a session holds file contents the earlier tasks read. It stays on that machine, under that user's own `~/.claude`, and never leaves it. Revoke and wipe (second batch) also forgets `feature_sessions` rows for the machine.

**For cloud runs, second (GitHub Actions, harder):**

`claude-code-action` runs on a fresh runner every time; its session store is gone when the job ends. Resume needs the session file to travel. Options, in order of preference:

1. **Cache the session store.** Save `~/.claude/projects/<slug>/<session>.jsonl` with `actions/cache` keyed by `op-session-<feature id>`, restore it at the start of the next run of that feature, pass `--resume <id>` in `claude_args` (a new workflow `session_id` input, the 11th input is not available: GitHub allows 10 for dispatch, so the id and mode must be sent in the existing `brief` or read from a file in the branch's progress folder, an explicit design point for task 4). Fits the existing "workflow carries the rules" design, no new infrastructure. Cache entries are scoped to a branch and expire after 7 days idle, which matches an open feature, and they are free.
2. **Artifact from the previous run**: slower and run-scoped; not preferred.
3. **No resume in the cloud, only the seed + memory file + prompt caching.** The honest fallback, and what a cloud run does until 1 works. Costs one cold start per task, as today, but with a shorter orientation phase because of the seed.

Cloud also has no warm checkout, so the speed gain there comes only from the context, not the machine. The owner's machine is where the whole model pays off; this is why it goes first. Cloud is a separate task (after local) and is accepted as lower value if the cache approach proves unreliable.

**What is deliberately not built:** a long-lived interactive TUI session, a vector or summary store of its own, a second memory database, per-task "is this related?" detection, automatic moving of tasks between features.

### What the project memory is

A short markdown document, `.openpocket/memory.md` **in the project repo, on the default branch**, plus a few small machine-readable files beside it (`.openpocket/memory/*.md`, one topic each). It is generated and updated by OpenPocket's own tasks (reviewed in the feature PR like code), so it is versioned, diffable, reviewed by people, and the same on every machine and on GitHub runs. No database copy is the source of truth (the same rule as plan documents: the file is the truth, a DB column is a cache).

**Keep** (carries across tasks):
- Architecture map: top-level folders, entry points, where business rules live, how to run checks, what the stack is.
- Conventions and decisions already in `CLAUDE.md`, reduced to pointers (the memory points to `CLAUDE.md`, does not copy it).
- A glossary of the project's terms and ids.
- "Gotchas": things a session got wrong and was corrected on (from send-backs and failures), one line each with the task ref.
- A **file index**: path, one-line purpose, owner area. Generated from the tree, so it cannot drift by hand.

**Reset** (never carried):
- The conversation of a previous task, its half-finished plans, its brief, its error output.
- Anything about a branch that is not on main.
- Secrets, tokens, personal data, customer data (the redaction used for progress events applies).
- Anything stale: every item carries `source` (file or task ref) and `verified_at` (commit sha).

### Refresh and drift prevention

- **Rebuild on main change, by diff, not by hand.** Each memory item that points at files stores the file's blob sha. When main moves, a cheap pure check (`projectmemory.ts`, in the API, run by the webhook handler for `push` to the default branch) compares changed paths against `source` paths. Items whose source changed are marked `stale`; if staleness passes a threshold (default 20 percent of items or any change to `package.json`, `CLAUDE.md` or `.openpocket/project.json`), one **memory refresh task** is created automatically (kind `planning`-like, docs only: it may write `.openpocket/memory*` and nothing else, the same path guard as diagnosis tasks, "Memory task changed app files" fails the run). Refresh is batched: at most one per project per day by default.
- **Sessions read it, and correct it.** The prompt (`buildPrompt`) tells a session: "Read `.openpocket/memory.md` first; if something in it is wrong for what you just did, add one `OpenPocket-Memory:` line to your final answer". Lines are collected into the next refresh task, never written straight in by a coding session (no task changes memory during code work, so memory never conflicts with feature work and never rots by accident).
- **Size cap.** A hard budget (default 4,000 tokens for `memory.md`, 20,000 for the whole folder, only linked topic files are read when relevant). A refresh that goes over must delete something. This is the main rot defence: an old fact has to earn its place.
- **Expiry.** An item not re-verified for 60 days (no matching changed file, no session use) is dropped at the next refresh, with the removal visible in the diff.
- **Same rule for every runner.** GitHub runs read the same file (it is in the repo), so the model works without a machine. The machine adds only speed.
- **Visible to the owner.** The project modal shows memory size, age, stale count and a "Refresh memory" button; History records memory refresh tasks as normal tasks.
- **Measure whether it works.** Compare tokens (`run_usage`) and time to first edit for tasks before and after, per project. If it saves nothing, it is not kept (Q2 decides the bar).

## 4. The connector

### One command, same agent

Install already is one command (section 0): Machines, Add machine, copy `npx -y <instance>/agent.tgz pair --url <instance> --code ABCDE-12345`. Nothing to build for registration. The plan's changes:

- **Prerequisite check in the same command.** `pair` verifies Node 22+, `git` credentials, `claude login` (or the API key mode), and prints one plain line per missing item with the fix, before it registers. (Part of it exists; make it the contract.)
- **Per-project allow at pairing**, not only afterward: `pair` lists the projects the owner chose on the page and the agent clones only those mirrors. Adding a project later asks for the existing `confirmSeesCode`.
- **How OpenPocket sends prompts.** Unchanged and the right design: the agent **pulls** (`GET /runner/next`), takes one leased job, runs `claude -p` headless in a slot with the brief as the prompt, and posts progress (`/runner/progress`), the log (`/runner/jobs/:id/log`) and the result (`/runner/result`). No inbound port, no TUI automation. "Typing like a developer" is a headless session in the developer's checkout with their login; that is exactly as fast and keeps the structured stream OpenPocket needs.
- **Reading results.** The final answer, files, usage and the pushed branch come back through the existing result payload; no screen scraping.

### Security model

A remote service controlling someone's computer needs these, in order of importance:

1. **Scope.** The agent only touches mirrors and slots under `~/.openpocket`, only for `allowed_projects`; `confirmSeesCode` on add; empty means none. A job for a project outside the list is refused by the agent itself, not only by the server (defence in depth; add a check in the agent and a test).
2. **Command surface.** The server sends only job types (`run`, `preview.*`, `release`, `stop`, `update`), never a shell string. The session's allowed tools stay a fixed list (`Bash,Read,Write,Edit,...`, as `runClaude`). Add a per-machine **tool profile**: `standard` (today), `restricted` (no `Bash` outside the repo's declared check commands), chosen on the Machines page. A machine of a colleague defaults to `restricted`.
3. **Approvals.** First job from a **new project** on a machine, and any job whose brief changes `.github/` or the agent's own settings, waits for a tap by the machine's owner (a push notification and a button) unless the owner set the machine to "trusted". Org-level approval policies (OP #439) decide who may approve; the machine's owner is the default.
4. **Revocation.** Disable already cancels queued and leased jobs and stops the machine's credential working. Add: "Revoke and wipe" which also tells the agent (at its next heartbeat, or on its local `agent.mjs revoke` command) to delete the credential file and slots. Credentials are per machine, hashed on the server, rotatable from the page (rotation makes the old one fail within one heartbeat). A leaked pairing code is single-use and 15 minutes.
5. **Audit.** Every job gets one audit row: who started it (user, task ref), machine, project, the brief's hash and length (the text is in the task history already), tool profile, start and end, result (pushed sha or failure). Today `audit()` in `machines.ts` only does `console.log`, so nothing is kept or shown; add a `machine_audit` table read by an Audit tab on the machine, kept 90 days. Agent-side: `~/.openpocket/runs/<job>/run.log` stays, so the owner can see on their computer what ran.
6. **Account isolation.** Each machine uses its own Claude login and git credentials, never sent anywhere (rule from #480, stays). Multi-user: a colleague's machine runs only their own and org-allowed projects.
7. **Updates.** Self-update downloads `/agent.tgz` and checks the checksum (exists). Add a signature check with a key shipped in the first install, so a compromised instance cannot push code to every machine (Q6).
8. **Secrets in the repo.** A session on a warm slot sees the repo's `.env` files if any. The agent never passes its own environment secrets to the session (`ANTHROPIC_API_KEY` is already removed in subscription mode); extend that to a deny list of `*_TOKEN`, `*_SECRET`, cloud credentials.

## 5. Checks that scale with the change

### Today

`.github/workflows/deploy.yml` and `templates/deploy-cloudrun.yml` run jobs `unit`, `browser` (`ui:check`), `check` (gate), `visual`, `preview`, plus gitleaks, per push to the task branch, again on the PR, on the feature merge and on `main`. Existing savings: reuse by tree (`checks-ok-<tree>`), affected-tests selection (`scripts/affected-tests.mjs`, OP #637), previews only for visual changes (`previewrule.ts`), docs-only skips, `checks_mode` full/cheap/none per project (OP #557). The brief's felt problem (too many checks and triggers per merge) is documented and partly planned in other open plans (see section 8): plan #633 and OP #637 (affected tests, built), the usage optimization plan OP-701 (merge `check`/`unit`, cancel superseded runs, skip docs-only runs, one check per stage) and OP-656/#694 (every task in a feature).

### Rule: one table, the change decides

A single pure function, `checkPlan(change) -> { level, jobs[] }`, in a new `checkplan.ts` next to `previewrule.ts` and `changetype.ts` (it reuses their file classification):

| Change (from files, `change_type`, size) | Level | Runs |
|---|---|---|
| Docs, plans, notes only | `none` | gitleaks on the feature PR only |
| Small code change (under N files and M lines, no shared-config files) | `light` | typecheck, affected tests, build if the package builds |
| Bigger change, or touches `package.json`/lockfile/shared types/config | `full` | all tests plus `ui:check` |
| Database or workflow/pipeline | `full` plus the existing approvals | as today |
| Task round into a feature | `light` at most | |
| Feature PR into `main` (the last gate) | `full`, once, recorded by tree | |

`N`, `M` and the "shared files" list are settings (`settings.ts`), with code defaults and a per-project override, and the existing rule that the full run before staging or prod can never be switched off stays. The decision is made once by the server and written into the PR (a label like `op-checks-light`, as `op-preview` works today) so the workflow reads it and the machine session reads the same value (`payload.checks`, already there). One table, no copies (a test like `gates.test.ts` greps for copies).

### Fewer triggers per merge

Do not re-plan what OP-701 and OP-656 own. This plan states the **rule** and asks that those builds use it: a check runs once per stage per tree; merge of a task into a feature runs no deploy and at most `light`; only the feature PR runs `full`; `main` after the merge reuses the tree's record. The workflow edits (merge `unit`/`check`, cancel superseded runs, skip docs-only) are OP-701's tasks 4 to 6; here they only consume `checkPlan`.

### What is measurable (Actions cost and time)

- **From GitHub:** per workflow and job, minutes and runs (`scripts/actions-usage.mjs`, `actionsbilling.ts`), rounded-up billable minutes (GitHub bills each job up to a whole minute, so many tiny jobs cost more than the stopwatch says), and the share spent on runs that were cancelled or on trees already verified.
- **New per-merge view:** one row per merged feature: jobs started, billable minutes, wall-clock from merge to Live, checks level chosen, whether a record was reused. Written by the existing `/hooks/deploy` and run reconciliation into `stage_durations`-style rows; shown on the History page.
- **From the machine:** time to first tool call (workspace prep time), install seconds skipped by the lockfile rule, slot hit rate (warm versus cold), tokens and cost per task (`run_usage`), before/after for the project memory.
- **The "$0 of $60" figure.** It is an estimate. For public repos Actions minutes are free, for private repos the free minutes of the plan come first and the budget shows the overage only. Q9 asks the owner to compare the figure with the billing page once; until then, track **minutes** (hard numbers) and treat dollars as derived.

## 6. Solo versus company

| Topic | Solo (the owner) | Company, many engineers on one stack |
|---|---|---|
| Machines | Your computer, maybe a Mac mini | Each engineer's own machine, plus shared team machines (a Mac mini or cloud VM) owned by the org (`runners.owner_user_id` null, `machine.manage` for owner/admin) |
| Warm slots | Per machine, you are the only user | Slots are per machine, never shared between people's logins; team machines run as a service user |
| Project memory | Yours | One memory per project in the repo, reviewed like code, so everyone's sessions see the same conventions: **this is the anti-drift tool**. Changes via the memory refresh task need a normal approval |
| Central rules | The owner's | Check levels, tool profiles, allowed projects and prompts are org/project settings (`settingslayers.ts`: an org lock lets a project tighten, never loosen). No policing of USB ports or firewalls is needed: the rules live in OpenPocket's settings and the repo, and a machine that does not match (lockfile drift, wrong Node) is detected by the agent's heartbeat (`capabilities`) and shown, not blocked |
| Approvals | You tap | Approvers per project (OP #439), machine owners approve first-time projects on their machine |
| Cost | Your subscription | Each engineer uses their own Claude login, so cost scales with people, not with OpenPocket; org-level usage view stays (plan #325) |
| Conflicts | Few | Live file tracking (OP #634/#635) and the feature merge model (OP-656) already warn; warm slots do not change that |

## 7. Recommended slice for the next batch

Three bigger tasks plus one pipeline task, all framework-level (agent, rules files, API settings); no per-project code.

1. **Warm slots in the agent.** One slot manager shared by task and preview slots: reuse, reset, lockfile-hash install, disk budget and eviction, safe cleanup, one-off removal of old task worktrees, heartbeat `warm` report, `placement.ts` warm ranking, optional `warm` block in `.openpocket/project.json`. Agent version bump (self-updates). Tests: slot lifecycle in temp git repos (like `resolver.test.ts`), placement unit tests.
2. **Feature sessions and project memory.** First `featuresession.ts` (pure `sessionPlan`), table `feature_sessions`, `payload.featureId`/`payload.session` in `dispatchClaudeActions`, agent `--resume` and session id/context-token report, `buildPrompt` current-state header and seed, a view of context tokens per round to tune the thresholds. Then `projectmemory.ts` (pure: items, staleness from changed paths, size budget), `.openpocket/memory.md` format and generator, memory refresh task kind with the docs-only path guard, webhook trigger on pushes to the default branch, `buildPrompt` reads it and collects `OpenPocket-Memory:` lines, project modal read-only view and "Refresh memory". Measurement of tokens before/after.
3. **Checks sized to the change.** `checkplan.ts` as the one rule, settings with defaults, label written to the PR, machine session `payload.checks` driven by it, per-merge usage rows and the History view. Does not touch workflows.
4. **Workflow reads the check level** (pipeline, separate from 3 because it changes `.github/` and `templates/deploy-cloudrun.yml`): jobs read the label; skip, light or full accordingly; keeps the `check` name and the `deploy-production` concurrency group. Coordinate with OP-701's workflow tasks (Q8).

Later, not in this batch: connector hardening (tool profiles, approvals on first project, audit table, signed updates, revoke and wipe) as its own batch after the slice proves the warm start; `--resume` for follow-ups; a cloud team machine.

## 8. Overlap with other open plans

- **Usage optimization (OP-701, branch `feat/plan-ai-and-actions-usage-optimization`):** its strategies 3 to 6 and 12 change the same workflow files and the same "check each stage once" rule. My task 3 defines the rule's table, its task 4 builds the workflow side. Not a contradiction, but they must not be built twice: Q8.
- **Plan #633 / OP #637 (Run fewer tests per change):** built; `checkPlan` reuses `affected-tests.mjs`, it does not replace it.
- **Plan #475 / #551 to #553 and #590 (preview host):** the slot manager (task 1) must be the same code as the preview slot manager, or the two will fight over disk and dependency caches. Raised as Q4.
- **Plan #480 / OP #504 (runner registry):** extended, not changed (section 1).
- **Plan #675 / OP #679 (local preview database):** independent; uses the same machine, nothing here changes it.
- **OP-656 / plan #694 (every task lives in a feature):** the "light on task PRs, full on the feature PR" rule depends on tasks targeting the feature branch, which #694 builds. Tasks 3 and 4 wait for it where noted.
- **OP-700 (feature table and filters) and OP-690 (one instance on OpenPocket cloud):** no overlap found. OP-690 matters for the connector if the instance is hosted: the agent's URL and the signed-update key (Q6).

## Suggested tasks

1. Warm slots in the agent: one reusable slot manager for task and preview worktrees, one slot per open feature (reset, lockfile-hash install, disk budget, eviction, safe cleanup, removal of old task worktrees) and a `warm` report in the heartbeat.
2. Feature sessions on the owner's machine: `featuresession.ts` policy, `feature_sessions` table, job payload `featureId` and `session`, agent `--resume`, session id and context size reported back, resumed-prompt header and fresh-session seed, context-per-round view for tuning the size thresholds (after 1).
3. Warm-aware placement: `placement.ts` ranks a machine with a fresh slot first, and prefers the machine that holds the feature's session; `.openpocket/project.json` gets the optional `warm` block (after 1 and 2).
4. Project memory: pure rules, file format, refresh task kind with the docs-only path guard, webhook trigger on main, prompt reads it, seeds fresh sessions, project modal shows size and age.
5. Feature sessions in cloud runs: session store cached per feature with `actions/cache`, resumed through `claude_args`, with the cold start plus seed as the fallback; it is a workflow change, so it stays separate from the code tasks (after 2, Q12).
6. Check plan rule: `checkplan.ts` table and settings, level written to the PR as a label, machine sessions follow it, per-merge cost and time rows (no workflow edits).
7. History view of cost per merge: the per-merge row (jobs, minutes, wall-clock, level, reused), slot hit rate, time to first tool call and session resume rate (after 2 and 6).
8. Workflows read the check level: `deploy.yml` and `templates/deploy-cloudrun.yml` skip, light or full from the label, keeping the `check` gate name and the production concurrency group (after 6).

Tasks 5 and 8 are the only workflow changes, 7 is UI, so no task mixes a pipeline change with a visual one. Tasks 1 and 2 are the owner's-machine path and come first; cloud (5) is second. The connector hardening (tool profiles, first-project approval, audit table, signed updates, revoke and wipe) is a second batch, to be planned after Q5 and Q6 are answered.

## Open questions
### Q1. Confirm the decided context rule: one session per feature, resumed for all its tasks, size as the only reset?
Context: Decided by the owner. The plan builds it as a thin policy layer on the CLI's resume, compaction, memory files and prompt caching, headless, with no "unrelated task" trigger (a task in the wrong feature is fixed by moving it). Recorded here so it can be revised only by you.
Assumed: Yes, as decided. No typed-into terminal and no context engine.
Type: business
Answer: Yes, as decided. One session per feature, resumed for all its tasks, size as the only reset. No typed-into terminal and no context engine.

### Q2. What saving makes feature sessions and the project memory worth keeping?
Context: Both add upkeep. Measure input tokens and time to first edit per task, first task in a feature versus later ones, before and after, on two projects.
Assumed: Keep them if tasks after the first in a feature use at least 20 percent fewer input tokens or start editing at least 30 percent sooner on average; otherwise stop and remove them.
Type: business
Answer: No fancy savings test now. Keep the warm machine basic, with simple rules, and add optimizations one at a time, not many at once. Keep feature sessions and project memory as they are and measure the saving later, once usage is visible.

### Q3. Should the memory live in the project repo (`.openpocket/memory.md`) rather than in OpenPocket's database?
Context: In the repo it is versioned, reviewed like code and read by GitHub runs and machines alike; in the database only OpenPocket sees it.
Assumed: In the repo, on the default branch, changed only by memory refresh tasks that go through a normal PR.
Type: technical
Answer: Yes. The project memory lives in the project repo (`.openpocket/memory.md`) on the default branch, changed only by memory refresh tasks through a normal PR.

### Q4. Should task slots and preview slots be one slot manager with one disk budget?
Context: The preview host (plans #475, #590) already has worktrees, a shared dependency cache and eviction rules. Two managers would compete for the same disk and install the same dependencies twice.
Assumed: Yes, one manager with `kind: task | preview`, built as task 1, reusing `previewhost.ts` eviction.
Type: technical
Answer: Yes. One slot manager with `kind: task | preview` and one shared disk budget, reusing `previewhost.ts` eviction. Built as task 1.

### Q5. How strict should a machine of a colleague be by default?
Context: A colleague's machine runs an AI session with their login and shell. Tool profile `restricted` limits commands but may stop some tasks that need to run tools.
Assumed: Colleague machines default to `restricted` and need a first-time tap by the machine's owner for each new project; your own machines default to `standard`.
Type: business
Answer: No. A machine is a machine: no distinction between your own and a colleague's machine, no restricted default and no first-time tap. Once a machine is registered it is available to use, same rules for all. Colleague machines are a roadmap feature, not part of this plan.

### Q6. Do you want signed agent updates, so a compromised OpenPocket instance cannot push code to everyone's computer?
Context: Today the agent checks a checksum served by the same instance, which does not protect against that instance being compromised. A signature key shipped at install does. It matters most once the hosted cloud version has other people's machines.
Assumed: Yes, in the connector hardening batch, before any machine that is not yours is connected.
Type: technical
Answer: Yes, now, not later. Build signed agent updates so a compromised OpenPocket instance cannot push code to the machines. It protects the agent software's own updates, not tasks. Account security is a separate matter.

### Q7. Which size counts as a "small change" for light checks?
Context: The check level table needs numbers; too low runs the full suite too often, too high lets a risky change through the light pass (the full run before staging or prod still happens).
Assumed: Light when 5 files or fewer and 150 lines or fewer, none in shared config, lockfile, types or the database; settings you can change per project.
Type: business
Answer: Yes. A change is small (light checks) when it is 5 files or fewer and 150 lines or fewer, none in shared config, lockfile, types or the database. Settings changeable per project.

### Q8. Is the document you meant by "OP-F2 Run jobs on your own machine" plan #480, and should this plan's workflow task wait for the OP-701 workflow tasks?
Context: I found no plan with that title; #480 matches in content. OP-701 changes the same workflow files and the "check each stage once" rule; building both at once would give conflicting edits.
Assumed: Yes, OP-F2 is #480; build this plan's task 6 after OP-701's workflow tasks and after OP-656 moves task PRs into feature branches.
Type: business
Answer: Yes to both, decided by the assistant on the owner's behalf. OP-F2 "Run jobs on your own machine" is plan #480. Build this plan's workflow task after the usage plan's (OP-663 / #701) workflow tasks and after the work that moves task PRs into feature branches.

### Q9. Can you compare the "$0 of $60" Actions figure with the real GitHub billing page once?
Context: If the repo is public or inside the free minutes, $0 may be right and cost is not the problem; if the figure is an under-estimate, the case for moving checks onto machines is stronger. Minutes are measured either way.
Assumed: You paste the billing page's minutes and dollars once, and I treat the in-app dollar figure as unconfirmed until then.
Type: business
Answer: No pasting and no one-off comparison. Usage and billing are separate things, and the UI shows both to the user: show the usage and show the billing. Billing figures come from the provider (e.g. GitHub's billing data), not from the in-app estimate.

### Q10. Should a warm slot keep dependencies for stacks other than npm, pnpm and yarn?
Context: Python, Go and system packages need a declared install command (`warm` block); guessing is fragile. Only npm-like projects exist today in your account.
Assumed: Declare it in `.openpocket/project.json`; support npm, pnpm and yarn automatically and anything else only when declared.
Type: technical
Answer: Yes. Declare it in `.openpocket/project.json`; support npm, pnpm and yarn automatically and anything else only when declared.

### Q11. What is the disk limit per machine for slots?
Context: Slots keep `node_modules` and checkouts; without a limit a Mac fills up (it does today, because task worktrees are never removed).
Assumed: 2 slots per project, 20 GB in total per machine, least recently used evicted after 7 days idle; editable on the Machines page.
Type: business
Answer: Yes. 2 slots per project, 20 GB in total per machine, least recently used evicted after 7 days idle; editable on the Machines page.

### Q12. What are the context size thresholds, and should cloud runs get resume at all?
Context: The soft (compact) and hard (go fresh) limits in `session_soft_tokens` and `session_hard_tokens` are guesses until real numbers exist. Cloud resume needs a session cache that may be unreliable and is a workflow change.
Assumed: Start at 120,000 and 170,000 context tokens, tune from `run_usage` after two weeks. Build the owner's-machine path first; build cloud resume only if the machine path shows the saving (Q2).
Type: technical
Answer: Yes, the basic option. Own machines only, a simple size warning at 120,000 and 170,000 context tokens (tune later from usage data), and no cloud resume unless the machine path proves a saving.
