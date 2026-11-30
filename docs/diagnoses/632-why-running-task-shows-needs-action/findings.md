# Diagnosis: Why running task shows Needs action

- Task: #632
- Title: Why running task shows Needs action
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=632

## Summary
The board and `list_tasks` group a task only from the stored `tasks.run_active` flag and `state`; a follow-up that runs on an owner machine is "running" only because an open `runner_jobs` row exists, and nothing puts `run_active` back to true from that job, so any write that leaves the flag false makes the card fall into Needs action while `task_status` (which reads the open job live) still says Working. I am sure of this gap in the code, but I could not see task 631's data or logs, so which write cleared the flag in this case is a guess.

## Timeline
No live data or logs were readable (see Could not confirm), so this is the code path, not a replay of task 631.

- Round 1 finishes: the report goes through `runFinished` (`apps/api/src/service.ts:1762`), which sets `runActive: false`; the task is `pr_open` / `preview_ready`, which the board shows as Needs action "Ready to review". That is correct at that moment.
- The toggle follow-up is queued behind the run (`queueRequest`, `repos/tasks.ts:1103`, only while `run_active`), then `startQueued` -> `runFollowups` sets `state: 'queued', runActive: true` (`service.ts:926-930`) and `dispatchClaudeActions` queues a `runner_jobs` row for the owner's machine (`service.ts:4725`-ish block "placed.kind === 'machine'", only `waitReason`, `runUrl`, `lastNote` written).
- The machine leases the job: `GET /runner/next` calls `machineRunStarted` (`routes/runner.ts:105`, `service.ts:4761`), which writes `runActive: true` and `state: 'working'`. After this the row is correct and the card is In progress.
- Later (cause not seen): the row has `run_active = false` while the job is still open. The board then reads Needs action. Commits for the neighbouring fix: #621 findings `b379d655`, #622 fix `1b30aa0b` / `329510f0` (checks only, not this flag).

## Follow-up (round 2): which write cleared the flag on task 631?

Short answer: **suspect 1 (the cancelled CI run) was not it; suspect 2 (a late round-1 report) is the only suspect the code allows, but it is unproven because task 631's transition history could not be read.** I did not call the live task tools: this session is read-only and the brief says not to read live data, so `task_transitions` and `task_event_log` for 631 were not read.

