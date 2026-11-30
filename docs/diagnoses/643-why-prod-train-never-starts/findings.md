# Diagnosis: Why prod train never starts

- Task: #643
- Title: Why prod train never starts
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=643

## Summary
Tasks 587 and 634 sit on an `open` prod batch whose countdown is over but which cannot leave, and the only thing in the code that can hold an open batch past its window with nothing running on GitHub is the project's prod lock (an earlier batch still `deploying` or `stalled`), a tick that is not running, or a smart-wait on pending checks; the panel text hides which one it is.
I am sure about the mechanism and about what is NOT the cause (no unfinished prod run, checks on 634 green, PR 344 clean); I could not read the production database or Cloud Run logs, so which of the remaining blockers held the batch is "likely", not "confirmed".

## Timeline
All times UTC on 2026-11-29 (same clock as the owner's report).
- 17:21:40 prod deploy of #612 succeeds: [run 46289159844](https://github.com/kupferco/viber/actions/runs/46289159844). Last deploy before the problem.
- 18:26 `pull_request.labeled` delivery for PR 345 times out (from the brief; not readable here, needs admin:repo_hook).
- 18:30:52 branch of #634 gets "merge main" commit `6631aaf1` (PR commits API).
- 18:32:48 #576 merged to main, prod run #2466 starts: [run 46295846774](https://github.com/kupferco/viber/actions/runs/46295846774). Jobs: check 18:32:51-18:33:05, deploy 18:33:09-18:35:22, both `success`. After 18:35:22 no `deploy.yml` push run on main is queued, running or waiting (checked with the Actions API now).
- 18:33:01 branch of #587 gets "merge main" commit `24bacba0`; 18:33:14 branch of #634 gets `12fd8d1f`. Both are 13 and 26 s after #576 hit main, so something merged main into already-approved branches by itself (see Root cause, point 4).
- 18:33:06-18:37:02 checks on #587 run and FAIL in `ui:check` ([run 46295876758](https://github.com/kupferco/viber/actions/runs/46295876758); `Board` tab disabled, timeout). A real failure of #587's own change.
- 18:33:20-18:36 checks on #634 pass ([run 46295899086](https://github.com/kupferco/viber/actions/runs/46295899086)); PR 344 is `MERGEABLE` / `CLEAN` now, head `12fd8d1f`.
- 18:47:30 and 18:49:08 more `pull_request` runs on #634 / #636 (labeled events delivered late; redelivery at 18:50 per brief).
- 19:23:43 `pull_request` run for #587 (head unchanged, `skipped`). Nothing ever runs `Deploy prod` for #587 or #634: neither PR is merged.

## Root cause
What the code does (all in `apps/api/src`):

1. **When a batch may leave.** `prodtrain.ts` `stepOpen` (l.226-258): after the window it waits only if a member is `waiting_checks` and the cap (`hardDeadlineAt`, 5 min) has not passed (l.248), or `prodRunBusy` (l.252), or `repo.transition(... 'departing')` returns `blocked` (l.253-254). Both of the last two return `wait 30 s` again and again with no limit and no notice. `blocked` comes from the unique index "one in-flight batch per project" (`schema.sql`, `memoryTrainRepo.transition` l.425): any batch in `departing`, `merging`, `deploying` or `stalled` is the project's prod lock.
2. **Who frees the lock.** Only `finishDeploy` (l.332), called from `durableDeployFinished` (`service.ts` l.3224), which runs only from `setProdState` when the state CHANGES to live/failed (l.3481-3493: `if (task.prodState === next && !opts.reset) return` comes first, and `keepQueue` skips it). If #576 was already `live` by another route before the batch was told (webhook vs `reconcileProd` race, or `releasewire.ts` l.41 / `service.ts` l.3037 with `keepQueue`), the batch stays `deploying`, becomes `stalled` after 20 min (`step` l.213-220; `train_deploy_deadline_seconds` default 1200) and `ensureTrainJobs` skips stalled batches (l.3240). A stalled batch keeps the lock until someone re-runs or marks live. Every later open batch then loops on `blocked` every 30 s forever.
3. **Why the panel says "goes live in 0 s".** `repos/tasks.ts` `queueOf` (l.53-56) returns phase `window` for ANY batch with status `open`, and `closesAt` is the old window end, so `App.tsx` l.644 prints `0 s` for ever. The phase `waiting` ("Another batch is still deploying, so this one starts after it", App.tsx l.645) exists in the type (`repos/tasks.ts` l.47) but nothing ever returns it. So a blocked train and a running countdown look the same. The task chip is "waiting for its batch" with no "after #n" because `queued_after` (select in `repos/tasks.ts`) looks only at merged tasks with `prod_state` deploying/approval/schema, not at a stalled batch or a `checking` task.
4. **Refresh breaks the approval of queued tasks.** `refresh` (`service.ts` l.1379-1396) merges main into any open PR that is behind main and overlaps files; it skips only `queued`, `working` and `merged` (l.1381), not `prod_queued`. So when #576 landed, #587 and #634 got new heads (`24bacba0`, `12fd8d1f`) while approved. The member keeps `approved_sha` (`boardTask`), and `durableMerge` (l.3114) and `stepOpen` (l.234) treat a different head as "new commit after you approved" and bounce the task back (`reapproveProd`). This costs a full check run per task and explains the owner's note that approving again "pulled main in" and forced another full check. It also means that as soon as the lock frees, these two would leave with "approve again", not merge.
5. **The tick itself can be absent.** The `prod.batch` job runs inside the same sequential job runner as the sweep (`jobs.ts` `runJobs` is a plain `for` loop, `jobstore.ts` `runDueJobs` single-flight) driven by `setInterval` in the Node process (`index.ts` l.215). Cloud Run runs with min instances 0 and default CPU throttling (`scripts/deploy.sh` l.331, no `--no-cpu-throttling`), and nothing in the repo calls `POST /hooks/jobs`. With no browser open and no webhook the process gets CPU only in bursts. The late webhook redelivery at 18:50 and the timed-out delivery at 18:26 fit an instance that was busy or throttled. A long `merging` tick also blocks everything else: `batchProcessDeps.checks` waits up to 15 min after an update (service.ts l.2952) inside one job, ahead of the sweep and other ticks.

What is ruled out by data I could read: no unfinished prod run (so `prodRunBusy` is false now), #634's checks pass and the PR is clean, so "a bad merge" or "failing checks on 634" do not hold it. #587 does have failing checks, which would only make it leave, not wait.

Most likely chain: batch for #576 was never moved to `done` (or the tick was not running), so the open batch with #587/#634 waited on the lock/tick with a misleading countdown, while refresh made both approvals stale.

Confidence: likely

## Could not confirm
- Production database (no access): `prod_batches` / `prod_batch_members` for project Viber, ordered by id, last 10 rows. One query settles it: a row in `deploying` or `stalled` for the #576 merge, with the open batch after it, confirms point 2; no such row and an `open` batch with `locked_until` in the past points to point 5.
- `jobs` rows `prod.batch:<id>` and `periodic:sweep.tasks` (`run_at`, `locked_until`, `attempts`, `last_error`) and `lifecycle_bugs` / `webhook_log` around 18:26-18:50.
- Cloud Run logs: `scripts/diag-logs.sh cloudrun` returns PERMISSION_DENIED for the service I tried (`viber`, project name and region are not in the repo); the real project/service/region are needed. Look for `prod.batch`, `batch N looks again`, `lifecycle bug: prod batch` and instance start/stop times 18:33-19:05.
- GitHub webhook deliveries (token lacks `admin:repo_hook`): confirm the 18:26 timeout and the 18:50 redelivery.
- Tasks 368, 471, 612 and 642: I read their code in this tree only (durable train, stage states, webhook log). #642 (webhook replies first, queued) is not on main as a merged PR in the list I could read, so I cannot say if it is deployed.

## Suggested fixes
1. Show why a train is held (size: small, risk: low, kind: preview): make `queueOf` return phase `waiting` (with the blocking batch's status and age) when an in-flight batch exists, and a "waiting for checks" phase; stop printing `0 s` after the window closed.
2. Free a stalled or orphaned lock (size: medium, risk: medium, kind: review): in the sweep, for a `deploying`/`stalled` batch, read the prod run for `deploy_sha` (as `reconcileProd` does); on success call `finishDeploy`, on failure mark failed; also finish a batch when its tasks are already `live` (covers the early return in `setProdState` l.3481).
3. Make `setProdState` always release the batch (size: small, risk: low, kind: review): call the finish step even when `prodState` is already `live`, unless `keepQueue`.
4. Stop refresh from re-syncing approved tasks (size: small, risk: medium, kind: review): add `prod_queued` to the exclusion in `refresh` l.1381 (the train syncs at merge time anyway), or update `approved_sha` when OpenPocket itself merges main.
5. Bound the blocked wait (size: small, risk: low, kind: review): after N minutes of `blocked`/`prodRunBusy` in `stepOpen`, announce once ("Prod is locked by batch #n") and log a lifecycle note instead of looping silently.
6. Run the train off the shared runner (size: medium, risk: medium, kind: workflow): give `prod.batch` its own loop or a Cloud Scheduler call to `/hooks/jobs` every minute, or `--no-cpu-throttling` for the service; do the 15-minute check wait as repeated short ticks, not inside one job.
7. Add a "Release the prod lock" action (size: medium, risk: medium, kind: review): owner button / MCP tool that marks a stalled batch done or failed after checking the run, so nobody needs SQL.

How to switch the train off safely: the `projects.train_durable` column is unused since #368 part 7, so there is no switch; the durable train is the only path. What exists today: set `train_max_wait_seconds` to 0 (smart wait off, pending checks refused) and `prod_window_seconds` to 0 per project (settings page or `PUT /projects/:id`, `prodWindowSeconds` 0-600), which makes a batch leave at once, one task at a time in practice, but it still needs a free lock. To deploy tasks one by one without the train, free the lock first (fix 7 or SQL on the stalled batch after confirming its prod run) then approve each task; a true "no train" mode would need a new setting that makes `deploy_to_prod` merge directly (it would use the same `processBatch` merge step with a batch of one). Each task would then: sync main, wait for checks, merge, and wait for its own prod run, so two tasks never share a deploy.

## Ruled out
- A running or waiting prod run blocking the train (`prodRunBusy`): no queued, in-progress or waiting `deploy.yml` push run on main after 18:35:22.
- Failing checks on #634: its runs on head `12fd8d1f` are `success`; PR 344 is `CLEAN`.
- Merge conflicts on #587/#634: both `MERGEABLE`.
- Task 576's deploy itself: run 46295846774 succeeded (check 14 s, deploy 2 m 13 s).
- The 5-minute smart wait as a permanent block: `stepOpen` leaves after `hardDeadlineAt`, and `stepDeparting` carries pending tasks to a new batch; it delays by minutes, not for ever.
- A missed `labeled` webhook as the sole cause: it can delay a refresh, but the train does not read webhooks; it reads GitHub itself on its own tick.
