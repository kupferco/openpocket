# Plan: Central task rules audit and task lifecycle harness

- Task: #366
- Title: Central task rules audit
- Date: 2026-11-20
- Link: the OpenPocket URL/?task=366

## Goal

Today the question "what is this task and what must the owner do?" is answered in many files, each with its own
partial copy of the rules. The label is chosen by the *riskiest* fact (database > workflow > manual > planning >
visual), but the owner's real questions are about the *ask*:

1. Do I need to do anything, yes or no?
2. Is there something for me to see (visual)?
3. What exactly do I check, in one line?
4. Is there a step only I can do, and does it block the merge or can it wait?

**Scope widened (follow-up, 2026-11-20).** The owner wants to stop patch fixes and build a grounded harness for the whole task
lifecycle: one state machine (part B), the deploy pipeline inside it (B4), and a migration that removes today's patch-style
automations (part C). Parts 1 to 5 (the rules table) are the *what does the owner do* layer; part B is the *what is the task
doing* layer, and the two read each other.

**Scope widened again (follow-up 2, 2026-11-20).** Part D adds CI and GitHub Actions efficiency to the harness: checks are
important, but the budget (raised from $30 to $60 a month) is being spent on runs that repeat a result we already have.

**Scope note (follow-up 3, 2026-11-20).** The prod deploy train redesign has its own planning task, **#368**, and the merge
queue for combined deploys has **#369**. This plan references them and describes only how the state machine and harness
connect to them (B4); it does not design them.

This is a plan. No app code changes. It audits where the rules live, proposes one declarative rules module that every
reader uses, and splits the move into small safe tasks.

## Owner decisions after reviewing the rules (follow-up 2026-11-20, final)

The owner reviewed `rules-plain.md` rule by rule and agreed all of it (see that file, which lists each change). **Where an older
section, answer or table of this plan says otherwise, this section wins**; the older text is kept for the reasoning. The wording is
now fixed:

1. **Three asks, one button.** Needs action has Preview (something visual to look at, then Approve), Review and approve (nothing
   visual, a short note of what changed) and Do it (a step only the owner can do). The words "Look at it", "Do on the computer" and
   "Send back to fix" are dropped for the owner; "Preview" is used only when there is something to see. The main button is **Approve**
   and means live: the owner never sees Merge, Merge to main or Deploy to prod. Secondary: Backlog and **Go live after…**.
