# Rules draft (R0): the central rules table, pre-filled from today's code and plans

Task #366 / #391. This is a **draft for the owner to review and correct**. Nothing is built on it until it is
approved. Companion: `rules-plain.md` (the one-page plain-English version of the same rules).

How to read it. Layer 1 is the closed list of events. Layer 2 is the task types (facts, not one winner). Layer 3 is the
table: one row per (task type, state, event) with the next state, the owner's ask, the deadline (a `settings` key, with the
code default) and the guard. "Driver" says who moves the task today. "Source" is the file the row was read from. A row marked
**to confirm** is a place where the sources disagree; the proposed answer is given.

Where the numbers live (Q26): rules in code (`lifecycle.ts` + `taskrules.ts`), deadlines and budget limits as `settings`
rows (a setting changes how long or how much, never which transition exists), each task's state in Postgres.

## 0. Owner review (agreed): these decisions replace any row below that disagrees

The owner reviewed `rules-plain.md` rule by rule. Everything there is agreed. The rows below are updated to match; where a row
still carries the old wording it is marked **superseded** and the decision here wins. "to confirm" marks are cleared unless stated.

- **Asks are three: Preview, Review and approve, Do it.** Main button **Approve**; approving always means live. No "Merge",
  "Merge to main", "Deploy to prod", "Look at it", "Send back to fix" or "Do on the computer" for the owner. Secondary buttons: Backlog
  and **Go live after…** (was deploy after; business timing only, code ordering is OpenPocket's job).
- **Preview only when there is something visual.** Docs, plans, pipeline, database-only and backend or server-side code get no preview
  build and are Review and approve. Database-only: no preview on the collapsed card, an optional link in the expanded details.
- **Chips and risk.** Chips Database, Code, Workflow (several allowed), and a risk level on every task. A task never mixes a workflow
  change with a visual change: planning splits it in two.
- **Blocking steps stay in Do it** until done; no `later` steps. Off the list by Backlog, or "bring back after task X" (returns straight
  to Needs action, Do it).
- **Failures**: the agent-fixable ones are sent back by OpenPocket itself, max 2 tries, then Do it. Machine fixes (conflicts etc.) go by
  risk score: an AI fix adds points; under the project's limit it goes through, over it, Review and approve.
- **After approval** a GitHub merge refusal with nothing to update from main retries going live; it does not return to the owner.
- **Staging is treated like prod** (Review and approve; deleting data is said plainly). **One approval only**: the GitHub environment
  approval is off by default.
- **Notifications**: none for working, queued, awaiting, backlog, going live, live (a per-user "tell me when it goes live" can turn
  it on). Budget events always push (what is paused, spent, what to do).
- **Deadlines (per project setting)**: checks 15 min, preview 15, staging 15, conflict 10, queued for prod 10, merging 10, prod deploy
  report 10 (replaces 20 in #368 Q7 and the 45 below). Agent run: no total limit; after 5 minutes without progress output ask GitHub
  whether it is alive, stuck only if not. Owner approval and awaiting: none.
- **Safety net**: every 10 minutes, tasks with no change for 20 minutes; each catch is logged as a bug (what event went missing).
  One quiet retry for safe actions only, then Needs action with a "Stuck:" line, one button and a push. Unknown state shows as
  needing the owner. Fix at the source first: every finish is reported reliably.
- **Kept as is**: database and workflow tasks one at a time, the exclusive rule (rename/move/reformat or 40+ files), 7-day archive,
  $100 money limit, $60 Actions budget.
- **Where rules live**: the schema is one typed TypeScript table (state + event gives next state, owner ask, deadline), shared by all
  projects, read by XState, changed by PR; XState can draw it read-only. Project settings (deadlines, risk limit, autopilot, train
  switch, notification preferences) are in the database and editable in the app. Task state is in Postgres.

Row changes: **A4** is Preview (visual only). **A5** superseded: a database change never gets a preview lead; it is A6. **A6** is Review and
approve, no collapsed preview. **A7** superseded: no mixed workflow and visual tasks (split at planning). **A8** is Review and approve with
button Approve. **A9** superseded (no `later` steps). **A3** superseded: failures go back automatically (2 tries), then A2 (Do it). **L12,
L23** the same. **L19** staging is Review and approve like prod. **L25** no GitHub approval by default. **L26, L28** deadline 10 min.
**L5, L10** run limit replaced by the 5-minute liveness check. **L13** risk score decides, not the resolver. **L21, L22** use the 10-minute
deadlines. Gates: the Auto-deploy gate no longer has any "steps" input (steps are blocking, so they always ask).

## 1. Events (layer 1)

Every hook, sweep read and owner tap becomes one of these first. `S` started, `F` finished, `X` failed, `T` timed out.

| Event | S | F | X | T | Today's source of truth |
|---|---|---|---|---|---|
| `agent_run` (first, follow-up, send back, sync) | dispatch of `openpocket.yml` | `/hooks/run` ok | run conclusion failed, no run started | `judgeRun` inactivity, `NO_RUN_MS` 2 min (`dispatchwatch.ts`) | `service.ts` `checkDispatch`, `stopStuckRuns` |
| `checks` | PR push | check runs pass | check runs fail | none today | `refresh` (`service.ts`) |
| `preview_deploy` | PR push | `/hooks/preview` | Environment status failed | none today | `previewlink.ts`, `refresh` |
| `conflict` | merge or sync attempt | resolver: mechanical, AI or owner | resolver left markers, `risky` file | none | `conflicts.ts`, `resolver-script.ts` |
| `staging_deploy` | `deploy_to_staging` | `deploy.yml` run ok | run failed | none | `service.ts` |
| `prod_approval` | `deploy.yml` waiting | owner approves | owner rejects | none today | `reconcileProd`, `schema_waits` |
| `merge` | owner confirm, batch departure | merge ok | conflict, checks failing (`prod_skipped`) | merging phase has no limit today | `prodqueue.ts`, `runProdBatch` |
| `prod_deploy` | push to main | `/hooks/deploy` ok or `reconcileProd` | run failed | `DEPLOY_WAIT_MS` 45 min | `proddeploy.ts`, `prodqueue.ts` |
| `pr_closed` | GitHub | n/a | n/a | n/a | `refresh` |
| `owner_action` (answer, stop, continue, close, mark live, archive, send back, approve) | the owner | immediate | immediate | n/a | `service.ts`, `mcp.ts`, web |
| `budget` | usage read (#344) | month rollover, limit raised | n/a | n/a | `usagelimits.ts`, `usagepause.ts` |
| `deadline` | the clock | `enforceDeadlines` | n/a | n/a | new; replaces per-state watchdogs |

## 2. Task types (layer 2): facts, not one winner

Computed once by `taskFacts`; the kind chip shows the primary part plus a small risk badge, the kind filter matches any flag (Q2).

| Flag | Detected from | Effect |
|---|---|---|
| `planning` | `tasks.task_type`, kind (`plan.ts`) | no preview, no deploy; ask is Answer or Merge the plan |
| `app` (preview) | PR files, `hasPreview`, `appPaths` (`changetype.ts`) | preview exists; **Preview** |
| `repo` (docs, licence) | PR files | no preview, "Merge to main", Ready once checks pass |
| `pipeline` (workflow files) | PR files | no preview, warning, badge *Workflow change*, runs alone |
| `database` | PR files, `schemaWait` | approval gate on prod; badge *Database change*; runs alone |
| `visual` | previewUrl, models, renders, sketch | decides **Preview** (Q7: see rule A5) |
| `manual step: blocking / later` | the session's `OpenPocket-Step`/`-Manual` lines, `(later)` marker | blocking: Do on the computer; later: a "Later" line, never blocks (Q4) |
| `exclusive` | brief says rename/move/reformat, or more than 40 files (`serial.ts`) | waits for every other open task |
| `sensitive` | `risk.ts` | badge only |

## 3. The owner-ask rules (what the owner is asked; first match wins)

| # | When (facts) | Lead | Group | Primary button | Check line | Source |
|---|---|---|---|---|---|---|
| A1 | task is planning, open questions | Answer | Needs action, Answer | Answer; Turn into tasks when all answered | "Answer N open questions" | `status.ts` `planStatus`, `plan.ts` |
| A2 | blocking manual step, or failure category `owner` | Do on the computer | Needs action, computer | Done, re-run deploy | the step's own line | `manual.ts`, `failure.ts` |
| A3 | failure category `code`, or merge conflict GitHub cannot merge | Send back | Needs action, Send back to fix | Send back | the failure line | `status.ts` `fixing`, `failure.ts` |
| A4 | state is `ready` and there is something visual to see (app preview, 3D models, renders, sketch) | Preview | Needs action, Preview | Open preview, then Approve | the session's note, else first summary line | `needs.ts` `hasVisual`, `deeplink.ts` |
| A5 | database change **with** a preview, and the session's note or the diff touches app files | Preview, badge Database change, approval Approve database change before prod | Preview | Open preview; Approve database change at deploy | what the preview shows | **to confirm**: today `needs.ts` returns `database` before it looks at `hasVisual` and `hasVisual` is false for `changeType === 'database'` (#363, #344, #240) |
| A6 | database change with a preview that shows no difference (no app files, no note) | Approve, preview kept as a secondary link, badge Database change | Approve | Approve database change | what the migration does, and whether it loses data | Q7 answer |
| A7 | workflow change whose real job is models or renders (#330) | Preview, badge Workflow change | Preview | Open models | what to look at | **to confirm**: today `workflow` is checked before `models` in `needsGroup`, while `statusOf` says "review the 3D model" |
| A8 | nothing to see, owner must decide (database, workflow, docs, pipeline) | Approve | Approve (shown as Review / Database change / Workflow change today) | Merge to main, or Deploy to prod | `checkLine`, or what the migration does | `status.ts`, `changetype.ts` |
| A9 | only `later` manual steps | Approve, plus a "Later" line and "Make this a task" per step | same as A4 or A8 | as A4 or A8 | as A4 or A8 | Q4 answer; today `needsGroup` returns `computer` for any `agentSteps` and `autoDeployVerdict` blocks on any step (#140) |
| A10 | working, awaiting, deploying, backlog, live | Nothing | In progress, Awaiting, Deploying, Backlog, Live | none | none | `status.ts` `boardGroup` |
| A11 | paused | Nothing until continued | Paused | Continue | none | `stopped` state |

Display order of Needs action (**to confirm**; today there are three orders): Answer, Preview, Approve, Send back, Do on the computer; within a
group, badge weight (database, workflow) first. Today `needs.ts` says `answer, preview, review, database, workflow, computer`, the web `GROUP_RANK`
the same, and `kindRank` another (database, workflow, planning, preview, review).

## 4. The lifecycle rules (task type x state x event)

"All" means every type; planning tasks skip rows that mention preview, staging or prod. Deadlines are settings keys with the code default; `—` means none today
and **to confirm** (see section 6). Recovery is allowed only where the Q11 rule permits: re-read GitHub, restart a batch, re-dispatch a run that never started;
never for anything that merges, deploys or approves. After one recovery the task goes to the existing Needs action stage with a "Stuck: <what>" line and one
button, plus a notification (Q11, Q13). No new stage.

| # | Type | State | Event | Next state | Owner ask | Deadline (setting, default) | Guard | Driver today | Source |
|---|---|---|---|---|---|---|---|---|---|
| L1 | all | backlog | `owner_action` start | queued, or awaiting if dependencies | nothing | — | `depends_on` met | `startBacklogTask` | `service.ts` |
| L2 | all | awaiting | dependencies met | queued (start), or sends scheduled follow-up | nothing | `deadline.awaiting_check` 10 min (sweep) | blocker not closed, failed, no-change, prod-failed, archived; else `dep_block` shows Needs action | `checkAwaiting`, `releaseScheduled`, `checkSendAfter` | `service.ts`, `deps.ts`, `schedule.ts` |
| L3 | all | awaiting (`deploy_after`) | all picked tasks Live | prod_queued | nothing | same as L2 | PR open, same head, checks pass, `syncWithMain` | `checkDeployAfter` | `deployafter.ts` |
| L4 | database, workflow | queued | another heavy task open | awaiting (auto dependency) | nothing | — | `isHeavy`, `autoWait` | `recomputeAutoWaits` (start-up only) | `serial.ts` |
| L5 | all | queued | `agent_run` started | working | nothing | `deadline.no_run` 2 min | run exists after dispatch | `checkDispatch` | `dispatchwatch.ts` |
| L6 | all | queued | deadline, no run | one quiet re-dispatch, then Needs action "Stuck: the run never started", button Send back | the one button | `deadline.no_run` 2 min | safe, repeatable | `checkDispatch` (retry once) | `dispatchwatch.ts` |
| L7 | all | working | `agent_run` finished, changes | pr_open | nothing | `deadline.run_inactive` (judge) | PR opened by OpenPocket | `/hooks/run`, `reconcileRun` | `service.ts` |
| L8 | all | working | `agent_run` finished, no changes | no_changes | read the answer; send a follow-up or leave it | — | — | `/hooks/run` | `status.ts` |
| L9 | all | working | `agent_run` failed | failed, Send back or Do on the computer by failure category | by category | — | `failure.ts` `classify` | `refresh` | `failure.ts` |
| L10 | all | working | deadline, run silent | `stopStuckRuns` stops it, Needs action "Stuck: no sign of life", button Send back | the one button | `deadline.run_inactive` (judge) | only state with a judge today | `judgeRun` | `service.ts` |
| L11 | app, database, workflow | pr_open | checks running or preview deploying | pr_open (working) | nothing | `deadline.checks` — **to confirm** | — | `refresh` | `status.ts` |
| L12 | all | pr_open | checks failed | fixing | Send back to fix | — | — | `refresh` | `status.ts` |
| L13 | all | pr_open | `conflict` | mechanical, then AI resolver (2 rounds), else Needs action | nothing until the AI resolver fails; then Send back | `deadline.conflict` — **to confirm** | risky files never auto-resolved | `resolver-script.ts`, `autoRetryConflict` | `conflicts.ts` |
| L14 | app | pr_open | checks passed, preview reported | ready (preview_ready) | rules A4 to A9 | `deadline.preview_report` — **to confirm** | preview URL known | `/hooks/preview` | `previewlink.ts` |
| L15 | app | pr_open | checks passed, no preview | nopreview, says why | read why, fix or wait | — | — | `refresh` | `status.ts` |
| L16 | repo, pipeline | pr_open | checks passed | ready, no preview, "Review changes" link | A8 | — | docs-only or pipeline PRs skip the preview build (Q21) | `refresh` | `changetype.ts` |
| L17 | planning | pr_open | all questions answered | ready (plan) | Turn into tasks, or merge the plan | — | — | `plan.ts` | `status.ts` |
| L18 | all | pr_open or ready | `owner_action` send back, follow-up | working | nothing | as L5 | skipped before it starts if main has nothing new to merge: back to the earlier stage with "Already up to date with main", no notification (Q20) | `continue_task` | `service.ts` |
| L19 | app, repo | ready | `owner_action` deploy to staging | on_staging | try it on staging | `deadline.staging_deploy` — **to confirm** | checks green; `syncWithMain` first; database data loss needs approval | `deploy_to_staging` | `service.ts` |
| L20 | all except planning | ready | `owner_action` deploy to prod (code or button) | prod_queued | nothing | `deadline.prod_queued_grace` 30 s then window `projects.prod_window_seconds` 10 s, cap 60 s | checks green or forced with the code; heavy deploys queue after the one in progress; the budget gate (Q18) | `deployToProd` | `service.ts`, `deployafter.ts` |
| L21 | all | prod_queued | window closes | merged, `prod_state` deploying | nothing | `deadline.prod_queued_max` — **to confirm** | batch merges in `orderBatch` order, each branch updated from main first | `runProdBatch` | `prodqueue.ts`, `orderbatch` |
| L22 | all | prod_queued | deadline, not in a running batch | one quiet restart of the batch, then Needs action "Stuck: not in a batch", button Deploy again | the one button | `deadline.prod_queued_max` — **to confirm** | the restart is safe: the owner already confirmed; the table never merges without a stored approval | `watchProdQueue` | `status.ts`, `stuck-tasks-root-cause.md` rows 1 to 3 |
| L23 | all | prod_queued | batch skips it (conflict, checks) | prod_skipped, Send back to fix | Send back | — | the rest of the batch carries on | `runProdBatch` | `prodqueue.ts` |
| L24 | database | merged | `prod_approval` waiting | merged (deploying, schema) | Approve database change (single-use 5-minute code) | `deadline.schema_wait` — **to confirm** | plan hash matches | `approve_database_change`, web `SchemaSheet` | `codes.ts`, `schema_waits` |
| L25 | all | merged | `prod_approval` waiting (GitHub Environment) | merged (deploying, approval) | Approve the production deploy in GitHub | `deadline.prod_approval` — **to confirm** | per-project `prod_approval` | `reconcileProd` | `proddeploy.ts` |
| L26 | all | merged | `prod_deploy` finished for the merge sha | merged, `prod_state` live (Live) | nothing | `deadline.prod_deploy` 10 min (was 45, `DEPLOY_WAIT_MS`) | run matched on sha | `/hooks/deploy`, `reconcileProd` | `proddeploy.ts` |
| L27 | all | merged | `prod_deploy` failed | merged, `prod_state` failed: Send back or Do on the computer by category | by category | — | a later successful attempt of the same run makes it Live | `reconcileProd` | `failure.ts` |
| L28 | all | merged | deadline, no report | re-read GitHub once, then Needs action "Stuck: no deploy report", button Mark as live, or Re-run | the one button | `deadline.prod_deploy` 10 min | the re-read is safe; marking live is the owner's | `reconcileProd` | `stuck-tasks-root-cause.md` row 4 |
| L29 | all | live or closed | 7 days | archived | nothing | `deadline.archive` 7 days | nothing running or queued; never Paused | `archiveClosedTasks` | `status.ts` |
| L30 | all | any | `pr_closed` | closed | send a follow-up to carry on, or leave | — | planning or no-code task: done | `refresh` | `status.ts` |
| L31 | all | any machine state | `budget` | paused (usage pause) with the reason; banner | raise the limit | `settings.monthly_limit` $100; Actions budget $60 across all repos | #344: money 80% and 100%; Actions 50/80/95%, projected run-out, 100% | `holdForLimit` | `usagelimits.ts`, `usagepause.ts` |
| L32 | all | paused (usage) | month rollover, limit raised | the stage it came from | nothing | — | — | `resumeHeldRuns`, `checkUsageLimits` | `usagepause.ts` |
| L33 | all | unknown or unrecognised state | any | Needs action "Unknown state: <x>", never "working" | open the task | — | replaces the `make('working', 'nothing, OpenPocket is on it')` fall-through | — | `status.ts` line 307, `stuck-tasks-root-cause.md` row 15 |

## 5. Gates (guards on rows, never code in callers)

| Gate | Rule today | Proposed single rule | Source |
|---|---|---|---|
| Runs alone (heavy) | `isHeavy` is read in five files | one fact `risk.heavy` = database or workflow; consumers read the gate | `kind.ts`, `serial.ts`, `deployafter.ts`, `bulkdeploy.ts`, `autodeploy.ts` |
| Auto-deploy | not planning, not heavy, checks pass, no conflicts, no schema wait, no steps, session not "unsafe" | same, but `later` steps no longer block (Q4); autopilot (#336) reads `ask.gates` | `autodeploy.ts` |
| Bulk | heavy tasks one by one | same | `bulkdeploy.ts` |
| Checks green | Deploy tools refuse unless forced; forcing prod still needs the code | same | `service.ts` |
| Database approval | prod always; staging when data is lost | same | `schemaapprove.test.ts` |
| GitHub Environment approval | per project `prod_approval` | same | `deploy.yml` |
| Budget | `RunsPausedError` at 100% | one gate on `agent_run` start, using #344's numbers | `usagelimits.ts` |
| Exclusive | rename/move/reformat or more than 40 files | same; `set_task_exclusive` overrides | `serial.ts` |
| Prod train, merge queue | not part of this plan | decided in #368, #369; the table reads their states, guards and deadlines | Q15, Q24, Q25 |

## 6. Where the sources disagree (all "to confirm")

1. **Visual versus risk (A5, A7).** `needs.ts` ranks database and workflow above visual; `hasVisual` is false for `changeType === 'database'`. Proposed: visual wins the lead, risk is a badge and an approval.
2. **One chip or several (Q2, decided).** One chip for the primary part, a risk badge, the filter matches any flag. `kind.ts` `kindTag` today shows one.
3. **Three display orders of Needs action** (section 3). Proposed: one, from the table.
4. **Three vocabularies for risk:** kind, change type, `risk.ts` score. `pipeline` is `workflow`, `app` is `preview`. Proposed: facts `parts`, with `kind` kept as the primary part for one release.
5. **Three next-step texts** (`status.next`, `kindAction`, web `plainSummary.todo`). Proposed: one `ask.next` and `ask.check`.
6. **#303 autopilot** says any manual or agent step never skips; this draft lets `later` steps skip (Q4).
7. **Deadlines.** Only runs have a judge today (`judgeRun`, `NO_RUN_MS`) plus `DEPLOY_WAIT_MS` 45 min and `TIMER_GRACE_MS` 30 s. Every `— to confirm` deadline needs a number from the owner or from #368; the defaults above are placeholders.
8. **`status.ts` fall-through (L33).** An unrecognised open PR is shown as working; proposed: Needs action.

## 7. Coverage of the #367 root-cause document (Q14)

`docs/plans/stuck-tasks-root-cause.md` is on main. Its 16 waiting states map to rows like this.

| #367 row | Covered by | Gap |
|---|---|---|
| 1 `prod_queued` | L20, L22 | none, but the fix needs a durable batch (`prod_batches`, #368), not only a deadline |
| 2, 3 batch merging, waiting for the deploy report | L21, L26, L28 | the merging phase has no limit: needs `deadline.prod_merging` (**new**, to confirm) |
| 4 `merged`, deploying | L26, L28 | none |
| 5 to 8 awaiting, deploy after, send after, scheduled | L2, L3 | no age limit: needs `deadline.awaiting_max` (**new**, to confirm) |
| 9 `queued`, dispatch dropped | L5, L6 | none |
| 10 run in progress | L7, L10 | none |
| 11 `auto_wait` | L4 | recomputed at start-up only: the table must recompute on every event (**gap**) |
| 12 `resume_deploy` held back | L13, L21 | archived tasks are never refreshed (**gap**: the deadline step must read them too) |
| 13 auto-deploy queued | L20 | none |
| 14 conflict send-back rounds | L13 | the two-round limit ends in a note only; the table must raise "Stuck" (**gap**) |
| 15 fall-through to working | L33 | none |
| 16 archive wait | L29 | benign |
| Case 2, #140: three parts disagree | A2, A9 | solved by one reader of the table |

C4 (the first step that deletes a watchdog) does not start before the owner confirms this coverage.

## 8. Settings keys used (each needs a code default and a test)

`deadline.awaiting_check`, `deadline.awaiting_max`, `deadline.no_run`, `deadline.run_inactive`, `deadline.checks`, `deadline.conflict`,
`deadline.preview_report`, `deadline.staging_deploy`, `deadline.prod_queued_grace`, `deadline.prod_queued_max`, `deadline.prod_merging`,
`deadline.schema_wait`, `deadline.prod_approval`, `deadline.prod_deploy`, `deadline.archive`, `monthly_limit`, `actions_budget`.
Deadlines marked "to confirm" have no code default until the owner or #368 gives one.