What GitHub shows (PR runs of `feat/deploy-after-merged-in-mcp`, `gh run list`, UTC; the owner's 16:23 times are the same clock):
- Run 46283741500 (Deploy, `check` job) started 16:23:28/16:23:30, ended 16:24:56 `cancelled`. Cancelled step: `Run npm test`; `Targeted tests (in-between round)` is `skipped` after it. This is the "operation was canceled" run: a newer push superseded it.
- Runs 46283743382 and 46283747559 (16:23:29, 16:23:32) `skipped`; 46283851835 (16:24:39) `cancelled`; 46283856727 (16:24:43) `check` `failure` at 16:24:58 (its job log from 16:27 is only cleanup lines, no failing step could be read); 46284665864 (16:33:19) `cancelled`; 46284794039 (16:34:41) `success`, 7m46s.

Suspect 1, cancelled CI run read as a failure: ruled out as the writer of the "running" flag.
- Checks only write `tasks.checks` / `checks_detail` / `failure` (`service.ts` `refresh`, `reconcileChecks`). Every write of `runActive: false` in `service.ts` is on a coding-run path (list: lines 337, 382, 387, 398, 962, 1077, 1165, 1732, 1765, 3316, 3949, 3964, 4927, 4948, 4965, 4985); none is on a CI path. A cancelled check cannot clear it.
- The owner saw "Ready to review". With `runActive` false, `status.ts:333-338` turns a failed or cancelled check into "Checks failing" / "Cancelled with no newer deploy, re-run it" (Needs action, but a different line) before it can say Ready. "Ready to review" means `checks` was passed or unset when the card was read, so the card was not showing a checks failure.
- A cancelled run with a newer push is also not a failure for a preview: `previewDeploy` `cancelled` with a newer run is left alone (`service.ts:3787`).

Suspect 2, late round-1 report: consistent, not proven.
- Round 1's report goes through `runFinished` (`service.ts:1757-1786`), which writes `runActive: false` (line 1765) and, as its last line, `startQueued` starts the queued follow-up. The queued follow-up was submitted at 16:23:14, round 1 ended 16:23:24 and round 2 was leased at 16:23:30: this is exactly that sequence, in one call, and ends with `machineRunStarted` setting `runActive: true`. That path is healthy.
- It goes wrong only if `runFinished` for round 1 runs a second time after 16:23:30 (a retried or slow-answered report; no dedupe key for run reports, `routes/runner.ts:117-124`, `repos/taskevents.ts`), or if `reconcileRun` / `checkMachines` writes `runActive: false` in the gap before the job exists (`service.ts:926` vs `:947`, `:1165`). Either leaves `runActive` false with `state` `pr_open`/`preview_ready` and an open job, which is "Ready to review" in Needs action while `task_status` still reads the job as Working. That matches the symptom; the timestamps alone cannot tell which of the three it was.
- The ordering 16:23:24 (end) -> 16:23:30 (lease) alone does not make the flag clear: the clear has to happen after 16:23:30, which needs a second writer. I found no other writer that fits except those above.

Verdict: not suspect 1; most likely a second clear from the round-1 path (suspect 2 or the gap in `runFollowups`), with the exact write unconfirmed. The fixes below are unchanged; fix 3 and fix 2 cover both variants.

The one check that settles it: read 631's `task_transitions` / `task_event_log` between 16:23:24 and 16:25:00 and look for the entry that sets `run_active` false after the lease at 16:23:30: a second `agent.finished` / `/hooks/run` row with round 1's run URL (suspect 2), a `reconcileRun` "run cleared" or `machine.lost` row (the gap), or a checks row (suspect 1).

## Root cause
Two different sources of truth for "is it running".

1. **Grouping reads only the stored row.** `taskStatus` -> `statusOf` (`apps/api/src/status.ts:233`) says `working` only when `t.runActive` is true and the state is one of `queued/working/pr_open/preview_ready/failed/no_changes/prod_skipped`. `groupOf` (`apps/api/src/taskgroups.ts:31`) and the web `viewOf` (`apps/web/src/tasks.ts:63`) then map `working` (no `waiting`) to In progress; every other key, including `ready`, `nopreview` and `blocked`, falls to `default: return 'needs_action'`. Queued follow-ups (`followups`) and the open machine job are not inputs. With `run_active = false` and state `pr_open` / `preview_ready` the card is "Ready to review" / "Review and approve" (`status.ts` `ready`, web `statusDetail`), exactly what was seen. With `run_active = false` and state `working` it is `blocked` ("The run ended without a result", `status.ts:318-320`), also Needs action.
2. **`task_status` reads the live job and the state.** `refresh` asks `openMachineRun` when the row says `runActive` or state `queued/working` and turns the job into a run (`service.ts:1355-1359`, `machineAsRun`); its sentence ("Claude has been working...") and the MCP live block key on `state === 'working'` (`mcp.ts:1056`, `service.ts:1520`). `taskProgress` does the same (`taskprogress.ts:42-48`). So it can say Working while `run_active` is false.
3. **Nothing re-asserts the flag from the job.** `refresh` writes `state` from the machine run (`service.ts:1405-1420`) but never `runActive`. `reconcileRun` only ever clears it, and is skipped while a job is open (`service.ts:1159`, `hasOpenJob`: `queued`/`leased`). `checkMachines` and `handleLostJob` only act on queued or released jobs. The only writes that set it true are the start of a dispatch (`launch`, `runFollowups`, "Run again", a move to the next machine) and `machineRunStarted` at lease time. So a flag cleared after the lease is never repaired until the job ends.
4. **Ways the flag can be false with a job open** (all are plain writes of `runActive: false` while a newer job exists; I read them but could not tell which happened):
   - A second report of the earlier round after the follow-up started. `/hooks/run` events from a workflow callback have no dedupe key (`repos/taskevents.ts`, only GitHub delivery ids are deduped), the machine route marks a job done only after the handler answers (`routes/runner.ts:117-124`), and `runFinished` is long (GitHub reads, effort, `startQueued`), so an agent retry or a slow answer could run `runFinished` twice. The second run writes `runActive: false` (`service.ts:1762`) and `applyReport` puts the state back to open PR.
   - The 45-second grace check in `reconcileRun` (`runstate.ts`) in the short gap with no open job: `checkMachines` cancels a waiting job and creates the next one (`service.ts:4818-4819`), and `runFollowups` sets the flag several awaits (a GitHub label call) before the job is queued (`service.ts:926` vs `947`). Round 1's run is found as finished and the task's `updatedAt` can already be older than 45 s after a machine wait (`RUN_GRACE_MS`).
   - A released earlier job (`handleLostJob`, `plan.action === 'pause'`, `service.ts:4859`) when the new job is not yet created.
5. **Relation to #621 / #622.** Same family, different field. #621 was `checks` stored on the row while `task_status` re-read GitHub; #622 fixed the writers of `checks` and widened that safety net. It did not touch `run_active`, the grouping, or any net for the run flag, so it does not cover this.

Confidence: likely

## Could not confirm
- Which write cleared `run_active` for task 631. One check: read `task_transitions` and `task_event_log` for task 631 around the start of the toggle follow-up (a second `agent.finished`, a `reconcileRun` result "run cleared", or `machine.lost`), plus the job's row in `runner_jobs` (status, `created_at`, `started_at`).
- Whether round 1 of 631 ran on GitHub or on the machine, so which of the races in 4 applies. One check: the first round's `task_rounds.run_url` (a `/run-log?` link means machine).
- Cloud Run logs and GitHub runs for the window were not read: no project, region or token for them in this session, and live data is out of scope. One check: `scripts/diag-logs.sh cloudrun logs --project <p> --region <r> --service viber --since 3h` for `task 631`.

## Suggested fixes
1. Make grouping read the open job (size: small, risk: low, kind: review): in `taskStatus` treat "an open machine job, or state queued/working with queued follow-ups" as running, by passing a `jobOpen` input from the list query (one `EXISTS` on `runner_jobs`), so the card cannot sit in Needs action while a run exists.
2. Repair `run_active` in `refresh` (size: small, risk: low, kind: review): when `openMachineRun` finds a job, write `runActive: true` (and `state: 'working'`), mirroring `machineRunStarted`.
3. Make `runFinished` idempotent per run (size: medium, risk: medium, kind: review): ignore a report whose `runUrl` is not the task's current run, or whose job is already done, so a late or repeated report never clears a newer run.
4. Close the gap in `runFollowups` / `checkMachines` (size: small, risk: low, kind: review): create the job before writing `runActive`, or make `reconcileRun` skip when `updatedAt` or a pending dispatch is recent regardless of the grace window.
5. Sweep net for the flag (size: small, risk: low, kind: review): like `reconcileChecks`, a 1-minute pass that sets `run_active` for tasks with an open job and clears it for tasks with none and a finished run.
6. Test for the contract (size: small, risk: low, kind: review): a test that every state `task_status` calls Working (`state === 'working'` or an open job) lands in `groupOf` `in_progress`.

## Ruled out
- `groupOf` / `viewOf` disagreeing: both send `working` to In progress and everything else to Needs action; the board and `list_tasks` use the same status, so they fail together.
- `machineRunStarted`: it sets `runActive: true` and `state: 'working'` correctly at lease time (`service.ts:4761-4771`).
- `reconcileRun` clearing a machine run: it returns early while a job is `queued` or `leased` (`service.ts:1159`), and `list_tasks` only calls it for rows that are still active.
- Stuck or archived handling: a stuck task shows "Stuck: ...", not "Ready to review"; archiving is blocked while a run or follow-up exists (`archiveBlocker`).
- Queued follow-ups as a cause: they only exist while `run_active` (`repos/tasks.ts:1103`) and are consumed by `startQueued`.
