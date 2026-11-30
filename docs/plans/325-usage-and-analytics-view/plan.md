# Usage and analytics view

Planning task #325. No code in this round. Reporting (monthly summary, tasks completed) is

Status: all 12 open questions are answered below. The work became tasks #341-#345.
backlog task #324; this plan covers usage and cost only and leaves the rest to it (see "Boundary").

## Goal

You see how much the coding agents consume, per task, per project, per day and month, so there is
no surprise bill. At a glance, every task that says "in progress" also says whether an agent is
actually working (and burning usage) or only waiting.

## What exists already

- Every coding run is `claude-code-action` in the app's GitHub Actions, on the owner's Claude
  subscription (OAuth token), not an API key. There is no per-token bill for those runs; the limit
  is the subscription's own usage window.
- The workflow already reads the session's `result` event for the focused conflict-resolution step
  (`onboard.ts`, `aitokens`: input, output, cache tokens) and reports it as `aiTokens`. The same
  `result` event also carries `total_cost_usd` (an API-price equivalent, not a real charge on a
  subscription), `duration_ms`, `duration_api_ms` and `num_turns`. Only the AI-resolve step keeps it today.
- `task_rounds` has `started_at` / `ended_at` per round; `/hooks/run` reports the end of each run;
  `/hooks/progress` already receives per-step events (500 per task, dropped after 14 days).
- GitHub knows each run's start, end and billable duration (`/actions/runs/{id}/timing`).
- Cloud Run and Neon costs live in Google Cloud Billing and Neon, not in OpenPocket.

## Data available per run

| Source | What | Reliability |
| --- | --- | --- |
| Claude Code `result` event | tokens (input, output, cache read/write), `total_cost_usd` (API-equivalent), `duration_ms`, `duration_api_ms`, `num_turns`, model | Good, already in the workflow log; one place to read it |
| GitHub run timing | wall-clock and billable minutes per run | Good; free minutes on private repos are limited, so it matters |
| Round rows | start/end, kind (start, follow-up, steer, resume) | Already stored |
| Cloud Run previews | instance seconds, requests | Only via Billing export (BigQuery) labelled preview-labelled; per-PR cost is approximate |
| Neon | compute hours per branch/database | API gives project totals, not per preview |
| Claude subscription limit | remaining share of the 5-hour / weekly window | **Not exposed** to Actions. Only visible in Claude's own settings. Needs an owner answer (Q1) |

Honest limit: OpenPocket can show what each run consumed and add it up, but it cannot read how
close the membership is to its cap unless Anthropic exposes it. A local estimate (sum of tokens
against a limit the owner types in) is the fallback.

## Design

### 1. Capture

- The workflow's last step extracts the `result` event fields (as `aitokens` does) and adds them to
  the `/hooks/run` body: `usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
  costUsd, durationMs, apiMs, turns, model }`. Missing or unparseable values are null, never 0, and
  never fail the report.
- Same for the focused AI-conflict step, as a second `usage` entry labelled `resolve`.
- Elapsed time of the whole run comes from the run's own start and end, not from the session.
- GitHub minutes: on run end `service.ts` reads `/actions/runs/{id}/timing` once and stores billable ms.
- Existing runs started before this ships have no usage; shown as "not recorded", not zero.

### 2. Storage

Additive, `IF NOT EXISTS` as the schema rules require. One table, one row per run, so rounds can have
several (main session plus resolver):

```sql
CREATE TABLE IF NOT EXISTS run_usage (
  id BIGSERIAL PRIMARY KEY,
  task_id INTEGER NOT NULL, round_id BIGINT, project_id INTEGER NOT NULL,
  run_id BIGINT, kind TEXT NOT NULL DEFAULT 'session',   -- session | resolve
  input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_write_tokens BIGINT,
  cost_usd NUMERIC(10,4), duration_ms BIGINT, api_ms BIGINT, turns INTEGER,
  actions_billable_ms BIGINT, model TEXT, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS run_usage_run ON run_usage (run_id, kind);
CREATE INDEX IF NOT EXISTS run_usage_day ON run_usage (recorded_at, project_id);
```

Unique on `(run_id, kind)` so a re-sent report doesn't double count. Kept indefinitely (small rows),
unlike progress events. No prompts or output text stored.

### 3. Agent activity at a glance

The "in progress for hours" worry is about not knowing whether an agent is working. Rule:

- A task is **Agent working** only while a workflow run for it is `in_progress` on GitHub and the
  last `/hooks/progress` event is recent (under 10 minutes). Shown with a small live indicator and
  "working for 14 min".
- Run in progress but no progress event for 10+ minutes: **Agent quiet** (possibly stuck; still
  consuming runner minutes, probably little model usage).
