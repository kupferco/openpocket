# Diagnosis: Why prod train never starts

- Task: #644
- Title: Why prod train never starts
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=644

## Summary

The queued batch for #634 and #587 never leaves because the project's single prod lock (`prod_batches_one_inflight`) is still held by the earlier batch that carried #576: the open batch asks to depart, gets `blocked`, and silently looks again every 30 seconds for ever. No "Deploy prod" run is created because the merge, and so the run, only happens after the batch departs; GitHub shows nothing unfinished (no queued, running or waiting `deploy.yml` run), so the lock is OpenPocket's own row, not GitHub. I am fairly sure of the mechanism from the code and from GitHub, but I could not read the database or Cloud Run logs, so which exact step left #576's batch un-finished is unconfirmed.

## Timeline

All times UTC, 29 Nov 2026 (London is UTC in November). Sources: `gh pr view`, `gh run list`, `gh run view`.

| Time | Event | Source |
|---|---|---|
| 18:30:52 | First `merge main into feat/file-tracking-foundation` commit on #634's PR 344 (`6631aaf`): the first approval. | `gh pr view 344 --json commits` |
| 18:32:46 | PR 293 (#576) merged, merge commit `796efb3`. | `gh pr view 293` |
| 18:32:48 | Push run `46295846774` ("Deploy prod", #2466) created on `main`. | `gh run list --workflow deploy.yml` |
| 18:33:14 | #634's second approval merges main into its branch (`12fd8d1`, the sha the owner named). That is 28 seconds after #576's merge, so #634 and #587 board an open batch while #576's batch is `deploying`. | `gh pr view 344` |
| 18:33:09 to 18:35:22 | #2466 `deploy` job runs and ends `success`; the run is `completed success` at 18:35:23. Nothing is left unfinished on GitHub after this. | `gh run view 46295846774 --json jobs` |
| 18:47:30 | Latest `Preview` run for #634 on `12fd8d1`: `success`. PR 344 head is still `12fd8d1`, checks 4/4 green, state OPEN, last update 18:47:27. | `gh run list`, `gh pr view 344` |
| 18:26:33 | Webhook delivery for PR 345 timed out (from the brief; I cannot read the delivery log). | brief |
| 19:27 | No `deploy.yml` run is queued, running or waiting. The only in-progress run is a `Preview` for #636. | `gh run list --status queued/waiting/in_progress` |

Not readable here: any `prod_batches` / `prod_batch_members` / `webhook_log` / `task_rounds` row, and Cloud Run logs (see "Could not confirm"). So question 3 (state history and webhook rows) and question 2 (what a train logged) are not answered from data, only from code.

## Root cause

**How the train starts (question 1).** A confirmed approval calls `enqueueProd` (`apps/api/src/service.ts:2364`): it writes the task onto the project's one `open` batch (`boardTask`) and enqueues a `prod.batch` job keyed `prod.batch:<id>` to run at the window end (`enqueueTick`, `prodtrain.ts:347`). The job is a row in the `jobs` table, run by `runDueJobs` on a 1 second `setInterval` in the server process (`apps/api/src/index.ts:215`; `jobs.ts:53`), or by `POST /hooks/jobs`. A lost job is re-made by `ensureTrainJobs` (sweep and start, `service.ts:3236`). So the start is durable in the database, not an in-memory timer. The one thing that can be lost is the process: Cloud Run is deployed with `--min-instances 0` and the default CPU throttling (`scripts/deploy.sh:331`), so the 1 s timer and the 60 s sweep only run while an instance is awake and has CPU. That delays a tick; it cannot make it permanent, because the row and job survive and the next request or start picks them up.

**Why the batch never departs.** `tickBatch` -> `stepOpen` (`prodtrain.ts:208`), once the window is over, does:

1. `prodRunBusy` (reads GitHub's unfinished `deploy.yml` push runs on `main`): false here, since GitHub has none.
2. `repo.transition(b.id, ['open'], 'departing')`. The unique index `prod_batches_one_inflight` (`schema.sql:707`) allows one batch per project in `departing`, `merging`, `deploying` or `stalled`; the transition returns `'blocked'` if another is there.
3. On `'blocked'` the step returns `{ kind: 'wait', runAt: now + 30s }` (`prodtrain.ts:225`) and emits no event, no note and no log line. `batchHandler` turns that into `RetryLater`, so the job is kept and run again every 30 seconds with no end and no message.

That matches every symptom: the panel says "goes live in 0 s" (window over), no merge, no run, the PR stays open, checks stay green, and it persists for 30+ minutes. It also explains #587 earlier today ("pulled out by a follow-up": Remove from batch deletes the member, which cancels the empty batch).

**Why the lock is still held.** A batch leaves `deploying` only through `finishDeploy`, and the only caller on the live path is `durableDeployFinished` (`service.ts:3224`), reached from `setProdState` when a merged task goes `live` or `failed` (`service.ts:3492`). Three ways that does not happen for #576, in the order I rate them:

- **A. The report never matched or never ran.** OpenPocket's own `deploy.yml` has no prod report step (finding of #615), so the only route is `reconcileProd` (`service.ts:3518`), via the `deploy.observed` webhook, the 1-minute sweep or a board read. This is the same single point of failure as #615; its fix (#616, `fd579490`, `45d80855`) removed the start-time floor, but if `reconcileProd` still returns "no run for sha" or throws (swallowed by `settleProd`, per #615), #576's task is never `live` and its batch never finishes. Run `46295846774` is green on the exact merge sha `796efb3`, so GitHub's side is correct.
- **B. `setProdState` returned early.** It does nothing when `task.prodState === next` (`service.ts:3480`), so if #576 was already `live` by another route that skipped the batch release (`keepQueue`, `service.ts:3037`, or Mark as live), `durableDeployFinished` is never reached. `durableDeployFinished` also finds the batch only through a `merged` member row of that task (`service.ts:3226`); a missing or differently-keyed member row leaves it behind.
- **C. Stalled.** If neither fired in 20 minutes the batch goes `deploying` -> `stalled` (`prodtrain.ts:179`, deadline from `train_deploy_deadline_seconds`, default 1200 s). `stalled` stays in the in-flight index on purpose ("keeps the lock until marked live or failed", `trainlifecycle.ts:37`), and `ensureTrainJobs` skips it (`service.ts:3238`). The stalled push (`onTrainEvents`, `service.ts:3207`) is the only warning, and it names no task that is waiting. #576's stall would have been about 18:55.

Likely order of events: #634 and #587 boarded within the minute #576's batch was `deploying`, so the open batch was blocked from the first tick; once the deploy finished at 18:35 the lock needed one of the releases above and did not get it. I cannot tell A from B from C without the rows.

**Question 4 (exclusive or database rule).** Not the cause. `heavyDeployBlockers` (`deployafter.ts:96`) runs at approval time and, when it blocks, puts the task in `awaiting` with `deploy_after`; the task shows "Queued to go live, waiting for its batch" (`status.ts:277`), i.e. it passed that gate and is a normal batch member. Nothing in `stepOpen` reads kind, exclusive or dependencies. The database-change approval (`schema_waits`) is a separate hold shown as "Waiting for a database change", not seen here.

**Question 2.** Cannot be shown from data; by the code, no train ran for #634 or #587: a train that departs sets `merging` and emits `merging`/`merged` events and a "Going live" notice, none of which the brief reports. A blocked tick logs nothing at all (see above).

**Late head commit.** The new head after approval is handled correctly: `approvedSha` is the head at approval (`service.ts:2365`); a later different head makes `stepOpen`/`durableMerge` send the task back with "A new commit was pushed after you approved" (`prodtrain.ts:195`, `service.ts:3127`). PR 344's head is still `12fd8d1` = the approved sha, so this did not trigger and is not blocking.

**Webhook timeout.** The `/hooks/github` handler awaits the whole handler and the log write before replying (`routes/githubhook.ts:49-52`), so a slow handler gives GitHub a client timeout, as for PR 345 at 18:26:33. A lost `workflow_run` delivery would only delay `reconcileProd` to the next 60 s sweep; it does not touch the batch tick, so it is a contributor to A at most, not the cause.

Confidence: likely

## Could not confirm

- **Which release failed for #576's batch (A, B or C).** There is no database access in this session. One query would settle it: `SELECT id, status, locked_until, deploy_sha, merged_at, note FROM prod_batches WHERE project_id = <viber> AND created today ORDER BY id`, plus `prod_batch_members` for the same ids. A row in `deploying` or `stalled` for #576's batch confirms the lock; `stalled` with a note "No deploy report in 20 minutes" says C.
- **The #576 task row** (`prod_state`, `prod_state_at`, `deploy_sha`) and the `webhook_log` rows for #576, #587 and #634 from 18:00. The `deploy.observed` row for run `46295846774` (about 18:35) with its "reconciled ..." result (it names the reason a match failed) would settle A.
- **Cloud Run logs.** `scripts/diag-logs.sh cloudrun logs` needs the Google Cloud project and region, which are not in the repo or the brief. Searching for `lifecycle bug: prod batch`, `job runner failed`, `prod train jobs check failed` and `sweep step ... failed` since 18:30 would show errors from the tick or the sweep.
- **Whether CPU throttling delayed ticks.** Request count and instance count for the service from 18:30 would show it; not read.

## Suggested fixes

1. Release the stuck lock by hand (size: small, risk: low, kind: workflow): use the existing owner actions, not SQL: "Mark as live" on #576 (a green run for `796efb3` exists, so it is true) calls `setProdState('live')` and `durableDeployFinished`, which finishes the `deploying` or `stalled` batch and wakes the waiting open batch at once (`service.ts:3224-3231`); #634 and #587 then depart on their own with their earlier approval. If #576 is already shown as live, use "Retry deploy" or re-run the stalled batch (`rerunStalled`), or finish the batch row with `finishDeploy(batchId, 'live')`; check the batch row first.
2. Say why a train is waiting (size: small, risk: low, kind: review): when `stepOpen` gets `blocked` or `prodRunBusy`, write one quiet note on each member ("Waiting for the earlier deploy, #576") and a History line, instead of "goes live in 0 s".
3. Release the lock from GitHub's result, not only from a task (size: medium, risk: medium, kind: workflow): in `tickBatch` for `deploying` and `stalled` batches, read the run for `deploy_sha` and finish the batch when it has a verdict, so a task-level matching failure cannot hold the project for ever.
4. Make stalled loud and self-healing (size: small, risk: low, kind: review): keep checking a `stalled` batch against GitHub every few minutes (`ensureTrainJobs` skips it today), and notify that tasks are waiting behind it.
5. Add the prod report step to OpenPocket's own `deploy.yml` (size: medium, risk: medium, kind: workflow): the open item from #615, so `deployReported` is a second route to Live and to releasing the lock.
6. Reply to GitHub before the handler finishes (size: small, risk: low, kind: review): `routes/githubhook.ts:49` could answer 200 after storing the delivery and handle it in the background, so slow handling does not show as a timeout.
7. Consider `--no-cpu-throttling` or `--min-instances 1` for the service (size: small, risk: medium, kind: workflow): so the 1 s job runner and 60 s sweep do not stop between requests; this costs money and only helps if the logs show throttled ticks.

## Ruled out

- **GitHub holding the train** (a queued, running or waiting `deploy.yml` run, such as an Environment approval): none exists (`gh run list --status queued|waiting|in_progress`), so `prodRunBusy` is false.
- **A lost in-memory timer:** the train is rows plus a durable job (`jobs`, `ensureTrainJobs`), not a timer.
- **The database or exclusive rule for #634:** not read by the train (see question 4).
- **The new merge commit after approval:** head `12fd8d1` is what was approved; checks passed on it.
- **#576's own deploy:** run `46295846774` ended `success` (18:35:22), merged commit `796efb3` equals its run sha.
- **A merge conflict or failing checks on #634:** PR 344 has no conflict note, checks are green (4/4).
