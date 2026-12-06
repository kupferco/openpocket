# Diagnosis: Where closed tasks go

- Task: OP-715
- Title: Where closed tasks go
- Date: 2026-12-05
- Link: /?task=OP-715

## Summary
A task closed without merging only counts as Stale when it is also in no feature, but nothing removes it from its feature when it is closed; a background step does that later, so a task still in a feature is in no Tasks-list group, and the feature page prints "Archived" for it. A feature emptied this way is only deleted by a startup job, never by the sweep, so it stays in Building. Confidence: likely for the mechanism (read from code); the live data for OP-709 and OP-F75 could not be read, so why that step had not detached OP-709 is not confirmed.

## Timeline
- 2026-12-05, OP #734 (`31302b5`): board cleanup reconcile (`boardcleanup.ts`) deletes open features with no task; runs once at start.
- 2026-12-05, OP #742 (`51beb6a`): `isStale` / `taskIsGone` introduced; stale tasks leave their feature through the sweep step `stale tasks leave their feature`.
- 2026-12-05, OP #743 (`52de3b2`): reconcile detaches stale tasks before deleting empty features (still at start only).
- 2026-12-05: OP-709 closed without merging; the owner sees it in no Tasks group, and on OP-F75 labelled "archived" (task brief).

## Root cause

### Q1. Where a closed task appears, and why OP-709 is in none
Intended place: Stale (`apps/web/src/tasks.ts:183`, `apps/api/src/taskrules.ts:292`). `isStale` = (state `closed` or `archive_override = 'archived'`) AND not merged AND **no feature**. Active shows only tasks for which `archived()` is false (`tasks.ts:186`, `viewOf` returns null at `tasks.ts:69` / `74`; a `closed` status key is archived at once, `tasks.ts:60`).
A closed task that still has a feature is therefore: not Active (archived), not Stale (has a feature), not Live (never merged). It appears in no group. That is the OP-709 symptom. It is not intended: `STALE_HINT` and `STALE_NOTE` say a finished task is always either in a feature or Stale ("the only place a finished task has in the table", `tasks.ts:181`).
The gap is that closing does not leave the feature. `closeTask` (`service.ts:3608`) only sets `state = 'closed'`; `archiveClosedTasks` (`service.ts:3620`, sweep step `archive`) sets `archive_override = 'archived'`; neither touches `release_tasks`. Leaving the feature is a third, separate sweep step, `detachStaleTasks` (`boardcleanup.ts:91`, `index.ts:221`), throttled to 5 minutes, and it skips a row whose feature state is `in_feature` (`taskIsGone`, `releases.ts:177`). Until it runs (or if it never matches), the task is in the gap. The three steps are three writes of one fact.

### Q2. Why the feature page says "archived"
The feature page's task table uses the same `stageName` as the Tasks list (`tasks.ts:116-118`): `stale(t) ? 'Stale' : archived(t) ? 'Archived' : ... : 'Closed'`. For a closed task that is still in a feature, `stale(t)` is false (it has a feature), `archived(t)` is true (the closed status key), so the cell reads "Archived". Source of the word: the old archive concept; `'Archived'` at `tasks.ts:118` was left behind when OP #730/#738 renamed the category to Stale. Yes, it is a leftover. The word the owner wants for a closed, unmerged task is "Closed" (or "Stale" once it left the feature), not "Archived".

### Q3. Lifecycle of a feature whose tasks are all closed
There is a rule for part of it and a gap for the rest.
- Rule: closed or archived unmerged tasks are `gone` (`releases.ts:177`): they do not block Next or Delete and do not count in "N of M in" (`repos/releases.ts:93`). `featureHasWork` is false with no counted task, so the feature shows under Backlog, not Active (`taskrules.ts:308`, `boardcleanup.ts:38`).
- Rule: an open feature with no task row at all is deleted (`planCleanup`, `boardcleanup.ts:25`), after `detachStaleTasks` has emptied it (`boardcleanup.ts:73`).
- Gap: that deletion runs only in `reconcileBoard`, called once at server start (`index.ts:169`). It is not a sweep step (`index.ts:192-227` has `detachStaleTasks` but no board cleanup). So a feature emptied by detaching stays `open`/Building until the next restart or until the owner presses Delete (`featureapi.ts:352-357`). Before detaching it also stays, because it still holds the task row. In both cases nothing moves it on. This matches OP-F75.
- Also no rule decides what a feature with only closed tasks "is" if its tasks stay (e.g. when the feature still has rows because `detachStaleTasks` skipped them): it is Building with zero counted tasks.

