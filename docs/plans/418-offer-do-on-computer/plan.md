# Plan: Offer do on computer

- Task: #418
- Title: Offer do on computer
- Date: 2026-11-21

## Goal

When a plan turns into a big, tightly linked chain of change tasks (for example the ~20 tasks of plan #366), OpenPocket says so and offers three ways, with the first as the default. Behind this sits a general task-sizing choice (small tasks, milestones, one big task) that depends on the owner's review style: see section 2c.

1. **One big task in the cloud (default, recommended).** One agent session works through the steps in order, on one branch, one commit per step, one PR, one CI run at the end, one approval. Most OpenPocket users do not know VS Code or Claude Code, so the main answer must not need a computer.
2. **On your computer (extra, for developers).** One "Do it" task holding a ready, copy-paste prompt for Claude Code, one branch, one expected PR; when the owner pushes and opens the PR, OpenPocket tracks it like any task.
3. **Step by step (today's behaviour).** `spawnTasksFromPlan` creates the chain.

Offer text: "This is a big linked change of N tasks that keep touching the same files. Do it as one big task in OpenPocket (recommended), on your computer, or step by step?"

Nothing here is built by this task. It is a plan only.

## Related plans (read before writing)

Read: `docs/plans/366-central-task-rules-audit/` (rules table), `303-autopilot-review-and-plan`, `296-review-notification-system`, and the conflict strategy (`plan-conflict-strategy.md`, already built as parts 1 to 4 per CLAUDE.md). Other open planning branches checked: `feat/multi-tenant-saas-plan`, `feat/open-source-release-plan`; neither touches this.

- **#366 rules table**: this plan adds one ask row and a few lifecycle rows to it (section 6). The table is still a draft awaiting the owner, so the rows are written to merge into it, not to stand alone. See Q6.
- **#303 autopilot**: autopilot's "when a plan has only technical questions, should the follow-up change tasks start by themselves?" (its Q3) also ends in `spawnTasksFromPlan`. If autopilot spawns tasks by itself, the offer must not be skipped silently: see Q5.
- **Conflict strategy (parts 1 to 4)**: gives the conflict history used for detection (`task_rounds` of kind `conflict`). It is about making a chain work in OpenPocket; this plan is about not building the chain. They do not contradict, but see Q7 on whether the chain should stay possible.

## 1. How to detect a big, tightly linked chain

Detection runs on the **plan's proposed items** (before tasks exist) and, as a second chance, on **live tasks** (after some exist).

### 1a. Before spawning (the plan's items)

Input: the items passed to `spawnTasksFromPlan` (`title`, `brief`, `after`). The chain is the `after` graph.

Signals, each cheap and computed in code, no model call:

1. **Chain length**: the longest `after` path, and the number of items in one connected component. Today at most 12 items can be spawned at once, and `after` points only to earlier items (so the graph is a forest of chains). Offer when longest chain >= 5 or connected items >= 6 (settings, Q1).
2. **Shared files (predicted)**: the plan and each brief name files and folders. Extract path-like tokens from each brief (`apps/api/src/x.ts`, `docs/...`). Two items "share" when they name the same file, or the same folder two levels deep. Offer-worthy when more than half of the chained items share at least one file with a neighbour in the chain, or one file is named by >= 4 items (like `service.ts`, `status.ts`, `schema.sql`).
3. **Kind pressure**: database/workflow items already serialise automatically (`serial.ts`); count them. Several in one chain is a strong signal, because each waits for the previous Live.
4. **Exclusive items**: any item whose brief says rename/move/reformat (`tasks.exclusive`) makes the chain stop being parallel at all.

Score: one number from 0 to 100 and the reasons, for example "7 tasks in one chain; 5 name `service.ts`; 2 are database changes". Offer at >= 60 (setting). Show the reasons in the offer, never just a score.

### 1b. After tasks exist (live data)

For an existing chain (tasks linked by `depends_on` in one project) the same signals use real data, which is better than predictions:

- **Heads up overlap data**: `tasks.overlap` / `overlapNote` (PR files shared with other active tasks). Count task pairs in the chain with overlap.
- **Conflict history**: `task_rounds` of kind `conflict` (`conflicts.ts`) per task in the chain, and the number resolved by `ai` or `dani` (the owner). Two or more conflict rounds in a chain, or any `dani`, is a strong signal.
- **Cost so far**: Actions minutes and agent runs already used by the chain's tasks (from the usage data in #325), against what the remaining tasks would use.
- **Waiting time**: how long tasks sat in `awaiting` for `after_live` of the previous one.

When tasks are not yet started (state `awaiting` / `backlog`), the offer can still turn them into the computer task (section 4). When some are already Live, the computer task covers only the rest.

## 2. Where the offer appears

One decision, three places, same answer stored once (`plans.offer_choice`: `pending` / `one_task` / `computer` / `chain` / `dismissed`, on the planning task).

1. **`plan_to_tasks` (MCP and `POST /tasks/:id/plan/spawn`)**: when the score is high and no choice is stored, it creates nothing and returns the offer text with the reasons and three follow-up calls: `plan_to_tasks` with `mode: "one_task"` (the default, one big cloud task), `mode: "computer"` (creates the Do it task with the prompt) or `mode: "chain"` (today's behaviour). The first sentence reads well aloud, as every MCP reply does: "This is a big linked change of 8 tasks that touch the same files. Do it as one big task in OpenPocket, on your computer, or step by step?" This is how a voice assistant asks. A forced `mode: "chain"` is always allowed (Q7). The recommended answer is named first and `one_task` is what a bare "yes, do it" means.
2. **The board (web)**: on the planning task card, the "Turn into tasks" step (after all questions are answered) shows the offer as buttons ("Do it as one big task" primary, "Do it on my computer" and "Step by step" secondary) with the reasons under them. Editable change tasks are still shown, so the owner sees what the chain would be. A chain that already exists gets a one-line banner on its tasks: "These N linked tasks keep hitting the same files. Do the rest as one big task?" (section 1b), shown once per chain, dismissible.
3. **Notification**: none by itself. It is part of the planning task's existing "all answered" ask (A1 in the #366 table). No new push.

The planner can also help: planning sessions are told (workflow prompt) to say in the plan's `## Suggested tasks` when the tasks are "one piece", so the offer has a second, human signal. Optional, Q2.

## 2b. The one big cloud task (the default)

New task type value `task_type = 'big'` (a change task flagged `big`; kind, change type, preview rule, checks, deploy and the prod train work unchanged). Created by the offer, in state `queued` and started at once like any task, with the same dependencies as the plan's first step.

**The brief** is built by code (`bigbrief.ts`, same builder as the computer prompt, section 3): goal, answers, steps in build order, shared files, rules, plus the big-task protocol: "Work through the steps in order. After each step run the checks, commit with `OpenPocket #<n>: step <k>: <title>`, append one line to `docs/plans/<name>/progress.md` (step done, commit, what is next) and print `OpenPocket-Step-Done: <k>/<N>`. Never skip ahead. If you run out of room, stop cleanly after a finished step."

**Progress per step.** The session's hooks already post to `/hooks/progress`; the workflow reads `OpenPocket-Step-Done` lines (and commit subjects) into `tasks.big_done` / `big_total`. The card shows "Step 4 of 12: <title>" with a bar, each finished step as a feed line (never a push notification), and `task_status` says it in one sentence. `task_rounds` gets one row of kind `step` per step (commit, minutes, tokens), so cost per step is visible.

**Limits of a long cloud run and what to do about each**

| Limit | What happens | What OpenPocket does |
|---|---|---|
| GitHub Actions job time (6 hours, hard stop) | The job is cancelled mid-step, uncommitted work is lost | The run gets its own budget (`big.max_minutes`, default 300) and the session is told to stop cleanly after a step when 80% is used. The workflow always pushes the branch in an `if: always()` step, so finished steps are kept. A cancelled or timed-out run is not a failure: it is a checkpoint. |
| Agent context filling up | Quality drops long before the hard limit; one session cannot hold 20 steps | Planned in from the start: a run does **a slice** of steps (`big.steps_per_run`, default 5, or until the session reports it is getting full), then ends with a checkpoint: all work committed, `progress.md` updated. OpenPocket then sends a follow-up on the same branch ("continue from step 6"), the existing `continue_task` mechanism, with a fresh context. The brief of each slice is the plan plus `progress.md` plus `git log`, so a new session resumes exactly where the last one stopped. |
| Claude subscription / money limit (#325) | New runs are held | The estimate is shown in the offer. Each slice is a normal run, so `dispatchRun` and `holdForLimit` apply: the task is Paused with the usage reason, keeps its branch and checkpoint, and `resumeHeldRuns` continues from the next step when the limit is raised or the month turns. |
| GitHub Actions budget | Same | Same; slices run only the minimum checks per step, CI on the PR runs once at the end. |
| A step fails its checks and cannot be fixed | One bad step would burn the rest | The session stops at that step and says which; the task goes to Needs action with the failing step and a send-back that names it. Later steps are not tried on a broken base. |
| Conflict with main during a long run | Each slice already merges main first (existing step) | Conflict machinery unchanged (mechanical, then AI); one merge per slice, not per task. |
| Total runaway | A loop of slices | Hard cap `big.max_slices` (default 6 per task) and `big.max_minutes_total`; then Needs action with what is done and what is left. |

**Checkpoint and resume, step by step.** The truth is on the branch: commits (one per step) and `progress.md`. `tasks.big_done` is a cache that `refresh` can rebuild from the commit subjects. If a slice dies without reporting, the next slice starts from the last committed step. "Resume" is therefore automatic after a limit, and manual ("Continue") after an owner pause.

**Reviewing it.** One PR, one commit per step, a summary per step in the description, one preview only if the diff is visual, one Approve. If the owner wants part of it, "Split off the rest" is a follow-up task, not a rerun.

## 2c. Task sizing is a first-class choice: small, middle ground or one big task

The offer is not only "big chain or not". Whenever a plan is about to become tasks (`plan_to_tasks`, the planning card), OpenPocket weighs **three sizes** and the owner picks one:

| Size | What it is | Mode |
|---|---|---|
| **Small tasks** | One task per plan item, as today (a chain when items depend on each other). | `chain` |
| **Milestones (middle ground)** | A few big tasks, each one a coherent slice of the plan (for example "database and API", "web screens", "docs and tests"), each with its own branch, PR, checks and approval, in build order. Steps inside a milestone work like the big task (section 2b). Items are grouped by shared files and by the plan's own order, never split across milestones. | `milestones` |
| **One big task** | The whole plan as one `big` task (section 2b). | `one_task` |

The computer prompt (section 3) is still an extra on top, for developers, not a fourth size.

**Trade-offs, said in plain words in the offer** (one line each, no jargon):

- *Efficiency and cost, better with bigger tasks:* each task starts a cold agent that re-reads the project; each task has its own CI run, sync with main and deploy; tasks on the same files collide and need conflict fixes; chained tasks wait for each other to go live.
- *Reviewability and control, better with smaller tasks:* each PR is short and easy to read; the agent stays close to the code it is changing; each slice can ship early and be undone alone; one bad step does not hold up the rest.
- *Risk, worse with bigger tasks:* all-or-nothing (one problem blocks the whole PR); a long run meets the limits in section 2b (6-hour job, context, budget).

**Recommendation.** OpenPocket recommends one size and names it first, with the reasons, and a bare "yes" means the recommendation. The owner can always pick another.

1. Inputs: the signals from section 1 (chain length, shared files, kind pressure, exclusive items, and for existing tasks overlap and conflict history), the plan's item count, and the estimated size of the steps.
2. Signals set the *shape*: a tightly linked chain on shared files leans to fewer, bigger tasks; independent items (few shared files, no chain) lean to small tasks, because they already run in parallel without collisions. Several clusters of linked items, each cluster independent of the others, lean to **milestones**: one per cluster.
3. The **review style setting** sets the *tilt*:
   - `convenient` (default for most cloud users): prefer one big task, or milestones when the plan is long or has independent clusters.
   - `strict` (advanced and enterprise teams that review every change closely): prefer small tasks, and milestones at most when a chain is very tight; never `one_task` as the recommendation (still selectable).
4. Hard guards that override the tilt: a plan with a database item and a workflow item is not put in one task (they must run alone and be approved separately, `serial.ts`); a plan over `sizing.max_big_steps` (default 25) is offered as milestones, not one task.

Example reply: "This plan has 12 steps that keep touching the same files. I recommend two milestones: the data and API part (steps 1 to 7) and the screens (steps 8 to 12). Or one big task: cheapest, but all or nothing. Or 12 small tasks: easiest to review, but slow and with conflicts. Which do you want?"

**Where the review style lives.** A per-user setting `review_style` (`convenient` / `strict`) with an optional per-project override (`projects.review_style`, null = use the user's). Default `convenient`. It is shown in Settings with one sentence for each choice, and the offer shows which one it used ("because your review style is convenient") with a link to change it. In single-owner mode it is one global value; in multi-tenant mode (`feat/multi-tenant-saas-plan`) it belongs to the user, and an organisation may set `strict` as a floor members cannot loosen. The setting only changes the recommendation, never removes a choice, except the org floor.

**Milestone mechanics.** Milestones are created like `spawnTasksFromPlan` items: a chain of N big tasks, each `after_live` of the previous (default) or `after_ready` (builds on the previous branch), each with its own step list, progress and slices. Grouping is computed in code (`sizing.ts`): connected components first, then split a long component at the points with the fewest shared files, aiming at 4 to 8 steps per milestone (`sizing.milestone_steps`). The owner can edit the grouping on the card before starting, like editable change tasks today.

**Stored choice.** `plans.offer_choice` gains `milestones`; the chosen size and the recommendation are both stored so the usage view can later show whether recommendations were followed and which size cost what.

## 3. What the prompt contains

The same builder makes the brief for the big cloud task (2b) and the computer prompt; only the setup and finish sections differ. The "Do it" computer task stores one prompt (`tasks.computer_prompt`), built from the plan, not by a model call, so it is repeatable and testable (`computerprompt.ts`). It is shown in the task with a copy button, and returned by MCP `task_status` and `task_details`. Sections:

1. **Header**: project, repo, the one branch (`feat/<name>`, started from `main` as always), the expected PR title `OpenPocket #<n>: <title>`, and "commit subjects start with `OpenPocket #<n>: `".
2. **Setup**: `git fetch origin && git checkout -b feat/<name> origin/main`.
3. **Goal**: the plan's Goal section, plus the owner's answers to the open questions (same `briefWithAnswers` used today), so decisions are not lost.
4. **Steps in build order**: each would-be task as a numbered step, with its title, its brief, and "(after N)" taken from the `after` links. One commit per step, with the step number in the subject.
5. **Files**: the files each step names, and the files from Heads up and past conflicts that several steps share ("steps 2, 4 and 7 all change `service.ts`: do them in this order").
6. **Tests and checks**: the repo's `typecheck`, `test`, `build` commands (and `ui:check` where relevant) to run after each step and before the final push.
7. **Rules**: the project's CLAUDE.md rules that matter on a computer: additive `schema.sql`, never deploy, never touch a deployed database, no secrets in files, the `OpenPocket-Todo` / `Step` / `Manual` lines are not needed (that is for OpenPocket sessions).
8. **Finish**: `git push -u origin feat/<name>`, open one PR titled as above with a summary per step, and "do not merge; OpenPocket tracks it".
9. **Plan text**: the whole plan inside `<plan>` tags, as in today's briefs.

Size: capped (plan text up to 30,000 characters like today); over the cap, the prompt links the plan file on the default branch instead of inlining it.

## 4. How the computer task is tracked

New task type value `task_type = 'computer'` (a change task with a `computer` flag, so the kind, change type, preview rule, checks, deploy and train all work unchanged).

- **Created**: state `awaiting_push` (new, shown as a Needs-action item "Run this on your computer": group `computer`, A2-style, with the copy button, the branch name and "Done, I pushed it"). The branch name is reserved and unique. No run is dispatched, no minutes used.
- **Detecting the push**: the existing sweep and the GitHub push/PR webhook path look for the branch and an open PR from it. Either one moves the task: branch exists with no PR -> "Pushed, open the PR" (or OpenPocket opens it, as it does for sessions: Q4); PR open -> `refresh` takes over, so checks, preview (only if visual, `previewrule.ts`), Ready, Approve and the prod train all work as for any task.
- **PR title and number**: if the owner's PR title lacks `OpenPocket #n:`, OpenPocket prefixes it (as re-sync does for open PRs). If the owner opens the PR on a different branch, they can paste the PR number into "Link a PR" (fallback).
- **History**: one `task_rounds` row of kind `computer` at creation (prompt stored), one when the PR is found, then the usual rounds. Files are the PR's files, as today.
- **Follow-ups**: send-back after failing checks works on the same branch through OpenPocket (a normal `continue_task`), or the owner pushes more commits. Both are fine.
- **Never pushed, never stuck**: a computer task has no deadline that fires a stuck alarm for the first N days; after N days (setting, Q3) a quiet reminder: "Still waiting for your push. Cancel, or move it back to OpenPocket?" Never auto-cancelled.
- **Move it back to OpenPocket**: "Do it in OpenPocket instead" before a push creates the original chain from the stored items (the items are kept on the task), and closes the computer task.

## 5. What happens to the replaced tasks and their dependents

Two cases.

**A. Chosen before the tasks exist (the normal case).** The would-be tasks are never created. The items are stored on the Do it task (`computer_items`) for the prompt and for "Do it in OpenPocket instead". `plan_spawned` on the planning task holds the one id. Nothing else depends on them, because they never existed.

**B. Chosen on an existing chain (section 1b banner).**
- Tasks not started (`awaiting`, `backlog`): closed with the note "Replaced by #n (done on the computer)", their branches never made. Each has a `replaced_by` pointing to the new task.
- Tasks running or Ready: not touched silently. The offer lists them and says what happens: running ones are paused (`stop_task`) first, Ready ones are left to merge normally and are removed from the prompt's steps ("steps 1 to 3 are already in `main`").
- Live tasks: stay, and the prompt starts from the first step that is not Live.
- **Dependents of a replaced task** (anything with `depends_on` pointing at it, plus `deploy_after` / `send_after` lists naming it): re-pointed to the Do it task with the same criterion (`after_live` stays `after_live`). `after_ready` on a branch that no longer exists is changed to `after_live` with a note, because the computer branch is not Ready in OpenPocket's sense until its PR exists (Q8). A dependent in another plan/project is only re-pointed when it is in the same project (deps are per project already).
- The existing rule that a closed blocker blocks its dependent (`dep_block`) does not fire for a `replaced_by` task: the check treats "replaced" as "the replacement's state", so nothing shows as Needs attention.
- If the Do it task is itself closed or its PR is closed unmerged, dependents get the normal `dep_block` (never started silently).

## 6. Fit into the central rules table (#366)

New ask row, placed between A2 and A3 (first match wins, so it needs a fact that nothing earlier matches):

| # | When (facts) | Lead | Group | Primary button | Check line | Source |
|---|---|---|---|---|---|---|
| A2b | task is a computer task, state `awaiting_push` | Do it | Needs action, computer | Copy prompt; Done, I pushed it | "Run this prompt in Claude Code on your computer, then push `feat/<name>`" | `computerprompt.ts`, `status.ts` (new) |
| A1b | planning task, all questions answered, the chain score is high, no choice yet | Choose | Needs action, Answer | Do it as one big task / On my computer / Step by step | the reasons ("8 tasks, 5 touch `service.ts`") | `chainscore.ts`, `plan.ts` |

An ask kind "Do it" with a prompt is the A2b row: its "prompt" is the copyable text, its group is the existing `computer` group (so nobody needs to learn a new bucket), and once the PR exists the task leaves it and falls into A4/A8 as any change.

Lifecycle rows to add (task type `computer`):

| State | Event | Next state | Ask | Deadline (settings key, default) |
|---|---|---|---|---|
| (new) | plan offer answered `computer` | `awaiting_push` | A2b | `computer.reminder_days`, 3 |
| `awaiting_push` | branch pushed, no PR | `awaiting_push` (sub-state "pushed") | open the PR (or auto, Q4) | none |
| `awaiting_push` | PR opened | `ready` path of the normal change lifecycle | A4 / A8 | none |
| `awaiting_push` | owner cancels or "Do it in OpenPocket instead" | `closed` (+ chain created for the second) | none | none |
| any | replaced task closed | `closed`, `replaced_by` set | none | none |

Gates and settings: the offer is a gate on `spawnTasksFromPlan` (a row with a guard, not code in callers, per the #366 principle). Settings keys, each with a code default and a test: `chain_offer.enabled` (true), `chain_offer.min_chain` (5), `chain_offer.min_items` (6), `chain_offer.min_score` (60), `review_style` (`convenient`, per user with a per-project override), `sizing.max_big_steps` (25), `sizing.milestone_steps` (4 to 8), `computer.reminder_days` (3). Rules in code, numbers in settings, as #366 decided.

## 7. What it saves

Per chain of N tasks that share files (numbers to measure, not promised):

- **Agent runs**: OpenPocket runs one session per task, plus one per follow-up and per conflict resolution. A computer session is one, in the owner's own Claude Code. Saves N-1 first runs and every conflict-resolution run (Resolve conflicts with AI, up to 2 per branch).
- **Actions minutes**: each task costs a coding run, checks on its PR, a preview only if visual, a "Sync with main before Ready" run, and batch syncing at deploy. One PR is one set of checks and (at most) one preview. The real Actions budget ($60 a month) is the scarce thing (#325); the estimate shown in the offer is N times the project's median task minutes (from usage history) against one.
- **Conflict fixes**: tasks in a chain touching one file conflict with each other (conflict rounds, `ai` and `dani`). One branch has none between its own steps; only one merge with main.
- **Waiting time**: a chain with `after_live` waits for each task's deploy before the next starts. One PR is one deploy.
- **Owner taps**: N Approves and N deploy confirmations become one.

What it costs: the owner's attention and a session on their computer (their subscription, not OpenPocket's money limit), a larger single PR to review (see Q9), and no per-step previews, so a visual chain gets one preview at the end.

The offer shows an estimate ("about 90 Actions minutes and 12 agent runs in OpenPocket, about 8 minutes and no agent runs this way") and OpenPocket records the actual: `task_rounds` for the computer task and the usage view (#325) later show chains done on the computer, so the saving can be reported with `GET /usage/...` like the preview savings.

## 8. Risks and edge cases

- **The prompt is not run**: the task sits; reminder after 3 days (setting); "Do it in OpenPocket instead" always available.
- **The owner runs part of it**: the PR can contain fewer steps; the check line says which steps the commit subjects mention; the owner decides what to do with the rest (a normal follow-up or a new task).
- **Plan changes after the offer**: the prompt is built at creation and stored; "Rebuild the prompt" re-runs the builder from the stored items and the current plan, only before the push.
- **Big PR**: more than 40 files makes the task `exclusive` today (waits for every other open task and others wait for it). A Do it task starts as exclusive-when-pushed only, not while waiting for the push, so it does not block others for days (Q10).
- **Voice**: the MCP offer must work with two spoken answers ("on my computer" / "in OpenPocket") and never create tasks on a guess; `mode` is required once the score is high.
- **Autopilot (#303)**: never chooses for the owner; with autopilot on, a high-score plan stays at the offer (Q5).
- **No double creation**: the existing `claimPlanSpawn` claim covers both modes, and the Do it task id goes into `plan_spawned`.

## Suggested tasks

1. Chain score: pure module that scores a plan's items for a big linked chain, with reasons, and tests on a 20-task fixture
2. Shared brief builder: pure module that builds the big-task brief and the Claude Code prompt from the plan, answers and items, with snapshot tests (after 1)
3. Big cloud task: `big` flag and columns, the step protocol, slices with checkpoint and resume on the same branch, per-step progress on the card, time and slice limits (after 2)
3b. Task sizing: `sizing.ts` pure module that recommends small / milestones / one big task from the signals and the review style, groups items into milestones, with tests (after 1)
3c. Review style setting: per user and per project, Settings UI and MCP read, default `convenient` (after 3b)
4. The offer in `plan_to_tasks`: gate (three sizes, recommendation and trade-offs in plain words, from 3b), `mode` argument with `one_task` as default, MCP reply a voice assistant can ask, web buttons on the planning card (after 3)
5. Do it (computer) task: `awaiting_push` state, creation and branch reservation, "Do it in OpenPocket instead" (after 4)
6. Push and PR detection for the computer task: sweep finds the pushed branch and PR, prefixes the PR title, hands over to `refresh` (after 5)
7. Replace an existing chain: banner from live overlap and conflict data, close replaced tasks, re-point dependents (after 4)
8. Rules table and settings: add rows A1b, A2b and the big-task lifecycle rows to the #366 table, settings keys with defaults and tests (after 4)
9. Savings report: estimate in the offer and actuals in the usage view (after 4)

## Open questions
### Q1. When should OpenPocket offer "do it on your computer": at 5 tasks in one chain, or later?
Context: too low and every small plan gets nagged; too high and the 20-task case is the only one caught. Offer needs a number for chain length, plus a score from shared files.
Assumed: Offer when the longest chain has 5 or more tasks, or 6 or more tasks are linked, and the shared-files score is 60 or more; all three are settings.
Type: business
Answer: Not by task count alone. Every task gets an effort score, always on and not removable: estimated at plan time (files, steps, size), and the actual effort recorded after the run (diff size, run time, tokens) so estimates improve. Risk stays a separate score for approvals. The offer to run as one task or milestones is driven by effort vs the fixed per-task overhead (cold start, CI, waits, approvals): recommend merging when a chain of tasks that must run one after another has several low-effort tasks. Shared files, and later steps building on files an earlier step creates, make the recommendation stronger but are not required (a chain of all-new files still qualifies). Thresholds are settings.

### Q2. Should planning sessions be told to flag "this is one piece" in their plan?
Context: a human-written signal helps where file names are not in the briefs, but it adds a line to every planning prompt.
Assumed: Yes, one optional line in the workflow prompt; the offer works without it.
Type: technical
Answer: No "this is one piece" line. Instead, every task created from a plan records which plan it came from (a link to the planning task), shown briefly on the card and in MCP replies as "Plan #120" (the plan's task number). OpenPocket uses that link, with the effort scores and dependencies, to group the plan's tasks and decide the offer; the planning session doesn't need to flag anything.

### Q3. How long should a Do it task wait for your push before OpenPocket reminds you?
Context: it has no running job, so nothing marks it stuck; a quiet reminder keeps it from being forgotten.
Assumed: 3 days, one quiet reminder, never auto-cancelled.
Type: business
Answer: No reminder. The "do it on your computer" task sits in Needs action as a Do it until the owner pushes or closes it; that is reminder enough. Never auto-cancelled.

### Q4. After you push the branch, should OpenPocket open the pull request for you?
Context: for OpenPocket sessions OpenPocket opens the PR (a PR opened by the workflow would not trigger CI). Here you push, so either you open it or OpenPocket does.
Assumed: OpenPocket opens it when it sees the pushed branch, with the title `OpenPocket #n: title` and a summary per step; you can still open it yourself.
Type: technical
Answer: Yes. The owner's only job is to push; OpenPocket gives the user the minimum work. As soon as OpenPocket sees the pushed branch it opens the pull request itself (title "OpenPocket #n: title", summary per step), moves the Do it task off Needs action, and from then on tracks it like any task (checks, Approve, train). The owner never has to open a PR.

### Q5. May autopilot (#303) ever choose "do it on the computer" or "in OpenPocket" for you?
Context: #303 Q3 lets technical-only plans start their tasks by themselves; this offer is a choice that changes cost and effort.
Assumed: No. A plan with a high chain score always stops at the offer, even in hands-off mode.
Type: business
Answer: No. A plan with a high chain score always stops at the offer, even in hands-off mode.

### Q6. Is it fine to add rows A1b and A2b to the #366 rules table before you have approved that table?
Context: #366's draft is still waiting for your corrections; this plan writes its rows to merge into it, and the "Do it" ask reuses the existing Do on the computer group.
Assumed: Yes, add them when the #366 table is built, as part of the same table, not before.
Type: technical
Answer: Build them into the table from the start: once this plan's answers are final, add the two rows (A1b, A2b) to the brief of #366 milestone 2 (task #420, which creates the lifecycle table) so the table is created with them. Only if #420 has already started, add them right after it as a small follow-up in the same table.

### Q7. Should you always be able to choose "in OpenPocket" for a big chain, and should OpenPocket remember that choice for this plan?
Context: the conflict strategy (parts 1 to 4) makes chains workable in OpenPocket, so the offer is advice, not a rule.
Assumed: Yes: "in OpenPocket" is always allowed, it is stored on the plan, and the offer does not come back for that plan except as the one-time banner once tasks show real conflicts.
Type: business
Answer: Yes: "in OpenPocket" (small tasks) is always allowed, it is stored on the plan, and the offer does not come back for that plan except as the one-time banner once tasks show real conflicts. The offer must explain the choice plainly: one big task (or milestones) is faster and cheaper but you review it at the end; small tasks are slower but you see and approve every step before the next one, so you keep more control, can review closely and stay closer to the code ("slowly and surely"). Neither is framed as wrong.

### Q8. When a task that waited for a replaced task used "after ready", should it now wait for the computer task to be Live?
Context: the computer branch only becomes "Ready" in OpenPocket once its PR passes checks, which can be much later, so "after ready" would be misleading.
Assumed: Yes, switch it to "after live" with a note on the task.
Type: technical
Answer: Yes, switch it to "after live" with a note on the task.

### Q9. Is one big pull request acceptable to review, or should the prompt ask Claude Code for several PRs in a row?
Context: one PR is cheapest and simplest to track, but is harder to look at; several PRs bring back part of the chain cost.
Assumed: One PR, with one commit per step and a summary per step in the description.
Type: business
Answer: One PR, with one commit per step and a summary per step in the description.

### Q10. Should a pushed Do it PR with more than 40 files make everything else wait for it (the exclusive rule)?
Context: today more than 40 files makes a task exclusive, which blocks every other open task on the project; a big chain will usually exceed 40 files.
Assumed: Yes, but only after the PR exists, not while it waits for your push.
Type: business
Answer: Yes, but only after the PR exists, not while it waits for your push.

### Q11. Should the offer also appear for an existing chain (banner on the tasks), or only when a plan is turned into tasks?
Context: the 20-task chain from #366 already exists; catching chains after the fact needs the live overlap and conflict data and can interrupt running work.
Assumed: Both, but the banner only for tasks that have not started; running ones are never replaced without you choosing.
Type: business
Answer: No. Only offer when a plan is turned into tasks; no banner or re-check for existing chains (a rule useful once but kept forever isn't worth it). Today's pre-existing chains are handled by hand. Replacing the "real conflicts" banner idea: a separate, later proposal to measure task flow efficiency (how smoothly tasks flow: conflicts, send-backs, bounce-backs, waiting) and, when it's low, recommend ways to improve it (such as merging tasks). Not part of this plan.

### Q12. Is one big cloud task the right default, with the computer prompt only as an extra?
Context: most users do not know VS Code or Claude Code, so the default must work from the phone; the computer option stays for developers.
Assumed: Yes. `one_task` is the default and the recommended answer; the computer option is shown smaller.
Type: business
Answer: Yes. one_task is the default and the recommended answer; the computer option is shown smaller.

### Q13. How many steps should one cloud slice do before it checkpoints and continues with a fresh context?
Context: too many and the agent's context fills and quality drops; too few and each slice re-reads the plan.
Assumed: 5 steps per slice, at most 6 slices per task, 300 minutes per run (under the 6-hour job limit); all settings.
Type: technical
Answer: Feature-based, not a fixed step count. Inside one big task, each feature (step) is done by one fresh agent session: finish the feature, commit and push, then a fresh session starts the next feature from that point (like the owner's own habit: one new conversation per feature). A session hands over mid-feature only if its context is getting full. Keep a safety cap per run under the 6-hour job limit (300 minutes, setting). Several small features go into one task and branch only when they belong together (same plan, building on each other); unrelated small features stay separate tasks so they run in parallel and go live independently.

### Q14. If one step cannot pass its checks, should the big task stop there?
Context: carrying on would build later steps on a broken base, but stopping leaves the rest undone.
Assumed: Stop at that step, go to Needs action naming the step, and continue after a send-back.
Type: business
Answer: Yes, stop at that step. Following the #366 failure rule, OpenPocket first sends it back to the agent itself (at most 2 tries); only if it still fails does it go to Needs action naming the step. After a fix it continues from that step.

### Q15. Should the default review style be "convenient" for everyone, with "strict" opt-in?
Context: most OpenPocket cloud users do not read code closely and want the cheapest, fewest-taps path; advanced and enterprise users want small reviewable PRs.
Assumed: Yes. `convenient` by default (recommends one big task or milestones); `strict` chosen in Settings, per user with a per-project override.
Type: business
Answer: Yes. convenient by default (recommends one big task or milestones); strict chosen in Settings, per user with a per-project override.

### Q16. Should milestones be offered at all in the first version, or only small versus one big task?
Context: milestones need grouping logic and the owner editing groups; they are the middle ground most plans of 10 or more steps would want.
Assumed: Yes, offered from the start; grouping is automatic and editable, 4 to 8 steps per milestone.
Type: business
Answer: Yes, milestones are offered from the start (no later phase). Grouping is automatic and editable: each milestone is a group of related features that makes sense to go live together (feature-based, matching Q13), roughly 4 to 8 steps each; each milestone goes live on its own.
