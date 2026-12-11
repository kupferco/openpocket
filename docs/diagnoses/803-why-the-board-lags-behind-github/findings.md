# Diagnosis: Why the board lags behind GitHub

- Task: OP-764
- Title: Why the board lags behind GitHub
- Date: 2026-12-11
- Link: /?task=OP-764

## Summary
The board never shows GitHub: it shows a row stored in our database, and that row only changes when a webhook or the one-minute sweep happens to read GitHub, and in multi mode the per-repo webhook is dropped by the receiver, so the sweep, which reads every task with one shared token and no cache, is the only thing left. I am confident about the webhook drop and the structure (read from code and its own test); I could not read production logs, so which of the three delay causes hit OP-754 specifically is likely, not confirmed.

## Timeline
Dates from `git log`, the runbook and the brief; no production log was available.

- 2026-12-05: `OpenPocket #754: Clear GitHub Actions run names` is merged (the pull request of the same number, unrelated to the board). Source: `gh pr list`.
- OP #612: onboarding creates a webhook on every project repo ("not through the GitHub App", `apps/api/src/webhooksetup.ts:1`), four events (`contract.ts:120`), signed per project.
- OP #642: deliveries are saved, answered 200 at once, processed later (`routes/githubhook.ts`, `webhookqueuewire.ts`). A 200 is returned whatever the handler later decides.
- About 2026-12-09: switch to multi mode (`docs/switch-day-runbook.md`). Step 12 re-points the repo webhooks and says "spot check one repo's webhook (recent deliveries are 2xx)". A 2xx is also what an ignored delivery gets, so that check cannot see the problem.
- 2026-12-11: OP-754 (feature 84) shows Checking while GitHub shows the run finished (brief). Reload or a nudge fixes it (that path is `POST /tasks/:id/refresh`, `routes/admin.ts:1257`, a live read).

## Root cause

### 1. Where each status is decided today (question 1)
The board list is a pure read of the database: `GET /tasks` says "Reading never waits on GitHub" (`routes/admin.ts:1013`) and maps the stored row through `status.ts`. Nothing is read from GitHub when a page opens (the one exception is the explicit refresh action). The stored row is written by these sources:

| What | Written by | Trigger |
|---|---|---|
| Task checks (`tasks.checks`, `checks_detail`) | `refresh` / `reconcileChecks` (`service.ts:1373`, `:1415`), reading `actions/runs?head_sha=` (`github.ts:340`) | webhook `checks.changed` (`eventhandlers.ts:59`), sweep `tasks` step every 60 s for `pr_open` tasks (`sweep.ts:isDue`), sweep `stale checks` for rows still `running` after 3 min (`checkstate.ts:14`) |
| Task state, PR open/closed | `refresh`, `pr.changed`, `pr.merged` handlers | webhook `pull_request`, the sweep |
| Task merged, Live | `reconcileProd` (`service.ts:3907`), `deployReported` | webhook `workflow_run` on the default branch (`deploy.observed`), the workflow's "Tell OpenPocket" step (`/hooks/deploy`), sweep steps `settle prod`, `prod lock` |
| Feature state, release pull request, prod run | `reconcileFeature` (`reconcilefeatures.ts:80`), `healProdLocks`, `releaseengine` | sweep step `features follow GitHub`, throttled to 60 s (`index.ts:240`), plus engine actions |
| Merge conflict / mergeable | `refresh` (read from the PR) | webhook `pull_request`, the sweep |
| Run flags | `/hooks/run`, `reconcileRun`, sweep `run flags` | workflow callback, `workflow_run` of the task workflow |

The source of truth for a task's **Checking** label is `tasks.checks = 'running'` (stage key `checking`, `web/src/tasks.ts:81`) for a task with an open pull request, or `prod_state = 'checking'` (`status.ts:320`) for a merged one. For a task in a feature, the feature's own `prod_state` shows the same word (`web/src/featurelistrules.ts:140`). What moves a task out of it: a `refresh` that reads the head commit's runs and finds none pending (`checkstate.ts:checksValue`). Triggers for that refresh are the webhook, the 60 s sweep and the 3 min stale-checks net. The page itself never triggers it.

### 2. Why OP-754 stayed on Checking (question 2)
Three independent weaknesses stack. I can prove the first and second from code; the third is a consequence of how the sweep is built.

