# Diagnosis: Per task placement and fallback

- Task: OP-782
- Title: Per task placement and fallback
- Date: 2027-01-02
- Link: /?task=OP-782

## Summary
Placement is decided only by the project's setting. A task or feature has no machine override that the run placer reads, and a machine run that fails while it is running (for example an expired Claude login) is never moved to another machine. I read the code and did not run anything, so I am sure of the code paths and less sure of the exact text the agent prints on a login failure.

## Timeline
- OP #504: placement rules (`placement.ts`), presets `always_github`, `cheapest_first`, `fastest_finish`, asleep choices `wait`, `fall_through`, `wait_then_fall`.
- OP #532 / #693 B: a run whose machine restarted, went silent or lost its lease moves to the next machine, up to 3 tries (`machinerelease.ts` `lostPlan`, `service.ts` `handleLostJob`).
- OP #771: "Run it on GitHub instead" for a queued run whose machine is offline (`service.ts` `runOnGithubInstead`, `dispatchClaudeActions` `onGithub`).
- OP #774: the project's "default machine" is a view over preset and list (`placement.ts` `projectDefault`, `defaultToPlacement`).
- Feature "Runs on" machine (`releases.runs_machine`) was added with the feature screen (`featureapi.ts`).
- 2 Jan 2027, OP-781: the owner's Mac was off and the login had expired (brief; no log source for the run was read, see Could not confirm).

## Root cause
How placement works today:
- `placeRun(projectId, taskId, exclude)` (`machines.ts:391`) reads the project's preset and hand-edited list (`getProjectPlacement`) and calls the pure `place()` (`placement.ts`). The only per-task input it reads is `tasks.asleep_choice` (set by `setTaskAsleep`), which overrides the asleep rule, nothing else.
- The list is the project's `placement_list`, or the preset's: `always_github` = GitHub only; `cheapest_first` = allowed own machines in order, then GitHub; `fastest_finish` = awake free machines (fresh warm slot first), then GitHub, then the busy or away ones. Own machines must have the project in `allowedProjects`.
- Status comes only from the heartbeat age (`machineStatus`): over 60 s = asleep, over 10 min = offline, running >= capacity = busy. A busy machine is skipped. Asleep or offline: `wait` waits forever, `wait_then_fall` waits 60 s (`WAKE_WAIT_MS`, timed from `machine_wait_since`) then goes on, `fall_through` goes on at once. GitHub is used last only when it is on the list (presets always include it; a hand list from "default machine" without fallback does not). If nothing fits, `none` and the start throws the reason.
- While waiting, the run is a queued `runner_jobs` row; the sweep `checkMachines` re-places it each pass and moves it (`moveJob`, new dispatch) when the answer changes.

Questions:
1. Can one task or one feature be placed differently from its project? No, not in effect.
   - Task: the only per-task controls are `asleep_choice` and the one-shot "Run it on GitHub instead" (`onGithub` in `dispatchClaudeActions`, only for a run already waiting on an offline machine, `runOnGithubInstead` looks for a queued job). The next round of the same task goes back to the project's list. There is no "this task on machine X" and no "this task on GitHub from now on".
   - Feature: `releases.runs_machine` is stored and shown (`featureapi.ts:163,176`, `featureextras.ts`) and used for the preview-place choice (`previewplace.ts`), but `service.ts` and `machines.ts` never read it when placing a coding run (grep for `runsMachine`/`runs_machine` finds no use in `dispatchClaudeActions` or `placeRun`). The screen suggests an override that the placer ignores. Only `runs_agent` is read (`featureModel`, the model choice in `dispatchClaudeActions`).
