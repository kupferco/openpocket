# Diagnosis: Why empty duplicate features appear

- Task: OP-773
- Title: Why empty duplicate features appear
- Date: 2026-12-14
- Link: /?task=OP-773

## Summary
The board cleanup that runs on every server start gives a feature to each task in state `backlog` that has none, and then, in the same pass, takes archived tasks out of their feature again, so an archived Backlog task gets a brand-new empty feature on every start. Three archived Backlog tasks and six starts give exactly 3 names × 6 = 18 features (OP-F122 to OP-F139); I am fairly sure of this from the code, but I could not read the board data to confirm that the three tasks are archived.

## Timeline
- 2026-12-04, commit `31302b5` (OP #734): `reconcileBoard` is added. It selects every task with `state = 'backlog'` and gives it a feature when `backlog_prev_state` is empty and `release_id` is null (`apps/api/src/boardcleanup.ts`, `taskRows` and `planCleanup`). It does not look at `archive_override`.
- 2026-12-07 to 2026-12-09, OP #742 / #764 / #775 (`detachStaleTasks`, `taskIsGone`): closed or archived tasks that never merged leave their feature. The same pass already existed in `reconcileBoard`, after the "needs a feature" step.
- Every server start (`apps/api/src/index.ts`, lines 188 to 190): `backfillFeatures`, then `reopenWronglyClosedFeatures`, then `reconcileBoard`. Cloud Run runs with min instances 0 and the project deploys on every merge, so there is a start on each deploy and each cold start. The deploy runs on 14 Dec (`gh run list`, "Going live" at 10:53 UTC and the scheduled "Deploy" at 08:51 UTC) are consistent with several starts that day; I did not count the real instance starts (see Could not confirm).
- 2026-12-14: the owner sees OP-F122 to OP-F139, three titles six times each, each with 0 tasks, in the Backlog.

## Root cause
Two steps of `reconcileBoard` (`apps/api/src/boardcleanup.ts`) undo each other for an archived Backlog task:

1. `taskRows()` (line 66 to 68) selects `WHERE state = 'backlog'` with no archive filter. `planCleanup` puts any such task with `release_id` null and no `backlog_prev_state` in `needFeature`. The loop at line 78 to 80 calls `featureFor(t.id, null, null, deps)`.
2. `featureFor` (`apps/api/src/releaseengine.ts`, line 121 to 134) finds no feature (`releaseOfTask` is null) and calls `createRelease` titled after the task (`taskFeatureTitle`), then `addTaskToRelease`. A new feature appears with the task in it.
3. A few lines later in the same function (line 83) `detachStaleTasks()` reads every `release_tasks` row, and `taskIsGone` (`apps/api/src/releases.ts`, line 177) is true for any task with `archive_override = 'archived'` that is not merged. It calls `removeTaskFromRelease`, which deletes the `release_tasks` row and sets `tasks.release_id = NULL` (`apps/api/src/repos/releases.ts`, line 166 to 169).
4. The task is back to "no feature" and the feature just made is empty. The next start repeats step 1 and makes another feature.

Why it is the archived Backlog tasks only: the other path that gives tasks a feature, `backfillFeatures` / `openTasksWithoutRelease` (`repos/releases.ts`, line 274 to 281), does filter `archive_override IS DISTINCT FROM 'archived'`, so it never makes this feature. Only `reconcileBoard` lacks the filter. Backlog tasks can be archived by hand (CLAUDE.md, "Archive is automatic and manual") and keep state `backlog`, which is what the selection matches.

Why the numbers fit: each start makes one feature per such task, so three tasks give three features per start, numbered consecutively in task order. 18 consecutive numbers (122 to 139) with 3 titles repeating is 6 starts, with the three features of each start next to each other. A retry loop, webhook redelivery, plan-to-tasks or chain-manager path would not produce this one-per-title-per-start pattern: `startTask`, `spawnTasksFromPlan` and the other `featureFor` callers (`service.ts` lines 505, 2562, 3624, 5124; `setuptask.ts`; `untrackedwire.ts`) only run when a task is made or acted on and never create a feature for a task that already has one.

Why they stay: they are empty, so `deleteEmptyFeatures` and `reconcileBoard` delete them only after `EMPTY_FEATURE_GRACE_HOURS` (24 h, OP #768). They are all younger than that. Each new start adds three more, so older ones are deleted and the same number is made again: the problem keeps going on as long as the three tasks stay archived in `backlog`. The deletion also explains why this did not pile up earlier.

Confidence: likely

## Could not confirm
- That the three tasks are archived and in state `backlog`. There is no database access in this task. One check settles it: read `state` and `archive_override` of the tasks titled "Delete feature button", "Navigation and Projects styling" and "Planning answers don't commit each time".
- That there were exactly six starts. One check: count the "Board cleanup" or server start lines in the Cloud Run log for 14 Dec (`scripts/diag-logs.sh cloudrun logs ... --since 24h`; the log source needs the project and service names, which I did not have here), or compare the `created_at` of the 18 features, which should fall in six groups of three.
- Whether another empty feature creator also exists on the live instance: I found none in the code, but the board data would show features of a different title.

## Suggested fixes
1. Filter archived tasks out of the "needs a feature" step (size: small, risk: low, kind: review): in `boardcleanup.ts` give `taskRows()` the same `archive_override IS DISTINCT FROM 'archived'` condition as `openTasksWithoutRelease`, or better, have both use one shared rule next to `taskIsGone` so the two cannot disagree again, and add a test in `boardcleanup.test.ts` that two runs of `reconcileBoard` over an archived Backlog task make no feature.
2. Delete the existing empty features afterwards (size: small, risk: low, kind: review): once fix 1 is deployed, OP-F122 to OP-F139 can be removed. They have no task by either link, and `deleteEmptyFeatures` will remove them by itself after 24 h without a new one being made, so no manual delete is needed.

## Ruled out
- Retry loop on task start: `startTask` calls `featureFor` once, after `createTask`, and `featureFor` returns the existing feature when there is one (`releaseOfTask`).
- Plan to tasks (`spawnTasksFromPlan`): passes the plan's feature (`planFeatureId`) to `startTask`; a failed run releases the claim only when nothing was made.
- `createFeature` (web "New feature", MCP `create_feature`, `moveTask` with a new title): all need a person's action, and the titles are task titles, not typed ones.
- Webhook redeliveries and the sweep: the sweep step (`sweepStaleAndEmpty`) only closes, detaches and deletes; it makes no feature. Webhooks do not call `featureFor`.
- Chain manager / `checkAwaiting`: does not call `featureFor` or `createRelease`.
- Race of two `featureFor` calls: would leave one extra empty feature once, not six per title.
- `backfillFeatures`: filters archived tasks and closed tasks, so it is not the source.