**A. In multi mode the repo webhook is thrown away.** `onRepoEvent` (`githubwebhook.ts:160-163`) in multi mode requires `p.installation.id` and a project with that `installation_id`; otherwise it returns `ignored: no installation` / `ignored: not a project of this installation`. The webhook OpenPocket creates on each repo (OP #612) is a plain repository webhook: its payloads carry no `installation` object (only GitHub App deliveries do). The test says it on purpose: `githubwebhook.test.ts:84-86` expects a `pull_request` without `installation` to produce no event in multi mode. The receiver still answers 200 (`routes/githubhook.ts:50`) and writes `result = 'ignored: no installation'` to `webhook_log`. So after the switch, for every project:
- events from the repo webhook (the one OP #612 and runbook step 12 maintain) do nothing;
- events reach the board only through the GitHub App webhook, and only for a repo whose project row has `installation_id` set. Runbook step 11 says "Projects keep working through the token until each has an installation", i.e. a project without one has no working webhook path at all;
- the contract check (`contract.ts:131`) judges the hook by event list and last HTTP status, both fine, so nothing warned.
The App's own event list (`docs/github-app-manifest.json`) also lacks `deployment_status` and `workflow_job`, which the receiver handles (`githubwebhook.ts:HANDLED_EVENTS`), and the repo hook asks for `deployment_status` (`contract.ts:120`) but not `workflow_job`. A check or job completing in the middle of a run is therefore never a trigger on either path; only `workflow_run` and `check_suite` are.

**B. A finished run has a second hop that is easy to miss.** Even a delivered `workflow_run` only calls `refresh`, which re-reads `actions/runs?head_sha=` (`github.ts:340`). GitHub's list can still show the run as in progress for a few seconds after the event; the code tries once more later (`retryChecksLater`, `eventhandlers.ts:62`) but gives up if the read is still stale or fails (a failed read keeps the stored value, `service.ts:1386`). Deliveries of one repo are also processed strictly one at a time, and a retrying delivery holds back all later ones of that repo for 10 s, 30 s, 2 min (`webhookqueue.ts:runnable`).

**C. The net under the webhook is slow and shared.** With the webhook gone, the board relies on the sweep: one periodic job (`index.ts:210`) that runs about 25 steps one after another, with the step `tasks` refreshing up to 200 active tasks one by one (`index.ts:219`, each refresh makes several GitHub calls) before `prod lock` and `features follow GitHub` get their turn. The next tick is queued only when the previous one ends (`index.ts:196`), so a long tick stretches the "60 s" interval. All reads use the single instance token `config.githubToken` (`github.ts:44`) with no conditional requests or cache. When GitHub answers 403/429 the code only logs a warning (`github.ts:58`) and returns null, so the stored "Checking" stands without any signal on the board. The board also reaches the browser by a push that only hears its own Cloud Run instance, with a 5 s poll while something is busy (`web/src/live.ts`, `hub.ts`); this adds seconds, not minutes.

### 3. Do the OP-722 / OP-695 reconcile rules cover tasks? (question 3)
No. `featureReconcile` and `reconcileFeatures` (`reconcile.ts`, `reconcilefeatures.ts`) only look at features in `open`/`going_out` and the tasks inside them for one fact: their pull request merged into the feature branch (`task_in_feature`), plus the release pull request and its prod run. They never read a task's own checks, mergeable flag or clash. The task-level rules in `reconcile.ts` that were meant to cover this, `staleWorking` and `needsReconcile` (header says "service.reconcileTask does the reading and writing"), have no caller: `reconcileTask` does not exist and `needsReconcile` is used only by tests (grep over `apps/api/src`). What does cover a task today is a different, older net: `reconcileStaleChecks` (rows with `checks = 'running'` for 3 min, and a few failed cases, `repos/tasks.ts:1204`) and the sweep's `refresh`. Gaps that leave tasks stale:
- clash flags (`overlap`, `overlap_with`) and "merge conflict with main" are recomputed only inside a full `refresh`; no net targets a stored conflict (the earlier "Failed: merge conflicts while GitHub said MERGEABLE" was this);
- a task whose pull request merged into a feature branch, or whose branch was merged by someone else, is corrected only by `healFeatureMergedTasks` every 5 min, and the clash flags of a merged task are never cleared;
- `isDue` reads tasks waiting on a person only every 10 min (`sweep.ts:SLOW_MS`);
- no rule says "the page is open, look now".

### 4. Can GitHub itself be stale? (question 4)
A little, and we add to it. We read REST only (`/actions/runs?head_sha=`, `/pulls`, `/compare`, `/commits`), never GraphQL, never check-runs (the token is a fine-grained one with no Checks permission, `github.ts:337`), and send no `If-None-Match` or caching of our own (`github.ts` has no etag or cache code, only a one-off `tokenUser` cache). GitHub's REST list endpoints are eventually consistent for a few seconds after an event (a run just completed can still read `in_progress`; the combined `mergeable` field is `null` until GitHub computes it, which a reader can mistake for "conflict" or "unknown"). That explains seconds, not the minutes or an hour seen; the larger delays are ours (A and C). The owner's observation that GitHub pages show an old state until reloaded is the same eventual consistency in the browser.

### 5. Poll every second? (question 5)
No, it cannot work:
- Limits: a personal or fine-grained token has 5,000 REST requests per hour; a GitHub App installation token starts at 5,000 per hour and scales up to 12,500 with repos and users, per installation; secondary limits (concurrent requests and about 900 points per minute) also apply. One item polled every second is 3,600 requests an hour: one task would use most of an installation's budget, and a refresh costs several calls (runs, jobs for cancelled runs, PR, files).
- Volume: the sweep already lists up to 200 active tasks and 500 for settle; every project has features too. 200 items at 1 per second is 720,000 calls an hour, 140 times the budget; 1 per minute (today) is already 12,000 calls an hour if each takes 1 call, so today's design is itself near the limit and a likely source of silent 403s (not confirmable here).
- Cost: our server time, Cloud Run CPU while polling, and a rate limit shared with every other GitHub action OpenPocket does (merges, dispatches).
- Conditional requests (ETag, 304) do not count against the primary limit, which helps, but not enough at one second for hundreds of items.

Recommended instead (the owner's second option, made central): **webhook as the trigger, a short targeted read as the guarantee, a manual button as the escape.**
1. Fix the webhook so it is not ignored in multi mode: accept a repo webhook without `installation` by finding the project by repo (the secret check already proves it), keep the installation rule only for App-signed deliveries. Add `workflow_job` and `deployment_status` to the App event list. Make "ignored" visible: the contract check and the Machines/Projects page show deliveries whose result starts with `ignored` for a project that has a task in flight.
2. One central function, `readItem(kind, id)` (a task, a feature, or its release pull request), that reads GitHub for exactly that item and writes the row through the existing `refresh` / `reconcileFeature`, with conditional requests and a 5 s per-item floor. Webhook handlers, the sweep and the API all call it; it is the only place that decides an item's status.
3. When a page or card is open, the web calls it for the shown tasks and features on open and every 5 to 10 s while visible and any item is not final (Checking, going live, conflict, failed), via one batched `POST /api/refresh-visible` that skips items read in the last 5 s. A "Refresh" button on the card and on the board calls the same endpoint (the existing `/tasks/:id/refresh` has no feature version).
4. Keep the sweep as a net but slim: read only items with a pending state, in a separate job from the heavy steps, and a rate-limit guard that stops the sweep early and shows "GitHub is slow, last read hh:mm" on the item instead of silence. Put the age of the last GitHub read on each item (`read_at`), shown when older than a minute.

Cost of the recommendation: a visible page of about 30 items is about 6 calls a minute per open tab after the 5 s floor and ETag hits, orders of magnitude under the polling idea, and the answer is at most 5 to 10 s old only while someone is looking.

Confidence: likely

## Could not confirm
- Whether the finishing events for OP-754's run were delivered, ignored or never sent. No database access and the Cloud Run project and region were not given to this session (`scripts/diag-logs.sh cloudrun logs` needs `--project` and `--region`). One check: read `webhook_log` for the repo around the run's end, looking at `result` (`ignored: no installation` would prove cause A), or GitHub repo Settings, Webhooks, Recent deliveries for that time.
- Whether the project row of OpenPocket's own repo has `installation_id` set (decides whether the App path delivered). One check: the project modal or `SELECT installation_id FROM projects`.
- Whether the instance token hit the rate limit. One check: Cloud Run logs filtered on `GitHub 403` or `rate limit remaining 0` (the warning is `github.ts:58`) around the time, or `GET /rate_limit` with the token.
- How long a sweep tick takes in production. One check: log timestamps of consecutive `sweep step` lines, or add a duration log to `runSteps`.
- The earlier lag on clash flags, "Failed: merge conflicts" and the release pull request sitting unmerged for nearly an hour: mapped by code reading to the same causes (A and C, plus the gaps in section 3), not tested against those specific cases.

## Suggested fixes
1. Accept repo webhooks in multi mode (size: small, risk: low, kind: review): in `githubwebhook.ts` find the project by repo when `installation` is absent and the signature was the per-project one; add `workflow_job` and `deployment_status` to the manifest and `docs/github-app.md`; test that a repo-hook delivery without `installation` reaches the intake.
2. One central read-and-write path with live reconcile for the open page (size: large, risk: medium, kind: review): `readItem` for task, feature and release pull request with conditional requests and a per-item floor; `POST /api/refresh-visible` called on open and every 5 to 10 s while the tab is visible and items are not final; Refresh button on cards and the board; webhook handlers and the sweep go through it; wire or delete the unused `needsReconcile` / `staleWorking`; extend reconcile to clash flags and merge-conflict state; show `read_at` and a "GitHub is slow" state instead of silence on a failed read.
3. Make the safety net honest and visible (size: medium, risk: low, kind: review): split the sweep so task refresh, features and prod lock run as separate jobs; guard on `x-ratelimit-remaining`; contract check and Projects page flag "deliveries ignored" and "no installation"; log sweep duration.

## Ruled out
- The webhook receiver itself: it verifies the signature, saves the delivery and answers 200 first, then processes in order with retries (`routes/githubhook.ts`, `webhookqueue.ts`); a dropped delivery is a handler decision, not a transport loss.
- The OP-722/695 feature reconcile being wrong for features: its rules are pure and tested; it simply does not cover tasks.
- The web page: it polls every 5 s while something is busy and 30 s otherwise (`live.ts`), and the list endpoint is a plain database read, so the browser is not the bottleneck.
- A stale GitHub CDN or our own cache: we add no caching of GitHub reads; delay from GitHub's eventual consistency is seconds.
- Checking vs Going live labels mixing up: `prod_state = 'checking'` is deliberate (OP #612) and shown as Checking for a merged task.