- No run in progress: nothing is consuming usage. The card says so in one line ("No agent running,
  nothing is using credit") for Awaiting, Ready, Needs action, Deploying, Paused, Backlog.
- "In progress" tab: each card shows running time and tokens so far (from progress events if they
  carry usage; else time only). The tab header shows "N agents running".
- Safety net, below under warnings: a run that exceeds a limit is cancelled, so none runs for hours unseen.

### 4. Where it is shown

- **Task card / page**: a small "Usage" line: runs, agent time, tokens, API-equivalent cost, Actions
  minutes. History rows show the same per round.
- **Project**: month to date, last 7 days, and the most expensive tasks.
- **Usage page** (new, linked from the menu, one screen): today, this week, this month; bar per day
  stacked by project; table of tasks sorted by consumption; a "Now running" strip at the top.
  Phone first, light and dark, numbers as plain words ("2.1M tokens, about $14 at API prices").
- **MCP**: `usage_summary` (`period`, optional `project`), answer leads with one sentence suitable
  for voice ("This month the agents used about 18 million tokens over 41 runs; nothing is running now").
  `task_status` gains a short usage line.

### 5. Warnings

All through `notify.ts` / `formatTitle`, one quiet notification each, never repeated for the same task.

- **Long run**: a run past a limit (default 45 minutes, per project override) notifies "#n Project:
  agent has run 45 min, tap to stop". Optional hard cancel at a higher limit (default 90 minutes).
- **Quiet run**: no progress for 15 minutes while the run is in progress.
- **Unusual task**: a run costing more than 3x the project's median (needs ~10 runs first).
- **Budget**: owner sets a monthly and/or weekly figure (tokens or API-equivalent dollars). Notify at
  80% and 100%. Optional "pause new agent runs at 100%" switch, off by default, which holds new starts
  in Awaiting with a plain reason. Open question Q2 about what the budget measures.
- **Retry loops**: the same task running more than 3 rounds in a day.

### 6. Costs outside the agents

- Actions minutes: per run, from timing; shown with a note on the repo's free quota.
- Cloud Run and Neon previews: a first version shows counts only (previews alive, age) and flags
  previews older than 3 days. Real money needs the billing export; a later part, only if the owner wants it (Q5).

### 7. GitHub Actions minutes and budget (added after the $30 budget outage)

Runs stopped because the Actions spending budget ($30) was used up, with no warning. Coding runs, CI and
previews all use Actions minutes, so this is the limit most likely to stop work.

- **Data**: per run, `/actions/runs/{id}/timing` gives billable ms per runner OS (stored in
  `run_usage.actions_billable_ms`, with the OS since Linux, Windows and macOS minutes are priced differently).
  Runs OpenPocket did not start (CI on pushes, previews, deploys) are covered by a sweep that lists recent
  runs per onboarded repo and records their timing too, so the total matches GitHub's.
- **Truth source**: the billing usage report (`GET /users/{owner}/settings/billing/usage`, or the
  organisation equivalent) gives the real minutes and dollars used this cycle across all repos. The token
  may not be allowed to read billing; if not, OpenPocket sums its own recorded minutes at the published
  per-minute rate and labels it an estimate (Q10).
- **Budget**: the owner types the monthly Actions budget (default $30) and the billing cycle day. The Usage
  page shows used / budget, a projection to month end at the current pace, and the days left.
- **Warnings** (notification, once per threshold per cycle): 50%, 80%, 95%, and "at this pace you will run out
  on the 21st". At 100% a prominent banner and notification: "Actions budget used. Runs will fail to start."
- **Failure explanation**: a run that fails to start with the billing/budget error (`explainFailure`) says
  "GitHub Actions budget is used up. Raise it in GitHub billing, then re-run", never "unknown", and is not
  sent back for fixing. This is the exact thing that was silent this time.
- **Optional guard**: near the limit, hold new agent starts in Awaiting with a plain reason (off by default,
  same switch as the Claude budget).
- **Reduce use**: the page shows minutes per project and per workflow so heavy ones are visible (for example
  previews and repeated CI).

### Boundary with #324 (Reporting and monthly summary)

- #324 owns: tasks completed, time to live, conflict counts, monthly summary email/page, history charts.
- This plan owns: capture and storage of run usage, the agent activity indicator, the usage page, limits
  and warnings. It exposes `run_usage` and a `usageTotals(period, project)` function; #324's monthly
  summary reads from it for its cost line instead of collecting anything itself.
- Time to live and task-completion analytics need no usage data; they stay in #324.

## Build order

1. Capture: workflow `usage` field, `run_usage` table, record on `/hooks/run`, tests (re-send doesn't double).
2. Agent activity: working/quiet/idle state on the card and in `task_status`.
3. Per-task and per-project usage lines, History rows.
4. Usage page and `usage_summary`.
5. Warnings, limits and optional pause, including the Actions budget (section 7). Because this already caused an outage, the Actions budget warning can ship ahead of step 3.
6. Cloud Run/Neon costs (optional).

Step 1 and 2 first: they answer the "is it burning credit" question before any numbers pretty up.

## Open questions

### Q1. Is there a way to read how much of the membership is left?
Anthropic does not expose the 5-hour / weekly window to Actions as far as OpenPocket knows.
Assumed: no. We sum tokens and compare to a number you type in, and label it an estimate.
Answer: Keep it simple: count each run's own usage (tokens, time) and keep internal usage records. Provider-generic (Claude, Copilot, others) by recording whatever each run reports. No scraping worker, no reading the provider's remaining allowance, and never ask the user to type usage figures.

### Q2. What should the budget measure?
Options: tokens, API-equivalent dollars (what the run would cost at API prices), or number of runs.
Assumed: API-equivalent dollars, shown with tokens beside it, since it is one comparable number.
Answer: API-equivalent dollars, shown with tokens beside it, since it is one comparable number.

### Q3. What are your limits?
Monthly and weekly figure, and the default long-run limit.
Assumed: warn a run at 45 minutes, cancel at 90; no money limit until you set one.
Answer: Always have a money limit: default maximum $100 per month (API-equivalent), which the user can raise manually. Runs: warn at 45 minutes, cancel at 90.

### Q4. Should hitting the limit stop new work?
Assumed: only notify at 80% and 100%; pausing new runs is a switch, off.
Answer: Notify at 80%. At 100% it's a hard limit: notify and pause all new runs. Make the reason very clear everywhere (banner on the board, on each paused task, and in the notification: "Paused: monthly usage limit reached"), with a one-tap way to raise the limit and resume. Lesson from the GitHub Actions budget outage: runs silently stopped and tasks looked like they were still working.

### Q5. Do you want Cloud Run and Neon cost in this?
Needs the Google billing export. Assumed: no, count previews and flag old ones only.
Answer: Yes, include hosting and database costs, provider-generic: whatever each project uses (for example Cloud Run, Vercel, Firebase or Neon databases). Read costs automatically where the provider has a billing API, estimate otherwise.

### Q6. Cancel a runaway run automatically?
Assumed: yes at 90 minutes, with a notification, since a stuck run helps nobody.
Answer: Yes, auto-stop, but based on what's reasonable rather than a long fixed 90 minutes. Detect a run that is no longer making progress (no output/commits for a while) and stop it, plus a hard cap. Work out reasonable numbers from real run-time history. When stopped: ping with a clear reason ("Stopped: no progress for N minutes"), and autopilot (#336) picks it up, looks at what happened, and resumes or sends it back as needed.

### Q7. Where do you want it?
Assumed: a Usage page plus a line on each card and project, and a voice summary tool.
Answer: A top-level Usage section in the main navigation, alongside the others: Tasks, History, Projects, Usage, Setup. Plus a small usage line on each task card and project, and a voice/MCP summary tool.

### Q8. Do old runs matter?
Runs before this ships have no data. Assumed: leave blank, "not recorded".
Answer: Count from now on. Backfilling past runs is likely hard for little benefit; only do it if it turns out to be easy (e.g. GitHub Actions run minutes are cheap to fetch).

### Q9. How is usage split between you and agents on the same membership?
Your own Claude use on the same membership counts against the same limit and OpenPocket cannot see it.
Assumed: the page says "agents only" and the estimate is for agent work.
Answer: Yes, a clear note on the Usage page/report: it counts agent work only, not the user's own use of the same membership.

### Q10. Can OpenPocket read GitHub billing?
The billing usage endpoint needs a token with billing read access, which the current token may lack.
Assumed: no; we estimate from recorded run minutes and you type the budget and cycle day. Say if you want
to grant billing read for exact numbers.
Answer: Yes, read GitHub billing directly via its API (real Actions spend, budget, cycle), and in general read every real cost source available. GitHub Actions may be the biggest cost, so show it prominently, broken down per project and per kind of job (task runs, checks, previews, deploys). Also include a short comparison of cheaper alternatives (e.g. self-hosted runners, fewer or lighter checks) so the owner can decide.

### Q11. What is the Actions budget and when do warnings fire?
Assumed: $30 per month, warn at 50%, 80%, 95% and on a projected run-out, notification plus banner.
Answer: Read the real Actions budget from GitHub billing (currently $60/month, raised from $30). Warn at 50%, 80% and 95%, and on a projected run-out before the cycle ends: notification plus banner.

### Q12. Pause new runs near the Actions budget?
Assumed: no, warn only; the pause switch stays off.
Answer: Same as the money limit: warn as it gets close, and at 100% pause new runs with the reason shown very clearly everywhere ("Paused: GitHub Actions budget reached") and a link to raise it, so runs never fail silently again.
