# Diagnosis: Stale coding status and stuck worktree

- Task: OP-778
- Title: Stale coding status and stuck worktree
- Date: 2026-12-14
- Link: /?task=OP-778

## Summary
The Features table says "Coding" for a failed task because its Status rule counts the task's "Send back to fix" activity as coding, and OP-769's runs keep failing because the machine agent keeps the task's branch checked out in a slot while its dev server runs, so the next run picks a different slot and cannot check the branch out. Both are read straight from the code and fit the symptoms; I could not read the run logs or live rows, so the exact slot numbers and job states are inferred.

## Timeline
- 2026-12-04: `f29f958` (OP #720) adds warm slots to the agent: `~/.openpocket/slots/<repo>/<n>`, one worktree per slot, branch freed only by `cleanSlot` (detach) once the slot is "free" (`apps/agent/openpocket-agent.mjs`, `cleanSlot`, `tidySlots`). The run already starts a dev server in the slot (`void this.startPreview(job.taskId, w.dir)` in `runJob`, from the initial commit).
- 2026-12-09: `25b084c` (OP #791) adds the Features list Status rule with `CODING_ACTIVITY = ['agent','followup','fix']` (`apps/web/src/featurelistrules.ts`).
- 2026-12-14: OP-769 job 629 fails with `git checkout -f <branch>`: branch already used by the worktree at slot 26. Job 637 fails the same way (reported in the brief; run logs not read here).

## Root cause

### 1. Feature table says "Coding", task page says Failed
Both screens read the same task status (`taskStatus` in `apps/api/src/status.ts`): `featureapi.ts` `list` sends each task's `status.key` and `status.activity.key` as `statusTasks`; the web `featureStatus` turns those into the Status text. They only differ in the word they pick.
- A failed run whose cause is the task's own (here the agent's own error text) gets status key `fixing` (`status.ts` ~l.199, `fix(...)`: "Send back to fix"). `activityOf` maps `fixing`, `diagnose` and `redeploy` to the activity key `fix` (`status.ts` l.209), labelled "Send back to fix".
- `featurelistrules.ts` l.113 defines `CODING_ACTIVITY = ['agent', 'followup', 'fix']` and l.143 returns `<ref>: Coding` for any task whose activity is in it. `fix` is not agent work, it is "the owner must send it back". So every failed task of an open feature reads "Coding" with tone `run`, and the owner-must-act branch above it (l.124-134) never fires because it only looks at conflicts, checks, approval, review.
- It "does not catch up" because nothing is stale: the same row gives the same answer on every refresh. The #804 reconcile-on-open also cannot help: `reconcileOnOpen` only reads checks and conflicts (`reconcileopen.ts`), and the state is already `failed`.
- "Where: GitHub": for a non-coding stage the chip falls back to `i.runsOn || 'GitHub'` (`status.ts` `cardChips`, "Every other task still says where its work happens"). Once the machine job is finished there is no open job to name the machine, so it says GitHub, though the run was on the machine. Likely, not read live (see below).
- `featurelistrules.test.ts` has no case for a failed task with status `fixing` and no conflicts or checks, which is why this passed.

### 2. Branch "already used by a worktree" on every run
- A coding run takes a slot (`prepareWorkspace`, `pickTaskSlot`): the task's last slot only if it is not busy, else any free slot, else a new one. `slotBusy` is true while a dev server started for the task is alive (`previews.get(taskId).proc` and state not `down`).
- Every run starts such a server in the slot's folder (`runJob`: `void this.startPreview(job.taskId, w.dir)`). It is only stopped when it exits, or `sweepPreviews` kills it 2 hours after `lastUse`. `lastUse` is set when the server starts and is not updated by the run ending, so a failed run leaves the server alive for up to 2 hours.
- While it lives, the slot is busy: `tidySlots` skips it (`!busy` check), so `cleanSlot` never detaches HEAD and the slot keeps `feat/chain-manager-first-use-feature-clash` checked out (hand-back is the only thing that frees a branch, `cleanSlot` last line, docs/machines.md "Hand-back").
- The follow-up of the same task finds its own slot busy, so `pickTaskSlot` gives it another slot (or a new one). `fillSlot` then runs `git checkout -f <branch>` (l.1654) in that new worktree because the branch exists locally. Git refuses: the branch is checked out in the first slot. Nothing handles this error: `prune` only runs in the other branch (l.1658, branch not local), and no code detaches or removes the other worktree. The run fails in prepare, before the session starts, and the failure itself starts another dev server only if prepare got far enough, so the next retry within 2 hours fails the same way (jobs 629 then 637).
- The slot marker is written with the new task id before `fillSlot` runs (`prepareWorkspace`), so the failed prepare also moves "the slot the task used last" to the slot that could not be filled, and a later run is steered there, while the real owner of the branch is the other slot.

Confidence: likely

## Could not confirm
- The run logs of jobs 629 and 637 and the state of the runner job rows: no log source or database access in this session. One check: open the run log of job 637 and `git -C ~/.openpocket/mirrors/<repo>.git worktree list` on the machine; it should list the branch against slot 26 with a live dev server process in that folder.
- Why the Where column says GitHub for OP-769 (fallback above vs. a real GitHub dispatch). One check: `runsOn` of the task in the `/tasks` reply after the failed job.
- That the status key of OP-769 is `fixing` rather than another failed key. One check: `task_status` for OP-769 shows "Send back to fix".

## Suggested fixes
1. One rule for what the Status column calls running (size: small, risk: low, kind: preview): decide "Coding" from the task's agent being active (`status.key === 'working'` and activity agent/followup), never from `fix`; send `fixing`, `diagnose`, `redeploy` and `manual` to the owner-must-act branch with the task's own status line ("OP-769: Send back to fix"); add the failing case to `featurelistrules.test.ts`.
2. Make the branch the unit, not the slot (size: medium, risk: low, kind: workflow): in `fillSlot`, before checking the branch out, ask `git worktree list --porcelain` for any worktree that has it; if it is another idle slot, detach it, and if it is a busy one take that slot instead (a task's runs never overlap). One rule covers first runs, follow-ups and crashed runs.
3. A run owns its dev server (size: small, risk: low, kind: workflow): stop the dev server when the run ends (or detach it from the slot by copying nothing and serving previews only from the preview host), so `slotBusy` means "a run is in it", and update `lastUse` on use. Removes the 2 hour window and the busy-slot drift.
4. Pick by branch (size: small, risk: low, kind: workflow): `pickTaskSlot` prefers the slot that has the branch checked out, busy or not, then the task's last slot, then a free one; write the slot marker only after `fillSlot` succeeds.
5. Say where it ran (size: small, risk: low, kind: preview): keep the machine name on the task's last round so Where does not fall back to GitHub after the job is done.

## Ruled out
- Stale cache or missed refresh on the Features list: the list reads the same task rows as the task page; the wrong word is chosen by the rule, so a refresh gives the same text.
- `staleWorking` / `isRunning` (open job, `run_active`) as the cause: they only make a task `working`; a failed task with no open job is not `working`.
- Machine job release (`handleLostJobs`) and lease renewal: the failures happen in prepare, before any lease problem.
- Eviction (`chooseSlotEvictions`, `removeSlot`): it removes only free slots by age, count and disk, and would have freed the branch; it never touches a busy slot.
