# Diagnosis: Why previews not showing on board

- Task: #658
- Title: Why previews not showing on board
- Date: 2026-11-30
- Link: <instance url>/?task=658

## Summary
The preview callback from the app reaches OpenPocket as a single, unauthenticated-by-retry call that can fail silently, and it is sent while its own workflow run is still "in progress", so the checks read inside `previewReady` still say "running" and the card stays on Checking until a later event or the 3-minute sweep corrects it. I confirmed the workflow side with GitHub runs and read the handler code, but could not read the board rows, `webhook_log` or Cloud Run logs, so the exact cause for each stuck task is likely, not confirmed.

## Timeline
- 2026-11-26 10:46:15Z, #522 run 45803766321 (kupferco/pond): "Preview channel (pull requests)" success 10:46:03-10:46:15, "Tell Viber the preview is ready" success 10:46:15-10:46:16 (https://github.com/kupferco/pond/actions/runs/45803766321).
- 2026-11-27 17:46:46Z, #537 run 46044283876: preview success 17:46:29-17:46:46, callback step 17:46:46-17:46:46 (under 1 s; https://github.com/kupferco/pond/actions/runs/46044283876).
- 2026-11-28 10:12:58Z, #574 run 46134013833: preview 10:12:41-10:12:58, callback 10:12:58-10:12:59.
- 2026-11-28 20:05:34Z, #589 run 46184446693: preview 20:05:19-20:05:34, callback 20:05:34-20:05:36. The whole run ended 20:05:39Z, 3 s after the callback.
- 2026-11-26 14:51:43Z, #531 run 45842247477: run failed, preview and callback steps skipped (so no callback was owed for that head; checked, not a loss).
- 2026-11-29 ~18:26: `/hooks/github` delivery reported by the owner as "context deadline exceeded". Not readable from here (see Could not confirm). Since then the route saves the delivery and answers 200 at once (`apps/api/src/routes/githubhook.ts:48-52`, OP #642).
- 2026-11-30: owner sees the board still on Checking while GitHub shows the preview built.

## Root cause
Three facts combine; none is a rejected request.

1. **The callback fires while its run is still running, so the same-call checks read says "running".** The app's step sits inside the `deploy` job, 1-5 s before the run completes (run 46184446693: callback finished 20:05:36, run ended 20:05:39). `previewReady` (`apps/api/src/service.ts:3631-3659`) sets the task to `preview_ready` with the URL and then calls `reconcileChecks` (line 3645) only when the stale in-memory `task.checks` was `running`. `reconcileChecks` reads `GET /actions/runs?head_sha=` (`github.ts:281-285`); `checksValue` (`checkstate.ts:17-19`) returns `running` while any run is pending, and the deploy run itself is pending at that moment. So `checks` stays `running`, and the card stays in Checking (`previewDeploy === 'running'` / `checks === 'running'` checks in `status.ts:~300-390`) even though `previewUrl` is set. Nothing in the receipt path re-reads after the run finishes.
2. **What fixes it afterwards is a second event that is not guaranteed.** The correction comes from the `workflow_run` / `check_suite` webhook (`githubwebhook.ts:71`, handled as `checks.changed` -> `refresh`, `eventhandlers.ts:63-67`) or from the sweep's `reconcileStaleChecks` once "Checks running" is older than 3 min (`checkstate.ts:14`, `service.ts:1295-1311`). If the webhook is delayed, retried (OP #642 retries 10 s / 30 s / 2 min per repo, in order, so one slow delivery holds later ones for that repo), or the repo hook is missing events, the card waits for the sweep, which on Cloud Run only runs while an instance is awake (CLAUDE.md: "the server may sleep"). That matches "often", and "ongoing".
3. **The callback itself is fire-once and silent on failure.** The app's step (`.github/workflows/control-ui.yml:86-102`) does one `curl -fsS --connect-timeout 5 -m 20 ... || echo "::warning::Could not tell Viber the preview is ready."`. There is no retry, a failure only prints a warning and the step still shows green (so the five "succeeded" steps above do not prove OpenPocket received them), and the body has no `sha`. `/hooks/preview` (`routes/hooks.ts:105-122`) is not queued like `/hooks/github`: it awaits `forRepo`, `findByBranch`, `record` (a `task_event_log` insert, then the handler: `github.headSha` call, two updates, `reconcileChecks`, `announce`, i.e. several GitHub and database round trips, `eventintake.ts:33-47`) before replying. On a cold or CPU-throttled Cloud Run instance that can pass the 20 s client limit; curl then gives up, the event row is stored but, if the handler dies midway, "not marked handled" (`eventintake.ts:43`) and nobody redelivers it, because The app's step never retries. The 29 Nov `/hooks/github` timeout was the same shape (await everything before replying) and was fixed for that route only.

Smaller contributor: with no `sha` in the report, `previewReady` takes the PR head at receipt (`service.ts:3634`). If a merge-main commit moved the head after the preview was built, the preview is recorded as built from the new head. For Firebase-kind previews `previewStale` ignores this (`previewrule.ts:96`), so it hides rather than causes a stuck Checking, but it makes a stale preview look current.

Ordering race with `pull_request`: a `pull_request` event arriving first only calls `refresh`, which sees checks running and leaves the URL empty; the callback then sets the URL. Arriving after, it reads the same pending run. In both orders the outcome is decided by when the run's completion is read, which is fact 1 and 2. I found no code path that clears `previewUrl` on a head change.

Not proven for any single task. For the five the app tasks the GitHub side is clean (callback step ran 0-2 s after the preview for each, apart from #531 which had no preview to report); what the board recorded is unreadable here.

Confidence: likely

## Could not confirm
- What the board recorded and when for #589, #574, #522, #537, #531 (state history, `task_rounds`, `preview_url` timestamps): no database access in a diagnosis run. One check: `GET /api/tasks/<id>` or `task_details` for each, comparing `previewUrl` time with the run's end time.
- Whether OpenPocket received each callback: the `task_event_log` rows (type `preview.ready`, `handled_at`, `result`) and `webhook_log` rows for those tasks. One check: query `task_event_log` for the five task ids, and `webhook_log` for `workflow_run` deliveries around each run end (`status`, `attempts`).
- The 29 Nov 18:26 `/hooks/github` timeout and any `/hooks/preview` latency: `scripts/diag-logs.sh cloudrun logs` needs `--project` and `--region`, and the GCP project is not set in this session (`GCP_PROJECT` / config `gcpProject` is not in the repo). One check: run `diag-logs.sh cloudrun logs --project <p> --region <r> --service viber --since 48h` filtered on `/hooks/preview` for latency and 5xx.
- Whether The app's repo webhook has all four events: `check_project_contract` for the app would say.
- The step's real response codes: the "Tell Viber" step logs only the (empty) curl output; the five runs show no `Could not tell Viber` warning in the log, so none of those five failed visibly.

## Suggested fixes
1. Re-read checks after the run ends (size: small, risk: low, kind: review): in `previewReady`, when checks are `running` schedule a delayed `refresh` (like `retryChecksIfNoRun`, 15-30 s) and always call `reconcileChecks` regardless of the stale in-memory value.
2. Reply first on `/hooks/preview` (size: small, risk: low, kind: review): validate, save the event, answer 200, then run the handler in the background, as `/hooks/github` now does.
3. Make The app's callback retry and visible (size: small, risk: low, kind: workflow): `curl --retry 3 --retry-all-errors`, send `sha` (`github.event.pull_request.head.sha`), and fail the step (or post a comment) instead of a warning when it still fails; update the template in `onboard.ts` `hookRules` and re-sync apps.
4. Sweep unhandled `preview.ready` events (size: medium, risk: low, kind: review): a sweep step that re-runs `task_event_log` rows not marked handled.
5. Show the preview while checks run (size: small, risk: low, kind: preview): let the card show the Preview chip and "Preview ready" text when `previewUrl` is set and only the deploy run is pending.

Meanwhile, to force a refresh by hand: use the web card's refresh button, MCP `task_status` (it calls `refresh`), or `rerun_preview` / `rerun_failed_checks` only if the preview truly did not build. Pushing nothing is needed. Re-running The app's "Deploy Preview" job re-sends the callback.

## Ruled out
- The app's callback step is conditional on `steps.preview.outcome == 'success'`, uses `VIBER_URL` / `VIBER_HOOK_SECRET` and the right path `/hooks/preview`; the step ran in all four runs that had a successful preview.
- Payload shape: `{repo, branch, url}` matches `previewBody` (`routes/hooks.ts:103`; `sha` is optional), so a 400 is not expected. The `-f` flag would show 4xx as a warning; none appears in the logs of the four runs.
- Branch lookup: branches in the five PRs are the task branches (`feat/...`) and `findByBranch` is keyed by branch; no mismatch found.
- The 29 Nov timeout on `/hooks/github` is not the cause of the stuck cards on its own: that route is already queued (OP #642); the `/hooks/preview` route was not changed by it.
- #531 (run 45842247477) failed before the preview step; that card is correctly not Ready.
