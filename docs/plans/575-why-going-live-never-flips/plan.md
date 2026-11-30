# Plan: Why going live never flips

- Task: #575
- Title: Why going live never flips
- Date: 2026-11-28
- Link: https://<your-instance>/?task=575

Investigation only. No code, workflow or data was changed. I could read the repo and GitHub (`gh`), not the production database or Cloud Run logs, so what is proved and what is a ranked guess are kept apart below.

## Short answer

1. **OpenPocket's own production deploy never tells OpenPocket anything.** `.github/workflows/deploy.yml` has no step that posts to `/hooks/deploy` for production (only a preview-failed step at line 564). Run 46124600256 ("Deploy prod · OpenPocket #560", job `deploy`) ended green with no report. So "Live" for every OpenPocket task rests only on the fallback: OpenPocket reading GitHub's runs (`reconcileProd`).
2. **That fallback has no second chance when it picks the wrong thing.** Every route to Live (webhook, 1-minute sweep, board list read) calls the same `reconcileProd`. If it does not match the run to the task, all of them fail the same way, silently, and the card says "Going live" until a 30-minute grace passes (then it turns to a "not confirmed live" failure).
3. **The run link is a symptom.** The board shows a run link for a Going-live task only from `prodRunUrl`, which is set only once `reconcileProd` has matched the prod run. It never matched, so there was nothing correct to show, and the card fell back to older run links.

I could not prove which matching rule failed for #560 without the database row; the most likely causes and the two queries that settle it are below.

## 1. How the prod run reports success

