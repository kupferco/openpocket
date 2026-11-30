# Diagnosis: Why Going live missed finished deploys

- Task: #615
- Title: Why Going live missed finished deploys
- Date: 2026-11-28
- Link: https://<your-instance>/?task=615

## Summary

#603, #604 and #605 stayed on "Deploy running" because `reconcileProd` never matched their finished, green production run to the task. Every route to Live (webhook, 1-minute sweep, board read) goes through that one function, so one failed match fails all of them silently. I cannot say which matching rule failed without the task rows, so confidence is low: the best explanation is the start-time floor in `pickRun` (the same cause #575 named for #560, whose fix was never built), but one lead (webhook rows stopping) does not fit it.

## Timeline

All times UTC, 28 Nov 2026. Sources: `gh pr list`, `gh run view`, `gh api .../actions/workflows/deploy.yml/runs?head_sha=...`.

| Time | Event | Source |
|---|---|---|
| 15:56 | Last prod deploy that succeeded before the evening (#579, run 2143). Prod OpenPocket code is from here until 20:01. | run 46161842447 |
| 16:22 / 17:18 / 19:31 | Prod runs for #594 (2172), #595 (2182) and #602 (2201) all end `failure` (2201: the `check` job; `deploy` skipped). Nothing is deployed. | runs 46164613340, 46167326078, 46181395202 |
| 19:37:48 | #610 merged (docs only). No `deploy.yml` run: `paths-ignore: **.md`. | PR 311, deploy.yml `on.push` |
| #603 19:58:33 | PR 312 merged, merge commit `c4cc053`. | `gh pr list` |
| #603 19:58:36 | Push run 2208 on `main` for `c4cc053` created (3 s after merge). One run for that sha, `attempt 1`, `head_branch main`. | run 46183927225 |
| #603 20:01:14 | Run 2208 completed `success` (`deploy` job 19:59:11 to 20:01:14; `sync-staging` skipped). The board should have flipped here. It did not. | run 46183927225 jobs |
| #604 20:07:06 / 20:07:09 / 20:14:25 | PR 313 merged (`f03f6a5`); run 2214 created; run completed `success`. Should flip at 20:14:25. | run 46184689120 |
| #605 20:34:45 / 20:34:48 / 20:37:24 | PR 314 merged (`1ea97b3`); run 2218 created; run completed `success`. Should flip at 20:37:24. | run 46187139441 |

Same cause or not: the three share the same shape (merge, run 3 s later, one exact-sha green push run on `main`), so the GitHub side was identical and correct for each. Nothing in GitHub differs between them. I have no evidence of a different cause per task.

## Root cause

**What moves a task to Live.** Only `setProdState(..., 'live')` (`apps/api/src/service.ts:3418`). It has three callers:

1. `deployReported` (`service.ts:3598`), fed by `POST /hooks/deploy` from the app's workflow. **OpenPocket's own `.github/workflows/deploy.yml` has no prod report step** (only a preview-failed one, near line 564), so this route does not exist for OpenPocket itself. (Owner decision on #575 Q2: no single-project step; fix it in the framework.)
2. `reconcileProd` (`service.ts:3456`), which reads GitHub's runs for the task's `deploy_sha`. It is called from the `deploy.observed` and `pr.merged` event handlers (`eventhandlers.ts:41,71`), from `refresh` (`service.ts:1325`, the 1-minute sweep and board reads via `settleProdTasks`, 20 s gap) and `mark_task_live`.
3. Manual "Mark as live".

So for OpenPocket itself there is exactly one automatic route, `reconcileProd`: `github.prodRuns` then `pickRun(runs, sha, descends, task.prodStateAt)` then `stageOfRun`. Inputs: the task's `deploy_sha`, `prod_state_at`, GitHub's run list, and any open `schema_waits` row.

**Why it showed "Deploy running" and not something else.** `status.ts:299` returns "Deploy running" only for `state = merged` with `prod_state` null or `deploying` and no `schemaWait`. `reconcileProd` sets `deploying` when it finds no run (`stageWithoutRun`, quiet for 30 minutes, then `failed`) or when the run is unfinished. The runs were finished, so the board shows that no run was matched (or `reconcileProd` threw before `setProdState`; `settleProd` swallows errors, `sweep.ts:93`). A stuck database wait would have said "Waiting for database change" (`status.ts:281`, `:292`), so that is ruled out by the owner's wording.

**Most likely match failure: the start-time floor (cause A of #575, still in the code).**
- `pickRun` (`proddeploy.ts:~62`) drops any run whose latest start is before `task.prodStateAt`.
- `markMergedByEvent` (`service.ts:3382`) stamps `prodStateAt = new Date()` after two GitHub reads (`detectPipeline`, `mergeNeedsNoDeploy`). The push run starts about 3 s after the merge (3 s for all three tasks above). A webhook handled more than 3 s after the merge stamps the task later than the run's start, and the exact-sha run is excluded. In `reconcileProd` the same run is also excluded from the `others` fallback because `!sameSha` is required there (`service.ts:3472`).
- The train path would not have this problem: `afterBatchMerged` writes `prodStateAt: null` (`service.ts:2990`). But `onTrainEvents` only passes tasks still in `prod_queued` (`service.ts:3130`). If the `pr.merged` webhook flipped the task to `merged` first (it runs inside the train's own merge window), the webhook's stamp stands.
- #575 proposed removing this floor for the task's own sha. `git log` shows `proddeploy.ts` and the `floor` lines unchanged since #594 and since before #575, so it was not built.

**A weakness in that explanation (why confidence is low).** Under cause A, #603 should still have flipped by itself when #604's run (a later green push run on `main` that contains #603's merge) finished at 20:14:25, through the `others`/`descends` fallback (`service.ts:3472-3477`), and #603 and #604 again at 20:37:24 with #605's run. The owner says each needed a manual click; if they clicked before those times, this is consistent, if they waited past them it is not. And lead 1 (no `deploy.observed`, and apparently no other event type, recorded after about 19:12) would mean no `pr.merged` webhook reached `markMergedByEvent` at all, so no webhook stamp, so cause A could not have happened. The two facts cannot both be true for the same task.

**Other candidates, in order.**
1. `deploy_sha` is not the run's sha. The train sets `deploy_sha` to `headSha(main)` read after the merges (`service.ts:2977`). If that read were stale or a later push moved `main`, the exact-sha run would not match, and only the `descends` fallback (with the floor) could rescue it. All three merge commits equal their run's `head_sha`, so this only happens if the stored value differs; unproven.
2. Webhook intake stopped (lead 1). `normaliseGithub` (`events.ts:137-149`) emits `deploy.observed` for every `workflow_run` action on `main`, so a run on `main` should write a row. The last row at 17:18 is exactly when run 2182 completed (17:18:03); runs 2201 (19:29), 2208, 2214, 2218 left none. If deliveries stopped being recorded, the only route left is the sweep and board reads, which are `reconcileProd` again. I could not check deliveries (see below).
3. A mismatch between `refresh` throwing and the swallow in `settleProd`/`sweepOnce`: possible, but no throwing call is visible in `reconcileProd` (`github.contains` is caught, `prodRuns` null-checks its bodies).

**Same cause for all three?** Most likely yes, since GitHub's data was identical in shape. The failed deploys of #594, #595 and #602 are not the cause: a failed run reaches `reconcileProd` as `failed` and `durableDeployFinished` frees the train lock (`service.ts:3165`, `:3431`); #603 merged only after that, so the train was not blocked. #610 going Live with no run is `markMergedByEvent`'s `mergeNeedsNoDeploy` path (`service.ts:3389`) and is unrelated.

**Periodic reconcile.** Yes, and it did not catch it because it calls the same function with the same matching rules (sweep every 60 s for merged-not-live tasks, `sweep.ts:26`; board reads). It is a retry, not a second opinion.

Confidence: guess

## Could not confirm

- **Which matching rule failed.** Needs the three task rows. One check settles it: `select id, state, prod_state, prod_state_at, deploy_sha, prod_merge_sha, prod_run_url, updated_at from tasks where id in (603,604,605);` then compare `prod_state_at` with the run starts above (19:58:36, 20:07:09, 20:34:48) and `deploy_sha` with the merge commits (`c4cc053`, `f03f6a5`, `1ea97b3`). `prod_state_at` later than the run start (and `deploy_sha` equal) means cause A. `deploy_sha` different means candidate 1.
- **Whether webhooks reached OpenPocket after 19:12.** I could not read the repo's webhook deliveries (`gh api repos/<owner>/<repo>/hooks` answered 404, the token lacks `admin:repo_hook`) and have no database. Checks: GitHub, Settings, Webhooks, Recent Deliveries around 19:58 to 20:02 (status and response body); and `select type, source, result, received_at from task_event_log where repo = '<owner>/<repo>' and received_at > '2026-11-28 19:00' order by id;`.
- **Cloud Run logs.** `scripts/diag-logs.sh cloudrun ...` needs `--project` and `--region`, which I do not know, and the sandbox has no signed-in gcloud; not tried further. A search of the logs for `deployReported failed`, `github webhook failed` and `task <id>:` lines between 19:58 and 20:40 would show a throw.
- **When the owner clicked Mark as live** for each task, relative to 20:14 and 20:37 (see the weakness above).

## Suggested fixes

1. Match the task's own run without a time floor (size: small, risk: low, kind: review): in `pickRun` (`proddeploy.ts`) accept any run whose `head_sha` equals the task's `deploy_sha` regardless of start time, keep the floor only for runs of other commits (re-run attempts); add a test with #603's timings (merge 19:58:33, stamp 19:58:38, run 19:58:36).
2. Stamp merge time, not handling time (size: small, risk: low, kind: review): in `markMergedByEvent` (`service.ts:3382`) use the event's `merged_at` for `prodStateAt` instead of `new Date()`, and never overwrite an existing stamp, so a race between the train and the webhook cannot move it.
3. Say why a match failed (size: small, risk: low, kind: review): have `reconcileProd` return a short reason ("no run for sha", "run excluded by floor", "wait open") that the `deploy.observed` handler stores in `task_event_log.result` and `task_status` shows; this would have answered this task from the logs. Today the result is only "reconciled N".
4. Second route that does not depend on matching by task fields (size: medium, risk: medium, kind: review): a merged-not-live task whose merge commit is contained in a green push run on the default branch is Live (generalise the `others` fallback so it also covers the task's own sha, and drop the floor there), and a task with no match after a short grace goes to Stuck with Retry, as the owner answered on #575 Q3.
5. Do not let `schemaWaiting` hold unrelated runs (size: small, risk: low, kind: database): count a wait only when its `sha` equals the task's sha or a descendant, not because "some run exists" (`service.ts:3479`). Not the cause here, but it fails the same way for any project with a stale wait.
6. Webhook health on the board (size: medium, risk: low, kind: review): note in Admin when no delivery has been recorded for a project with open merged tasks for 10 minutes, so a dead webhook is seen before a task sticks.
7. Report from the framework's pipeline template for every project (size: small, risk: low, kind: workflow): keep the owner's decision (no single-project step); instead make the re-sync Checklist flag any app, OpenPocket included, whose prod deploy has no report step, so the second route (`deployReported`) exists wherever the app allows it.

## Ruled out

- **GitHub side.** Each task had exactly one `push` run on `main`, `head_sha` equal to its merge commit, `head_branch main`, attempt 1, `completed/success`. No cancelled, re-run or staging-branch run with the same sha. `onProdBranch` and the event filter in `prodRuns` keep them.
- **Failed earlier deploys leaving a lock or state.** The failed runs of #594, #595 and #602 end in `failed` through `reconcileProd`/`deployReported`, which call `durableDeployFinished`; #603 merged after, so the train did merge. The train lock is not read by `reconcileProd` at all.
- **#610 (docs only, no run).** Handled in `markMergedByEvent` as Live at once; it touches only #610.
- **A database wait.** Would display "Waiting for database change", not "Deploy running".
- **Deploys of OpenPocket replacing its own instance.** The `deploy` job ends before the `completed` webhook is sent, and `reconcileProd` reads GitHub afresh, so a restart loses nothing; the sweep restarts with the process.
- **Event dedupe.** `pgEventStore.insert` drops a delivery only when it was already handled; an errored one is run again (`repos/taskevents.ts`).
