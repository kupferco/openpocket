# Plan: Why finished tasks stay in progress

- Task: #509 (investigation continued in #512)
- Date: 2026-11-24
- Status: cause **not yet confirmed**; no fix chosen or built. No app code, config, workflow or data was changed.

## Round 2 (task #512): what I could reach

The owner asked me to gather the evidence myself with read-only access. I tried, and could not reach production.

| Needed | Result |
|---|---|
| Cloud Run request logs (`/hooks/run`, `/hooks/progress`) | `gcloud auth list`: "No credentialed accounts". `GOOGLE_APPLICATION_CREDENTIALS` is set but empty. **Missing: a read-only service account key (role `roles/logging.viewer`) or a logged-in `gcloud`.** |
| Cloud Run service settings (CPU throttling, min instances) and Scheduler jobs | Same. **Missing: `roles/run.viewer` and `roles/cloudscheduler.viewer`.** The repo only shows intent: `scripts/deploy.sh` sets `--min-instances 0` and no `--no-cpu-throttling`; nothing in the repo calls `POST /hooks/jobs`. |
| Task 507 rows (`tasks`, `task_transitions`, `task_event_log`, `jobs`) | No `DATABASE_URL`, no `.env`. **Missing: a read-only Postgres URL (Neon role with SELECT only) for production.** |
| "Tell OpenPocket" step output | Readable via GitHub: run 45460078494 of kupferco/openblah. Step is green, last line `{"ok":true}`. |
| Other tasks, other projects | Needs the database. Not done. |

So Q1 and Q2 stay open for exactly those three accesses. Everything in the previous round's evidence level still holds.

## Confirmed so far

- #507's report reached production: `/hooks/run` returned 200, and the PR was opened 1 s into the step (18:33:52). The completion callback is **not** what broke for #507.
- The step uses `curl -fsS`, so a non-2xx would show it red. It has no retry and no timeout.
- The board shows stored state. Only a `refresh` (webhook, sweep, or `task_status`) reads GitHub again.
- All safety nets (`checkStuck`, stale checks, stuck runs, archive, train) are steps of one in-process sweep timer. Production runs with min instances 0 and default CPU throttling, with no external caller of `/hooks/jobs` in the repo.

## Hypotheses still open (ranked, each with the check that settles it)

1. **The sweep does not run when nobody is using the app** (instance scaled to zero or CPU throttled). Settled by: `jobs` row `periodic:sweep.tasks` (`run_at`, `locked_until`), log gaps in `sweep` lines between 18:34 and 20:44, service YAML.
2. **No webhook from the app repo to OpenPocket**, so nothing triggers `refresh` after the PR opens. Settled by: `task_event_log` rows for 507 after 18:33:58 (`workflow_run`, `check_suite`, `pull_request`).
3. **`refresh` overwrote `pr_open` with `working`** in the ~11 s the run was still `in_progress` on GitHub. Settled by: `task_transitions` for 507 (a `pr_open -> working` a few seconds after the PR). On its own it heals at the next refresh, so it only explains a long stay together with 1 or 2.

One query on `task_event_log` and `task_transitions` separates 1/2 from 3.

## Fix options (none chosen)

The owner's constraints: a per-minute Cloud Scheduler job keeps the instance awake about as much as always-on would, and he does not want an always-on instance. Options ordered with that in mind:

| Option | Cost | Trade-off |
|---|---|---|
| A. Event-driven checks: make sure every app repo has the webhook/App events (`workflow_run`, `check_suite`, `pull_request`) and verify it at onboarding/re-sync | none | Each event wakes the instance for one request, which is when the work is needed. Does not help if GitHub never sends, so needs a health line in the Checklist. |
| B. Wake only when something is pending: schedule a single delayed Cloud Tasks / Scheduler call when a task enters `pr_open` with checks running (e.g. +2 min, +10 min), instead of every minute | cents | Instance runs only while a task waits. Needs a small new component; one-shot timers, not a poll. |
| C. Let the workflow do the waiting: after opening the PR, a short step (or the PR's own checks workflow) calls `/hooks/run` or a `/hooks/refresh` again when checks finish | none | Uses GitHub minutes already being spent; only works for events GitHub runs workflows for. Template change reaches apps without a re-sync. |
| D. Retry and time-limit the report curl (`--retry 5 --retry-all-errors --max-time 30`) | none | Covers lost reports only; not #507. |
| E. Compare-and-set `refresh` writes, never `working` for a task with a PR and no active run | none | Fixes hypothesis 3 only. Then consider `transitions_enforce` after reviewing `lifecycle_bugs`. |
| F. Per-minute Cloud Scheduler on `/hooks/jobs` | about as much as always-on (owner's view) | Simple; rejected for now by the owner's note. |
| G. `--min-instances 1` with CPU always on | monthly cost, breaks the min-instances-0 cost guard | Simplest and fastest; owner prefers not. |
| H. Show the age of the last GitHub read on the card and put `pr_open` + `checks=running` > 10 min into the stuck net, with an optional push (Q5) | none | Makes it visible and bounded, but still needs something to run the net (A/B/C). |

Likely shape if hypothesis 1 or 2 is confirmed: A + B (or C), plus E and H, and D as cheap hygiene. Decision waits for the evidence.

## Suggested next tasks

1. Get the three read-only accesses above (owner), or run these queries and paste the output: `select state, checks, preview_deploy, run_active, updated_at from tasks where project_number or id = 507`; `select * from task_transitions where task_id=507 order by at`; `select type, handled_at, result, created_at from task_event_log where task_id=507 order by created_at`; `select * from jobs where key='periodic:sweep.tasks'`.
2. Revise this plan with the result and pick the fix.

## Open questions
### Q1. Can you give me the Cloud Run logs and the task 507 database rows?
Context: I have no gcloud account, no production database URL.
Assumed: Give a read-only Cloud Logging key and a read-only Neon role, or paste the queries' output above.
Type: technical

### Q2. How long did other tasks stay In progress?
Context: needs the database (query: `tasks` with `state in ('pr_open','preview_ready')`, checks or preview still running, `updated_at` older than 10 minutes, per project).
Assumed: Answered by the same read-only access as Q1.
Type: technical

### Q3–Q7. Scheduler, always-on, notification, report retry, enforcement
Decided after the cause is confirmed (owner's answers, previous round). Owner notes: per-minute scheduler costs about the same as always-on; no always-on instance.

## Findings (task 507, 2026-11-24, from Cloud Run logs)

Timeline: GitHub webhook 20:49:18 (replied 202); the workflow's final progress callback 20:51:19 (replied 202); nothing about 507 logged afterwards. Several "truncated response body" warnings. Cloud Run (min-instances 0, CPU throttled after the response) stalls anything still running once the reply is sent, so the task stayed "In progress" until something woke the instance (the owner opening the board).

What the code did after replying, found in task #515:
- `githubwebhookwire.ts` `poke` started the durable job runner without awaiting it (`pokeJobs`), after the handler had finished; any job made due by the event (preview database, installation work) ran on a throttled CPU.
- A preview-failure report scheduled a second `reconcileChecks` 30 s later with `setTimeout`; on a sleeping instance it never ran.
- The routes used 202 ("accepted") for the progress hook and the webhook, which describes this shape; the state writes themselves (`record`, `events.add`) were already awaited.
- History: the 202 replies come from the webhook receiver (5dffba5, 2026-11-21, #429 T12) and the progress hook (0dbe952, 2026-11-20); `pokeJobs` as fire-and-forget arrived with the receiver. No commit moved the main state writes behind the reply, so the confirmed gap is the background poke and timer, plus the throttling that makes them stall.

Fix (#515): every hook handler finishes its work before the response and replies 200; `poke` is awaited; the 30 s timer is gone (the stale-checks sweep, `reconcileStaleChecks`, reads it again). The workflow's "Tell OpenPocket" step has `timeout-minutes: 10` and curl `--max-time 120` with 3 retries. CPU-always-allocated and a scheduler ping were deliberately not used.
