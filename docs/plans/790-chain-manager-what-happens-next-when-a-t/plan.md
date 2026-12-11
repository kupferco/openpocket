# Plan: Chain manager: what happens next when a task changes state

- Task: OP-751
- Title: Chain manager: what happens next when a task changes state
- Date: 2026-12-09
- Link: /?task=OP-751

Planning only. No app code is changed by this document.

## Owner decisions

These answers (9 Dec 2026, see the answers under Open questions) override the assumptions and any text below that says otherwise:

- No UI work now. The board stays exactly as it is: a waiting task just says "Waiting". Showing chains is a later task.
- No on/off switch. The chain manager is a framework feature that is simply there: you configure rules ("this task goes after that one, on this rule") and it runs them. No `chains_auto` setting, no per-feature switch.
- One new file, `chains.ts`, that uses the existing lifecycle code without changing it. Other code asks the manager what happens next.
- Completely decoupled from the production train (off by default, OP #648, ignored here; the owner thinks it should be deleted, a separate matter) and from autopilot. Autopilot may use chains; the manager knows nothing about it.
- Who may approve what (agents included) is out of scope.
- Build in few, big tasks, all in the one existing feature.

## Summary

Today "what runs next" is decided in about a dozen places. Some are central (one event, one handler), most are loops in the sweep or calls buried inside the function that finishes something. This plan proposes one **chain table** (`chains.ts`, pure data: "when X happens, do Y, then Z") read by one function (the **chain manager**), with one database row per step so a step never runs twice and never stops silently, and with every open chain shown on the board. Every existing chain moves into the table, one by one. The first thing built on it is the owner's case: approving a feature to production when `main` clashes with it creates the "bring main into the feature" task by itself, approves it into the feature when its checks pass, and carries on with the deploy.

## 1. How chaining works today (read from the code)

All paths are in `apps/api/src`.

### 1.1 Every place that decides "what runs next"

| # | Chain | Where it is decided | Trigger | Central or scattered |
|---|---|---|---|---|
| 1 | Awaiting task starts when its dependencies are met (`depends_on`, `after_live`, `after_merged`, `after_ready`) | `service.ts` `checkAwaitingTask` -> `releaseAwaiting`; rules in `deps.ts` (`checkDep`) | Event `task.live` -> `eventhandlers.ts` -> `releaseDependentsOf`; also called directly after start, edit, schedule; sweep `checkAwaiting` and `releaseMissedDependents` | **Mostly central**: one function, one claim (`claimAwaiting`, single statement). But three triggers reach it. |
| 2 | "Awaiting: OP-737 (live, automatic; now In feature)" line | `checkAwaitingTask` rewrites `depends_on[].now` each time it looks | Same as 1 | Display only; follows 1. A task "in feature" counts as `inFeature` for `after_ready` only. |
| 3 | Deploy after (`deploy_after`): approved up front, goes to prod when picked tasks are Live | `service.ts` `queueDeployAfter`, `checkDeployAfter`, `bounceDeployAfter`; rules `deployafter.ts` | Same triggers as 1 (called from `checkAwaitingTask`) | Scattered: its own copy of "re-check PR, head sha, checks, sync with main" and its own bounce/notify code. |
| 4 | Send back after (`send_after`, `continue_task after`) | `queueSendAfter`, `checkSendAfter`, `bounceSendAfter` | Same as 1 | Scattered: same shape as 3, third copy of the bounce text. |
| 5 | Scheduled task (`schedule_task`, "Run after...", "Chain in this order") | `scheduleTask`, `releaseScheduled`, `claimScheduled` | Same as 1 | Scattered: a fourth way to hold a task in `awaiting`. |
| 6 | Hold by the conflict engine (`depends_on[].hold = 'files'`) | `checkAwaitingTask` -> `dropEndedFileHolds`; `conflictengine.ts` | Same as 1 | Scattered: hold ends when the other task ends, with its own rule (OP #756). |
| 7 | Approve into feature -> release what waits on it | `releaseengine.ts` `approveIntoFeature` calls `deps.taskApproved` -> `releasewire.ts` -> `releaseDependentsOf` | The approve button / autopilot / MCP | Scattered: a direct call at the end of a function, no event. A task approved into a feature is not "Live", so only `after_ready`-style waits see it. |
| 8 | Clash when approving into the feature ("OpenPocket is fixing the clash now") | `approveIntoFeature` -> `deps.sendBackConflict` (`releasewire.ts`): a plain git merge of the feature branch into the task branch, else `continueTask(..., 'auto')` | Owner taps Approve; GitHub refuses the merge | Scattered. After the fix nothing approves it again: the notice says "approve it again when it's back to awaiting approval" (`NOT_MERGED_CONFLICT`). **The chain ends in the owner's hand.** |
| 9 | Take out of a feature that conflicts | `takeOut` -> `sendBackConflict` | Owner taps Take out | Same as 8. |
| 10 | Bring main into a feature that is ready (`bringInForReady`), "Bring in main now", `goOut` merges `merge_first` branches | `releaseengine.ts` `bringIn`, `bringInForReady`, `bringInNow`; `startGoingOut` merges main once on a conflict; `conflictengine.ts` for the verdict | Sweep step in `healProdLocks`; owner taps; owner taps Next | Scattered over three functions. A **clean** merge is done by GitHub in one call (no task). A **conflict** on the feature side is only told to the owner as a `merge_conflict` event: "Resolve it on the feature branch". This is the gap the first use closes. |
| 11 | Feature goes to prod: wait for checks, merge, wait for the run, Live | `releaseengine.ts` `goOut`, `startWaitingFeatures`, `featurechecks.ts`; `service.ts` `healProdLocks`, `releaseLive`, `featureDeployReported`; `prodlock.ts` `goingOutDecision` | Owner taps Next; sweep every minute (`prod lock`); deploy report | Sweep-driven by design (OP #669: GitHub is the only serialiser). Consistent, but a second copy of "what happens after Live" (tasks follow the feature). |
| 12 | Task goes to prod (direct deploy or the opt-in train): approved -> own batch -> merge -> Live | `enqueueProd`, `tickBatch`, `durableMerge`, `onTrainEvents`, `setProdState`; `directdeploy.ts`, `prodtrain.ts`, `trainlifecycle.ts` | Owner approves; job queue (`prod.batch`); deploy report; `reconcileProd` in the sweep | Own state machine (batch rows, leases). Separate from 1 to 11. |
| 13 | Deploy that was held back for a conflict resumes (`resume_deploy`) | `sendBackForConflict`, `autoRetryConflict` (max 2 tries), `resumeHeldDeploy`, `resume.ts` | `refresh` of the task after the fix run | Scattered: reads the task state at the next `refresh`, not an event. Cleared by failing checks or other changed files, and then asks the owner again. |
| 14 | Plan -> change tasks | `spawnTasksFromPlan` | Owner taps "Create tasks" | A one-time fan-out. Dependencies are written as `depends_on`, then it is chain 1. |
| 15 | Autopilot: re-run, send back, approve, go live | `autopilotengine.ts`, `service.runAutopilot` | Sweep step | A rule engine of its own with its own counters (`task_rounds` kind `autopilot`). |
| 16 | Run end -> checks -> Ready -> preview | `eventhandlers.ts` (`agent.finished`, `checks.changed`, `pr.merged`, ...), `refresh` | GitHub and workflow events | **Central** (plan #366 layer 1): one intake, one durable log (`task_event_log`), one handler per type. |
| 17 | After a feature is Live: its tasks follow, the next waiting feature starts | `releaseLive`, `startWaitingFeatures` | `healProdLocks`, deploy report | Scattered (see 11). |
| 18 | Closed feature cleanup (`closeFinishedFeatures`, OP #730) | board cleanup in the sweep | Sweep | Not a chain, but it also reacts to a task ending. |

**What is central:** only 16 (the event intake, `eventintake.ts`, with `eventhandlers.ts` as its stated "seam") and the single-statement claims of 1, 3, 4 and 5. Plan #366 built that intake and the lifecycle table (`lifecycle.ts`: state, event, next state) on purpose. They answer "what state does the task move to". They do not hold "what do we start next", which is what this plan adds.

**Why it hurts:** three kinds of triggers (an event, a direct call at the end of a function, a sweep loop) feed the same decisions; the same bounce/notify code exists three times (3, 4, 13); and chains 8, 9, 10 end by asking the owner to repeat a tap.

### 1.2 Where a chain stopped or never started

Read from the code and from the cases in the history of these chains (OP #647, #669, #730, #756, #760):

1. **Waiting on a task that was closed, failed, paused or archived.** Chain 1 sets `depBlock` and sends one "could not start" notice (Needs attention). Works, but only the dependent is told, not the owner of the blocker. A file hold (6) simply drops. Deploy after (3) and send after (4) bounce with their own texts and the task goes back to its previous stage. A `schedule` (5) stays blocked the same way.
2. **A task approved into a feature does not make "after live" waiters move.** They wait until the feature is Live; the "now In feature" text shows it. It is correct but silent: nothing says the chain is paused on a feature that has not been sent.
3. **Missed `task.live` event.** `releaseDependentsOf` is idempotent and the sweep net `releaseMissedDependents` logs `BUG: ... the task.live event did not`. The net exists because the event path had failed before.
4. **Approve into feature with a clash.** After `sendBackConflict` finishes, nothing approves the task again. If the owner misses the notice, the task sits in "Awaiting approval" and the feature waits. If the AI fix fails, it is a failed task; the feature never hears.
5. **A follow-up that failed.** `checkSendAfter` stops with `runFollowups` having "already marked the task failed". The chain is over; the Awaiting line is gone; the owner got a notification, but there is no "chain" to see.
6. **A deploy that did not resume.** `resume_deploy` (13) is cleared by failing checks, other changed files, a new commit, or 2 failed retries, and then it asks again. It only moves on a `refresh`; a task whose fix run died without a webhook waits for the sweep. The "automatic, earlier approval" line is in History only.
7. **Feature-side conflict.** `bringIn` conflicts and `startGoingOut` conflicts end as a `merge_conflict` event on the feature. Nothing starts a fix. The owner resolves it on the feature branch by hand (stated "Not yet" in the OP #757 notes).
8. **Feature goes out, run fails.** One automatic re-run, then back to Building with a note (OP #669). Tasks waiting "after live" on those tasks wait forever until the feature is sent again; they show "Awaiting" with no hint that the chain is broken.
9. **Chains of different kinds do not know each other.** A deploy-after task waiting on a task in a feature, whose feature is waiting for staging, has three owners of "next".

## 2. Proposed design

### 2.1 The idea in one paragraph

Every change of state that something may follow is written once as a **chain event** (a small typed record: kind, subject = task or feature, project, plus a few facts). One function, `runChains(event)`, finds the entry for that event kind in **one table** (`chains.ts`), and for each step in the list creates a **chain step** row. A step runner executes the steps one at a time, records the result and, when a step finishes, raises the next event (or the next step in the list runs). No other code starts "what comes next". The existing event intake (`eventintake.ts`) is the front door: its `task.live` handler becomes `runChains`.

### 2.2 The events

Kept to the ones that start or end something. Task: `task.in_feature` (approved into a feature), `task.live`, `task.failed`, `task.closed` (closed, archived, paused), `task.ready` (checks pass, preview ok), `task.clash` (GitHub reports a conflict or the merge into the feature is refused). Feature: `feature.approved` (owner asks to go out), `feature.clash` (main or another feature conflicts), `feature.checks_passed`, `feature.live`, `feature.failed`. Deploy: `deploy.finished` (success or failure, task or feature). Each has the subject id, the project and the "caused by" step id when one chain started another, so the whole chain is one tree.

### 2.3 The table

One file, `chains.ts`, pure data plus a type check, like `lifecycle.ts`:

```
'feature.clash' -> [ 'create_bring_main_task', 'wait_checks', 'approve_into_feature', 'resume_feature_deploy' ]
'task.live'     -> [ 'release_waiting_tasks', 'release_deploy_after', 'release_send_after' ]
'task.closed'   -> [ 'tell_waiting_tasks' ]
'task.clash'    -> [ 'send_back_to_fix', 'wait_checks', 'approve_again_if_owner_had' ]
```

A **step** is a named function with one input (the event, the previous step's result) and one output: `done`, `wait` (not yet, look again) or `stop` (with a plain reason). Steps are small and reuse today's code (`checkAwaitingTask` and the others become steps; the claims stay). The table says order and conditions never code. A test fails if a step name in the table has no function, or a function is used by no entry, and a second test greps for the old direct calls (`deps.taskApproved`, `releaseDependentsOf` called outside the manager) like `gates.test.ts` does.

### 2.4 How a step is recorded (never twice, never silent)

One new table `chain_steps` (additive, `IF NOT EXISTS`): `id, chain_id, event_kind, subject_type, subject_id, project_id, step, position, state (waiting | running | done | stopped), attempts, result, reason, started_at, finished_at, caused_by`, with a unique key on `(event dedupe key, step)` so a repeated event or a second instance adds nothing. A step is claimed with one statement (as `claimAwaiting` does), run, then written back. The sweep re-reads steps in `waiting` or `running` for too long (the existing 10-minute `checkStuck` net, 20 minutes past the deadline) and puts them to `stopped` with "stuck" so that **a chain that stops always says so**. History rows (`task_rounds`, feature events) are written from the step, so History shows "Chain: bring main into the feature, step 2 of 4, done".

### 2.5 When a step fails

Stop, and tell the owner in plain words, once (`announce`, existing notification rules). The step is `stopped` with a `reason` ("Checks failed on OP-750", "The conflict cannot keep both sides: a.ts"), the chain shows as stopped on the board, and the subject (task or feature) is left where it is, never in a half state. Hiccups (GitHub unreachable, run cancelled) follow the existing rule of one quiet retry before stopping. Special cases are not special: the owner-only steps (`::openpocket-manual::`) are a `stop` with the owner's step text.

## 3. The first use: approve a feature to production while main clashes

Today (chain 10 and 11): `startGoingOut` merges the feature PR; if GitHub reports a conflict it merges `main` into the feature branch once; a conflict there is a `merge_conflict` event and the owner resolves it on the feature branch. OP-750 (feature 77) built a one-off task for it; this plan does not touch that task.

Through the manager:

1. Owner taps Next. `feature.approved` -> steps: check the feature's checks, try the plain merge of `main` into the feature branch (as today).
2. Clean merge: carry on, checks run once on the merged head, the feature goes out (unchanged).
3. Conflict: the event `feature.clash` fires. Steps: **create the task** "Bring main into feature OP-F31" (a normal task in that feature, on its own branch, brief: merge main, resolve keeping both sides, run the checks); **wait for its checks** (`task.ready`); **approve it into the feature** when its checks pass (a conflict on files in `neverauto.ts` stops the chain); **resume the deploy** (`feature.approved` again, the owner's earlier approval is kept as the `resume_deploy` idea, cleared by new commits).
4. It **stops and tells the owner** when the fix cannot keep both sides (a file on the never-mechanical list, or the session says so), when checks fail, or when the second attempt would be needed (one try only in the first slice).
5. Every step is recorded in `chain_steps` and History; the task it created is an ordinary task. The board is unchanged (a waiting task says "Waiting").

Everything uses existing code: `bringIn`, `sendBackConflict`, `approveIntoFeature`, `goOut`.

## 4. Overlaps with other plans (raised as questions)

- **#366 (central task rules, layers 1 to 3):** the intake and `lifecycle.ts` are the "rules table, the central brain" of that plan. The chain table is the "what to start next" half of the same idea. To avoid two tables, `chains.ts` should be read next to `lifecycle.ts` (state moves there, starts here). See Q5.
- **#752 / OP-714 (file-conflict sequencing):** its conflict engine decides holds (`hold: 'files'`) and "merge first". Chain 6 and 10 become steps of this table; the verdicts stay in `conflictengine.ts`.
- **#645 (rethink the train with features):** train and direct deploy (chain 12) have their own batch state machine. The first slices leave them alone; moving them is a later task. See Q6.
- **#694 (every task lives in a feature):** makes "task approved into a feature" the normal path, which is why chain 7 matters. No contradiction.

## 5. Build order (few, big tasks)

1. Foundation: `chains.ts`, `chain_steps` table, `runChains`, the step runner, the sweep net, tests; the event intake calls it. No chain moves yet; one unused demo entry in tests.
2. Move the existing chains in: awaiting / deploy after / send after / scheduled / file hold (1 to 6) and "approve into feature releases waiters" (7), with the table as the only caller; the old direct calls and the old sweep loops are removed (tests grep for them).
3. First use: clash on going out creates the "bring main into the feature" task, approves it, resumes the deploy; stops and tells the owner on a never-both-sides conflict or failing checks.
4. Later, one at a time if the owner wants: showing chains on the board, clash fix for single tasks (8, 9, 13).

## Open questions
### Q1. Which existing chains should move into the table first?
Context: moving all of them at once is a large change; moving the wrong ones first leaves two systems side by side.
Assumed: First the awaiting family (dependencies, deploy after, send after, scheduled, file hold) and approve-into-feature, then the feature clash as the first new use; the train and autopilot stay as they are.
Type: technical
Answer: First the awaiting family (dependencies, deploy after, send after, scheduled, file hold) and approve-into-feature, then the feature clash as the first new use. The prod train is off by default since OP #648 (features and solo tasks deploy directly) and its code is to be deleted after the soak: the chain manager ignores it and nothing is moved or built for it. Autopilot stays as it is.

### Q2. When a step fails, should it retry once or stop at once?
Context: a hiccup (GitHub unreachable) is common; a real failure (checks red, a conflict that cannot keep both sides) is not helped by a retry.
Assumed: Retry once quietly only for hiccups (GitHub unreachable, cancelled run); stop at once for real failures and tell the owner.
Type: technical
Answer: Retry once quietly only for hiccups (GitHub unreachable, cancelled run); stop at once for real failures and tell the owner.

### Q3. How should a chain be shown on the board?
Context: the simplest is a text line on the card of the task or feature plus a block in History; a separate "Chains" tab would be a new concept.
Assumed: A line on the card and the feature page ("Chain: bring main into the feature, step 2 of 4"), stopped chains in Needs action; no new tab.
Type: business
Answer: No UI work now. Keep the board exactly as it is: it just says "Waiting" like today. Showing chains on the board is a later task.

### Q4. How is it switched off, and what is the default?
Context: steps that create and approve tasks by themselves act without a tap; you may want to keep control per project or per feature.
Assumed: One project setting `chains_auto` plus a switch on each feature; off for the first slice, on by default after a soak; when off, the chain stops at the step and asks you.
Type: business
Answer: No on/off switch. The chain manager is a framework feature that is simply there: you configure rules ("this task goes after that one, on this rule") and it runs them. No project setting, no per-feature switch.

### Q5. Should the chain table live next to the lifecycle rules of plan #366?
Context: `lifecycle.ts` says which state follows which event; the chain table says what to start next. Two tables for one idea can drift.
Assumed: A separate `chains.ts` that imports `lifecycle.ts` for event names and states, with one shared test that every event appears in both; no merged file.
Type: technical
Answer: One new file, chains.ts, that uses the existing lifecycle code without changing it. Other code asks the manager what happens next.

### Q6. Do the prod train (plan #645) and autopilot move into the manager later, or stay separate?
Context: both have their own state machine and counters; forcing them in early adds risk to the deploy path.
Assumed: Stay separate for now; the manager only starts a deploy (`feature.approved`, `deploy_after`) and listens to `deploy.finished`.
Type: technical
Answer: The chain manager is completely decoupled from the train and from autopilot. Autopilot can use chains, but it is a separate concern; the manager has no knowledge of either. Owner also thinks the train should be deleted (separate matter, not part of this plan).

### Q7. For the first use, may the agent approve the "bring main into the feature" task by itself?
Context: it is a merge into a feature branch without a human tap. It would use the agent member with the same limits as autopilot, and stop on files on the never-mechanical list.
Assumed: Yes, only when the feature's owner already approved the feature to production, and never for the never-bypass files; otherwise it stops and asks.
Type: business
Answer: Out of scope. The chain manager is separate from autopilot and from the conflict manager; who may approve what is not decided here.

### Q8. Should a chain also tell the owner of a task that is waiting when the task it waits for is closed or failed?
Context: today the waiting task gets "could not start", but the person who closed the other task hears nothing about what it blocked.
Assumed: Yes, one plain line in the notification of the close: "OP-n was waiting for this; it is now blocked."
Type: business
Answer: Yes, one notice through the existing notification route, only when a waiting task is released or can no longer run.

## Suggested tasks

All in the one existing feature. No UI, no on/off switch.

1. Chain manager foundation and the waiting types: `chains.ts` table (uses `lifecycle.ts` without changing it), `chain_steps` table, `runChains` and the step runner, one retry for hiccups only, the sweep net, the event intake calls it; move dependencies, deploy after, send after, scheduled tasks, file holds and approve-into-feature release into the table, old direct calls and sweep loops removed, guard tests. One notice through the existing route when a waiting task is released or can no longer run. The board stays as it is.
2. First use, clash when a feature goes to production: create the "bring main into the feature" task, approve it into the feature when its checks pass, resume the deploy; stop and tell the owner on a never-both-sides conflict or failing checks (after 1).
