# Diagnosis: Why board lags failed state

- Task: #621
- Title: Why board lags failed state
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=621

## Summary
The board shows the checks value stored on the task row, and nothing writes that row when the prod train updates a task's branch from main. The old "failed" stays until a webhook-triggered or sweep `refresh` happens to re-read GitHub, while `task_status` re-reads GitHub live, which is why the two disagree. I am fairly sure about the missing write and the missing safety net; I could not see the webhook deliveries to say which of the two lags actually hit task 577.

## Timeline
All times 2026-11-29 UTC, from `gh run view` for branch `feat/fix-toast-on-phones` (task 577).

- 09:57 commit `0f9ba2e` "Merge main into feat/fix-toast-on-phones" becomes the PR head.
- 09:58 Deploy run 46249962734 on `0f9ba2e` succeeds (check job done 10:00:49, preview 10:03:48).
- 10:06 Deploy run 46250683790 starts on the same sha `0f9ba2e` (a second run, event `pull_request`, attempt 1). Its `check` job fails at 10:10:26 (the browser check, ui:check). Run `updated_at` 10:10:27. From here the stored row says checks failed, so the board shows Needs action / "Send back to fix".
- 10:24 commit `48a8a67` "merge main into feat/fix-toast-on-phones" is pushed to the branch. This is the merge OpenPocket does itself (`github.mergeBranch`) when the prod train updates a branch from main.
- 10:24:47 Deploy run 46252192625 starts on `48a8a67`, `check` job in progress at 10:24:55. GitHub now has a newer run for the task, the board still says failed.
- Same time: `task_status` reads GitHub directly (`refresh`) and says Working / checks running, the board (stored row) says Needs action.

I could not see the webhook deliveries, the `task_event_log` rows or the Cloud Run logs for this window (see Could not confirm).

## Root cause
The board and the push stream only carry what is stored on the task row. Checks are written to the row in only three kinds of place, and the prod train is not one of them.

1. **The train updates the branch and never records it.** `batchProcessDeps.updateBranch` (`apps/api/src/service.ts:2901`) merges main into the task branch, and `checks` (`service.ts:2909`) then polls `github.checks` in a loop for up to 15 minutes. Neither writes `tasks.checks`. Compare the other two callers of `syncWithMain`: `deployToStaging` sets `checks: 'running'` right after (`service.ts:2141`) and `checkDeployAfter` does the same (`service.ts:2525`). So after a train update the row keeps the previous result (`failed`, from run 46250683790) for as long as the loop runs, up to 15 minutes.
2. **The safety nets skip this state.** `reconcileChecks` only reads GitHub for `pr_open` / `preview_ready` (`checkstate.ts:22` `mayReadChecks`; a task in `prod_queued` returns `skipped`). `listStaleChecks` only lists tasks whose stored value is `running` (`repos/tasks.ts:1141`). A row that says `failed` is never "stale", so neither net ever re-reads it. Only a full `refresh` corrects it, from a webhook event or the 60 s sweep (`sweep.ts` `SWEEP_EVERY_MS`).
3. **Webhook-driven correction depends on the delivery and on GitHub's read being current.** A new run on the new sha arrives as `workflow_run` / `check_suite` and becomes `checks.changed`, whose handler just calls `refresh` (`eventhandlers.ts:61`, `events.ts` `normaliseGithub`). That works only when the delivery arrives and `actions/runs?head_sha=` already lists the new run (`github.ts` `readChecks`); a read taken just after the push can still return the old sha's data or nothing, and `refresh` then keeps the stored value on a failed read (`checksUnread`, `service.ts:1365`). One missed or early event and nothing re-reads until the next sweep.
4. **The push does not carry GitHub changes.** `publishTask` fires from `updateTask` only (`repos/tasks.ts:561`), in the process that made the write. The hub comment says it outright: with more than one Cloud Run instance "a page only hears its own instance; the web app's 30 s visible-tab polling covers the rest" (`hub.ts:1-4`). So a webhook handled by another instance reaches the browser up to 30 s later, and not at all in a hidden tab (`web/src/live.ts` `useVisiblePoll`). And `/api/stream` is a 404 in multi mode (`routes/admin.ts`, `admin.get('/stream')`), so hosted users only have the poll.
5. **Subscribed events.** The App's documented subscription is `installation`, `installation_repositories`, `pull_request`, `issue_comment`, `check_suite`, `workflow_run`, `github_app_authorization` (`docs/github-app.md:59`). `deployment_status` is handled in code (`githubwebhook.ts:79`) but not listed, `workflow_job` is neither handled (`route()` returns `ignored`) nor listed. For checks the missing events do not matter much: `workflow_run` and `check_suite` carry the start of a new run. They matter for deploy and for job-level progress (a run that is `in_progress` but whose failed job is rerun shows up as `workflow_run` only).

