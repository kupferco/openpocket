# Plan: Rethink the train with features

- Task: #645
- Title: Rethink the train with features
- Date: 2026-11-29
- Link: https://<your-instance>/?task=645

Planning only. No app code is changed by this document.

## Summary

The owner does not trust the train, and the evidence supports him. Tonight tasks 587 and 634 waited 30+ minutes behind a lock held by an earlier batch (task 576's) that never released, the panel said "goes live in 0 s", there was no button to free it, and approving made refresh merge main into queued branches, which forced another full check and made the approvals stale.

Reading the code for this plan found something that changes the question: **the train and the features engine are two separate machines with two separate locks, and features never use the train.** `startGoingOut` (`releaseengine.ts`) opens the feature PR and merges it itself, guarded by its own lock (`claimGoingOut`, one `going_out` feature per project). Plan #554 decision 9 ("the train carries only feature PRs and single-task features") was written but not built that way: the train today carries only single tasks. So "do we still need the train now that features exist" has a sharper answer than the brief assumed: features already deploy one at a time without it. The train is only still needed for tasks that are not in a feature (and, as far as I could read, solo features too, because `deployToProd` of a solo task still calls `enqueueProd`).

**Recommendation: option 2 now, option 1 as the end state.** Add a per-project switch, default **off** (every task deploys directly, a batch of one through the same merge step), turn it on for Viber at once, fix the lock so it can never wedge (from GitHub's result, with a Release button), then delete the train once nobody has asked for it for a few weeks. Features keep their own path and get the same lock fix. Details, alternatives and effort below.

## What exists today

Sources read: plan #554 (and tasks 555, 556, 557, 558, all live), plans #368 and #369, the diagnoses #643 and #644 (on branches `feat/why-prod-train-never-starts` and `-2`, not yet on main), tasks #612, #642, #628, plan #633, and the code (`prodtrain.ts`, `trainlifecycle.ts`, `service.ts`, `batch.ts`, `releaseengine.ts`, `repos/releases.ts`, `routes/githubhook.ts`, `schema.sql`).

| Piece | What it does | Where | Overlap or conflict |
|---|---|---|---|
| **Durable train** (#368, live) | An approved task boards the project's one `open` `prod_batches` row. After a window (default 10 s, extended by each request, max 60 s) and a smart wait for pending checks (cap `train_max_wait_seconds`, 300 s), the batch departs, merges each PR (`processBatch`: update from main, resolver, merge in `orderBatch` order), then waits for the deploy report. A `prod.batch` job ticks it (`tickBatch`, lease). | `prodtrain.ts`, `service.ts` (`enqueueProd`, `durableMerge`), `batch.ts` | The only path for tasks outside a feature. Its whole purpose is to share one deploy between several tasks, which is exactly what a feature now does. |
| **Lock `prod_batches_one_inflight`** (#368) | Unique index: one batch per project in `departing`, `merging`, `deploying` or `stalled`. It is the "one deploy at a time" authority. Released only by `finishDeploy`, called from `setProdState` when a task changes to live or failed. | `schema.sql`, `prodtrain.ts` | Second authority next to GitHub's `concurrency: deploy-production`, and next to the features lock below. Three places can disagree. |
| **Features engine** (#555, live) | `releases`, `release_tasks`, `release_events`. Approving a task merges its branch into `release/<n>-<slug>` (merge commit). Going out = open the feature PR and merge it (`startGoingOut`), then `releaseLive` on the deploy report. Several open features, one `going_out` at a time (`claimGoingOut`), the rest queue (decision 13). | `releaseengine.ts`, `repos/releases.ts` | **A second lock** (`releases.state = 'going_out'`) with the same failure mode: freed only by `releaseLive` from a deploy report. Never goes through `prod_batches`. Contradicts decision 9 as written. |
| **Solo features** (#555) | With `features_enabled`, a task with no feature gets a hidden feature of one. | `releaseengine.ts` | Intended to be "one kind of deploy". In the code I read, `deployToProd` of a solo task still boards the train, so solo tasks use the train and real features use the engine. To confirm in build task 1. |
| **Staging and QA** (#556, live) | One feature on staging at a time (`staging_state`, partial unique index), QA approve or send back, prod locked until QA approves, prod merges the feature PR. | `staging.ts`, `releaseengine.ts` | A third queue ("Staging is busy with feature #n"). Independent of the train; no change needed. |
| **Fast mode, feature versions, UI** (#557, #558, live) | `checks_mode` per project and task, feature versions on the preview host, the Features tab. `deploy_to_prod`, `put_on_staging` and `deploy_to_staging` refuse a task in an open feature. | `fastmode.ts`, `service.ts` l.2143 | Fine. The refusal already means features never reach the train. |
| **#369 merge queue** (plan, not built) | Combine approved PRs on an integration branch, test once, move main if green. Decision 9 of #554 replaced it by the feature branch. | `docs/plans/369-...` | Dead. Nothing to build; this plan should mark it superseded. |
| **Smart wait** (#368 part 5) | An approval is allowed while checks run; the task boards as `waiting_checks` and holds the batch up to the cap. | `prodtrain.ts` `stepOpen` | Only useful because several tasks share a batch. A batch of one would just wait for its own checks. |
| **Diagnoses #643 and #644** (findings, not merged) | Both say: the open batch asks to depart, `repo.transition` returns `blocked` because #576's batch still holds the lock, and `stepOpen` answers "look again in 30 s" for ever with no message. Why the lock stayed: (A) `reconcileProd` never matched or threw, (B) `setProdState` returns early when the task is already `live` and never reaches the release, (C) after 20 minutes the batch becomes `stalled`, which keeps the lock and which `ensureTrainJobs` skips. Neither could read the database, so A, B or C is unconfirmed. Also: the panel prints "0 s" because `queueOf` returns phase `window` for every open batch (the `waiting` phase exists but is never returned); `refresh` merges main into `prod_queued` tasks (it only skips `queued`, `working`, `merged`), which makes `approved_sha` stale; Cloud Run runs with min instances 0 and CPU throttling, so the 1 s job runner may not tick. | `findings.md` of each | Fix list is identical in both (say why it waits, release from GitHub's result, always release in `setProdState`, stop refresh syncing queued tasks, bounded blocked wait, release-lock button, run the train off the shared runner). All of it is train-specific, so deleting the train deletes most of the bugs but not the lock problem for features. |
| **Project contract, webhook log, stage-accurate states** (#612, live) | Onboarding declares the prod deploy workflow and job and creates the repo webhook. Live needs the declared run for the merge commit green; the check job shows as Checking, the deploy job as Going live. Every delivery in `webhook_log`; Mark as live refused while a run is active. | `contract.ts`, `webhooksetup.ts`, `stagerun.ts`, `webhooklog.ts` | This is what makes "release the lock from GitHub's result" cheap: the declared run for a known sha is already readable. It is the right single source of truth. |
| **#642 webhook replies first, queued** | Not on main or on any remote branch I could find; read only from the brief. Today `/hooks/github` awaits the whole handler and the log write before answering (`routes/githubhook.ts` l.49-52), so a slow handler is a GitHub timeout (PR 345 at 18:26:33). Note that #515 deliberately made hooks finish before replying, so #642 reverses an earlier decision. | brief, diagnosis #644 fix 6 | Prerequisite for turning the train off (see below). Raise: it is not merged. |
| **#628 and plan #633, check efficiency** | #628 folded the gate jobs into `check`, reuses `checks-ok-<tree>` by tree, waits for the batch's new run. #633 plans test selection. Open from #627: do not merge main into a branch unless it conflicts; reuse checks for merge commits. | `deploy.yml`, `docs/diagnoses/627...` | Reuse is by tree. Every merge of main into an approved branch creates a new tree and a new check run, which is precisely tonight's stale-approval cost. The same fix (do not merge main unless it conflicts) belongs here, not in the train. |

**Where they overlap or conflict, in short:**

1. Two "one at a time" locks (batch row, `going_out` feature) plus GitHub's concurrency group, none reading the others. All three are released by reports, not by reading GitHub, so one missed report wedges a project.
2. Decision 9 says features ride the train. The code does the opposite. One of the two must change; the owner's wish (no train) says change the decision.
3. Batching (the train) and combining (features) solve the same cost problem. Features do it with a reviewed, previewed, revertable branch; the train does it by merging blindly in an `orderBatch` order. The owner now has the better tool.
4. Refresh syncing main into approved tasks and the train's `approved_sha` check are the two halves of the stale-approval bug. Neither is a train feature; it is a refresh rule.
5. The train relies on a 1 s in-process runner that may be throttled. Direct deploy would not need a ticking runner at all.

## Options

### Option 1: remove the train completely

Every task and every feature deploys by itself, one at a time. A task approved for prod runs the same steps the batch does now (update from main only if behind, wait for its checks, merge, wait for the declared run), with no batch rows, no window, no smart wait, no `prod.batch` job.

- **Lock.** No lock table. "One at a time" is derived from GitHub: a deploy may start only when no unfinished declared prod run exists on main (`prodRunBusy` already reads it) and no other task of the project is `merged` with `prod_state` `deploying`. The state is the run. If it is stale it re-reads the run; nothing to release by hand. GitHub's `deploy-production` concurrency group stays as the backstop.
- **Effort.** Largest: delete `prodtrain.ts`, `trainlifecycle.ts`, `prod_batches` and members (leave the tables, additive rule), `ensureTrainJobs`, `watchProdQueue`, `repairDurableTask`, `checkProdInvariant`, the queue panel, `queueOf`, `resumeHeldDeploy` links, window and smart-wait settings, their tests, and rewrite bulk deploy, deploy-after, autopilot and resume to call one function. Four code paths call `enqueueProd` (approve, bulk, deploy-after, autopilot, resume).
- **Risk.** Highest. In-flight batches at cutover; bulk "deploy these 5" and autopilot lose their batching; the ordering and conflict-between-tasks logic (`orderBatch`, #369 part 4) would only live in features. Hard to roll back.
- **Simpler.** Everything: one deploy path, one lock source, no batch UI.

### Option 2: keep it behind a per-project flag, default off

Add the project setting `train_enabled` (settings layer, default **false**). Off: approve goes straight to prod through the same merge step with a batch of one: sync main only when needed, wait for its own checks, merge, wait for the declared run. On: today's behaviour. Same lock fix for both (see "The lock").

- **Effort.** Medium. `enqueueProd` gets one branch at the top: `if (!train_enabled) return deployDirect(...)`, where `deployDirect` calls `durableMerge`/`processBatch` for one task and records a single-member batch row that is `done` when the run finishes (so History, `deploySha`, `prod_state` and `reconcileProd` keep working unchanged, and existing UI that reads batch rows keeps working). Settings screen and MCP `set_project_rules` get the switch. Nothing is deleted.
- **Risk.** Low to medium. The merge step is the code that already runs every deploy. The new risk is two code paths in production for a while.
- **Simpler.** The owner's pain goes away on day one. Code gets simpler only after the flag is removed (option 1 later).

### Option 3: keep the train only for features and single-task features, with the lock fixes (decision 9 as written)

Make features and solo features actually ride the train (so there is one lock), and fix the lock: release when tasks are already live, free a stalled lock from GitHub's result, a Release-lock button, say why it waits.

- **Effort.** Medium to large. Today features do not use the train, so this means rewiring `startGoingOut` to board a batch, or leaving two locks. Plus the seven fixes from #643/#644.
- **Risk.** Medium. It keeps the machine the owner distrusts and adds the feature engine to it. Batches of one feature each make the window, smart wait and `orderBatch` pointless, since a feature never goes out with another.
- **Simpler.** Nothing; it adds a coupling. It is the weakest option now that features have their own going-out step. I would drop decision 9 rather than build it.

### How the open rules fit in each option

| Rule | Option 1 (no train) | Option 2 (flag off) | Option 3 (train for features) |
|---|---|---|---|
| **One at a time** | Derived from GitHub (no unfinished declared run on main) plus `merged`+`deploying` tasks. Second approval waits in `awaiting` with "after #n" (`deploy_after`, which already exists). | Same as option 1 when off; the batch row when on. | The batch row, which also has to cover features. |
| **Database and workflow tasks alone** | Unchanged. `heavyDeployBlockers` already queues them with `deploy_after` and reads the in-flight state; point it at "unfinished run or deploying task" instead of the batch row. | Unchanged. | Unchanged. |
| **Stale approval from merging main** | Fix in `refresh`: do not merge main into an approved or `prod_queued` task unless GitHub reports a conflict; if the direct path itself merges main, it updates `approved_sha` in the same step (OpenPocket made the change, so the approval still covers the owner's code). A new commit by someone else still sends it back. | Same fix, shared by both modes. | Same fix. |
| **Failed or conflicting task in a group** | Not applicable (one task). | Not applicable when off. | Skipped, the rest carry on, as today. |

### Comparison

| | Option 1: remove | Option 2: flag, default off | Option 3: train for features only |
|---|---|---|---|
| Effort | Large | Medium (then a small cleanup later) | Medium to large |
| Risk to in-flight tasks | High | Low | Medium |
| Fixes tonight's problem | Yes (no lock row) | Yes for flagged-off projects; train projects still need the lock fix | Only after the fixes; the machine stays |
| Code made simpler | Most | None until the flag is removed | None, adds coupling |
| Features | Unchanged, same lock fix | Unchanged, same lock fix | Rewired onto the train |
| Reversible | No | Yes (flip the flag) | Partly |
| Batching of unrelated tasks | Lost | Kept for projects that turn it on | Lost for tasks |

### The lock, for any option (the part that must not wait)

Whatever is kept, "one at a time" must stop depending on one report arriving. Three rules, shared by the train batch and the feature `going_out` lock:

1. **Read GitHub, not only the report.** A `deploying` batch, a `stalled` batch or a `going_out` feature is released as soon as the declared prod run for its `deploy_sha` has a verdict (success: finish and mark tasks Live; failure: mark failed). Done in the sweep every minute, with `webhook_log` rows as extra triggers. This covers #643's A, B and C at once.
2. **Release when the tasks are already live.** `setProdState` must run the release even when the state does not change (the early return at `service.ts` l.3481), and a batch whose members are all `live` finishes.
3. **A human way out, and a reason.** A "Release the prod lock" action (web button on the held card, MCP tool, owner or admin only, confirmed, which first reads the run and refuses if one is still active), and one plain line wherever a deploy waits: "Waiting for #576's deploy" or "Waiting for checks", replacing "goes live in 0 s". The blocked loop also announces once after 5 minutes.

## Recommendation

**Do option 2 now, and treat option 1 as the planned end state.** Reasons:

- The owner's trust problem is the lock, and the lock fix (above) is needed in every option, including for features. Build that first; it helps everyone.
- With the flag off by default, the owner can start using features and plain tasks tonight without waiting on a large deletion. If something is wrong, flipping the flag back restores the old behaviour.
- Once the direct path has run for a few weeks, deleting the train (option 1) is then a safe cleanup of dead code, not a risky rewrite. The "batch of one" record keeps History and Live detection untouched in between.
- Do not build option 3; drop decision 9 of #554 (mark it as replaced), and mark plan #369 as superseded.

### What must be true before the train is switched off

1. **Webhook replies first (#642) is merged and deployed**, so a slow handler stops looking like a GitHub timeout and delaying the report that frees a deploy. Until then the sweep still catches up, so this is "should", not a hard block; I would still wait for it.
2. **The lock release from GitHub's result is live** (rules 1 and 2 above), and the release button exists.
3. **Nothing is in flight:** no batch in `departing`, `merging`, `deploying` or `stalled` for the project, no open batch with members. The switch refuses with that reason otherwise.
4. **Stale approvals fixed in `refresh`**, otherwise each direct deploy still pays a second full check.
5. **The prod run is the declared one** (contract check passes for the project, #612), because Live and the release both read it.
6. **Optional but wanted:** `--no-cpu-throttling` or a Cloud Scheduler hit on `/hooks/jobs` each minute, so the sweep that heals the lock actually runs between requests (diagnoses #643 and #644 both flagged it; cost to be decided).

### Migration and risk for in-flight tasks

1. Ship the lock fix first with no behaviour change. Free tonight's wedged batch with it (or with Mark as live on #576).
2. Ship the flag, default off for new projects. For Viber, switch it on only when no batch is in flight and the setting's check (3 above) passes.
3. Tasks already `prod_queued` when the flag flips keep their batch and finish through it; the flag only affects approvals after the flip. Tasks in `awaiting` with `deploy_after` or `send_after` are unaffected (they re-check and then call the same `enqueueProd`, which now goes direct).
4. Bulk deploy and autopilot with the train off deploy one after another (each waits in `awaiting` "after #n"); autopilot's daily limits are unchanged. Tell the owner this is slower for large bulk batches.
5. Rollback: flip the flag. Batch tables stay, so old rows still display.
6. Removal (option 1 cleanup) only after a soak: delete the code, leave the tables, take `train_*` and window settings out of the UI, mark #369 and decision 9 superseded.

## Suggested tasks

Few and larger, in build order. None mixes a pipeline change with a visual change.

1. Self-healing prod lock: release a stalled or orphaned deploy from GitHub's result for both the batch and the going-out feature, always release in `setProdState`, one plain "why it waits" line replacing "goes live in 0 s", a bounded blocked wait that announces once, and the Release-the-lock action (web button and MCP tool, owner or admin, refuses while a run is active).
2. Stop refresh from making approvals stale: do not merge main into an approved or queued task unless GitHub reports a conflict, and update `approved_sha` when OpenPocket itself merges main, with tests (after 1).
3. Deploy straight to prod: the per-project switch `train_enabled` (default off) with a direct path for tasks and solo features that merges as a batch of one through the existing merge step, keeps History and Live working, and refuses to flip while a batch is in flight; settings and MCP switch (after 1, after 2).
4. Train switch in the admin UI: the setting on the project modal, the held-card reason line and the Release button wired to the new states (after 3).
5. Keep the sweep running: run the job runner and sweep off request CPU (Cloud Scheduler hit on `/hooks/jobs` each minute or `--no-cpu-throttling` in `scripts/deploy.sh`), a workflow/deploy-config change (after 1).
6. Remove the train: delete `prodtrain.ts`, `trainlifecycle.ts`, `ensureTrainJobs` and related code, window and smart-wait settings, queue panel and tests; mark plan #369 and decision 9 of #554 superseded (after 3, after a soak of a few weeks with the flag off in production).

Task 5 is the only workflow/deploy-config task; task 4 is the only visual one; they do not depend on each other except through task 1.

## Open questions

### Q1. Do you want the train removed in the end, or kept as an option for projects that want batching?
Context: option 1 deletes it for good; option 2 keeps it behind a flag. With features, the only thing the train still does that features do not is batch unrelated tasks.
Assumed: Keep it behind a flag first, default off, and remove it after a few weeks of direct deploys without problems.
Type: business
Answer: Keep the train behind a per-project flag first, default off, and remove it after a few weeks of direct deploys without problems. The owner does not want to delete something useful and have to rewrite it, so switch first, delete later.

### Q2. Should the train be off by default for every project, new ones included?
Context: a project that never enables it never sees the old problems; a project that wants batching turns it on.
Assumed: Off by default everywhere, and switched off for Viber straight away.
Type: business
Answer: Off by default for every project, and off for Viber straight away.

### Q3. May plan #554 decision 9 ("the train carries feature PRs and single-task features") be replaced?
Context: the code already sends features past the train with their own lock, and this plan builds on that. Plan #369 (the integration-branch queue) is dropped for the same reason.
Assumed: Yes: features and solo tasks deploy directly, decision 9 and plan #369 are marked superseded.
Type: business
Answer: Yes. Features and solo tasks deploy directly; decision 9 of plan 554 and plan 369 are marked superseded. The owner does not want more business rules for the train.

### Q4. When several tasks are approved at once with the train off, should they wait in turn, or may a pair of unrelated tasks still share one deploy?
Context: one at a time is simple and predictable but slower for bulk approvals; sharing needs the train or a feature.
Assumed: In turn, one deploy each ("after #n"). If you want them together, put them in a feature.
Type: business
Answer: In turn, one deploy each. If the owner wants tasks together, they put them in a feature.

### Q5. Is it right that approving never merges main into a queued branch unless GitHub says there is a conflict?
Context: today refresh merges main in (diagnosis #643 point 4), which forces a new full check and stales the approval. The cost is that a branch may deploy slightly behind main, which the prod run then tests anyway.
Assumed: Yes, only on conflict; if OpenPocket itself merges main it updates the approval so you are not asked again.
Type: technical
Answer: Yes. Approving does not merge main into the branch; skip it unless GitHub reports a conflict, in which case the task is sent back to fix. Checks run once after the merge into main. If OpenPocket itself merges main it updates the approval.

### Q6. May "Release the prod lock" be one tap with a confirm, for owners and admins only?
Context: it reads GitHub first and refuses while a run is active, so a wrong tap cannot start a second deploy. Needed even though the lock now also heals itself.
Assumed: Yes, owner and admin, with a confirm, and it records a History line with who tapped it.
Type: business
Answer: Yes, one tap with a confirm, but for whoever can approve in that project (the project decides), not only owners and admins. Place the Release button at the top of the Deploying section. It records a History line with who tapped it.

### Q7. Should the job runner be kept awake (Cloud Scheduler or no CPU throttling), and is the cost acceptable?
Context: diagnoses #643 and #644 both flagged that Cloud Run with minimum instances 0 may not run the 1 s runner or the 60 s sweep that heals the lock. A scheduler hit each minute is nearly free; `--no-cpu-throttling` costs more.
Assumed: Cloud Scheduler hit on `/hooks/jobs` every minute, no change to instance settings.
Type: business
Answer: No scheduler ping. The owner wants the server to sleep when idle; a webhook wakes it, it stores the event, replies 200, then handles it. Watch for CPU throttling stalling work after the reply, and revisit only if tasks get stuck.

### Q8. Is #642 (webhook replies first) planned to be merged before the train is turned off?
Context: it is not on main or on any remote branch I could read, and #515 chose the opposite on purpose (finish hook work before replying). Both cannot stand.
Assumed: Yes, merge #642 first; the answer is sent after the delivery is stored and the work is queued, and #515's reasoning (work lost if the process dies) is covered by the stored delivery and the sweep.
Type: technical
Answer: Yes, merge 642 (webhook replies first) before the train is turned off.

### Q9. Do solo features (a task with no feature, with features on) deploy through the feature engine?
Context: plan #554 says one kind of deploy; in the code I read, a solo task still boards the train, so the two paths differ. Making solo go through `startGoingOut` would remove the train for them without a flag.
Assumed: Yes, route them through the feature engine's going-out step, so with features on there is already no train for anything.
Type: technical
Answer: Yes. Solo tasks go through the feature engine's going-out step, so nothing uses the train.

### Q10. What should bulk deploy and autopilot do with the train off?
Context: both batch today. With the train off they would deploy one after another.
Assumed: One after another, each waiting for the previous to be Live, autopilot limits unchanged, and a quiet line saying so.
Type: business
Answer: Latest merge wins: if a new task merges while a code deploy is running, stop that deploy and start a new one from main (it ships everything on main). Database changes go to Neon as a separate kind of deploy and are never cancelled midway: they finish first, then the next starts. Please verify in the code that database deploys are separate from code deploys. Bulk deploy and autopilot follow the same rule.

### Q11. Does this overlap what another open plan is changing?
Context: plan #633 (run fewer tests) and the open item from #627 (do not merge main unless it conflicts) touch the same refresh rule as suggested task 2, and plan #614 (live file tracking) says it does not order or pause tasks. If any of them is in progress on `refresh`, task 2 here should merge with it rather than duplicate it.
Assumed: Task 2 here owns the `refresh` rule; #633 keeps only test selection.
Type: technical
Answer: Yes. Task 2 here owns the refresh rule; 633 keeps only test selection.
