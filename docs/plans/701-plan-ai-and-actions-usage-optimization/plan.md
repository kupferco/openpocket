# Plan: Plan AI and Actions usage optimization

- Task: OP-663
- Title: Plan AI and Actions usage optimization
- Date: 2026-12-02
- Link: /?task=OP-663

## Summary

Two different meters are running out, and they leak in different places.

- **GitHub Actions minutes** can be measured today, and the leaks are clear. About **1,300 billable minutes in three days** (30 Nov to 2 Dec), and roughly **two thirds of them buy nothing a person looks at**: one-minute gate and scan jobs that bill a full minute for a few seconds of work, runs cancelled after they started, and re-runs of the same checks on every follow-up, plan answer and "merge main" commit.
- **Claude Code usage (the weekly window)** cannot be measured from inside OpenPocket. OpenPocket records what its own coding runs report (`run_usage`), but not your voice sessions or your own Claude Code sessions on the Mac, and Anthropic does not expose the weekly window to Actions or to the API. So the biggest Claude question, "where did the week go?", cannot be answered from OpenPocket's data alone. This plan says what to add and what must stay a separate tool (ccusage on the Mac).

Recommendation: do not build a new dashboard from scratch. The Usage page, `run_usage`, `usage_summary`, the money limit and the Actions budget (plan #325, built) already exist. Add the missing slices (Actions minutes per workflow and job per task, planning and retries tagged, the weekly view) to that page, and use ccusage for what happens on the Mac outside OpenPocket. Then fix the Actions leaks first (cheap, certain), the Claude leaks second (needs the measurement first).

## What I could and could not read

- **Read:** GitHub run and job history for this repository from 30 Nov to 2 Dec (550 runs, 293 Deploy runs with job timings), git history, the workflows, the usage code and the earlier plans.
- **Not readable from this session:** the OpenPocket database (`run_usage`, `task_rounds`, the usage tables), your voice sessions, your Claude settings page. So **every Claude number below is a pattern from the code and the history, not a measured token count.** Q1 asks you to paste the numbers I cannot read.
- **Billable minutes below are job time rounded up to the minute per job**, which is how GitHub bills. If the repository is public the real bill is lower; the pattern stays the same. Treat all figures as an estimate from three days, not a month.

## 1. Measure first: what we need to see

### What already exists

| Resource | What is recorded today | Where | Gap |
|---|---|---|---|
| Coding in GitHub Actions (Claude) | tokens, API-equivalent dollars, model, duration, turns per run, per task and project | `run_usage` (kind `session` / `resolve`), `usage.ts`, Usage page, `usage_summary` | No tag for planning vs change vs diagnosis vs investigation; retries not counted as retries |
| Coding on the owner's Mac (machine runs) | the same row, with `machine_id` and `billing = subscription` (dollars 0, not counted to the money limit) | `run_usage`, `Machines.tsx`, `machinerun.ts` | Tokens counted, but the dollar equivalent is hidden, so the page understates the Mac |
| Claude voice mode / claude.ai chat | **nothing** | not OpenPocket | Invisible. Only the MCP tool calls are in the logs, not the model use |
| Your own Claude Code sessions on the Mac | **nothing** | local `~/.claude` | Invisible to OpenPocket; readable on the Mac by ccusage |
| Subscription weekly window | **nothing, not exposed** | Claude settings page | Cannot be read by any API. Estimate only |
| GitHub Actions minutes | monthly budget and billing read (cached 5 min), 50/80/95% warnings, per workflow table by script | `actionsbilling.ts`, `actionsusage.ts`, `scripts/actions-usage.mjs`, `usagelimits.ts` | Not stored per run or job, not tied to a task or feature, `docs/actions-usage-baseline.md` says "not measured yet" |
| Previews | slot state, warm count, machine; the `preview` job in Actions | `preview_slots`, `previewhost.ts` | No "preview left running for hours" measure, no cost |
| Plan answers, follow-ups, steers, autopilot actions | one `task_rounds` row each, with kind | `task_rounds` | Not joined to Actions minutes, so "this answer cost 4 minutes" cannot be said |

### What to add

1. **An Actions ledger** (new table `actions_usage`, additive): one row per job of every run of an onboarded repo, filled by the existing 2-minute sweep and the webhook: repo, workflow, run id, job name, event, branch, PR number, task id (parsed from the PR, branch or run name `OpenPocket #n`), feature id, started, finished, conclusion, billable minutes (job time rounded up), and a "why this run" tag (see section 3). This is the one thing that turns "1,300 minutes" into "this task, this stage, this reason".
2. **Tag every Claude run** with what it was for: first run, follow-up, steer, send-back, plan, plan answer, diagnosis, investigation, conflict resolver, autopilot, retry. `task_rounds.kind` has most of it; copy it onto `run_usage`.
3. **A weekly and a per-feature view** on the same Usage page, next to the month view. Per task it already exists; per feature is a sum over the feature's tasks.
4. **A manual weekly figure for the subscription**: you type "I am at 83% of the week" once a day (or after a bad surprise); OpenPocket plots it next to what its runs reported, so you see how much of the week OpenPocket explains. Without it nobody can tell whether the leak is OpenPocket or voice mode.
5. **For the Mac and voice:** run **ccusage** (an open source command-line tool that reads Claude Code's local session files and prints tokens and cost per day, session and model) on the Mac. It is external, free, needs no OpenPocket work, and covers the part OpenPocket cannot see. Verify its current options before relying on it.

### Dashboard: internal or external

Recommendation: **internal for everything OpenPocket runs, ccusage for the Mac, no third-party dashboard.** Reasons: the data is per task and per feature, which only OpenPocket knows; an external dashboard would need those tags copied into it; the Usage page and the money and budget warnings already exist and only lack the slices above.

## 2. Look back: where the usage went

### Actions, measured (30 Nov to 2 Dec)

| What | Runs | Billable minutes (est.) | Share | Note |
|---|---|---|---|---|
| `browser` job (`ui:check`, Postgres, Chromium) | 221 | 358 | about 28% | Largest single job; 41 cancelled jobs billed 43 of those minutes |
| `unit` job (typecheck, tests, build) | 221 | 312 | about 24% | 23 failed (34 min), 40 cancelled (41 min); a successful run takes about 1 minute |
| `check` job (the required gate) | 221 | 221 | about 17% | Every run bills a full minute for a gate that mostly reads artifacts |
| gitleaks scan | 198 (164 on PRs, 34 on main) | about 198 | about 15% | Each run is about 10 seconds and bills a minute; it also scans on every push to a PR |
| `deploy` job (prod) | 47 | 95 | about 7% | 13 cancelled (superseded) |
| `preview-cleanup` job | 66 | 66 | about 5% | One minute for a job that deletes a preview that may never have existed |
| coding workflow (`openpocket.yml`) | 9 dispatches | about 27 wall minutes | about 2% | Cheap in minutes; the cost is Claude tokens, not Actions |
| `nightly` | 1 | 1 | under 1% | The one run failed |

Total about **1,280 billable minutes in three days**, from about 295 Deploy runs, 164 gitleaks runs and 9 coding runs, for roughly 40 tasks.

What the numbers say:

- **A typical PR run costs 3 billable minutes (median), 7 at the 90th percentile, 11 at most.** The work in it is usually under 3 minutes of real time. The rest is rounding: every job bills at least a minute.
- **Cancelled and superseded runs are 46 of 300 PR runs (15%).** Their started jobs (`unit`, `browser`) still bill: about 84 minutes in three days. Many are "Preview" runs cancelled by the next push to the same PR (OP #691 already added a per-PR concurrency group, so this is partly fixed, not gone).
- **Failures:** 21 of 300 PR runs and 6 of 42 pushes failed. Failed `unit` and `browser` jobs billed about 54 minutes. Several were scrub, legacy-name and plan-format tests that a plan or doc change tripped.
- **Same-task repetition:** the busiest tasks had 19 (`#660`), 14 (feature 31), 12 (feature 22 and `#694`) and 11 (`#684`) PR runs in three days. Task `#660` alone is about 53 billable minutes; the ten busiest tasks and features are about 400 minutes, around 40% of the Deploy total.
- **Merge-main and re-run commits:** 35 of 175 commits in the three days are "merge main", "merge release" or "re-run checks" commits. Each is a push that starts a full PR run.
- **Plan answers:** 14 "Answer Qn" commits in three days. Each pushes to the task branch, so each starts a PR run (and a gitleaks run). The docs-only rule skips the heavy checks, but the three gate jobs, the gitleaks scan and a preview-cleanup-style run are still billed: I estimate **about 3 to 5 billable minutes per answer**, so about 40 to 70 minutes in three days, and the brief's "about 9 seconds each plus a leak scan and a deploy job" matches. **This is an estimate: I did not isolate those runs; the ledger in section 1 will measure it.**
- **Previews:** the `preview` job was skipped or cancelled in every sampled run (13 cancelled, 0 minutes). Switching previews off (OP #534, #625), moving them to the Mac host (OP #551 to #553) and the `op-preview` label work: previews are no longer a visible Actions cost. The remaining preview cost is the **Mac**, not Actions: a warm dev server per version, which no meter shows.
- **Ghost runs and stuck runs:** the stuck-task sweep (`checkStuck`), lost-lease release (`handleLostJobs`) and the `/hooks/run` end report exist, and no run in the sample ran longer than 8 minutes. I found **no evidence of a long-running ghost Actions run in these three days**. The risk is in the coding workflow: `timeout-minutes` is 120 (355 for big steps) and `--max-turns` is 300 per step, so one runaway session can burn a large share of the week before anything stops it.

### Claude, from the code and history (not measured)

Likely biggest sources, in the order I would check them in `run_usage`:

1. **Follow-up and send-back loops.** A "fix of the fix" round re-reads the whole repo context. Recent tasks (`#693`, `#691`, `#655`) were exactly this. Each round is a new session; cache reads help, but the first turns are full price.
2. **Planning tasks.** Plans read every other open plan (`docs/plans/*/plan.md`, plus other branches), which is a long, repeated read per planning task, and each plan answer is a new commit and, if the owner continues, a new round.
3. **The model.** Sonnet is the default, Opus only when picked (OP #536). If many tasks still ran on Opus (a machine setting wins over the project, and a project `run_on_opus` wins over the default) the week goes much faster. Not measured.
4. **Max turns and timeouts.** 300 turns and 120 minutes per step is a very high ceiling.
5. **The conflict resolver.** The AI resolver is capped at one attempt per run and 2 per branch, which is right, but "merge main" commits trigger more conflicts later in the same feature.
6. **Voice mode and the owner's own Claude Code sessions on the Mac** are not OpenPocket usage at all, and are likely a large share of the weekly window. This is the main reason the owner "ran out" even if OpenPocket's own runs look small. Only ccusage and the settings page can say.

## 3. Strategies

### Already done: what worked, what to keep, what to review

| Strategy | Verdict |
|---|---|
| Smart checks (OP #637, #534): affected tests, light vs full, `checks-ok-<tree>` reuse by tree | Worked: `unit` runs about 1 minute. Keep. Remaining cost is not the tests but the 1-minute minimums around them. |
| Previews off unless visual (OP #534, #625), label-driven | Worked: preview job minutes are about zero. Keep. |
| Previews on the owner's Mac through a tunnel (OP #551 to #553) | Worked for Actions; moves cost to the Mac (a dev server per version, idle stop, 2 h eviction). Review: measure what is warm. |
| Cancel superseded PR runs (OP #691) | Partly worked: PR runs cancel each other, but 46 of 300 still ended cancelled after starting jobs. Review: cancel earlier (a short `if` at the top, not after `unit` starts). |
| Tree reuse, docs-only skip, `*.md` push ignore (OP #607, #628) | Worked for pushes. **Does not work for PR runs**: `paths-ignore` is not applied to `pull_request` (the required check must report), so docs-only PR pushes still start the gate jobs. |
| Stuck and lost-run handling, usage limits and Actions budget warnings (plans #366, #325) | Exist. The budget stops new runs at 100%. It does not warn about the weekly Claude window. |
| Sonnet default, Opus opt-in (OP #536) | Right. Review the machine and project overrides in the data. |

### New candidates, with an estimate of the saving and the risk

Numbers are per three days from the table above, as a guide. "Saves" is Actions minutes unless it says Claude.

1. **Skip Actions for plan-answer and docs-only commits on a task branch** (workflow). A planning task's branch only ever changes `docs/plans/...`. The workflow can decide in its first step ("only `.md` under `docs/` changed since the last green run") and stop before any job starts, using one tiny `changes` job that is the only required job. Saves about 40 to 70 minutes, and the gitleaks run on those pushes (gitleaks can use `paths-ignore` for markdown since it is a separate workflow). Risk: a plan that adds a secret in markdown; gitleaks still runs on the feature PR (stage rule below). **Does not duplicate checks across stages.**
2. **Batch plan answers into one commit** (backend). Hold answers in the database and commit once when the owner taps "Done answering" or after a quiet 10 minutes. Cuts 14 pushes to about 4 and also cuts the Claude follow-up (a new run per answer, if the owner continues). Saves about 30 to 50 minutes and some tokens. Risk: an unanswered state shows only in OpenPocket, not in the file, until it is committed. The plan file remains the source of truth once committed (as CLAUDE.md says).
3. **Run each check once per stage, with a record of what ran** (workflow, links plan OP-656). Under OP-656 every task lives in a feature, so: **light** (typecheck, affected tests, build, gitleaks on the diff) on the task PR into the feature branch; **full** (all tests, `ui:check`) only on the feature PR into `main`; and **no re-run** of a check on a tree that already holds a `checks-ok` or a `checks-affected` record for that tree and that stage. This is the largest structural saving and the one that must not be built twice, so it belongs to OP-656's build (see Q2). Estimate: `browser` (358 min) runs only on the feature PR, so about 60 to 70% of it goes away; `unit` is cheap already.
4. **Merge the three Deploy gate jobs into fewer billable jobs** (workflow). `check` (221 min) is a gate that bills a full minute per run. A required check must be one job, but `unit` and `check` can be one, and gitleaks can run as a step inside it with `fetch-depth` limited to the PR range. Saves about 200 to 300 minutes in three days. Risk: low, a pipeline change that needs the branch protection check name kept.
5. **Cancel superseded runs earlier and for every event** (workflow). A one-second first job decides "is this the newest commit of the PR?" and ends the run if not. Saves about 40 to 80 minutes (the cancelled-but-started jobs).
6. **Only run `preview-cleanup` when a preview existed** (workflow). Use the `op-preview` label, or the `preview-built` record, in the `if`. Saves about 50 of the 66 minutes.
7. **Cap retries and follow-up loops** (backend). Today autopilot is capped (2 send-backs, 3 re-runs, 10 a day). Add the same to the human path as a warning, not a block: on the third follow-up in a day on one task, say "this is round 4; the same failure again" and offer "Find out what failed" first (OP #527), which is cheaper than another coding round. Saves Claude usage, size unknown until measured.
8. **Model and effort per task kind** (backend plus a workflow input). Defaults: plans, diagnosis, docs and review tasks on Sonnet with a lower turn cap; code changes on Sonnet; Opus only for tasks you mark "hard", and Opus for the feature-level conflict resolver only. Also lower `--max-turns` per kind (for example 60 for docs and review, 150 for code, 300 for big steps) and `timeout-minutes` (30, 60, 120). Cuts the worst-case runaway. Risk: a hard task stops early. Mitigation: stopping at the cap leaves a visible, resumable state ("hit the turn limit"), not a failure.
9. **"Do not plan if it is already answered":** a planning task reads every other open plan. Cache the list (title, a 5-line summary, open questions) in the database, read only the plans that overlap by filename or keyword, and read the rest as titles. Saves Claude tokens per planning task; the quality risk is a missed overlap, which is what this plan's own instructions try to avoid, so keep the full read as an option ("deep overlap check").
10. **Stop ghost and stuck runs harder** (backend plus workflow). Today's rules come after 20 minutes plus. For coding runs, add a hard cancel at a project limit (default 45 minutes warning, 90 hard, as plan #325 proposed and was only partly built) and cancel on "no progress event for 15 minutes". Saves the tail, not the average.
11. **Warn on the weekly Claude window and Actions pace** (backend). Weekly warnings at 60/80/95% of a figure you type, using the manual weekly entry from section 1, plus "at this pace you will run out on Thursday". OpenPocket cannot read the true figure, so this is an estimate and says so. No automatic block by default.
12. **Stop "merge main" commits that change nothing** (backend). Do not merge main into a task or feature branch unless GitHub reports a conflict, or the branch is about to go out (already the rule for approved tasks since OP #647; extend it to unapproved tasks and to the feature branch before its full run). The commit history shows many merge-main pushes that each start a run. Saves about 30 to 60 minutes.

### Where the plan stops (not doing)

- No third-party dashboard, no Vitest move (plan #633 already rejected it), no per-token billing (the runs are on the subscription).
- No new check stage: this plan only removes repeats and rounds minutes up less; the stages themselves belong to OP-656.

## 4. How this fits the other plans

- **OP-656 (Every task lives in a feature)**: strategy 3 above is its "do not run the same checks twice across stages" rule. This plan does not define the stages. Its task 3 must be built **after** OP-656's tasks that change the PR base, or it will be built twice (Q2).
- **Plan #325 (Usage and analytics view)**: built. This plan extends its table and page; it contradicts nothing there, but section 5's "long run" and "quiet run" warnings were only partly built. See task 6.
- **Plan #633 (Run fewer tests per change)**: built (OP #637). Strategy 4 touches the same workflow file and must come after any open #633 work (none open now).
- **Plan #366 (central task rules audit)**: owns stuck handling and deadlines. Strategy 10 uses its settings, not new ones.
- **Plan #475 / #551 to #553 (previews on the Mac)**: this plan measures what those warm slots cost. It does not change them.
- **OP-700 (Plan the feature table and filters)**: its "Do not duplicate checks across stages" section matches strategy 3. No conflict found; both defer to OP-656.

## Suggested tasks

1. Actions ledger: record every Actions job minute per workflow, task and feature, with the reason for the run, and read the baseline.
2. Claude usage tags and weekly view: tag every coding run (first, follow-up, plan, plan answer, retry), add the weekly and per-feature sums, the typed weekly figure and the pace warnings. (after 1)
3. Usage page: show Actions minutes per workflow and job, per task and per feature, and the weekly Claude view, on the existing Usage page. (after 2)
4. Plan answers in one commit and no merge-main commits without a conflict: hold answers until "Done answering", and stop merging main into branches that do not need it. Backend only.
5. Retry and loop guards, model and turn limits per task kind: warn on round 3 and offer "Find out what failed", pick the model and turn cap by kind, hard cancel for quiet or overlong coding runs. Backend and the OpenPocket side of the workflow inputs, no `.github/` file in this one.
6. Actions workflow savings (workflow): skip docs-only and plan-answer runs before any job, fewer gate jobs, earlier cancel of superseded runs, preview-cleanup only after a preview, gitleaks on the diff. (after 1 and after the OP-656 build that changes where checks run)
7. Coding workflow limits (workflow): per-kind `--max-turns` and `timeout-minutes` in `openpocket.yml`, and the turn-limit stop reported to OpenPocket. (after 5)

Tasks 1, 2, 4, 5 are backend; 3 is visual; 6 and 7 change `.github/` and are kept apart from 3. Task 6 is the only one that touches the check stages and is the one to line up with OP-656.

## Open questions
### Q1. Can you paste your numbers from the Claude settings page and the Usage page?
Context: I cannot read the database or your plan limits, so the Claude side is a pattern, not a measure. Two figures settle it: the weekly window now, and this month's tokens by model on the Usage page.
Assumed: Yes, you paste the week percentage (and what was used by voice vs coding if known) and the "By model this month" lines, and I treat the Claude leaks as unconfirmed until then.
Type: business
Answer: No manual pasting. Automate it: run commands (for example ccusage on the Mac) to read the usage automatically, instead of the owner typing numbers. Treat the Claude leaks as unconfirmed until the automatic numbers exist.

### Q2. Should the "check each stage once" rule be built inside OP-656's tasks, not here?
Context: OP-656 changes where the task PR points, so checks that run per stage must follow it. Building it twice would conflict.
Assumed: Yes. This plan only lists it (strategy 3); OP-656's build carries it. My task 6 handles the other workflow savings and waits for it.
Type: technical
Answer: No. Do not leave it in OP-656, which is already live and closed. Smart checks are built in this plan's own tasks: on every commit, run only the right checks for what changed, never overkill checks.

### Q3. Is a weekly figure you type in enough, because Anthropic does not expose the real one?
Context: OpenPocket cannot read the weekly window, so the pace warnings need your number or a guess.
Assumed: Yes. A small "weekly usage %" box, optional, with a warning at 60, 80 and 95% of it; no automatic block.
Type: business
Answer: Expose usage in the UI. Every run records the tokens it used. Usage covers both AI model usage and GitHub Actions minutes. In the top bar (or main menu, undecided) show a usage indicator like Claude's: a circle that fills up with a percentage in the middle, either one icon for both or two icons (AI usage, Actions usage). Clicking opens a usage table, related to the owner's plan. It must work across providers (Claude, OpenAI/ChatGPT, Gemini, Grok and others), so usage is recorded per run in a provider-neutral way and each provider's plan limit is inferred or configured. How to get or infer the real plan usage is an open item for this plan to work out. No automatic block. Replaces the typed weekly-percentage box.

### Q4. Should plan answers be committed only when you tap "Done answering"?
Context: Each answer now commits and starts Actions (about 3 to 5 minutes each by estimate) and may start another Claude round. Batching saves both, but the file on the branch lags behind.
Assumed: Yes, with an automatic commit after 10 quiet minutes so a plan is never left uncommitted overnight.
Type: business
Answer: Yes. Plan answers are committed only when the owner taps "Done answering", with an automatic commit after 10 quiet minutes so a plan is never left uncommitted overnight. This replaces the separate OP-677 task.

### Q5. May a run on a plan or docs-only branch start no Actions job at all?
Context: Today the gate jobs still run and bill a minute each; a first "changes" job could end the run. A secret in a plan would then only be caught by gitleaks on the feature PR.
Assumed: Yes, gitleaks still runs on the feature PR and on main, only the task-branch runs of docs-only changes are skipped.
Type: technical
Answer: Yes. No checks at all for plan and docs-only changes on task branches. The secret scan (gitleaks) still runs on the feature PR and on main.

### Q6. Is it fine to merge the gate, tests and secret scan into fewer jobs, and cancel older runs at the start?
Context: One required check name stays; the saving is the one-minute minimum on each job (about 200 to 300 minutes in three days).
Assumed: Yes. Keep the `check` name for branch protection; run gitleaks as a step.
Type: technical
Answer: Yes. Merge the gate, tests and secret scan into fewer jobs, and cancel older runs when a new one starts. Keep the `check` name for branch protection; run gitleaks as a step.

### Q7. Which kinds of task may use a lower turn cap and a shorter timeout?
Context: Today every step allows 300 turns and 120 minutes. A lower cap stops a runaway early, but a hard task stops early too.
Assumed: Docs, plan and review tasks 60 turns and 30 minutes; code changes 150 and 60; big steps and diagnosis keep 300 and 120. A stop at the cap is a visible, resumable pause, not a failure.
Type: business
Answer: Yes. Docs, plan and review tasks: 60 turns and 30 minutes. Code changes: 150 turns and 60 minutes. Big steps and diagnosis keep 300 and 120. A stop at the cap is a visible, resumable pause, not a failure.

### Q8. Should Opus be limited to tasks you mark as hard?
Context: Opus is the likeliest single reason for a fast-draining week, and the machine setting wins over the project and the default today.
Assumed: Yes. Sonnet everywhere; a "hard task" switch on the task picks Opus for that task only; the machine's model setting stays but shows a warning when it is Opus.
Type: business
Answer: No, for now. Stay on Sonnet everywhere. No "hard task" Opus switch until the owner can give model choice proper time.

### Q9. Do you want to run ccusage on the Mac for your own Claude Code sessions?
Context: OpenPocket cannot see your own sessions or voice mode, which may be most of the week. ccusage reads the local session files and costs nothing.
Assumed: Yes, you run it weekly and, if useful, type the result into the weekly figure. OpenPocket builds nothing for it.
Type: business
Answer: Yes, use ccusage, but as a check against OpenPocket's own recorded usage, not a manual weekly chore. There is OpenPocket usage and usage outside OpenPocket (e.g. Claude Code on the Mac); the user only cares how much they have left in total, so the usage view should combine both, with ccusage covering the outside part and cross-checking the recorded numbers.

### Q10. Is a hard cancel on coding runs acceptable (warn at 45 minutes, stop at 90, or at 15 minutes without progress)?
Context: This stops a stuck or runaway session before it uses the week. A real long task could be cut.
Assumed: Warn at 45 and stop at 90 minutes, stop at 15 minutes without a progress event, all per project settings you can raise.
Type: business
Answer: Yes, with lower numbers than assumed: warn at 15 minutes, hard stop at 30 minutes, and stop after 10 minutes without a progress event. All adjustable per project.

### Q11. Should OpenPocket stop merging main into task and feature branches unless there is a conflict?
Context: About 20% of commits are merge-main or re-run commits, each starting a run. The prod path already updates branches just before going out.
Assumed: Yes, for unapproved tasks and for the feature branch until its final full run.
Type: technical
Answer: Yes, and stricter: no merging main into task or feature branches at all. Only features merge into main. Main is pulled into a branch only to resolve a real conflict.

### Q12. Does this overlap another open plan, OP-656 or OP-700, in a way you want decided differently?
Context: Strategy 3 repeats OP-656's "split checks by stage" rule and OP-700's "do not duplicate checks across stages". I found no contradiction, only that the build must not happen twice.
Assumed: No. OP-656 owns the stages; this plan only measures and removes repeats around them.
Type: technical
Answer: No overlap with another open plan. Check optimization is built in this plan's tasks (Q2); OP-656 is already live.