The board's displayed status is a pure function of the stored row (`status.ts`; `activityOf` and `queued_prod` use `t.checks`), and the board list read does not recompute it. So (1) plus (2) is enough to produce exactly what the owner saw, whether or not a webhook was late.

Confidence: likely

## Could not confirm
- Whether GitHub delivered `workflow_run` / `check_suite` for run 46252192625 and what the handler did. One check: read `task_event_log` for task 577 between 10:24 and 10:30 (event type, `result`, handled flag), or GitHub App > Advanced > Recent deliveries for that time. If the events are there and handled with `refreshed`, cause 3 (stale read) is the one; if missing, it is a delivery gap.
- How many Cloud Run instances were up. `scripts/diag-logs.sh cloudrun status` needs `--project` and `--region`, which are not given to this session, so I did not read Cloud Run logs. One check: `scripts/diag-logs.sh cloudrun logs --project <p> --region <r> --service viber --since 2h` filtered on `task 577: checks`.
- Why a second Deploy run started on the same sha at 10:06 (probably the full check the owner's approval started); it does not change the finding.

## Suggested fixes
1. Write the checks state when the train updates a branch (size: small, risk: low, kind: review): in `batchProcessDeps.updateBranch` set `checks: 'running'` when the result is `updated`, and write the result of the wait loop back with `updateTask`, like `deployToStaging` does.
2. One shared "branch was updated by OpenPocket" helper (size: small, risk: low, kind: review): every `syncWithMain` caller (`refresh`, `deployToStaging`, `checkDeployAfter`, train) goes through it, so the row can never keep a result for an older head sha.
3. Store the sha the checks belong to (size: medium, risk: low, kind: database): `tasks.checks_sha`; when it differs from the PR head the board shows "Checking" instead of an old failure, and a `failed` for an old sha is never shown as current.
4. Let the safety net cover stale `failed` (size: small, risk: low, kind: review): `reconcileChecks` and `listStaleChecks` also look at `failed` tasks whose head sha moved, and at `prod_queued` / `waiting_checks` states.
5. Re-read after a push, with a short retry (size: small, risk: low, kind: review): on `checks.changed` for a new sha, if `readChecks` shows no run for the sha yet, schedule one more read after about 20 s instead of keeping the old value.
6. Subscribe and handle `workflow_job` and `deployment_status` (size: small, risk: low, kind: workflow): list them in `docs/github-app.md`, route `workflow_job` to `checks.changed`, and add a test that compares the documented list with the handled names.
7. Share the push across instances (size: medium, risk: medium, kind: review): publish task changes through Postgres `LISTEN/NOTIFY` (or the existing job table) so every instance's SSE clients hear it, and turn the stream on in multi mode filtered per user.
8. Send the task row with a read time (size: small, risk: low, kind: preview): the board shows a quiet "updated Ns ago" and does a one-off refresh of a task whose stored checks are older than a minute while the tab is open.

## Ruled out
- The summariser picks the wrong run: `summarizeRuns` takes the newest run per workflow and event by start time (`github.ts:198`), so run 46252192625 (newer, running) wins over 46250683790 (failed) once it is read on the new sha.
- `agent.run_ended` / the coding workflow: the task workflow runs are excluded from checks (`isNonCheckRun`); the failing run is the app's own Deploy workflow.
- Dedupe of deliveries dropping the new event: `claimDelivery` and the event store key on GitHub's delivery id, a new run has a new id (`githubwebhook.ts`, `eventintake.ts`).
- `refresh` ignoring a `prod_queued` task: it reads checks for any open PR (`service.ts:1360-1440`); the gap is in the nets and the train's writes, not in `refresh` itself.
- A state-machine guard blocking the change: `guardState` only judges `state`, not `checks`.