### Q4. Use of "archived", "stale" and "closed"
Not consistent. "Archived" no longer names a place in the Tasks list (switch is Active / Stale, `tasks.ts:14,35`), but is still used for: the task state flag, labels and buttons, API names, and a separate Features concept.
Tasks, web (`apps/web/src`):
- `tasks.ts:18, 51, 54-61` (`archived()` function, `ARCHIVE_MS`, `STALE_NOTE` "closed or archived ... Unarchive"), `118` (`'Archived'` stage word), `283-284, 595-596` (Archive / Unarchive actions and round labels), `433-438, 443, 456-462, 493, 498` (uses of `archived()` and `canArchive`).
- `App.tsx:903` ("It moves to Archived; Unarchive brings it back"), `935` (Unarchive), `2033` ("Archived:" reason), `2131-2132` (bulk "archived", "Find them under Stale"), `2504-2509, 2637` (bulk Archive button).
- `api.ts:164-165, 280, 456, 564, 579-580` (`archiveOverride`, `archiveReason`, round kind `archive`/`unarchive`, `/archive`, `/unarchive`, project archived).
Features, web: `featurelistrules.ts:2, 14-17, 20-28, 36-43, 51, 66-85` and `features.tsx:8, 443, 507`: the Features table switch is Active / Backlog / **Archive** (`FeatureScope`), with its own `featureArchived`, 7-day rule and `FEATURE_ARCHIVE_NOTE`. The comment at `featurelistrules.ts:14` says "Stale is a category of tasks only". This is deliberate (OP #738) but confusing next to the rename.
API (`apps/api/src`): `taskrules.ts:287-293` (`STALE_HINT` and `isStale` still test `archiveOverride === 'archived'`); `releases.ts:174-178, 97-99` (`taskIsGone`, `cannotLeave`); `releaseengine.ts:230-246, 352`; `featureapi.ts:171, 294-302, 355`; `boardcleanup.ts:19, 72, 88`; `repos/releases.ts:83, 93, 236`; `repos/tasks.ts:179-180, 345, 502, 1164-1165`; `status.ts:456-523` (`isArchived`, `isTaskArchived`, `archiveBlocker`, `shouldAutoArchiveClosed`); `taskgroups.ts:1-25` (`isArchivedTask`); `service.ts:550, 665, 793-850, 1056, 2663, 2738, 2762, 2801, 3620-3664 (archiveClosedTasks, archiveTask), 4399, 5078`; `deps.ts:23, 56` ("was archived"); `fastmodewire.ts:79, 97`; `orgadmin.ts:142`; `previewslots.ts:48`; `userlimitsdb.ts:45`; `activity.ts:4-37`; `scope.ts:575-620`; `routes/admin.ts:614, 996-997, 1153`; `mcp.ts:49, 933-945, 1027-1037, 1156` (tools `archive_task`, `unarchive_task`, texts "Archived because"); `schema.sql:175-178` (`archive_override`, `archive_reason`).
"Closed": a task state `closed` (never merged), shown as "Closed" only when `archived()` is false, which is practically never, since a closed key is archived at once (`tasks.ts:60`). So a closed task is labelled by the archive flag, not by its own state.
Counts: about 270 case-insensitive "archiv" hits in 41 non-test files of `apps/`; the list above is the user-facing and rule-bearing ones.

Confidence: likely

## Could not confirm
- Why `detachStaleTasks` had not detached OP-709 (not yet run in its 5-minute window, a failing earlier sweep step, or the task's feature row being `in_feature`). One check: read OP-709's `release_tasks.state` and the `sweep step ... failed` lines in the API log around the close.
- Live data for OP-F75 (its `release_tasks` rows and state) was not readable: no database access in a diagnosis run. One check: `SELECT * FROM release_tasks WHERE release_id = <F75>`.
- Cloud logs were not read (`scripts/diag-logs.sh` not run; nothing needed from GitHub runs for a code-path question).

## Suggested fixes
All in feature OP-F74. One rule for every project, no new feature, no special case.
1. Closing leaves the feature in the same write (size: small, risk: low, kind: review): in `closeTask`, when the task never merged and its feature row is not `in_feature`, call `removeTaskFromRelease` (what `detachStaleTasks` does), so closed always means Stale at once. Keep the sweep step only as the net.
2. Say "Closed" or "Stale", never "Archived", for an unmerged closed task (size: small, risk: low, kind: review): in `stageName` (`tasks.ts:118`) return `STALE_LABEL` for any unmerged closed/archived task, with or without a feature, and drop the `'Archived'` branch; reword `STALE_NOTE`, the Archive confirmation text and the "Archived:" reason line.
3. Make the stale rule not depend on the feature (size: small, risk: low, kind: review): `isStale` = unmerged and (closed or archived), so a leftover feature row can never hide the task; the feature page then shows it as Stale/Closed.
4. Empty open features are deleted by the sweep, not only at startup (size: small, risk: low, kind: review): call the empty-feature step of `reconcileBoard` (or `planCleanup` + `deleteRelease`) right after `detachStaleTasks` in the sweep, so the rule "an open feature with no task goes away" holds continuously. A feature with only gone tasks follows the same path (it empties first, then goes).
5. Name the rest after one word (size: medium, risk: medium, kind: review): decide that `closed` is the task state and Stale the category, and rename user-facing "archive" copy, MCP tool descriptions and Features' "Archive" switch to match (or keep the Features switch and say why in `FEATURE_ARCHIVE_NOTE`). Leave the `archive_override` column name alone; rename later in a separate database task if wanted.
6. One test that closes a task in a feature and asserts: the task is Stale, not in the feature, the feature is gone or Backlog, and no cell says "Archived" (size: small, risk: low, kind: review).

## Ruled out
- Archived tasks not shown by design: `matchesView` correctly hides archived from Active (`tasks.ts:186`); the fault is that Stale needs "no feature".
- Stale count of 0 is correct for a task with a feature: `isStale` is false by design (`taskrules.ts:293`).
- `taskIsGone` keeps merged tasks: a task merged into its feature (`in_feature`) is never gone, so merged work does not vanish.
- The delete gate does not count gone tasks (`featureapi.ts:212`), so a feature of only closed tasks can be deleted by hand.
- Feature chip counts exclude closed tasks (`repos/releases.ts:93`), so OP-F75 showing no progress is consistent.
