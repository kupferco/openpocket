# Diagnosis: Why feature page loads slowly

- Task: OP-670
- Title: Why feature page loads slowly
- Date: 2026-12-03
- Link: /?task=OP-670

## Summary
The feature page cannot show its task table until `GET /tasks` has answered, and that route is the whole-board list (up to 500 tasks) which also reads GitHub for every merged-but-not-live task, one after another, before it replies. The feature's own endpoint adds a smaller cost (one heavy task query per task, in sequence); I am fairly sure of the ranking from the code, but I could not measure it, so no timings are quoted.

## Timeline
- 2026-12 (OP-656 / feature backfill, commits `d3e0fdc`, `3c10e36`, `5a7d41b`): every task gets a feature, the Features list grows to about 55. This made the Features list a 55-feature loop, and put every task into a `release_tasks` row. It did not add the slow call below; that call already existed.
- `85c898f` (OpenPocket #684): the feature page was moved onto the shared task table. Its rows come from the board's task list, not from the feature endpoint (`apps/web/src/features.tsx:341`, `:93`).
- OP-657 (per-project task codes) only changed how refs are built (`formatRef` in `repos/tasks.ts:412`); it adds no per-request work beyond a cache write.
- Exact start of the slowness: unknown (see Could not confirm).

## Root cause
Ranked by estimated cost (largest first).

1. **The task table waits for the whole-board list, and that list does GitHub work inline.** `FeatureScreen.load` fires `api.feature(id)` and `api.tasks()` together (`apps/web/src/features.tsx:341`). `FeatureTasks` builds its rows only from tasks found in the board list (`features.tsx:92-93`: `byId.get(rt.taskId)`; a task not in the list is dropped), so the table is empty until `GET /tasks` returns. That route (`apps/api/src/routes/admin.ts:920-934`):
   - loads up to 500 tasks (`limit: 500`) with full rows including the long `plan` text, each with four correlated sub-selects (`repos/tasks.ts:389-403`: train view, round count, open job, queued-after, schema wait);
   - calls `reconcileRun` for each active task in parallel (`admin.ts:927`), each one a GitHub run lookup (`service.ts:1183-1200`, `github.findRun`);
   - then calls `settleProdTasks` (`admin.ts:928`, `service.ts:3814`, `sweep.ts:86-100`), which runs `refresh(id)` **one task at a time** (`await` inside a `for` loop) for every task that is merged and not live, or queued for prod. `refresh` reads the PR, checks and the production run on GitHub (`service.ts:1337` onward, `reconcileProd` at the merged branch). Each task is skipped only if it was read in the last 20 s (`minGapMs`), and the gap map is per server instance. So the first open after 20 s of quiet pays the whole cost, and when anything changed it re-lists all 500 tasks a second time (`admin.ts:929`);
   - then `taskExtras` (`taskextras.ts:17-36`), which adds several more queries and `getSettings`/`hostState` per project.
   The board also calls this route every 30 s while visible and on every push reconnect (`live.ts:4`, `App.tsx:2383`, `:2408-2412`), so it is the same slow call that the board itself waits for. Opening a feature calls it again on top of that, and every action on the page calls it again (`load()` after each action, `features.tsx:347`).
2. **The feature endpoint loads each task with the full board query, one after another.** `detail` loops over the feature's tasks and awaits `getTask(rt.taskId)` for each (`apps/api/src/featureapi.ts:150-160`), and `getTask` runs the full `select` with its correlated sub-selects (`repos/tasks.ts:621-631`). It needs only title, state, kind, status and updatedAt. For a feature with N tasks this is N sequential round trips. It also reads all of the project's features (`listReleases(r.projectId)`, `featureapi.ts:167`, all columns) for the queue box, and `loadMachines` for the runs-with strip (`:195`). Costs scale with feature size and project feature count, not with GitHub latency; a few hundred milliseconds for a feature of about ten tasks is my estimate, not a measurement.
3. **The Features list is an N+1.** `list` calls `view()` for each of about 55 features, and `view()` does `listReleaseTasks` just to count tasks (`featureapi.ts:106-113`, `:221`), one query per feature in sequence. Index `release_tasks_by_release` exists (`schema.sql:1489`), so each query is cheap; this is 55 round trips, not a scan. This slows the Features tab, not the task table after opening a feature.
4. **Minor:** `githubFacts` makes a GitHub call only for a feature that is going out or checking (`featureapi.ts:128-137`), so it affects only those. `ofTask` and `candidates` do a few lookups per task but are not on the page's load path. `featureFor` / `backfillFeatures` run at start and on task creation (`index.ts:167`, `service.ts:488`), not per read.

Why it feels like "a few seconds before the tasks appear": the page shows the feature header as soon as the feature endpoint answers, but the table stays empty until the slower board list returns. Both calls are sent in parallel (that part is fine), but the page is only as fast as the slower one, and the slower one is the board list with GitHub reads in it.

Confidence: likely

## Could not confirm
- No timings. There is no database access, and the log source is not set up for this run (`scripts/diag-logs.sh` needs a project and service, and none was given), so I have no request durations or query counts. The one check that would settle the ranking: read the Cloud Run request latency for `GET /tasks` and `GET /features/:id` for a few minutes of normal use (or add a one-off timing line around `settleProdTasks` and `taskExtras`).
- How many tasks are merged and not live right now (this sets how many sequential GitHub reads `/tasks` does). One query on `tasks` by state would answer it.
- Exact date the slowness began. The structure above predates OP-656; the backfill likely made it visible because there are many more tasks and features. The check is the same latency graph over the last few weeks.

## Suggested fixes
1. One feature-page read that returns the finished rows (size: medium, risk: low, kind: review): make `GET /features/:id` return each task's table row itself, with one batched query for all its tasks (no per-task `getTask`, no board list), and make the feature page stop calling `api.tasks()`; this puts the table on the same single request for every feature of any project.
2. (Follow-up, not part of the one task above.) Move `reconcileRun` / `settleProdTasks` out of the `/tasks` read path into the sweep and the webhooks, and count tasks per feature in one grouped query for the Features list.

## Ruled out
- Parallelism on load: the feature page does send its two requests together; the problem is the content of the slower one, not that they run in series.
- Missing indexes on the feature tables: `releases_project_number`, `releases_by_project_state`, `release_tasks_task` and `release_tasks_by_release` exist (`schema.sql:1470-1489`).
- Polling and "updates waiting": the board polls every 30 s only while visible (`live.ts:56-84`), and pushed tasks replace one row (`upsertTask`); the feature page itself has no timer. The cost is the route being polled, not the polling.
- OP-657: no added per-request work found. OP-658 `featureFor` / `backfillFeatures`: run at start and on creation, not on reads.
- Per-task GitHub calls in the feature endpoint: only for a going-out or checking feature.
