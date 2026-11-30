# Diagnosis: Why task location flickers

- Task: #617
- Title: Why task location flickers
- Date: 2026-11-28
- Link: https://<your-instance>/?task=617

## Summary
The board gets "where it runs" from a field (`runsOn`) that only the full task list adds, but the live push that updates a single card sends the task without it, so each push shows "GitHub" until the next full list read puts the machine name back. I am fairly sure of this from the code (likely, not confirmed on live traffic).

## Timeline
No live logs or database were read (see Could not confirm), so this is the order the code produces at the start of a machine run.

1. `dispatchClaudeActions` (`apps/api/src/service.ts:193`) records the coder, the model and the round. Each `updateTask` publishes the task row to open pages (`publishTask`, `apps/api/src/repos/tasks.ts:556`).
2. A machine job is queued (`queueJob`, `service.ts:220`), then `recordMachine` and `updateTask` ("Waiting for <machine> to pick it up", `service.ts:221-223`): more pushes.
3. The agent leases the job through `GET /runner/next` (`apps/api/src/routes/runner.ts:96-109`). `machineRunStarted` (`service.ts:4691`) sets `state: working`, `runActive`, `runUrl` and `lastNote` in one update: another push, and the task is now in the "coding" stage.
4. The agent posts progress to `/hooks/progress` and the run log to `/runner/jobs/:id/log`; follow-up requests are marked as ran (`markRan`). Each of these that touches the task row publishes it again.
5. The browser also reads `GET /api/tasks` (on open, after every action, and every 30 s, `POLL_MS` in `apps/web/src/live.ts:4`). That response is the only one that carries `runsOn` (`apps/api/src/routes/admin.ts:898-903`).
6. After each push the card says GitHub; after the next list read it says the machine again. The two sources overwrite each other until the pushes stop.

## Root cause
Where a task runs is not stored on the task. It is worked out per request from open machine jobs: `openRunMachines` (`apps/api/src/machinerun.ts:101`) is called only by `GET /tasks` and the result is added as `runsOn` (`routes/admin.ts:898,903`). A task with no `runsOn` is shown as GitHub: `runsOnLabel` returns `t.runsOn || 'GitHub'` for the coding stage (`apps/web/src/tasks.ts:83`), and `cardChips` does the same (`apps/api/src/status.ts:569-577`).

The live push does not add it. `publishTask` (`repos/tasks.ts:556-563`) sends `getTask(id)` minus the plan, and `grep runsOn apps/api/src/repos/tasks.ts` finds nothing. On the web side `useLive` calls `upsertTask`, which replaces the whole row with the pushed one (`apps/web/src/App.tsx:2261-2263`, `live.ts:119-121`). So the machine name (and the other list-only fields `fastView` adds, and `sketch`) is dropped on every push and comes back only on the next `/tasks` read.

A start produces a burst of pushes (steps 1-4 above), each one flips the label to GitHub, and each action, open event or poll flips it back. That is the "several times, then settles" the owner saw: it settles when the pushes stop and the last list read wins. It shows on a follow-up as well as a first run, since both go through the same dispatch and lease path.

Smaller contributors, not needed to explain it:
- Between `state: working` / `runActive` and `queueJob` there is a short window where a coding task has no open job, so a list read in that window also says GitHub. Only the push path explains repeated flips.
- `viewOf` returns `coding` only for a working task with no wait; while `status.waiting` is set the label is not shown at all, which can look like a blink.

Confidence: likely

## Could not confirm
- I did not read live data, Cloud Run logs or the browser's network traffic, so I did not see the actual order of pushes and list reads for task 607's follow-up. One check settles it: open the board with the browser network tab (or the `/api/events` stream) on a new machine run and look for `task` events without `runsOn` followed by `/api/tasks` responses with it. A unit test that feeds `upsertTask` a pushed row for a task that had `runsOn` would show the same.
- Whether a second path also flips it (a job released and re-placed by `checkMachines` / `handleLostJob`, `service.ts:4735-4815`) is not ruled in by anything I saw. That would end on GitHub rather than the machine, which does not match what the owner saw, but job history for task 607 would show it.

## Suggested fixes
1. Add the placement to the pushed task (size: small, risk: low, kind: review): in `publishTask`, add `runsOn` (and the other list-only fields) by calling the same code `GET /tasks` uses, so both sources send the same shape.
2. Store the run's place on the task (size: medium, risk: medium, kind: database): write the machine name (or null for GitHub) on the task when a job is queued, and clear it when the run ends, so every reader sees one value instead of recomputing it.
3. Make the web merge, not replace (size: small, risk: low, kind: review): in `upsertTask`, keep fields the push does not carry (`runsOn`, `sketch`, fast-mode fields) from the existing row.
4. Show "Starting…" instead of GitHub while the place is unknown (size: small, risk: low, kind: review): a coding task with no placement and no GitHub run should not default to the GitHub label.
5. Add a test that a pushed task and a listed task for the same machine run have the same `runsOn` (size: small, risk: low, kind: review).

## Ruled out
- Placement flipping the job between machine and GitHub: `place` (`apps/api/src/placement.ts:78`) is deterministic for a machine that is online, and `checkMachines` only moves a queued job when the placement changes; the default capacity is 2 (`schema.sql:1308`), so a single queued job does not make its own machine "busy".
- `reconcileRun` clearing the run: it returns early while the task has an open job (`service.ts:1141`).
- Lease release after restart or missed heartbeats: it would move the run to GitHub for good, not back to the machine.
- `openRunMachines` itself: queued and leased both count (`machinerun.ts:105`), so the list read is steady once the job exists.
