# Diagnosis: Why null number error

- Task: #629
- Title: Why null number error
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=629

## Summary
The error comes from `refresh` in `apps/api/src/service.ts` (the `pr_open` summary line, `pr!.number`): when the task is stored as `pr_open` but GitHub's PR lookup returns null on that call, the code reads `.number` of null. The lookup returns null on any non-200 answer from GitHub (rate limit, 5xx, timeout-shaped errors), so it is a transient GitHub-read failure turned into a crash; I am fairly sure of the code path but could not see the server logs to prove which GitHub status it got.

## Timeline
- 2026-11-06: `findPull` and the `pr!.number` summary line both exist from the first version (commit `e17fc7e7`). Neither changed since.
- 2026-11-28: `findPull` last touched by #582 (`039d15e0`); it still returns null for every non-200 status (`github.ts:114-122`).
- 2026-11-29 (afternoon): task_status, approve and merge-findings on #612 (PR 336), #627 (PR 335), #628 (PR 337) throw. `gh pr list` shows all three PRs OPEN, so the PRs exist.
- 2026-11-29 11:33 UTC: the latest #612 Preview run failed (run 46257847241), and several runs were in flight at once (#598 deploy to prod, #626 preview), i.e. heavy GitHub traffic from OpenPocket's token around that time. Source: `gh run list`.

## Root cause
1. `github.findPull(repo, branch)` (non-strict, `github.ts:114`) does `const pr = status === 200 ? body[0] : undefined; if (!pr) return null;`. A 403/429 (rate limit or abuse limit), 5xx or 401 is therefore the same as "no PR".
2. `refresh` calls it in the `Promise.all` at `service.ts:1358` and keeps `state = task.state`. For a task stored as `pr_open`, no branch sets `state` away from `pr_open` when `pr` is null (`service.ts:1395-1404` only change state when `pr` is present or a run ended).
3. The summary switch then hits `case 'pr_open'` and runs `` `Pull request #${pr!.number} ...` `` (`service.ts:1546`). `pr` is null, so: "Cannot read properties of null (reading 'number')".
4. `task_status`, the deploy/approve path (`readyToDeploy` reads status through `refresh`) and the diagnosis merge path all go through `refresh`, which matches all three symptoms. All three tasks are `pr_open` with a stored PR number, so they are exactly the shape that crashes. The "link between task and PR" is intact (`task.prNumber` is set), and the code even has a safer lookup, `findTaskPull` (strict, falls back to the stored number), that `refresh` does not use.
5. Why those three and why in the afternoon: those are the newest open PRs, rechecked most often by the sweep and web/MCP calls; a short burst of GitHub errors (secondary rate limit from many parallel reads per task: PR, checks, files, conflicts) hits whichever tasks are being read at that moment. It should clear on its own once GitHub answers.
6. Other tasks: any `pr_open` task (or one with a stored PR) hit by the same GitHub failure crashes the same way; it is not specific to these three or to any project. Other `pr!`/`pr.number` uses after `findPull` mostly guard for null (`service.ts:3756`, `3779`, `3966`), so `refresh` is the main exposure.

Confidence: likely

## Could not confirm
- The actual GitHub status returned to the server (403, 429, 5xx or timeout). Check: Cloud Run logs for the `viber` service around the failures, `scripts/diag-logs.sh cloudrun logs --project <project> --service viber --region <region> --severity ERROR --since 6h` (I had no project/region here), looking for the stack frame at `service.ts` `refresh` and GitHub 403/429.
- Whether it is still failing now: calling `task_status` on #612 again would show it. A repeat failure would point to a persistent cause (for example an unreadable repo or a bad token scope) rather than a burst.
- The GitHub Actions budget being near its limit: it does not affect PR reads (REST core limit is separate; this runner's token showed 4865 of 5000 left), and the usage-limit code pauses new runs, it does not touch `findPull`. Not the cause as far as I can tell.

## Suggested fixes
1. Use the strict lookup in `refresh` (size: small, risk: low, kind: review): replace `github.findPull` at `service.ts:1358` with `findTaskPull`, and on a thrown error keep the stored state and say "Could not read GitHub just now".
2. Never assert `pr!` in the summary (size: small, risk: low, kind: review): in `case 'pr_open'` use `task.prNumber` when `pr` is null.
3. Make `findPull` return a distinct "unknown" instead of null for non-200/non-404 answers (size: medium, risk: medium, kind: review): so callers cannot read an API error as "no PR"; audit the other callers (`service.ts:1866, 2801, 3315, 3503, 3801, 4010`).
4. Add a test (size: small, risk: low, kind: review): a `pr_open` task with `findPull` returning null must not throw in `refresh`.
5. Log GitHub status and rate-limit headers in `rawGh` on non-2xx (size: small, risk: low, kind: review): so the next occurrence is visible; consider backoff on 403/429 and fewer parallel reads per task.

## Ruled out
- Missing link between task and PR: PRs 335, 336, 337 exist and are open, and their tasks hold the PR numbers.
- New/unknown PR: they are not new relative to the board listing; the board shows them.
- Stale cache: `findPull` has no cache.
- GitHub Actions budget: unrelated to PR reads (see above).
- `git log` for `service.ts`/`github.ts` shows no recent change to the affected lines, so no new regression; the bug is latent and triggered by GitHub read failures.