- Contract (written into every app's CLAUDE.md, `hookRules` in `onboard.ts`): a last step `if: always()` posts `POST $OPENPOCKET_URL/hooks/deploy` with `Authorization: Bearer $OPENPOCKET_HOOK_SECRET` and `{repo, env:"prod", sha:${{ github.sha }}, outcome:"deployed"|"failed", runUrl}`.
- Server: `deployReported` (`service.ts`) matches by **commit sha**, not task id or PR number: `coveredBy` finds waiting merged tasks whose merge commit is an ancestor of the sha, else `findTaskByDeploySha`. Then `setProdState(... 'live', runUrl)`.
- `templates/deploy-cloudrun.yml` (line ~385) has this step. **OpenPocket's own `deploy.yml` does not.** `git log -S` shows `/hooks/deploy` was added there only for the preview-failure step (#468); a prod report was never in it. (CLAUDE.md warns about exactly this: "A workflow that deploys to production without the deploy report leaves its tasks stuck on Going live.")

## 2. What happened to #560

Evidence from GitHub:

| Time (UTC, 28 Nov) | Event |
|---|---|
| 08:10:53 | PR 281 merged, merge commit `2e9e958` |
| 08:10:57 | `Deploy prod` push run on main created (46124600256), 3 s after merge |
| 08:10:57 → 08:11:07 | The PR's `Cleanup` run was **cancelled** after 10 s (see side finding) |
| 08:13:55 | Prod run finished `success`; a `Deploy staging` run (same sha, branch `staging`) followed |

The run is a push run on `main` for the merge sha, finished green. So the data `reconcileProd` needs existed. Why it did not turn Live (no report was sent, so only this path):

`reconcileProd` → `prodRuns` → `pickRun(runs, sha, descends, task.prodStateAt)` → `stageOfRun`. Where this can return "not this task's run" or "not live":

- **A. Start-time floor (most likely).** `pickRun` drops any run whose start is before `task.prodStateAt` ("the earlier attempt that stopped"). `markMergedByEvent` (the pull-request-merged webhook) writes `prodStateAt = new Date()` *after* two GitHub reads (`detectPipeline`, `mergeNeedsNoDeploy`), while the push run starts 1 to 3 s after the merge (here 3 s). The webhook can therefore stamp the task *later* than the run started, and the run is thrown out. Without a run, `stageWithoutRun` answers "deploying" for 30 minutes (`NO_RUN_GRACE_MS`) and then "failed". That matches "stayed Going live for 20+ minutes and would have gone to failed". Weakness: the train path (`afterBatchMerged`) writes `prodStateAt: null`, which has no floor; the cancelled Cleanup run at 08:11:07 suggests the train path ran for #560. If the webhook beat the train, `afterBatchMerged` skips a task that is no longer `prod_queued` (its `loaded` filter) and the stamp from the webhook stands.
- **B. A stale unapproved database wait.** `schemaWaiting = wait && !wait.approvedAt && (wait.sha === sha || descends.size > 0 || !!run)`. The last term makes *any* open unapproved prod wait on the project hold a finished green run at "schema" (Waiting for database change) instead of Live. It would show as a wait, not "Deploy running", so less likely.
- **C. `deploySha` not the run's sha.** The train stores `deploySha = headSha(main)` read when the batch finishes. A second push to main in that window makes the run for the merge commit not match; `descends` is only tried for later *successful or dispatched* runs.

All three are read-only questions with a one-line answer from the production database for task 560 (queries in Q1). I did not have `DATABASE_URL` or Cloud Logging access (same gap as plan #509 round 2).

## 3. Why the board linked a PR run

`App.tsx` `taskLinks` (line 763) shows "View the run" for a Going-live task from `status.link = prodRunUrl`, and for any other stage from `task.runUrl`. Rows also add a second `Log ↗` link from `task.failure.runUrl` (`RowChips`, line 554). `prodRunUrl` is only written by `setProdState`, i.e. after `reconcileProd` matches a prod run. Because #560 never matched, the card had no prod link of its own and showed what else was stored: an older failure or run link from the PR's preview/checks runs (`Preview · OpenPocket #560`, event `pull_request`). #571 fixed which run `reconcileProd` prefers (main only), but not what the card shows when nothing matched. A merged task whose stage is "deploying" should never show a pull-request run link.

## 4. Fallbacks and why they did not help

There are four, all ending in the same `reconcileProd`:

1. GitHub webhook `workflow_run` / `check_suite` / `deployment_status` on the default branch → `deploy.observed` → `reconcileProd` for each merged-not-live task (needs the GitHub App on the repo).
2. The 1-minute sweep `tasks` step refreshes merged-not-live tasks (`isSweepable`, `isDue`), which calls `reconcileProd`.
3. Every board/list read calls `settleProdTasks` (20 s gap).
4. `mark_task_live` by hand (what the owner used).

They all share one matching rule, so a rule that misses #560 is missed four times. They also are not a "second opinion": none asks the simple question "is there a successful push run on main for a commit that contains this task's merge commit?" without the start-time floor. Separately, plan #509 documents that the in-process sweep stalls on a scaled-to-zero, throttled Cloud Run instance; that adds delay, not this bug (a board read still runs the reconcile).

## Side finding: the merge-time cleanup

`afterBatchMerged` (added in #571) cancels "pointless" pull-request runs for a merged branch. `pointlessPrRuns` matches every `pull_request` run, which includes the merge's own **Cleanup** run (`preview-cleanup`), the job that deletes the preview service and its database. Run 46124600070 was cancelled 10 s after it started. Likely effect: a leaked preview service and `viber_preview_<n>` database per train merge. Needs a check of the repo's Cloud Run services; not part of the reported symptom.

## Proposed fix

Small, in order. Items 1 to 3 fix the reported bug; 4 and 5 harden it.

1. **Make the match not depend on timing.** In `pickRun`, drop the `prodStateAt` floor for a run that is a push on the production branch whose `headSha` equals or descends from the task's merge sha, and is not older than the merge itself (`mergedAt` or the merge commit's date, not the webhook time). Keep the floor only for a re-run after a failure or an approval (attempt greater than 1, or dispatch), where it exists. Add a test: run created 3 s after merge, `prodStateAt` 5 s after merge, completed success → live.
2. **Stamp merge time, not webhook time.** `markMergedByEvent` should use the PR's `merged_at` for `prodStateAt` (the event has it), so the floor never lands after the run's start.
3. **Fix `schemaWaiting`.** Count a wait only when its sha is the task's sha or a descendant of it, not just because some run exists.
4. **Give OpenPocket's own prod deploy the report step** (copy the one in `templates/deploy-cloudrun.yml`, `if: always()`, never fails the job). It makes Live immediate and is how every other app works; matching still guards the result. Also add a re-sync checklist line for any app whose prod deploy has no report step (the existing `reportChecklist`) and run it for OpenPocket.
5. **The card never shows a pull-request run for a merged task.** Going live shows the prod run link or no link ("looking for the production run…"), and `failure.runUrl` of a pre-merge failure is not shown as `Log ↗` once merged. Add a safety net: a merged-not-live task older than 10 minutes whose prod run is found green anywhere on main for a descendant commit is Live; if still unmatched after 10 minutes, go to Stuck ("Cannot find the production run") with the plan #366 stuck rule instead of waiting for the 30-minute "failed".
6. **Cleanup run:** `pointlessPrRuns` must skip the Cleanup run (match on `event` plus the job/`action: closed`, or cancel only runs of `pull_request` that were started before the merge).

## Overlap with other plans

- #509 "Why finished tasks stay in progress": same family (a stored stage that lags GitHub), different step (task run vs prod deploy). Its fixes (A/B/C events, no throttled background work) help item 5 but do not replace items 1 to 4. Q3 asks whether to merge the efforts.
- #366 central task rules (`stuck.ts`, 10-minute net): item 5 should reuse it, not add a second timer.
- #368 prod train: the `afterBatchMerged` / webhook race in cause A is in code that plan owns; no contradiction.
- #562 and #571 (the earlier fixes) are built and merged; this plan changes their matching rules (items 1 and 2).

## Suggested tasks

1. Match the production run without timing: `pickRun` floor and `markMergedByEvent` merge time, `schemaWaiting` rule, with tests for #560's timings.
2. Going live card shows the prod run or nothing: no pull-request run or pre-merge failure link on a merged task, and a "cannot find the production run" Stuck state after 10 minutes (after 1).
3. Keep merge-time cleanup: stop `pointlessPrRuns` cancelling the Cleanup run, and list leaked preview services to remove.
4. OpenPocket's production deploy reports to OpenPocket: add the `/hooks/deploy` step to `.github/workflows/deploy.yml` and a re-sync checklist line for apps without it (workflow change; separate from the card change).

## Open questions
### Q1. Can you run two read-only queries on production for task 560?
Context: they tell which of causes A, B or C it was; I had no database or log access. `select state, prod_state, prod_state_at, deploy_sha, prod_merge_sha, prod_run_url, run_url, failure, updated_at from tasks where id = 560;` and `select * from schema_waits where project_id = (select project_id from tasks where id = 560) order by 1 desc limit 3;`. Or the Cloud Run log lines for `/hooks/` and `deploy.observed` between 08:10 and 08:45 UTC.
Assumed: Cause A; build items 1 to 3 without waiting for the queries (they are correct whichever it was, the queries only decide the order).
Type: technical
Answer: Skip the queries. Go with the assumed cause A and build items 1 to 3 without waiting for them.

### Q2. Should OpenPocket's own production deploy report to OpenPocket, as every other app does?
Context: today only the GitHub read can make a OpenPocket task Live; the report makes it immediate and gives a second route.
Assumed: Yes, add the step (task 4).
Type: technical
Answer: No. Do not add a OpenPocket-only report step. Fix it on the framework side so the matching works for every project.

### Q3. Should a merged task that cannot be matched to a prod run go to Stuck after 10 minutes instead of "Going live" for 30 and then "failed"?
Context: plan #366's stuck rule exists; a longer wait hides a broken match.
Assumed: Yes, Stuck after 10 minutes with a Retry button; fold into #366's net.
Type: business
Answer: Yes, go to Stuck with a Retry button, but much sooner than 10 minutes: as soon as no prod run can be matched, after only a short grace for GitHub to start the run. The framework should know which run belongs to the task straight away and must not wait or poll blindly. This is a framework-wide rule, not just for Going live: any task waiting on GitHub (checks, preview, deploy) should be read from GitHub about every 5 seconds instead of once a minute, so the board always reflects GitHub almost immediately.

### Q4. Do you want the Cleanup-run cancellation checked and the leaked previews removed?
Context: it may be costing a Cloud Run service and a database per merge. Needs your Cloud Run service list.
Assumed: Yes, fix it (task 3) and I list leaked `viber-preview-*` services for you to delete.
Type: business
Answer: Yes, fix it (task 3) and list leaked viber-preview-* services for the owner to delete.