2. **Preview only for visual changes.** Docs, plans, pipeline, database-only and backend code get no preview build. This replaces the
   Q7 answer and the "database change with a preview is Look at it" rows (A5, #363, #344, #240); a database-only task has no
   preview on the collapsed card, only an optional link in the expanded details.
3. **Chips and risk.** Kind chips Database, Code, Workflow (several allowed, the filter matches any) and a risk level on every task
   (replaces the Q2 "one chip plus badge"). A task never mixes a workflow change with a visual change: planning splits them into two
   tasks (replaces the #330 rule).
4. **Manual steps.** A blocking step stays under Do it until done; the "later" line, "Make this a task" per step and the Q4/Q5
   blocking-versus-later marking are dropped (#140 is handled by the session not asking for steps that merging does not need). The owner
   takes a blocking step off the list with Backlog or "bring back after task X"; when X is live the task returns straight to Do it.
5. **Failures.** The agent-fixable ones are sent back by OpenPocket itself (max 2 tries), then become Do it. Conflict fixes and similar
   machine fixes go by risk score (an AI fix adds points; under the project's risk limit it goes through, over it, Review and approve).
   After approval, a GitHub merge refusal where "update from main" finds nothing to update retries going live by itself.
6. **One approval.** Staging is treated like prod (Review and approve; data loss said plainly; a preview never asks). The GitHub
   production-environment approval is off by default; OpenPocket's approval is the one. A prod database change keeps the 4-digit code
   (or the phone with enhanced security).
7. **Notifications.** No push for working, queued, awaiting, backlog, going live, live; a per-user setting "tell me when it goes live".
   Budget events always push via ntfy: what is paused, how much is spent, what to do. The $100 money limit and $60 Actions budget stay.
8. **Stuck handling.** Fix at the source (every finish is reported reliably). Safety net: every 10 minutes, tasks with no change for 20
   minutes; each catch is logged as a bug naming the missing event; one quiet retry for safe actions only, then Needs action "Stuck:"
   line, one button and a push; an unknown state shows as needing the owner. Agent runs have no total time limit: after 5 minutes without
   progress output ask GitHub whether the run is alive, stuck only if not.
9. **Deadlines (per project, tunable):** checks 15 min, preview 15, staging 15, conflict 10, queued for prod 10, merging 10, prod
   deploy report 10 (real deploys take about 5; replaces the 20 from #368 Q7 and the 45 in B2). Owner approval and awaiting other
   tasks: none. These replace the numbers in B2/B3 and Q12.
10. **Kept as is:** database and workflow tasks one at a time, the exclusive rule (rename/move/reformat, 40+ files), 7-day archive.
11. **Where rules live.** The rules are the schema: one typed TypeScript table (state + event gives next state, owner ask, deadline),
    shared by all projects, read by XState, changed by task and PR; XState can render it as a read-only diagram. Each project's own
    configuration (deadlines, risk limit, autopilot, train switch, notification preferences) is database settings, editable in the app.
    Each task's state is in Postgres.

## The framework: events, task types, rules table (decided in Q10)

The owner chose one spine for everything below. Parts 1 to 5 (what the owner must do), B (the lifecycle), C (migration) and D (CI)
are all read as **three layers**. No feature keeps rules of its own; the board, notifications, deploy gates, budget gates and the
autopilot (#336) read layer 3.

**Layer 1. Events: everything that happens on the GitHub or system side.** One closed list in `events.ts`, each with
`started`, `finished` and `failed` (some also `timed_out`). Every hook, sweep read and owner tap is turned into one of these before
anything else looks at it.

| Event | Started by | Finished / failed come from |
|---|---|---|
| `agent_run` (first, follow-up, send back, sync) | dispatch of `openpocket.yml` | `/hooks/run`, run conclusion |
| `checks` (typecheck, test, build, browser) | PR push | check runs; result stored by tree (D4 R1) |
| `preview_deploy` | PR push | `/hooks/preview`, Environment status |
| `conflict` (with main) | merge or sync attempt | resolver result (mechanical, AI, owner) |
| `staging_deploy` | `deploy_to_staging` | `deploy.yml` run |
| `prod_approval` (GitHub Environment, database plan) | `deploy.yml` waiting | owner approval, rejection |
| `merge` (PR to main) | owner confirm, train departure | merge result |
| `prod_deploy` (push to main) | merge | `/hooks/deploy`, `reconcileProd` |
| `pr_closed`, `owner_action` (answer, stop, continue, close, mark live, archive) | GitHub, owner | immediate |
| `budget` (Actions or money limit reached) | usage read (#344) | month rollover, owner raising the limit |
| `deadline` | the clock | `enforceDeadlines` |

**Layer 2. Task types.** The kind flags from part 2a (`planning`, `preview`, `review`, `database`, `workflow`, plus the manual
step flag `blocking` / `later`), computed once as facts. A type decides *which* events and gates apply (a planning task has no
preview and no deploy; a database task has the approval gate), not the label.

**Layer 3. The rules table, the central brain.** One declarative table (`lifecycle.ts` + `taskrules.ts`): for each
(task type, current state, event) it gives the **next state**, **what the owner must do** (the ask, or "nothing"), and the
**deadline** before the task counts as stuck, with the one escalation. Gates (checks green, approval, budget not used up, one heavy
deploy at a time) are guards on rows, not code in callers. The prod train (#368) and merge queue (#369) appear as states, guards and
deadlines of this table and own nothing else.

**Engine.** Do not hand-roll it. Evaluate **XState** (TypeScript, declarative, can draw the state diagram from the same definition)
for the machine, with the durable state in Postgres (`tasks.state` plus the `task_transitions` log, C2); the machine is rebuilt from
the database on every event, so any instance can drive it and nothing lives in memory. One `enforceDeadlines` step reads the table and
fires `deadline` events; per-state watchdogs are deleted as their rows land. Spike first (step E1 below): a pure-function wrapper so the
table stays plain data and XState can be swapped out. **Temporal** (durable workflow engine) is the heavier alternative: it gives
timers and retries for free but needs its own server or paid cloud, a worker process and a second place where state lives; too much
for one Cloud Run service with two instances. Revisit only if the table outgrows Postgres timers.

**Recovery and stuck rule (Q11).** When a deadline passes, the table allows one quiet recovery for safe, repeatable actions only
(re-read GitHub, restart a batch, re-dispatch a run that never started). Never for anything that merges, deploys or approves. If it is
still stuck, the task goes to the existing Needs action stage with a "Stuck: <what>" line and one button (Q13), plus a notification.

**Budget gate (Q18).** "Actions budget used up, no new runs" is one gate in layer 3 using #344's numbers ($60 a month across all
repos, warnings at 50%, 80%, 95% and on projected run-out, pause at the monthly money limit). It is not a separate system.

**CI rules (Q19 to Q22).** Result reuse by tree (R1), skipping no-change follow-ups (R2), verify-at-deploy that fails closed (R3), path
skipping and docs-only preview skipping (R4, Q21) are rows and guards of the same table. No self-hosted runner now (Q22): self-hosted
runners on public repos run code from outside pull requests next to your credentials; revisit only if the bill stays over about $40
a month after R1 to R9, and then only with throwaway runners and no secrets on them.

## Where the brain lives (owner decision, follow-up 2026-11-20 13:51)

Three homes, one each, nothing duplicated:

| What | Lives in | Changed by | Why |
|---|---|---|---|
| **The rules**: events x task types -> next state, owner ask, deadline, guards | Code: `lifecycle.ts` + `taskrules.ts`, one place in the repo | Pull request | Versioned, reviewed, tested; a rule change is a diff with a test, never a click |
| **Tunable numbers**: deadlines, Actions and money budget limits, warning percentages, autopilot choices (what it may do alone) | Database, a `settings` table (key, value, who changed it, when) | The owner, in the app, no deploy | Numbers change often and carry no logic; the code holds a default and the table only overrides it |
| **Each task's current state** (and the transition log) | Postgres: `tasks.state`, `task_transitions` | The machine only, through `transition()` | Durable; no process memory, so any Cloud Run instance can drive any task (this is the #367 root cause) |

Rules for the split: a setting may change *how long* or *how much*, never *which transition exists*. A setting that is missing or
invalid falls back to the code default and says so in the log. The rules table names each setting by key (for example
`deadline.prod_queued_grace`), so the board and the Settings page show the same number, and a test checks that every key the table
uses has a default. Autopilot choices (#303) are settings of the same kind: they pick among actions the table already allows, so the
owner can never switch on a transition the code does not have.

**The owner does not configure the rules from scratch.** The first change task (R0 below) drafts the whole table, pre-filled, and a
one-page plain-English version, and the owner reviews and corrects it; nothing is built on it until he does.

Sources the draft is filled from (each row cites its source, so a correction is easy to trace):
- the current code: `needs.ts`, `status.ts`, `kind.ts`, `changetype.ts`, `serial.ts`, `failure.ts`, `autodeploy.ts`, `recheck.ts`,
  `sweep.ts`, `service.ts` (part 1 inventory lists the exact functions)
- #303 autopilot (what may run alone, kinds table), #296 notifications (what is worth a push and in which words),
  `plan-task-types.md` (planning type, kinds), #367 root cause (`stuck-tasks-root-cause.md`), #368 (train), #369 (merge queue), and
  this plan's answers (Q1 to Q25)

**R0 deliverable, two files, reviewed by the owner:**
1. `docs/plans/366-central-task-rules-audit/rules-draft.md`: the full table, one row per (task type, state, event) with columns
   next state, owner ask, deadline (a settings key), guard, driver and source. Where the sources disagree, the row says so and gives
   the proposed answer, marked "to confirm".
2. `docs/plans/366-central-task-rules-audit/rules-plain.md`: one page, plain English, grouped by what the owner sees, for example:
   - "A database task with a preview: you look at the preview first, then approve the database change. Risk shows as a badge, it
     does not replace 'Look at it'."
   - "A planning task: you answer the questions; nothing is deployed."
   - "A task whose only manual step is trying the app on a device: nothing blocks merging, so you can approve; the step stays as a
     to-do."
   - "A task waiting on the system (running, queued for prod, deploying): you do nothing; if it passes its deadline it is retried once
     and then shows as Stuck."
   Each line ends with a "Right? yes / change it" checkbox so corrections are quick.

The code is generated from, or tested against, the approved draft: the golden tests of T1 keep today's behaviour, and the corrected
draft becomes the target the later rows move to.

## Related plans (read before writing)

Read on `main`: `plan-task-types.md`, `sketch-stage.md`, `inline-screenshots-on-task-cards.md`,
`303-autopilot-review-and-plan`, `296-review-notification-system`, `325-usage-and-analytics-view`; and the open
branches (`origin/feat/autopilot-review-and-plan`, `origin/feat/autopilot-settings-and-templates`,
`origin/feat/plan-conflict-strategy`, `origin/feat/kind-chip-and-filter-in-the-web-ui`). Overlaps, all raised as questions:

- **plan-task-types (kinds):** it says "riskiest wins" and a single kind chip. This plan keeps the detection
  (`kind.ts`, `changetype.ts`) but changes what a kind *means*: flags, not one winner (Q1, Q2).
- **#303 autopilot:** it already decided "the owner sees only visual changes" and Q12 "a manual step not needed to merge
  is split into its own task". This plan generalises that into a `blocking` / `later` flag on each manual step (Q4) and
  makes the autopilot engine (#336) a *reader* of the same table instead of owning a second kinds table (section 3 of #303,
  `canAutoDeploy`). Where #303 says "Pipeline-type changes, anything needing Manual/Step: never skips", this plan would
  relax it for `later` steps (Q4).
- **#296 notifications:** it inventories ~40 notification cases and their wording. This plan only supplies the *ask* and
  *next step* text they should read; it does not change which pushes exist (Q6).
- **kind chip and filter (web):** the chip shows one kind and the filter works on it. With flags the chip stays, plus a
  risk badge (Q2).

## 1. Inventory: who decides what today

### 1a. Classifying a task (what is it?)

| # | File: function | Rule | Notes |
|---|---|---|---|
| 1 | `changetype.ts`: `classifyChange`, `fileType` | PR files → `database > app > pipeline > repo` (regex on paths, plus `appPaths`, `workflowPaths`, `hasPreview`) | One winner; the lesser parts only go to `also` |
| 2 | `kind.ts`: `kindFromChange`, `kindsFromChange` | maps the change type to a kind: app→preview, repo→review, database→database, pipeline→workflow. Sorted by `RISK` | Second vocabulary for the same fact |
| 3 | `kind.ts`: `applyDetected`, `applyPreviewReported`, `chooseKind`, `backfillKind` | When detection overrides a chosen or predicted kind; never downgrade away from database/workflow | Right place for *detection*, wrong for *meaning* |
| 4 | `kindpredict.ts`: `predictKind` | Haiku guesses the kind from the brief | Guess, replaced by detection |
| 5 | `serial.ts`: `briefSaysExclusive`, `tooManyFiles` (40) | rename/move/reformat or >40 files → `exclusive` | Separate flag, fine, but not in any table |
| 6 | `risk.ts`: `scoreRisk`, `sensitiveAreas` | Risk score from kind and files | Third notion of "how risky": kind, change type and score |
| 7 | `plan.ts` / `tasks.task_type` | planning vs change | Stored separately from `kind` (`kind === 'planning'` is tested in 10+ places, e.g. `service.ts:3161` tests both) |
| 8 | `status.ts`: `noPreview`, `previewlink.ts`, `deeplink.ts` | Whether there is anything to look at (`previewUrl`, `reviewUrl`, `models`, `hasImages`) | Visual is decided here, in `status.ts` branches for CAD, and again in `hasVisual` (needs.ts, web) |

### 1b. Picking the board group / Needs action group

| # | File: function | Rule |
|---|---|---|
| 9 | `status.ts`: `statusOf` (about 170 lines, ~30 branches) | state + checks + preview + failure + manual → one of 18 `StatusKey`s, with `next` text, `waiting`, `stage` |
| 10 | `status.ts`: `STAGE`, `LABEL`, `make` | key → stage and label |
| 11 | `status.ts`: `boardGroup` | key + `waiting` → Needs action, In progress, Deploying, ... |
| 12 | `needs.ts`: `needsGroup` | Needs action sub-group: `schemaWait or database in kinds → database`, `workflow in kinds → workflow`, `manual/steps → computer`, `planning → answer`, `hasVisual → preview`, else `review` |
| 13 | `apps/web/src/tasks.ts`: `needsGroup`, `hasVisual`, `GROUP_RANK`, `KIND_RANK`, `sortNeedsActionFirst` | **Hand-copied mirror of #12** ("Mirrors apps/web/src/tasks.ts" is a comment, not a test) |
| 14 | `apps/web/src/tasks.ts`: `viewOf`, `mergeOnly`, `isPlanning` | what counts as "waiting", and which tasks are never "deployed" |
| 15 | `sweep.ts`, `service.ts` (`refresh`, `checkAwaiting`, `releaseScheduled`, `checkDeployAfter`, `checkSendAfter`) | Which state changes by themselves (Awaiting, Backlog, parked) | These are *transitions*; they set `state`, which #9 then reads |
| 16 | `mcp.ts`: `boardGroup`, `needsGroup`, `NEEDS_LABEL`, the `line()` formatter (about line 42-49) | Re-derives "needs you" from `status.waiting` and a hard-coded list `['ready','nopreview','manual','plan','fixing','findings']` | Another copy of "does this task need the owner" |

### 1c. Buttons and next step

| # | File: function | Rule |
|---|---|---|
| 17 | `status.ts`: the `next` string in every `make(...)` | Plain next-step text, in ~40 places |
| 18 | `kind.ts`: `kindAction` | Next step *by kind* for notifications (database/workflow/review/planning) — a second, shorter set of next-step text that ignores state |
| 19 | `apps/web/src/App.tsx` (about line 369 and the task card) | Button per status key: "Update branch" / "Send back", "Merge to main", "Deploy to prod", "Approve database change", "Done, re-run deploy" |
| 20 | `apps/web/src/tasks.ts`: `mergeSafety`, `plainSummary` (about 480-570) | "Is merging safe": session line else change-type text; "What you need to do" by change type |
| 21 | `mcp.ts`: tool descriptions and replies (`task_status`, `list_tasks`, `deploy_to_prod`, ...) | Say what the owner should do next, again by hand |
| 22 | `failure.ts`: `failureNext`, `explainFailure`, `failure.category` | Next step by failure category (owner → "Fix on the computer", code → "Send back") |
| 23 | `manual.ts`: `parseAgentManual`, `buildAgentManual`, `detectMissingSecrets` | A manual step is one thing: always blocking, no `later` |

### 1d. Approvals and gates

| # | File: function | Rule |
|---|---|---|
| 24 | `kind.ts`: `isHeavy`, `canAutoDeploy`, `autoDeployBlock`, `bulkBlock` | database/workflow (kind or also) = heavy: never auto-deploy, one by one in bulk |
| 25 | `autodeploy.ts`: `autoDeployVerdict`, `flagsUnsafe` | auto-deploy checks: planning, heavy, state, checks, conflicts, `schemaWait`, **any manual step or agent step** → no, session "not safe" regex |
| 26 | `serial.ts`: `autoWait` (via `isHeavy`) | heavy tasks run one at a time (auto dependency) |
| 27 | `deployafter.ts`: `heavyDeployBlockers`, `cannotDeployAfter` | heavy deploys queue after the one in progress |
| 28 | `bulkdeploy.ts` (calls `bulkBlock`) | bulk deploy refuses heavy kinds |
| 29 | `service.ts`: `deploy_to_prod` code flow, `codes.ts`, `schemaWait` / `approve_database_change`, `prod_approval` (project) | the four-digit code, GitHub Environment approval and database approval; each reads the kind or change type directly |
| 30 | `service.ts` (~lines 2107, 3177, 3201): `cancelAutoDeploy` on kind change | re-checks `canAutoDeploy` after the kind changes |
| 31 | `recheck.ts`: `needsRecheck`, `resume.ts` (`resumeDeploy`), `conflicts.ts` | Automatic recovery; each has its own "may I do this without asking" rule |

### 1e. Where the rules duplicate or contradict

1. **`needsGroup` and `hasVisual` exist twice** (API `needs.ts`, web `tasks.ts`) and are kept in sync by hand.
2. **Riskiest wins hides the visual (the owner's complaint).** `needsGroup` returns `database` for #363, #344 and #240
   before it looks at `hasVisual`, and `hasVisual` itself returns false for `changeType === 'database'`, even when the
   same PR has a preview. So a database change *with* a preview is shown as "just a database change", and the owner asks
   "why is there a preview, what do I look for?". The preview exists because `changeType` is the *riskiest* part, and
   `hasVisual` also demands the *only* part be app. The two rules disagree on a mixed PR.
3. **#330 "Workflow change" but the real job was the 3D models.** `needsGroup` checks `workflow` before it looks at
   `t.models`, so the models never decide the group. In `status.ts` the same task is `ready` with "review the 3D model", so
   the status and the group disagree.
4. **#140 "Do on the computer" for steps that don't block.** `needsGroup` returns `computer` for *any*
   `agentSteps.length`, and `autoDeployVerdict` blocks on any manual/agent step. `statusOf` returns `manual` for any
   `t.manual`. Nothing records whether a step is needed *before the merge* or only to try the app on a device.
5. **Order contradicts the doc.** The comment in `needs.ts` says "riskiest group (database, workflow, computer, answer, preview, review)"
   and the display order is `answer, preview, review, database, workflow, computer`; the web `GROUP_RANK` matches the display
   order but `kindRank` uses another (database, workflow, planning, preview, review). Three orders.
6. **"Does it need the owner" is derived four ways:** `status.waiting !== null` (`boardGroup`), the web `viewOf`, a literal
   list of status keys in `mcp.ts`, and `isActionable`-style checks in notifications.
7. **Next-step text exists three times** per task: `status.next` (state), `kindAction` (kind, notifications), and the web
   `plainSummary.todo` (change type). They can say different things for the same task.
8. **`isHeavy` is read in 5 places** (`kind.ts`, `serial.ts`, `deployafter.ts`, `bulkdeploy.ts`, `autodeploy.ts`) but "what heavy means"
   (always the owner, one at a time, own approval) is not written once; auto-deploy additionally re-checks `agentSteps`.
9. **Three risk vocabularies**: kind (database/workflow), change type (database/pipeline) and the #303 risk score (`risk.ts`).
   `pipeline` ↔ `workflow` and `app` ↔ `preview` are the same fact twice.
10. **`task_type` vs `kind`**: planning is stored in both and tested as `kind === 'planning' || taskType === 'planning'`.

## 2. Proposed single model: `taskrules.ts`

One pure module, `apps/api/src/taskrules.ts`, and a small shared package (or a generated JSON) that the web app imports,
so the web never keeps its own copy. It has two layers.

### 2a. Facts (computed once, flags not one winner)

`taskFacts(task, project)` returns a plain object. Every field is computed from stored data, never from a label:

```ts
interface TaskFacts {
  // what the change contains: a SET, not a winner
  parts: { app: boolean; database: boolean; workflow: boolean; docs: boolean; plan: boolean };
  visual: { has: boolean; kind: 'preview' | 'models' | 'renders' | 'sketch' | null; link: string | null };
  risk: { database: boolean; workflow: boolean; sensitive: boolean; score: number; heavy: boolean };
  manual: { steps: ManualStep[] };            // each: { text, commands, blocking: 'merge' | 'deploy' | 'later' }
  questions: { open: number; total: number }; // planning
  failure: Failure | null;
  progress: { runActive: boolean; checks; previewDeploy; conflicts; ... };
  approvals: { databaseWait: boolean; githubApproval: boolean; codeRequired: boolean };
}
```

`kind` stays in storage for one release as the *primary part* (for the filter and chip), but nothing decides behaviour from
it. `heavy` is derived once from `risk.database || risk.workflow`.

### 2b. Rules (a declarative table, first match wins, with a reason)

`ownerAsk(facts): Ask` returns, in this order of questions, one object that every reader uses:

```ts
interface Ask {
  needsYou: boolean;                 // Q1: do I need to do anything?
  lead: 'look' | 'approve' | 'answer' | 'computer' | 'fix' | 'nothing';   // the label (section 3)
  visual: { link: string; what: string } | null;     // Q2: something to see
  check: string;                     // Q3: what do I check, one line
  blocking: ManualStep | null;       // Q4: a step only I can do that blocks
  later: ManualStep[];               // steps that can wait (shown, never blocking)
  badges: ('database' | 'workflow' | 'sensitive' | 'exclusive')[];  // risk, secondary
  approvals: Approval[];             // what is needed before it can ship (code, db, GitHub, owner approval)
  buttons: Button[];                 // primary and secondary; ids the web and MCP map to actions
  next: string;                      // the next-step sentence, spoken-friendly
  group: BoardGroup;                 // board tab and Needs action sub-group
  gates: { autoDeploy: Verdict; bulk: Verdict; runsAlone: boolean; autopilot: Verdict };
}
```

The table is data, e.g.:

| When (facts) | lead | group | buttons | check |
|---|---|---|---|---|
| `questions.open > 0` | answer | Needs action · Answer | Answer, Turn into tasks | "Answer N open questions" |
| `failure.category = owner` or `blocking` step | computer | Needs action · Do on the computer | Done, re-run | the step's own line |
| `failure.category = code` | fix | Needs action · Send back | Send back | the failure line |
| `visual.has` | look | Needs action · Look at it | Open preview, then Approve/Merge | "what changed" line (`agentNote`) |
| `approvals` has database, no visual | approve | Needs action · Approve | Approve database change | "what the migration does" |
| none of the above, `needsYou` | approve | Needs action · Approve | Merge / Deploy | `checkLine` |
| nothing for the owner | nothing | In progress / Awaiting / Live | none | none |

A `later` step never changes `lead`, `group` or `gates` (so #140 would show *Approve* with a "Later: try it on a device"
line). A `blocking` step makes it *Do on the computer*. A database or workflow part adds a **badge** and an **approval**,
and never removes `visual` or `check`.

### 2c. Who reads it (no feature hard-codes rules)

| Reader | Reads | Replaces |
|---|---|---|
| Board tabs and Needs action groups (web) | `ask.group`, `ask.lead`, `ask.badges` | `needsGroup`, `boardGroup`, `hasVisual`, `sortNeedsActionFirst` copies |
| Task card and buttons (web) | `ask.buttons`, `ask.check`, `ask.visual`, `ask.later` | `plainSummary`, `mergeSafety`, per-key button code in `App.tsx` |
| MCP (`list_tasks`, `task_status`, tool replies) | `ask.needsYou`, `ask.next`, `ask.check` | key list in `mcp.ts`, hand-written next steps |
| Notifications | `ask.lead` (class), `ask.next`, `ask.check`; title from `formatTitle` stays | `kindAction`, per-call `action:` strings |
| Deploy gates (`deploy_to_prod`, bulk, deploy after, serial) | `ask.approvals`, `ask.gates` | `isHeavy`, `canAutoDeploy`, `bulkBlock`, `autoDeployBlock` |
| Auto-deploy and the autopilot engine (#336) | `ask.gates.autoDeploy` / `.autopilot` | `autoDeployVerdict` and the kinds table in #303 section 3 |

`status.ts` keeps the *state machine* (what stage a task is in, from run and PR facts); `taskrules.ts` decides *what the
owner is asked*. `statusOf` stays for one release as the input to `taskFacts`, then shrinks to progress facts.

### 2d. Tests that keep it one place

- A **golden table test**: a list of ~60 named real cases (including #363, #344, #240, #330, #140, a docs-only PR, a
  planning task with open questions) and the expected `lead`, `group`, `buttons`, `badges`, `blocking`.
- A **mirror test**: the web imports the same module, and a test fails if `apps/web/src` defines `needsGroup`, `hasVisual`
  or reads `kindAlso` for behaviour (like `legacy.test.ts` does for the old name).
- A **no-hard-coding test**: a grep test fails if `isHeavy`, `canAutoDeploy` or `bulkBlock` appear outside `taskrules.ts`
  after the migration step that removes them.

## 3. How the owner-facing label is chosen

> **Superseded wording.** The final asks are Preview, Review and approve, Do it (see "Owner decisions after reviewing the rules"). The ordering logic below still holds with those names; the examples table is replaced by the one at the end of this section.

The label leads with the owner's ask; risk is a secondary badge. Order of the decision (first yes wins):

1. **Nothing** — `needsYou` is false (working, awaiting, deploying, live). No label, no push.
2. **Answer** — a planning task with open questions.
3. **Do on computer** — only if a *blocking* manual step or an owner-category failure exists.
4. **Look at it** — there is something visual: an app preview, 3D models, renders or a sketch. Shows the visual link and "what
   to look for" (`agentNote`, else the summary's first sentence).
5. **Approve** — nothing to see, but the owner must decide: a database change, a workflow change, a docs/pipeline merge.
   Shows what it does and the risk badge.
6. (Fix on the way: **Send back** stays its own lead for code failures and conflicts, as today.)

Badges (always shown when true, never hide the ask): `Database change`, `Workflow change`, `Sensitive area`, `Runs alone`.
The Needs action board is sorted by ask first (Answer, Look at it, Approve, Do on computer), then by badge weight, so the
owner sees visual work together and risky approvals do not hide among them. The kind chip and filter keep working on the
primary part.

How the real examples come out:

| Task | Today | Proposed |
|---|---|---|
| #363, #344, #240: database change with a preview | "Database change" | **Look at it** + badge *Database change*; approval *Approve database change* before prod; check: "what the preview shows" |
| #330: workflow change, real job is 3D models | "Workflow change" | **Look at it** (models) + badge *Workflow change* |
| #140: manual steps only for trying on a device | "Do on the computer" | **Approve** + later line "Try it on your device" (step marked `later`) |
| Pure migration, no preview | "Database change" | **Approve** + badge *Database change* + "what the migration does, loses data or not" |

Final examples (after the owner's review):

| Task | Today | Final |
|---|---|---|
| #363, #344, #240: database change | "Database change" | **Review and approve**, chip Database (plus Code if app code changed). Visual parts, if any, make it a separate Preview task. No preview on the collapsed card |
| #330: workflow change, real job 3D models | "Workflow change" | Split at planning into a Workflow task (Review and approve) and a visual task (Preview) |
| #140: steps only for trying on a device | "Do on the computer" | Review and approve; no step is asked for |
| An account or secret to create | "Do on the computer" | **Do it**, stays until done, or Backlog / bring back after task X |

## 4. Migration plan: small, safe tasks

Each step keeps behaviour identical (golden tests recorded on today's output first), then switches readers one by one. No
step changes a database column except an additive one.

1. **Golden tests of today.** Record today's `needsGroup`, `boardGroup`, `kindAction`, `autoDeployVerdict` and `mergeSafety` for
   ~60 named cases as a failing-on-change snapshot. No behaviour change. Includes the owner's examples with their *wrong* answers
   marked "known bug", so step 3 flips them on purpose.
2. **`taskrules.ts` facts.** `taskFacts` and `Ask`, computed from the same data; not read by anything yet. Share the file with the
   web (workspace package) and delete the web copy of `needsGroup` / `hasVisual` (the mirror test).
3. **Lead and badges.** Board and Needs action read `ask.lead` / `ask.badges`; visual wins over risk, risk becomes a badge. Flips the
   known-bug cases. Web only plus `needs.ts`.
4. **Blocking vs later manual steps.** `ManualStep.blocking`; the session's `OpenPocket-Step` / `OpenPocket-Manual` lines get an
   optional `(later)` marker, and OpenPocket decides when unsure. `later` steps are shown on the card and summary, never block (also in
   `autoDeployVerdict`). Overlaps #303 Q12 (see Q4).
5. **Buttons and next-step text from the table.** `statusOf.next`, `kindAction`, `plainSummary.todo` and `mergeSafety` read `ask.next` /
   `ask.check`; MCP and notifications use the same. Remove `kindAction`.
6. **Gates from the table.** `isHeavy`, `canAutoDeploy`, `bulkBlock`, `autoDeployBlock`, `heavyDeployBlockers` become `ask.gates` /
   `ask.approvals` lookups; the no-hard-coding grep test is switched on. Approvals (code, database, GitHub) unchanged.
7. **Flags, not one winner, in storage.** Additive `tasks.parts` (jsonb) written by `refresh`; `kind` stays as the primary part for the
   chip and filter. `task_type` folded into `parts.plan`. Old columns kept for one release (like `legacy.ts`), then removed.
8. **Autopilot reads the table.** The #336 engine takes `ask.gates.autopilot`; `canAutoDeploy` is gone, and #303's kinds table is data
   in `taskrules.ts`, not code in `autopilot.ts`.

How it fits other plans: **#303 / #334-#339** is the consumer (steps 6 and 8 are what #336 needs; if #336 is built first it should
start with `ask.gates` instead of its own kinds table). **plan-task-types** stays as the description of how kinds are *detected*;
this plan changes what they *mean* and is a superseding note for its "riskiest wins" paragraph (Q1). **#296** is unaffected except
that its next-step wording will come from `ask.next` (step 5).

## 5. What this does not do

- No change to how kinds or change types are detected (`classifyChange`, `applyDetected`, `predictKind`).
- No change to the approvals themselves (four-digit code, database approval, GitHub Environment): only where they are decided.
- No new notifications and no new buttons; only choosing the existing ones from one table.
- Parts 1 to 5 above do not touch the state machine. That is the job of the framework in part B below, which is deliberately a separate, later track.

## Part B. One task state machine (harness)

### B0. What is wrong today (grounded)

- `tasks.state` has 14 values (`backlog, awaiting, queued, working, pr_open, preview_ready, on_staging, prod_queued, prod_skipped,
  merged, closed, failed, no_changes, stopped`), but "where is it really" is spread over **more columns**: `prod_state`
  (deploying/approval/schema/failed/live), `schema_wait`, `resume_deploy`, `deploy_after`, `send_after`, `depends_on`,
  `schedule_prev_state`, `backlog_prev_state`, `prod_queued_at`, `manual`, `dep_block`, `archive_override`, `run_active`. The real state is the
  *combination*, and `status.ts` / `needs.ts` re-derive it each time (the contradictions in 1e).
- **Transitions are written inline, anywhere.** `updateTask(id, { state: ... })` is called from `service.ts`, `schedule.ts`,
  `deployafter.ts`, `resume.ts`, the hooks and the sweep, each with its own idea of what is legal. There is no list of allowed moves,
  no record of who made one (the `task_rounds` rows are written separately and sometimes not at all), and nothing rejects a bad move.
- **Waiting states have uneven timeouts.** Only some have a watcher: running coding runs (`stopStuckRuns`, quiet 30 min / cap 90 min),
  `prod_queued` (`watchProdQueue`), prod `deploying` (45 min queue safety timeout, `reconcileProd`), `awaiting` (`checkAwaiting`).
  Others wait forever with no owner escalation: `merged` + `prod_state: approval` (GitHub Environment waiting), `schema_wait`, a
  `manual` step, `preview_ready` for days, `on_staging`, `prod_skipped`, `stopped`, `awaiting` on a `deploy_after`/`send_after` whose
  blocker never moves, a `resume_deploy` that never resumes.
- **Each automation is a separate sweep step** (`index.ts`: tasks, stuck runs, awaiting, manual done, archive, prod queue, plus
  `recomputeAutoWaits`, `resumeProdQueue`, `checkDeployAfter`, `checkSendAfter`, `releaseScheduled`, `resumeHeldDeploy`). Each repairs
  *its own* symptom. #240 (app A) sat "queued for prod" for 27 minutes with nothing ahead: the in-memory `ProdQueue` had no
  batch, the watchdog's 60 s guard and `judgeQueued` only fired on some verdicts, and nothing escalated to the owner.

### B1. Findings from #367 (diagnosis)

`docs/plans/stuck-tasks-root-cause.md` is **not on `main` and not on `origin/feat/fix-stuck-prod-deploy-queue` yet** (that branch holds
only the code fix, commit "uncommitted work"). So this plan uses what that fix shows, and must be re-checked when the document lands
(open question Q14). What the fix tells us:

- The queue is **in memory** (`prodqueue.ts`) while the task's stage is in Postgres. Two sources of truth for "is it in a batch"; a
  restart, a lost timer or another Cloud Run instance claiming the durable job leaves a DB row `prod_queued` with no batch. The fix
  adds a local `setTimeout` beside the durable job, i.e. a patch for "the job was claimed by an instance that has no such function".
- The watchdog had **no age limit on recovery**: a restart that does not help is retried forever. The fix adds
  `QUEUED_GRACE_MS` 2 min, `STUCK_MS` 15 min and an `escalate` verdict that moves the task to `prod_skipped` with a notification.
- `isStuckWaiting(next, quietMs)` flags any task whose status says "Next: nothing" for 15 min: a generic "the system is on it" check
  that is *not tied to a state*.

**Root cause, accepted by the owner (follow-up of 2026-11-20, from `docs/plans/stuck-tasks-root-cause.md`, #367).** The prod batch lives
in one server's memory, but its departure timer is a shared job that any Cloud Run instance can claim. Up to 2 instances run
(`max-instances 2`, and every deploy overlaps the old and the new revision). When the wrong instance claims the job it finds no batch,
does nothing, marks the job done, and the train never leaves. So the fix is not another watcher: the train must not exist only in memory
(B4 and C6 below). This text still needs the check in Q14 against the final document.

The harness makes these three general: the queue is derived from the database, every waiting state has a deadline, and "nothing
happens for too long" is one rule, not one per state.

### B2. The model: states, transitions, drivers, deadlines

One module, `apps/api/src/lifecycle.ts` (pure data plus a pure `decide()`), no I/O. The stored `state` stays the spine; the extra
columns above become **named sub-states** of it, so that each (state, sub-state) pair is one row of one table.

```ts
type Driver = 'owner' | 'sweep' | 'github' | 'run' | 'deploy' | 'autopilot';   // who may cause this transition
interface Waiting { what: string; deadline: Minutes; onExpire: 'recheck' | 'recover' | 'escalate' | 'fail'; escalateTo: StateId }
interface Node {
  id: StateId;                      // e.g. 'prod.queued'
  owns: Driver[];                   // who is expected to move it on
  waits: Waiting | null;            // null only for resting states (see below)
  to: { on: Event; target: StateId; drivers: Driver[]; guard?: GuardId; effects: EffectId[] }[];
}
```

**Resting states** (may wait forever because the owner is the driver and a Needs action row already shows it): `backlog`, `preview_ready`
(Ready), `pr_open` with checks passed, `stopped` (Paused), `prod_skipped`, `manual`, and the terminals `merged`+`live`, `closed`, `failed`,
`no_changes`, and `archived`. Even these get a *reminder* deadline (see B3), but never an automatic move.

**Machine-owned states** must have a deadline and an escalation; the table refuses to load without one (a test, like the grep test in 2d).

| State (sub-state) | Entered by | Driver that moves it on | Allowed next | Deadline, then |
|---|---|---|---|---|
| `backlog` | owner (create / park) | owner | `awaiting`, `queued`, previous stage (parked) | resting; reminder at 14 days |
| `awaiting` (dependency) | owner, schedule | sweep (`checkAwaiting`) when deps met | `queued` (start), previous stage (unschedule), `needs_attention` (dep_block) | none for the owner's wait; **blocker unchanged 24 h** -> note on the card, 72 h -> ask owner |
| `awaiting` (deploy_after / send_after) | owner | sweep | `prod.queued`, previous stage, `needs_attention` | blocker not Live after 24 h: tell the owner, offer cancel |
| `queued` (dispatch) | owner, sweep | github (run starts) | `working`, `failed` | **5 min** no run seen: re-dispatch once; 15 min: `failed` with reason ("dispatch never started") |
| `working` | run start | run (`/hooks/run`) | `pr_open`, `no_changes`, `failed`, `stopped` | existing: quiet 30 min / cap 90 min -> stop and notify (`stopStuckRuns`) |
| `pr_open` (checks running) | run end | github (checks) | `preview_ready`, `failed` (checks), `conflict` | **30 min** checks `running`: re-read; 60 min: failed with "checks never finished" |
| `pr_open` (no preview) | run end | github (preview hook) | `preview_ready` | 20 min: say "no preview yet" with link (exists), keep resting |
| `preview_ready` (Ready) | checks pass | owner (approve) / autopilot | `staging`, `prod.queued`, `closed`, `stopped`, `queued` (follow-up) | resting; reminder at 3 days |
| `on_staging` | owner | deploy (`/hooks/deploy`) | `prod.queued`, `preview_ready` | **30 min** staging deploy unreported: reconcile from GitHub, then escalate |
| `prod.queued` (on the train, #368) | owner / autopilot / deploy-after | the train's own record (#368), any instance | `prod.merging` | the train's departure time (owned by #368) plus a 2 min grace; **15 min** past it: `prod_skipped` + notify. No live train for the task is an expired deadline |
| `pr_open` (checks running) but approved for prod | owner | github (checks) | `prod.queued`, or stays `pr_open` / `failed` | whether the train waits for it is decided by #368; the state and its deadline are the harness's |
| `prod.merging` (batch) | batch | batch | `merged`, `prod_skipped` | **10 min**: re-read PR state; 20 min: escalate |
| `merged` / `prod.deploying` | batch merge | deploy (`/hooks/deploy`), sweep (`reconcileProd`) | `live`, `prod.approval`, `prod.schema`, `prod.failed`, `manual` | **45 min** no run for the sha: escalate "deploy never started" |
| `prod.approval` (GitHub Environment) | deploy | owner (GitHub) | `prod.deploying` | notify at 0, **remind at 2 h and 24 h**; never silent |
| `prod.schema` (database approval) | deploy | owner (code) | `prod.deploying` | remind at 2 h and 24 h; the 5-minute code is re-offered, not left expired |
| `manual` (Fix on the computer) | deploy report | owner ("Done, re-run") | `prod.deploying` | resting, reminder at 24 h |
| `prod_skipped` (send back) | batch | owner, sweep (`resumeHeldDeploy`) | `queued` (send back), `prod.queued` (resume), `preview_ready` | resting; but `resume_deploy` held > 1 h without the send-back finishing: escalate |
| `prod.failed` | deploy | owner | `queued` (send back), `manual` | resting, never auto-retried |
| `stopped` (Paused) | owner | owner | `queued` (continue), `closed` | resting; reminder at 7 days |
| `live` / `closed` / `failed` / `no_changes` | various | none | `archived` after 7 days | terminal |

Every row also has the generic rule **"no event for N minutes in a machine-owned state"** (`quiet` timeout, default 15 min above the
row's own deadline). It replaces the per-state `isStuckWaiting` check: it is the last net, not the main one.

**Transitions go through one function**: `transition(task, event, ctx)`. It looks the move up in the table (`to`), checks the driver and
guard, applies the effects (update row, write the `task_rounds` row, announce, set timers) in one place and one transaction, and
**rejects** an unlisted move with an error that names the state and the event. Today's `updateTask({ state })` calls become
`transition()` calls one file at a time (C3). A transition records `{ from, to, event, driver, at }` (new append-only `task_transitions`
table, additive), which also replaces most of the ad-hoc History rows and gives #367-style questions an answer in one query.

### B3. Never silent: deadlines and escalation, in one place

One sweep step, `enforceDeadlines`, replaces the per-automation watchdogs. Each minute it reads tasks in machine-owned states, asks
`decide(task, now)` (pure, from the table) and does what it returns:

1. `recheck`: re-read GitHub or the queue (cheap, quiet).
2. `recover`: one automatic repair that is written into the table (restart a batch, re-dispatch, re-read the run), recorded as a
   transition with driver `sweep`, quiet in the feed (`quietAutoRound`).
3. `escalate`: move to the state named in `escalateTo` (always a Needs action state: Send back, Fix on the computer or "Stuck") with
   a plain reason, one notification with number, project, what happened, what to do (`formatTitle`).
4. A recovery that does not change the state before the next deadline counts toward escalation, so there are **no infinite retry
   loops** (the #367 finding). Each state has at most N recoveries (default 1).

Owner-owned resting states get **reminders**, not moves, using the notification rules of #296 (no new push kinds without that plan).
The stuck message always names the state, how long it waited and the one button that gets it moving.

### B4. The deploy pipeline is part of the machine, not beside it

Today prod batches (`prodqueue.ts`, `runProdBatch`, `orderBatch`), the serial rule (`serial.ts`: database/workflow one at a time, exclusive
tasks), one-deploy-at-a-time (`heavyDeployBlockers`, the 45 min busy flag) and deploy-after (`deployafter.ts`) each hold their own
queue or list. In the harness they are **states and guards**, and the batch window is a deadline:

- `prod.queued` is a state with a **guard** `projectSlotFree` (no other task of the project in `prod.merging` or `prod.deploying`).
  If the guard is false the task waits in `prod.queued` with `waits.what = "deploy of #n"`, and that same deploy's deadline governs it:
  it can't wait longer than the deploy it waits for plus the grace. This is the #240 case: nothing ahead and no batch is now a
  *state with an expired deadline*, not a missing watcher.
- **The prod train is owned by #368, the combined merge by #369 (owner scope note, 2026-11-20).** This plan does not design the
  train. The owner agreed the root cause from #367 (batch in one instance's memory, departure timer claimable by any instance) and
  the direction: a durable batch claimed with a lease, and a smart wait for approved tasks whose checks are still running, with a
  hard cap. **Its design, table, timings and tests belong to #368** ("Prod deploy train redesign"); the merge-queue idea of
  combining deploys belongs to **#369** ("Merge queue for combined deploys"). This plan fixes only the *connection* to the
  harness, five contracts:
  1. The train's members are tasks in the state `prod.queued`; the train itself is a separate record owned by #368. The harness
     keeps no train state of its own and never reads process memory for it.
  2. `prod.queued` has a deadline like every machine-owned state (B3). The train's departure time is one *input* to that deadline;
     if #368 changes its timing (smart wait, hard cap), the harness reads it from the train and hard-codes nothing. A task in
     `prod.queued` with no live train is an expired deadline and escalates.
  3. Every move into and out of the train goes through `transition()` with the guards of `prod.queued` (PR open, same head,
     checks, approval valid, `syncWithMain`), written once. A task approved with checks still running is `pr_open` with a `waits`
     entry; whether the train waits for it is #368's rule, the state it is in is the harness's.
  4. `projectSlotFree` and the serial rule are guards derived from rows, not memory; the one-deploy slot is the deadline of
     `prod.deploying`.
  5. Combining several tasks into one merge (#369) would add a step between `prod.queued` and `prod.merging`; the harness needs
     only that the step is a state in the table with a driver and a deadline. Nothing here assumes how #369 combines them.
- **Until #368 lands**, the #367 local fallback stays as the only patch; #368 removes it, not this plan.
- **Derived guards stay derived.** `projectSlotFree` and the serial rule read rows (the train record and tasks in
  `prod.merging` / `prod.deploying`), never a flag in memory. The old busy flag (45 min) becomes the deadline of `prod.deploying`.
- **Serial for database/workflow** is a guard (`serialSlotFree(kind)`) on `queued` (start) and on `prod.queued`, replacing the
  automatic `after_live` dependency (`Dep.auto`, `recomputeAutoWaits`). The wait text still shows "waiting for #n".
- **Deploy-after** is the same `awaiting` sub-state with a guard "all picked tasks are `live`"; the "joins the batch" move is the
  normal `awaiting -> prod.queued` transition, so the re-checks it repeats today (PR open, same head, checks, `syncWithMain`) are the
  *guards of `prod.queued`*, written once and shared by "Deploy now", batches, deploy-after, auto-deploy and the autopilot.
- **Approvals are guards on the same move**: four-digit code, database approval, GitHub Environment, `resume_deploy` and the
  enhanced-security rule are guard ids on `-> prod.queued` and `-> prod.deploying`, read from `ask.approvals` (part 2 of this plan).
  So one table answers "can this task be deployed now, and if not, what is it waiting for" for the web, MCP, notifications and #336.
- **Batch order and conflicts** (`orderBatch`, `syncWithMain`, mechanical/AI resolver, `autoRetryConflict`) stay as *effects* of
  `prod.merging`; the table only says that a conflict moves a task to `prod_skipped` (or back to `queued` through the resolver) and
  the rest of the batch carries on.

### B5. How part B and the rules table (parts 1 to 5) fit

`taskrules.ts` answers **what does the owner do** from facts; `lifecycle.ts` answers **what is the system doing and what may happen
next**. The Needs action group is `ask` (taskrules) filtered by the `owns: owner` states of the machine. Facts include the
`LifecycleState`, so "Do I need to do anything?" is *whether the state's driver is the owner*, which fixes the cases where the system
was waiting and the card still looked like an owner job (or the reverse). One shared test builds every (state, kind, manual)
combination and asserts: exactly one owner ask or one deadline, never neither.

## Part C. Migration: small safe steps, and what gets removed

Order matters: first *observe* (no behaviour change), then *enforce*, then *delete*. Each step is one task with tests, and each ships
alone behind the previous one being green in production for a few days.

| # | Step | Behaviour change | Removes / replaces |
|---|---|---|---|
| C1 | **Write the table as data and check it** (`lifecycle.ts`: nodes, transitions, deadlines), plus a test that every machine-owned state has a deadline and escalation, and a test that replays today's `updateTask({state})` call sites as a list of (from, to, driver) pairs (a generated "transition inventory"). | none | nothing; the inventory is what C3 works from |
| C2 | **Record transitions** (`task_transitions`, additive). A wrapper around `updateTask` logs `{from,to,driver,event}` and warns on pairs not in the table. | none (log only) | nothing yet; tells us which unlisted moves really happen |
| C3 | **`transition()` replaces direct state writes**, file by file: sweep/refresh, then hooks, then service start/follow-up, then schedule/deps/deploy-after, last the prod queue. Unlisted moves are rejected in tests and logged (not thrown) in production for one release. | none intended | scattered `updateTask({ state })` and their ad-hoc History rows |
| C4 | **`enforceDeadlines`** for the *already-watched* states first (running, prod_queued, deploying) using today's numbers, so it replaces them one to one. | none intended | `stopStuckRuns` timing logic, `watchProdQueue`, `judgeQueuedAge`/`isStuckWaiting` (the #367 patch), the 45 min busy flag |
| C5 | **Deadlines for the unwatched states** (dispatch, checks, staging, approval, schema, awaiting, deploy-after, resume_deploy): first as notes on the card only, then as reminders, then escalation. | adds reminders and escalations | none; these were the silent ones |
| C6 | **Prod train: owned by #368, merge queue by #369.** This plan only requires the five contracts in B4, with #368's departure and smart wait expressed as states, guards and deadlines of the table. Implementation tasks, tests and removal of `ProdQueue`-as-state, `resumeProdQueue`, `watchProdQueue` and the #367 fallback are planned there. | see #368 / #369 | see #368 |
| C7 | **Serial rule and deploy-after as guards.** | none | `Dep.auto` / `recomputeAutoWaits`, `heavyDeployBlockers` as a separate list, parts of `checkDeployAfter` that repeat the prod re-checks |
| C8 | **Join with the rules table**: `taskFacts` includes the lifecycle state; the Needs action group is derived from ask + driver. | the labels from part 3 land here | `status.ts` derivations that re-read sub-state columns |
| C9 | **Remove the old sub-state columns' duplicate meaning** (additive `substate` text written by `transition`, old columns kept one release like `legacy.ts`). | none | later: `schedule_prev_state` / `backlog_prev_state` replaced by one `return_to`; `prod_state` folded in |

**Patch-style automations to delete** (each only after its replacement has run clean for a week, and recorded in `legacy.ts`-style
notes so nothing is silently lost): `watchProdQueue` and its verdicts (C4/C6), `judgeQueuedAge` / `isStuckWaiting` / `stuckNote` from
#367 (C4; keep their tests as the new table's test cases), the local `setTimeout` beside the durable prod timer (C6), `resumeProdQueue`
(C6), `recomputeAutoWaits` (C7), the separate `stopStuckRuns` limits (C4, kept as the `working` row's deadline), the repeated
re-check blocks in `deployafter.ts`, `bulkdeploy.ts`, `autodeploy.ts` (C7/part 6), and the per-state "Next: nothing" wording in
`status.ts` (C8).

**Safety rules for the migration:** one state family per task; the transition log (C2) goes first so we see unlisted moves before
rejecting them; no deadline *moves* a task out of a state where code is merged or a deploy is running except to Needs action (never
to Failed on its own); nothing is merged, deployed or approved by the harness that the owner has not already approved; every step
keeps the existing tests green and adds table-driven tests ("for state X with age Y the decision is Z", using an injected clock).

**Fit with the other tracks:** the rules table (steps 1 to 8 above) and the harness (C1 to C9) are independent until C8; steps 1 to 3
(visible label fix) can go first because they are low risk, while C1 to C2 can run in parallel with them. #336 (autopilot engine) should
start from `ask.gates` *and* `lifecycle.transition()`, so autopilot is "a driver" in the machine with the same guards as the owner,
not a second deploy path.

## Part D. CI and Actions efficiency (part of the harness)

Checks must stay. What goes is running the same check twice on the same tree. Measured from the repo's real run history, not guessed.

### D1. Every workflow and when it runs

| Workflow / job | Where | Runs when | Median job time | Notes |
|---|---|---|---|---|
| `openpocket.yml` job `task` | OpenPocket and every app | OpenPocket dispatches it: first run, follow-up, send back, backlog start, scheduled "update from main", AI conflict resolve | 1.8 min (max 6.8) | Includes "Bring in the latest default branch" and "Sync with main before Ready". Billed even when the follow-up changes nothing. |
| `deploy.yml` job `check`, **pull_request** | OpenPocket (apps: `templates/deploy-cloudrun.yml`) | PR opened, synchronize, reopened (not closed) | 2.3 min (max 3.1) | typecheck, test, build, starter template, then `ui:check` in Chromium when web files changed. Starts a Postgres service. Cancels an older run for the same PR. |
| `deploy.yml` job `check`, **push** | same | push to `main` or `staging` and other non-`feat/**`, `wip/**`, `drafts/**` branches; not `*.md`-only | 2.4 min (max 5.8) | The gate before every deploy. Never cancelled on main/staging. Runs `ui:check` on every push. |
| `deploy.yml` job `preview` | same | PR opened, synchronize, reopened | 2.4 min (max 3.0) | Builds an image, deploys `viber-preview-<n>` and its database. Independent of `check`. No path filter. |
| `deploy.yml` job `preview-cleanup` | same | PR closed | 0.6 min | |
| `deploy.yml` job `deploy` | same | push to `main` (prod, environment gate), `staging`, other non-`feat/` branches | 2.3 min (max 3.0) | `needs: check`. Docker layers cached through GitHub cache. Waiting for the environment approval is not billed. |
| `deploy.yml` job `sync-staging` | same | after a prod deploy | 0.1 min | Billed as 1 minute (rounding). |
| `static-preview.yml`, `preview-callback.yml` | apps that chose them | PR events | small | Not measured here. |

**Billing rule that matters:** GitHub bills each *job* rounded up to a whole minute (Linux about $0.008 a minute). A 0.1-minute job
costs one minute, so many tiny jobs cost more than one longer job.

### D2. Measured, from real history

Source: `gh run list` and the jobs API for the 120 most recent finished runs of this repository (18 to 20 Nov 2026, about 40 hours;
300 runs listed). Billed minutes = job time rounded up per job. A sample, not a month, and OpenPocket only: app A and app B
have the same workflows and are not in these numbers (D8 counts them).

- 120 runs billed about **516 minutes**: task runs 99, PR workflow (check + preview + cleanup) 227, push workflow (check + deploy +
  sync-staging) 190.
- Of the 300 listed runs, **60 failed and 18 were cancelled**; every failed `check` is 2 to 3 minutes spent.
- About **237 of the 516 billed minutes (46%)** are a second or later run of the same workflow, on the same commit, for the same
  event. Some are legitimate (re-run after an approval, manual dispatch), some are the repeats in D3. This is an upper bound for
  "duplicates", not the saving; D5 puts the realistic saving lower.
- A task on the normal path costs: task run 2 + PR check 3 + preview 3 + cleanup 1 + push check 3 + prod deploy 3 + sync-staging 1 =
  **about 16 billed minutes**; each follow-up round adds about 8 (2 + 3 + 3). At $0.008 a minute that is about $0.13 a task, so the
  normal path alone would fit hundreds of tasks in $60. The budget pressure therefore comes from **repeats, failures and several apps**.
  That is why the first step is to measure properly (D8). The dollar figures here are my arithmetic from job times, not from a bill.

### D3. Where the same tree is checked more than once

| # | Duplicate | Why it happens | Billed cost |
|---|---|---|---|
| 1 | **"Update from main" follow-up that changes nothing** (app A #240, app B #140, 20 Nov) | A scheduled follow-up (`releaseScheduled`) or send back starts `openpocket.yml`. The merge step finds main already merged, the session changes nothing, yet the whole job runs and, if the PR is touched or a commit pushed, PR `check` + `preview` run again. | 2 to 7 min each |
| 2 | **Prod deploy re-runs `check` on the merge commit** | `deploy.yml` `check` runs on push to `main` before `deploy`. When main had not moved, the merged tree is identical to the one the PR check saw. | about 3 min per prod deploy |
| 3 | **Staging branch** | `sync-staging` merges main into `staging`, which triggers `check` + `deploy` on `staging` for a tree prod has just verified. | 3 + 3 min, apps that use staging |
| 4 | **`syncWithMain` before staging/prod** pushes a commit into the PR branch, so PR `check` and `preview` run again. | Needed when main moved; nothing is pushed otherwise. | 5 min when it applies |
| 5 | **Preview rebuilt for a change that does not need one** | `preview` has no path filter. | about 3 min |
| 6 | **Mechanical-only sync commit** (lockfile, generated file) triggers `check` + `preview`. | Needed, but see R1 if the tree equals a checked one. | 5 min |
| 7 | **Whole-workflow re-run instead of failed jobs** | The web "Re-run" and `manual_step_done` dispatch the whole `deploy.yml`. | 3 to 6 min |
| 8 | **Runs cancelled after starting** (18 of 300) | Concurrency cancel works, but minutes until the cancel are billed. | partial run |
| 9 | **Small jobs rounded up** (`sync-staging`, `preview-cleanup`) | | 1 min each for 0.1 to 0.6 |

I did not verify each cause per run; they come from reading the workflows and the two reported tasks. D8 step 1 confirms them by tree sha.

### D4. Proposed rules (one CI policy table next to the lifecycle table)

The policy lives in one place (`ci-policy.ts`, data like the rest of the harness), read by the dispatcher (`start`/`continue`),
`syncWithMain`, `processBatch` and the templates. One invariant: **what is deployed to prod has been checked at exactly that tree**,
and when we are not sure, we run the check.

**R1. Reuse a green result for the same tree.** Identity is the **git tree sha** (`git rev-parse HEAD^{tree}`), not the commit sha:
an empty "update from main" commit, a merge with no content change and a rebase keep the tree. Store `(tree_sha, check_name,
workflow_file_blob_sha, conclusion)` per project in a new additive table `check_results`, written from the `check` job's last step
through `/hooks/check` and read by `refresh`. Reusable when: same tree, same check, same `deploy.yml`, green, under 7 days old.
Failed or cancelled results are never reused. History shows "Checks: reused from <sha>".

**R2. Skip checks when a follow-up changed nothing.** In the workflow's last step compare `HEAD^{tree}` with the tree before the
session (after the main merge). If equal: push nothing, report `changed: false` (the existing "finished without changing anything"
path) and **do not touch the PR**, so no `synchronize` fires and no check or preview runs. The task keeps its last green result.
For scheduled "update from main" tasks, `releaseScheduled` and `checkSendAfter` first ask the GitHub compare API whether the
branch already contains main; if so, **nothing is dispatched** (zero runner minutes) and the task returns to its previous stage
with "Already up to date with main".

**R3. No full check at deploy when the merged tree equals the checked tree.** On push to `main` the `check` job becomes a cheap
**verify** (about 10 s, billed 1 min): compute the pushed commit's tree and ask OpenPocket (or the GitHub checks API, so it also
works without OpenPocket) whether a green `check` exists for that tree (R1).
- Found green: `check` succeeds with "Verified: same tree as checked on PR #n"; `deploy` proceeds.
- Not found (main moved, a batch merged several PRs, a direct push, workflow file changed): the full `check` runs.
- Verify can't be read (API error, timeout): the full `check` runs. **Fail closed. Never deploy untested code.**
A prod batch of two or more PRs produces a new merged tree, so one real check runs for the batch (not one per PR).

**R4. Path-based skipping, by what the change can break.** Already in place: `feat/**` branches are not checked on push (the PR
does it), `*.md` pushes deploy nothing, the browser layout check is skipped on PRs with no web files. Add, safest first:
1. Apply the same web-file filter to **pushes** (compare API on `before..after`, fail open). Saves about 1 to 1.5 min per deploy.
2. Run the **starter template** check only when `templates/starter/**` or root `package(-lock).json` changed (about 0.5 min).
3. **Preview** only when the app changed; PRs whose files are all repo-only or pipeline in `changetype.ts` post the review-files link
   instead of building an image. About 2.4 min per such PR.
4. API-only change: skip the browser check and web build, never typecheck, test or build.
5. Never skip: `.github/workflows/**`, lockfiles, `schema.sql`, Dockerfile, `deploy.yml`, auth or secrets code.
All filters fail open, and the required PR check always reports (a job that decides to skip still succeeds, so branch protection
is satisfied).

**R5. Caching.** Already in place: npm cache, Playwright browser cache, Docker layers (`type=gha`). Add: use the runner's
preinstalled Postgres, or start the service only for the browser step (the `services:` block starts for every `check`, about 10 to
20 s); cache build output only if profiling shows more than 15 s; watch the 10 GB cache limit (the Docker `mode=max` entry is the
biggest and can evict the others).

**R6. Fewer, bigger jobs.** `sync-staging` (0.1 min, billed 1) becomes the last steps of `deploy` on the same runner, saving a
minute per prod deploy. `preview-cleanup` stays (different event).

**R7. Cancel superseded work.** Keep "newer commit cancels older" for PR `check` and `preview`; also cancel when the PR closes or a
follow-up round supersedes it. Cancelling early still bills the minute, so only build this if D8 shows many cancels run long.

**R8. Fail cheaply.** Keep typecheck and quick tests before starter template and build; the session already runs the repo's checks
(CLAUDE.md rule), so a task rarely fails the PR check. D8 groups the 60 failures by step to see which check fails most and whether
it should run earlier.

**R9. Re-run only what failed.** The web "Re-run" and `manual_step_done` use GitHub's re-run-failed-jobs endpoint when the failed job
is known. A new commit still runs the whole workflow.

### D5. Cheaper options and estimated savings

Estimates use the measured medians (check 2.3 min, preview 2.4, deploy 2.3, task run 1.8) and the 516-minute sample. They rank the
work; they are not a promise, and D8 step 1 replaces them with real numbers.

| Change | Rule | Estimated saving | Risk |
|---|---|---|---|
| Don't dispatch a follow-up already up to date with main | R2 | 3 to 8 min each; about 5 to 8% of total | Low |
| Unchanged tree: no push, PR not touched | R2 | about 5 min each, same pool | Low |
| Verify instead of re-check at deploy when the tree matches | R3 | about 2 min per single-PR prod deploy; about 6% | Low (fail closed) |
| Browser check on push only when web files changed | R4.1 | 1 to 1.5 min per deploy; about 3% | Low (fail open) |
| No preview build for repo-only/pipeline/docs PRs | R4.3 | 2.4 min per such PR; about 3 to 5% | Low |
| Fold `sync-staging` into `deploy` | R6 | 1 min per prod deploy; about 1% | Low |
| Re-run only failed jobs | R9 | 2 to 3 min per re-run; about 2% | Low |
| Starter template only when relevant | R4.2 | about 0.5 min per check; about 2% | Low |
| **Total** | | **roughly 20 to 30% of Actions minutes** | |
| Self-hosted runner | | up to 100% of runner minutes, but costs a machine, upkeep and security | Medium to high |
| Larger runner | | none: more per minute, pays only if a job gets 2x faster | |
| Lighter checks (full only on main) | | rejected: weakens the gate | |

**Self-hosted runner.** Jobs on a self-hosted runner use no GitHub minutes. A small VM (about $5 to $10 a month, my estimate) would
cover OpenPocket, but the runner would execute code written by an AI session beside cloud credentials. It needs ephemeral per-job
isolation, patching and someone to fix it when it hangs, which clashes with the owner being away from the computer. **Assumed: not
now.** Revisit if the bill is still over about $40 a month after R1 to R9. A cheap first step is a GitHub spending-limit alert
(for example at $50) so there is a warning before an overrun.

**Not recommended:** dropping the push `check` on `main` outright, running tests only on changed files (needs a dependency graph we
do not have), reusing results across different trees.

### D6. Safety: never deploy untested code

1. `deploy` still `needs` a successful (or verified, R3) `check`. `skipped` counts only when the `check` job itself decided to skip
   for a recorded reason (docs-only), not when it never ran.
2. R1 reuses only a green, same-tree, same-workflow-file result from the same repo. Anything else runs.
3. Every skip rule fails open: unreadable file list, API error or missing record runs the check.
4. The prod batch's final merge commit is verified against its own tree; two or more PRs always run one real check.
5. Prod still needs the code (or web tap) and the GitHub Environment approval. None of this touches approvals (`ask.gates`).
6. Check results are written by the workflow's own `check` job with the repo's hook secret; the hook verifies the job name and run id
   against the GitHub API, so a task session cannot mark a tree as checked.
7. Tests: table-driven ("same tree green: reuse", "tree differs: run", "workflow file changed: run", "API error: run", "failed
   result: run", "batch of 2: run") plus a replay test over this repository's last 300 runs that counts what each rule would have
   skipped and asserts no deployed tree lacked a green check.

### D7. How it fits the lifecycle harness

- A task's checks become a field of its state (`checks: running | green(tree) | failed | reused | skipped`). "Waiting for checks"
  has a deadline like every machine-owned state (10 min for `check`, then Needs action).
- `check_results` is a fact in `taskfacts` (part 2): the Ready ask reads "Checks passed (reused from the earlier run)".
- `releaseScheduled`, `checkSendAfter`, `processBatch` and `syncWithMain` call one `needsRun(project, tree)` guard instead of each
  deciding alone, which removes the repeated re-checks in part C's removal list.
- The autopilot (#336) reads the same table, so it never re-runs checks for a tree already green.

### D8. Measure before and after

1. A read-only script (`scripts/actions-usage.mjs`, by hand or monthly) lists runs for every onboarded repo (OpenPocket, app A,
   app B, others) through `gh api`, and sums billed minutes per workflow, job and event. It reports total, failed and cancelled
   share, **runs repeated on the same tree** (tree sha from the commit API) and the 5 most expensive tasks.
2. The Projects page shows "Actions minutes this month: n (about $x of $60)" per project and in total, with the repeat share. It
   uses the billing API when the token allows it, otherwise the job-time estimate.
3. A notice at 70% and 90% of the monthly budget through the one `announce` path.
4. Re-run the report after R1 to R4 and compare with this baseline (516 billed minutes in the 120-run sample).

### D9. What this changes in the earlier parts

- Part C's removal list gains: "dispatch of a follow-up that cannot change anything" and "push `check` that repeats the PR `check` on
  the same tree".
- `deploy.yml` and the template `deploy-cloudrun.yml` change together; onboarding's re-sync writes the new template to apps (the
  workflow file is already re-checked before every run). Apps with their own `deploy.yml` keep today's behaviour until they take
  the template.

## Open questions
### Q1. Should a database or workflow change that also has something to look at be labelled "Look at it" with a risk badge, instead of "Database change" / "Workflow change"?
Context: Today the riskiest part wins the label, so #363, #344, #240 and #330 hide the visual. This plan overrides the "riskiest wins" line in plan-task-types.
Assumed: Yes. The label is the ask (Look at it), the risk is a badge, and the database or workflow approval still applies before prod.
Answer: Yes. The label is the ask (Look at it), the risk is a badge, and the database or workflow approval still applies before prod.

### Q2. Should the kind chip stay as one chip, or should a task show several chips (for example Preview and Database)?
Context: With flags a task can be more than one thing; the web chip and filter (`feat/kind-chip-and-filter-in-the-web-ui`) assume one.
Assumed: One chip for the primary part plus a small risk badge; the filter matches any flag.
Answer: One chip for the primary part plus a small risk badge; the filter matches any flag.

### Q3. Is the order Answer, Look at it, Approve, Do on computer the right order for the Needs action board?
Context: Today it is Answer, Preview, Review, Database, Workflow, Do on the computer; the new order groups by ask and puts risk inside each group.
Assumed: Yes, with heavier risk badges first inside each group.
Answer: Yes, with heavier risk badges first inside each group.

### Q4. May a manual step that is not needed to merge (marked "later") stay on the original task as a to-do, or should it always become its own separate task as #303 Q12 decided?
Context: #303 Q12 split it into a new task; this plan's `later` flag keeps it on the card. Both can exist, but one must be the default.
Assumed: Keep it on the task as a "Later" line, and offer "Make this a task" per step; autopilot (#336) may create the task by itself as #303 decided.
Answer: Keep it on the task as a "Later" line, and offer "Make this a task" per step; autopilot (#336) may create the task by itself as #303 decided.

### Q5. Who decides whether a manual step blocks: the coding session (a "later" marker in its final answer), OpenPocket's own check, or you?
Context: #140 blocked only because there was no way to say it didn't. Someone has to mark it.
Assumed: The session marks it; OpenPocket treats a step as blocking when unsure; you can flip it with one tap on the card.
Answer: The session marks it; OpenPocket treats a step as blocking when unsure; you can flip it with one tap on the card.

### Q6. Should the Needs action group and the push notification use the same words (the ask), even though #296 designs the pushes separately?
Context: Plan #296 (notifications) has its own inventory and wording; reading `ask.next` would change some push texts.
Assumed: Yes. Only the wording moves to `ask.next`; which pushes exist stays as #296 decides.
Answer: Yes. Only the wording moves to `ask.next`; which pushes exist stays as #296 decides.

### Q7. Should a task with a preview but no real visual difference (for example a database change whose preview looks the same) still say "Look at it"?
Context: The owner asked "if it's a database change, why is there a preview?". OpenPocket cannot tell by itself whether the preview shows the change.
Assumed: It says Approve unless the session's note or the diff touches app files; the preview link stays as a secondary link.
Answer: It says Approve unless the session's note or the diff touches app files; the preview link stays as a secondary link.

### Q8. Is it fine to build this before the autopilot engine (#336), changing #336's order of work?
Context: #336 would otherwise write its own kinds table. Building the table first costs about 8 small tasks.
Assumed: Yes, steps 1 to 3 first (they are the owner-visible fix), then #336 starts from `ask.gates`.
Answer: Yes, steps 1 to 3 first (they are the owner-visible fix), then #336 starts from `ask.gates`.

### Q9. Do you want the old `kind` and `change_type` columns removed in the end, or kept as they are?
Context: Step 7 stores flags; keeping both is safe but leaves two vocabularies.
Assumed: Keep both for one release, then remove, following the `legacy.ts` approach.
Answer: Keep both for one release, then remove, following the `legacy.ts` approach.

### Q10. Is one state machine table (`lifecycle.ts`) with a deadline on every machine-owned state the right spine, instead of more per-state watchdogs?
Context: Today each stuck case got its own watcher (running, prod queue, deploying). The silent ones remain (approval, schema, staging, awaiting, resume_deploy).
Assumed: Yes. One table, one `enforceDeadlines` step; the per-state watchdogs are deleted when replaced.
Answer: Yes, one table, built around the owner's three-layer framework: (1) Events: a complete list of everything that happens on the GitHub/system side, each with started, finished and failed (agent run, checks, preview deploy, staging deploy, prod deploy to main, conflict, merge, etc.). (2) Task types. (3) The rules table, the central brain: for each task type and event, the next state, what the owner must do (if anything) and the deadline before it counts as stuck. Board, notifications, deploy gates, budget gates and the autopilot all read this table; no feature keeps its own rules. Don't hand-roll the engine: evaluate XState (TypeScript, declarative, can draw the diagram) for the machine definition, with durable state in Postgres; note Temporal as the heavier alternative and why not now. One enforceDeadlines step; per-state watchdogs are deleted when replaced.

### Q11. What should happen when a machine-owned state passes its deadline: only tell you, or also fix it by itself once?
Context: B3 allows one quiet recovery (restart a batch, re-dispatch) and then escalates. Some owners prefer just the alert.
Assumed: One quiet recovery for safe, repeatable actions (restart a batch, re-read GitHub, re-dispatch a run that never started); never for anything that merges, deploys or approves. Then escalate to Needs action.
Answer: Yes, as assumed. One quiet recovery for safe, repeatable actions only (restart a batch, re-read GitHub, re-dispatch a run that never started); never for anything that merges, deploys or approves. If it is still stuck, escalate to Needs action with a "Stuck: <what>" line.

### Q12. Are the deadlines in the B2 table the right numbers (for example 2 min grace and 15 min escalate for a queued prod deploy, 5 min for a dispatch with no run, 30 min for checks)?
Context: They come from the #367 fix and from today's run limits. The Environment approval and database approval wait on you, so they get reminders at 2 h and 24 h, not a timeout.
Assumed: Yes, as the starting numbers; they live in one table, so changing one is a one-line edit. Run limits keep adapting to real durations (`limitsFromHistory`).
Answer: Yes, as the starting numbers; they live in one table, so changing one is a one-line edit. Run limits keep adapting to real durations (`limitsFromHistory`).

### Q13. When a deadline escalates a task, should it go to a new "Stuck" stage, or to the existing Needs action stages (Send back to fix / Fix on the computer / Ready)?
Context: #367's fix puts a stuck queued task in `prod_skipped` ("Send back"). A single Stuck group would be easier to see but is a new stage.
Assumed: Reuse existing stages; the card carries a "Stuck: <what>" line and the one button that gets it moving. No new stage.
Answer: Reuse existing stages; the card carries a "Stuck: <what>" line and the one button that gets it moving. No new stage.

### Q14. The #367 root-cause document is not on main yet. Should this plan be re-checked against it before step C4?
Context: B1 rests on the code fix on `origin/feat/fix-stuck-prod-deploy-queue`, not on the diagnosis text.
Assumed: Yes. When `docs/plans/stuck-tasks-root-cause.md` lands, a short follow-up note on this task lists any finding the table does not cover; C4 does not start before that.
Answer: Yes. When `docs/plans/stuck-tasks-root-cause.md` lands, a short follow-up note on this task lists any finding the table does not cover; C4 does not start before that.

### Q15. Is the prod train (durable batch, smart wait, hard cap) designed in #368 instead of here?
Context: Owner scope note 2026-11-20: the train redesign is #368, the merge queue is #369. This plan only defines the B4 contracts.
Assumed: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.
Answer: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.

### Q16. Should the harness be built before the rules-table steps 4 to 8, or after?
Context: Steps 1 to 3 are the owner-visible label fix. The harness (C1 to C9) touches the riskiest code (deploys), so it is slower.
Assumed: Rules steps 1 to 3 and harness C1 to C2 first, in parallel (both no-behaviour or low risk). Then C3 to C6 (stuck tasks stop), then rules steps 4 to 8 joined at C8.
Answer: Rules steps 1 to 3 and harness C1 to C2 first, in parallel (both no-behaviour or low risk). Then C3 to C6 (stuck tasks stop), then rules steps 4 to 8 joined at C8.

### Q17. Do reminders for resting states (Ready 3 days, Paused 7 days, backlog 14 days) fit with #296 and the autopilot, or are they noise?
Context: The harness only guarantees that machine-owned states are never silent; reminders for owner states are optional.
Assumed: Off by default; the table carries the numbers, #296 decides whether they become pushes.
Answer: Off by default; the table carries the numbers, #296 decides whether they become pushes.

### Q18. Is the monthly Actions budget $60 for all apps together, and should OpenPocket warn at 70% and 90%?
Context: The owner raised it from $30 to $60. D8 proposes a warning and a usage line on the Projects page.
Assumed: Yes, $60 total across all repos, warnings at 70% and 90% through the normal notification path.
Answer: Use #344's budget rules (shipping now): $60/month Actions budget across all repos read from GitHub billing, warnings at 50%, 80%, 95% and on projected run-out, and the monthly money limit with pause at 100%. In the refactor, "budget used up, no new runs" becomes one of the gates the central rules table checks, using #344's numbers; not a separate system.

### Q19. May the prod deploy skip the full check when a green check exists for the identical tree (R3)?
Context: Today every push to `main` runs `check` again (about 2.4 min per deploy). With R3 it becomes a quick verification that fails closed.
Assumed: Yes, only for the identical git tree, same workflow file, green, under 7 days old; anything else runs the full check.
Answer: Yes, only for the identical git tree, same workflow file, green, under 7 days old; anything else runs the full check.

### Q20. Should an "update from main" follow-up that finds nothing to merge be skipped before it starts, with the task returning to its previous stage?
Context: app A #240 and app B #140 ran a whole job and then checks for no change.
Assumed: Yes; the task returns to its earlier stage with the note "Already up to date with main", no notification.
Answer: Yes; the task returns to its earlier stage with the note "Already up to date with main", no notification.

### Q21. Should the preview build be skipped for pull requests that change only docs, plans or pipeline files?
Context: The review-files link is already the "preview" for those (change types repo-only and pipeline).
Assumed: Yes, skipped; app and database changes still get a preview.
Answer: Yes, skipped; app and database changes still get a preview.

### Q22. Is a self-hosted runner worth it?
Context: Free minutes, but it runs code written by an AI session next to your cloud credentials and needs upkeep.
Assumed: Not now. Apply R1 to R9 first; revisit only if the bill is still over about $40 a month after.
Answer: Yes, as assumed: no self-hosted runner now. Apply R1 to R9 first and revisit only if the bill is still over about $40 a month after. Risk to note if it is ever revisited: a self-hosted runner on a public repo can run code from any pull request on your own machine, next to your credentials, so it would need ephemeral runners, no secrets on them and approval before outside PRs run.

### Q23. Do the other apps (app A, app B) follow OpenPocket's workflow changes automatically?
Context: The template `deploy-cloudrun.yml` is written at onboarding and updated on re-sync; apps with their own edits would not get it.
Assumed: Yes through re-sync for template-based apps; custom workflows are listed and left alone until the owner agrees.
Answer: Yes through re-sync for template-based apps; custom workflows are listed and left alone until the owner agrees.

### Q24. Are the train's wait cap and its wait-for-checks rule decided in #368, not in this plan?
Context: Owner scope note 2026-11-20: the train redesign is #368, the merge queue is #369. This plan only defines the B4 contracts.
Assumed: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.
Answer: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.

### Q25. Does the train also wait for a task that is resolving a conflict? (decided in #368)
Context: Owner scope note 2026-11-20: the train redesign is #368, the merge queue is #369. This plan only defines the B4 contracts.
Assumed: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.
Answer: Yes. This plan keeps no numbers or table for it; #368 decides, and the harness reads them from the train.

### Q26. Do the rules live in code, the tunable numbers in the database, and each task's state in Postgres?
Context: Owner decision, 2026-11-20 13:51. See "Where the brain lives".
Assumed: Yes. Rules in one versioned, tested file changed by pull request; deadlines, budget limits and autopilot choices as `settings` rows editable in the app; current state in Postgres only.
Answer: Yes. Rules (events x task types -> next state, owner ask, deadline) are code in one file, versioned, tested, changed by pull request. Owner-tunable numbers (deadlines, budget limits, autopilot choices) live in the database as settings, editable in the app without a deploy. Each task's current state lives in Postgres (durable, no process memory).

### Q27. Should the owner review a pre-filled draft of the rules instead of configuring them from scratch?
Context: Owner decision, 2026-11-20 13:51. Step R0.
Assumed: Yes. The first change task drafts the full table from the code and existing plans, plus a one-page plain-English version, and the owner corrects it before anything is built on it.
Answer: Yes. The first change task drafts the full rules table pre-filled from the current code and the existing plans (#303 autopilot, #296 notifications, plan-task-types, #367 root cause, #368, #369 and this plan's answers), plus a one-page plain-English version (for example "database task with a preview: you look at it, then approve") for the owner to review and correct.

## Change tasks proposal

Updated for the owner's agreed decisions. Each is one small task with tests; "after" is the dependency. All questions are answered, so
the owner can turn this into tasks. The owner has now reviewed R0 (`rules-draft.md`, `rules-plain.md`), so step 0 is done and the rest
can start. Docs only until the tasks below.

**Step 0: done.** R0 drafted and reviewed; decisions are in "Owner decisions after reviewing the rules".

**Foundation (no behaviour change)**
1. S1. `settings` table (additive, `IF NOT EXISTS`), per-project, with code defaults and an editable Settings page: deadlines (checks 15,
   preview 15, staging 15, conflict 10, queued for prod 10, merging 10, prod deploy report 10), risk limit, autopilot choices, train
   switch, notification preferences (including "tell me when it goes live"). Test: every key the table uses has a default.
2. E1. Events catalogue (`events.ts`), every finish reported reliably at the source, plus a short XState spike (pure wrapper, read-only
   diagram) with a written verdict.
3. E2. Record transitions: additive `task_transitions`, a logging wrapper around state writes (after E1).
4. T1. Golden tests of today's rules, about 60 named cases, no behaviour change.

**Owner-facing model (the visible change)**
5. T2. Facts and `taskrules.ts`: kind chips Database, Code, Workflow as flags (several allowed), a risk level on every task, a visual
   flag, blocking steps only (after T1).
6. T3. Asks and words: Preview / Review and approve / Do it, button Approve (live), "Go live after…", no Merge/Deploy wording in the web,
   MCP or notifications; Preview only when something is visual; no preview build for docs, plans, pipeline, database-only and backend
   changes (after T2).
7. T4. Planning splits a task that mixes a workflow change with a visual change into two tasks (after T3).
8. T5. Manual steps: blocking steps stay in Do it; remove the "later" line; Backlog and "bring back after task X" (straight back to Do
   it when X is live) (after T3).
9. T6. Failures: OpenPocket sends agent-fixable failures back itself (max 2), then Do it; machine fixes (conflict resolutions) priced
   into the risk score, AI fix adds points, project risk limit decides; a refused merge with nothing to update retries going live (after T2).
10. T7. One approval: drop the GitHub production-environment approval by default (project can opt in); staging treated like prod with the
    data-loss line; database prod approval unchanged (after T3).

**Rules table (the central brain)**
11. R-A. `lifecycle.ts`: the typed table (state + event gives next state, owner ask, deadline), a deadline on every machine-owned state
    except owner approval and awaiting, read by XState (after E1, T2, S1).
12. R-B. `transition()` replaces direct state writes, file by file; unlisted moves logged, then rejected (after E2, R-A).
13. R-C. Stuck handling: the 10-minute safety net over tasks idle 20 minutes, each catch logged as a bug, one quiet safe retry, then "Stuck:"
    in Needs action with a push; unknown state shows as needing the owner; agent run liveness check after 5 minutes of silence (after R-B).
14. R-D. Notifications read the table: no push for quiet states, optional "tell me when it goes live", budget events always push with
    what is paused, spent and what to do (after T3, R-A).
15. R-E. Deploy gates from the table: heavy (one at a time), exclusive, auto-deploy, bulk, Go live after, budget gate (after R-C).
16. R-F. Prod train and merge queue as states, guards and deadlines of the table; designed in #368 and #369 (after R-C).
17. R-G. Delete the replaced patches (`recomputeAutoWaits`, repeated re-checks, per-state watchdogs), keep their tests as table cases
    (after R-E, R-F).
18. R-H. Flags in storage: additive `parts` and `substate`; old `kind` / `change_type` kept one release (after R-G).
19. R-I. Autopilot (#336) is a driver of the same machine and reads the same gates (after R-E).

**CI (same table)**
20. D1. Measure Actions usage: read-only script, baseline, repeats on the same tree.
21. D2. Skip no-change follow-ups (R2), results by tree (R1), verify-at-deploy that fails closed (R3), path skipping (R4, R6), caching
    (R5, R9); the budget line and warnings use #344's numbers.

Build order: S1, E1, E2, T1 first, then T2 to T7, then R-A to R-C, then the rest.

## Earlier task list (kept for reference, superseded by the proposal above)
1. Golden tests of today's task rules: record needs group, board group, next step, gates and merge-safety for about 60 named cases, no behaviour change.
2. Task facts and one shared `taskrules.ts`: compute facts and the owner ask in one pure module, shared with the web, and delete the web copy of the rules (after 1).
3. Lead with the ask, risk as a badge: board and Needs action read the lead and badges so visual work is no longer hidden by database or workflow (after 2).
4. Blocking and later manual steps: mark each manual step blocking or later, show later ones on the card, never block merge or auto-deploy on them (after 2).
5. Buttons and next-step text from the table: status, notifications, MCP and the summary read one next-step and check line (after 3).
6. Deploy gates from the table: heavy, auto-deploy, bulk and deploy-after read the table; add the no-hard-coding test (after 3).
7. Flags in storage: additive `parts` column, `task_type` folded in, old columns kept one release (after 6).
8. Autopilot reads the table: #336 uses the gates instead of its own kinds table (after 6).
9. Lifecycle table and checks (C1): `lifecycle.ts` as data, test that every machine-owned state has a deadline, generated inventory of today's state writes. No behaviour change.
10. Record transitions (C2): additive `task_transitions`, a logging wrapper around state writes (after 9).
11. `transition()` for all state writes, file by file (C3, after 10).
12. `enforceDeadlines` replaces `stopStuckRuns` timing, `watchProdQueue` and the #367 patch (C4, after 11 and after reading the #367 root-cause document).
13. Deadlines and reminders for the silent states (C5, after 12).
14. Prod train and merge queue: planned in #368 and #369; this plan's side is only the B4 contracts (after 12).
15. Serial rule and deploy-after as guards; delete `recomputeAutoWaits` and repeated re-checks (C7, after 14).
16. Join the lifecycle with `taskrules.ts`; labels derived from ask plus driver (C8, after 15 and step 3).
17. Measure Actions usage (D8): read-only script over all onboarded repos, baseline of billed minutes, repeats on the same tree, failed share. No behaviour change.
18. Skip follow-ups that cannot change anything (R2): up-to-date-with-main check before dispatch; an unchanged tree pushes nothing and leaves the PR alone (after 17).
19. Check results by tree (R1) and verify-at-deploy (R3): `check_results` table, `/hooks/check`, deploy `check` verifies the tree and fails closed, with the replay test (after 17).
20. Path-based skipping and small-job folding (R4, R6): browser check on push, starter template, preview for app changes only, `sync-staging` into `deploy`, template reaches apps through re-sync (after 19).
21. Budget line and warnings (D8 steps 2 and 3, Q18) (after 17).
22. Caching and re-run-failed-only (R5, R9), then decide on a self-hosted runner from the measured bill (Q22).