2. Machine offline or asleep: handled, if the list has a next machine. With `cheapest_first` + `wait_then_fall` (the default asleep choice) the run waits a minute and goes to GitHub. With `wait` it waits for ever (card shows "Waiting: <machine> offline" and the manual button). With a hand list without GitHub it ends with `none` and a start error, or the task waits. The owner's case (Mac off, wanted GitHub for one task) works only through the manual button, once, after the task is already queued.
3. Machine fails at auth (expired Claude login): no fallback. The agent spawns Claude Code with the machine's own login (`openpocket-agent.mjs` ~1838) and reports the session's result to `/runner/jobs/:id/result`, which goes through the `/hooks/run` handler (`routes/runner.ts` `viaHook`); `finishJob(...,'done')` then `diagnoseMachineRun`. Outcome `failure` is a normal failed round. `handleLostJob` (the only code that re-places a run) runs only for jobs the machine stopped running (restart, missing, silent, lease), never for a finished run that reported a failure. The agent's only auth-related message is for a missing Claude Code install (`ENOENT`, "then claude login"); I found no detection of an expired login, so the failure text is whatever Claude Code printed, and the task shows a generic failed run (or "Find out what failed").
4. Does a failed machine run fall back by itself? Only a *lost* run does (up to 3 tries, next machine or GitHub, History line "<machine> restarted, run moved to GitHub"). A run that ran and failed never does, whatever the reason (auth, missing tool, disk, machine-specific error). A login failure before the session starts is of the same kind.

Where a choice of model or provider per task fits: model is already resolved in one place, `dispatchClaudeActions` (`modelFor`: feature agent, then machine's model, then project `run_on_opus`), and the provider in `pickCoder` (`task.coder` override, project settings). These are the same shape as the missing machine override (task, then feature, then project), so one "resolve the setting through task, feature, project" helper would serve machine, model and coder. Not designed here.

The structural cause: placement has one level (project) plus special cases (asleep override, one-shot GitHub button, lost-run retry). There is no single place for "the next machine when this one cannot do it", so each failure kind has its own rule or none.

Confidence: confirmed

## Could not confirm
- What exactly OP-781's run printed on the expired login and which round failed at "Finish": no run log was read (no database, and the machine's run log is stored in `runner_jobs.log`, which I may not read). One check: open OP-781's run log from the task and look for the login error line; it settles whether the agent can recognise it by text.
- Whether Claude Code's headless result for an expired login has a stable subtype or message to match: run `claude -p hi` on the Mac with a logged-out session and read the result event.

## Suggested fixes
1. One placement override in three layers (size: medium, risk: low, kind: review): add a nullable machine choice (`machine:<id>` or `github`) to tasks, read it in `placeRun` as task, then feature (`runs_machine`), then project list; the chosen machine goes first and the rest of the project list stays behind it as fallback. Same resolver for model and coder later.
2. Make the feature's "Runs on" real (size: small, risk: low, kind: review): as part of fix 1, read `releases.runs_machine` in `placeRun` so the screen does what it says.
3. One fallback rule for every machine failure (size: medium, risk: medium, kind: review): treat "the run ended in failure before any commit was pushed and the reason is about the machine" (login expired, tool missing, disk, start error) like a lost run: `triedMachines` excluded, next machine or GitHub, counted in the same 3 tries. Decide by one flag the agent sends (`machineProblem: true`), not by matching text in the server.
4. Agent reports machine problems by name (size: small, risk: low, kind: review): the agent checks its Claude login before a run (or maps the known failure) and reports `machineProblem: "Claude login expired on <machine>"` without starting the session; the machine is marked "needs attention" so placement skips it until the owner fixes it (same as asleep).
5. Show the reason, always (size: small, risk: low, kind: preview): every move writes a History round and the card line "Moved to GitHub: <machine> login expired" using the existing `machine` round kind; the task card shows where it runs and why, with a "Back to <machine>" option.
6. Put the one-shot GitHub button on the same override (size: small, risk: low, kind: preview): "Run it on GitHub instead" sets the task override and works at any stage (also Failed), replacing the special `onGithub` flag.

## Ruled out
- Preview-slot placement (`previewplace.ts`) is separate from coding-run placement; it does read the feature machine, which is why the screen seems to work.
- The `asleep` wait itself works as documented (60 s wake wait, then next list entry), with tests in `placement.test.ts`.
- A lost or restarted run does fall back (OP #532/#693 B); that path is fine and can be reused for fix 3.
- Secrets: none were read or written here.
