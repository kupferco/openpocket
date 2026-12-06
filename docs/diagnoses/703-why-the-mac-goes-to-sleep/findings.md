# Diagnosis: Why the Mac goes to sleep

- Task: OP-665
- Title: Why the Mac goes to sleep
- Date: 2026-12-03
- Link: /?task=OP-665

## Summary
The agent only asks macOS to stay awake while a job runs (or when "Keep available" is on), and the way it asks (`caffeinate -i -m -s`) cannot stop a MacBook Air sleeping on battery or with the lid closed; once asleep, the agent has no way to wake itself and its network calls have no timeout. I am fairly sure of the mechanism from the code (likely), but I could not see the Mac's own power log or this week's run logs, so I have not confirmed which trigger hit the owner most.

## Timeline
- 2026-10 to 12 (git history of `apps/agent`): #532 added "released after a restart", #551 to #553 preview host, #679 local Postgres, #693 retry lost runs (`1fbcca4`) and push left-behind commits. Each handled the effect of sleep (lost run, restart), none the cause.
- Run history and Actions history for this week: not read (see Could not confirm).

## Root cause
Several causes stack. Ranked:

1. **Keep-awake does not cover how a MacBook Air actually sleeps.** `syncAwake()` (`apps/agent/openpocket-agent.mjs`, ~lines 962-981) starts `caffeinate -i -m -s`. `-i` stops idle sleep only. `-s` (system sleep) works only on AC power, and neither flag stops sleep from closing the lid (docs/machines.md line 32 says so too). On battery, or lid closed without an external display, the Mac sleeps in the middle of a run. A Mac Air is exactly this case.
2. **Off by default, and only held once a job exists.** `keepAvailable` defaults to false (constructor, `settings`). Without it the Mac sleeps whenever idle, and a job dispatched while asleep waits 1 minute, then moves (SILENT_MS 60 s in `machinerelease.ts`). The hold starts in `runJob` only after the lease was taken (`this.syncAwake()` right after `jobs.set`), so the Mac can go to sleep during the lease handoff, the clone or the first `npm ci`/`cp node_modules`.
3. **Nothing in the agent is time-bounded after wake.** `Api.call` uses `fetch` with no `AbortSignal` or timeout (line ~335). The pull loop awaits `/next` (a 25 s long poll) and the heartbeat awaits `/heartbeat`. After a sleep the TCP connection is dead; the call can hang until the OS or undici gives up (minutes), during which the agent takes no jobs and sends no heartbeats (`setInterval` beats pile up). Meanwhile the server has already released the lease after 60 s of silence. On the first renew after wake the answer is 409 and the run aborts ("the lease is gone"), or the server has already moved it to another machine, so the same task can run twice (ghost run and new run).
4. **Aborting a run kills only the top process.** `runClaude` spawns `claude` with `signal` (not `detached`, no process-group kill, line ~1434); abort sends SIGTERM to `claude` only. Its `bash`, `npm test`, `node` children keep running ("ghost runs"), keep CPU and the awake hold busy, and `stop_task` cannot reach them. Preview slots do use `killTree` (line 695); coding runs do not.
5. **Leftover `caffeinate` after a crash.** `caffeinate` is started without `-w <pid>`. If the agent dies without SIGTERM (crash, `process.exit(1)` on a refused credential, a SIGKILL, KeepAlive restart), `releaseAwake()` never runs and the old `caffeinate` holds the Mac awake forever, while the new agent has no handle to it. This does not cause sleep, but it hides the real settings and burns battery, which can then trigger a low-power sleep.
6. **Load grows with every task.** A coding run's worktree (`~/.openpocket/work/...`, with a full copy of `node_modules` per worktree, `installDeps`) is never removed when the task ends; only preview slots remove theirs (`worktree remove`, line ~893). Disk and copy time grow, and the 15 s heartbeat, 3 s poll idle loop, preview polling and local Postgres add a constant small load. Not a sleep cause by itself.
7. **Install type.** Pairing installs a user LaunchAgent (`installAutostart`) and `install-daemon` a LaunchDaemon; both use `KeepAlive`, which is fine. The LaunchAgent does not run before login (FileVault), so after a reboot nothing runs until the owner logs in.

Confidence: likely

## Could not confirm
- Why the Mac slept at each gap: `pmset -g log` on the Mac (look for "Sleep", "Clamshell Sleep", "Idle Sleep", "Maintenance Sleep" and assertions held by `caffeinate`) next to the run times settles it. No access to the Mac from this session.
- Whether Keep available is on for "the owner's Mac Air" and whether it is on battery: the Machines page card or `pmset -g assertions` while a run is going.
- Gaps in run logs (`~/.openpocket/runs/<job>/run.log`, `agent.log`) and the machine's runs in Actions history: not read; machine runs do not appear in GitHub Actions, and no database access is allowed here. Check: look for a >60 s jump between log timestamps and a `lease` or `409` line right after.
- Leftover processes: `ps aux | grep -E "caffeinate|claude"` on the Mac.

## Suggested fixes
1. Make the awake hold real and owned by the agent (size: medium, risk: low, kind: workflow): take the hold before leasing (when the pull loop starts a job, not after), use `caffeinate -w <agent pid>` so it dies with the agent, kill stale ones at start, and report on the machine card whether it is on AC, lid state and a plain warning "this Mac will sleep when the lid closes or on battery".
2. Make the agent survive sleep (size: medium, risk: medium, kind: workflow): timeouts on every `Api.call` (about 30 s, long poll 35 s), detect a wake (timer drift greater than 30 s) and then re-beat at once, renew the lease, and drop the dead connection; when the lease is lost, stop the whole process group, not only `claude`.
3. Kill process trees and tidy up (size: small, risk: low, kind: workflow): spawn coding sessions `detached` and use the existing `killTree` on abort/stop; remove a coding worktree and its `node_modules` copy a while after the task is Live, Closed or archived, and drop old run folders.
## Ruled out
- The heartbeat interval (15 s) and long poll (25 s) are not high load; the idle loop sleeps 3 s only when at capacity or disabled.
- Run release logic (`machinerelease.ts`, `lostPlan`, #693 retry and push of left-behind commits) is correct for the cases it covers; it reacts to sleep, it does not cause it.
- Plist content (`RunAtLoad`, `KeepAlive`, `HOME`, `PATH`) is fine; LaunchDaemon install is correct for FileVault Macs.
- `pmset displaysleepnow` only turns the display off; it does not sleep the system.

## Related: earlier runs failed to push
Several runs on 2-3 Dec failed at the push step with a 403. The cause was not sleep: the Mac's `gh` was logged in as an account without write access to the repository (`dnkupfer`). The fix was `gh auth switch` to `kupferco`. Suggestion: the agent should check which `gh` account is active before a run and, when a push is denied, say so clearly ("push denied: signed in as <account>, which has no write access") instead of the generic "The push failed".
