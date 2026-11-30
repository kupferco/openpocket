# Plan: Merge queue for combined deploys

- Task: #369
- Title: Merge queue for combined deploys
- Date: 2026-11-20
- Link: https://openpocket.example/?task=369

> **Superseded (OP #648, plan #645).** The merge queue is dropped: features combine tasks, and with the train off every task deploys by itself. Nothing here will be built.

Planning only. No app code is changed by this document.

## Problem

Today a prod batch (`runProdBatch`, `processBatch` in `batch.ts`) merges each approved PR into `main` one after the other, updating each branch from main first. That has two costs:

1. **Actions minutes.** Every PR already ran its own checks. Each merge into `main` moves `main`, so the branch update re-triggers checks per PR, and the push to `main` runs checks again before the single prod deploy (superseded push runs are cancelled, but the ones already started are paid for). Three tasks approved in two minutes cost roughly 3 PR re-runs + 1 push run + 1 deploy.
2. **Clashes land on `main` first.** A conflict or a break that only shows when two tasks are combined is found after one of them is already on `main` (or mid-batch), so `main` can be red or the batch half-done.

The idea: combine the approved PRs on a separate integration branch, test the combination once, and move `main` only if it is green.

## What exists and is reused

- `prodqueue.ts`: per-project window (default 10 s, max 60 s), in-memory, `resumeProdQueue` on start. This is already the "joining" mechanism.
- `batch.ts`: `processBatch`, `orderBatch` (most overlap first), `tasksCoveredBy`, `migrationLines`; `service.ts` `runProdBatch` and `syncWithMain`.
- Conflict layers: `resolver-script.ts` (mechanical), the `Resolve conflicts with AI` workflow step, `autoRetryConflict`, `resumeHeldDeploy`, `resume.ts`.
- `heavyDeployBlockers` (database/workflow deploys run alone), `serial.ts`, `deployafter.ts`.
- Deploy: `deploy.yml` on push to `main`, behind the `production` Environment approval. `reconcileProd` / `deployReported` match runs on the SHA.

## Overlap with other plans (see Q1, Q2)

- **"Prod deploy train redesign"** is named in the brief as its own task. No plan file for it exists on `main` or on any remote branch as of 2026-11-20, so this plan cannot align with it line by line. The merged work closest to it is #348 "One prod deploy at a time" (the in-memory queue above). This plan assumes the train owns *when and which tasks* form a batch, and this plan owns *how a batch becomes code on main* (integration branch, one check run). If the train plan later takes the build step too, the two overlap; raised as Q1.
- `docs/plans/plan-conflict-strategy.md` (on `feat/plan-conflict-strategy`, parts 1 to 4 built): this plan reuses its resolvers on the integration branch and does not change them. Part 4 ("sync again at deploy time") is replaced by this plan's integration step when the queue is on; otherwise unchanged.
- `296-review-notification-system`, `303-autopilot-review-and-plan`, `325-usage-and-analytics-view`: no overlap with the build. Autopilot (#303) may auto-approve deploys; it would simply feed the same queue. Notifications from this plan follow the existing "number, project, what happened, what to do" rule.

## Principle: lean on existing tools, OpenPocket stays the thin brain

Owner direction: use GitHub's (or another tool's) features wherever they do the job and add only the thin layer that is ours: knowing what is approved, which tasks must run alone, what to tell the owner. So the first question is whether a ready-made merge queue can do this. The custom design further down is the fallback, kept only for what the tools clearly cannot do.

### Requirements the queue must meet

R1 per-project batching driven by OpenPocket approvals; R2 database and workflow tasks alone; R3 culprit detection with the rest shipping; R4 private and public repos; R5 cost on the current GitHub plan; R6 one set of checks on the combined code, reused at deploy; R7 conflicts resolved before `main` where possible.

### Option A: GitHub native merge queue

Facts to confirm before the decision (they depend on the account and plan, which this plan cannot see; see Q3): merge queue is a branch-protection/ruleset feature. As far as documented, it is available for public repositories owned by an organisation and for private repositories in organisations on GitHub Enterprise Cloud; it is **not** available for repositories under a personal account. Every app workflow needs the `merge_group` trigger.

| Requirement | Native queue |
|---|---|
| R1 batching | Group size (min/max), "wait time to meet minimum", build concurrency. OpenPocket only enqueues approved PRs (GraphQL `enqueuePullRequest`, or auto-merge), so "approved within a short time" becomes "enqueued within the wait time". Fits |
| R2 alone | No per-PR "run alone" flag. OpenPocket can still enforce it itself, as it does today with `heavyDeployBlockers`: enqueue a database or workflow task only when the queue is empty and hold the rest until it is live. Fits, with our rule on top |
| R3 culprit | Native: each queue entry is tested on top of the entries before it; a failing entry is removed and the entries after it are re-tested. Entries run in parallel up to build concurrency, so a culprit is named without us writing a bisect. Cost is extra runs only when something fails |
| R4 repos | Gap: unavailable on personal-account repos and on private repos without the right org plan (see above) |
| R5 cost | Merge queue is a feature, not a metered service. Cost is the Actions minutes of the `merge_group` runs, which is the saving we want |
| R6 one check, reused | Native: the tested group ref is what lands on `main`, so no re-run at merge. Our `deploy.yml` still re-checks on push to `main` unless we add the "sha already green" skip (small, see step 4) |
| R7 conflicts | Gap: a PR that conflicts is dropped. Our mechanical and AI resolvers do not run inside the queue. But OpenPocket already has the answer before enqueueing: `syncWithMain` and `autoRetryConflict` update and resolve on the **task branch**, so a PR is conflict-free against `main` when enqueued; a clash only between two queued PRs drops the later one, which goes back through `autoRetryConflict` and is re-enqueued (`resumeHeldDeploy`). Resolution happens on the task branch rather than on an integration branch, which is equivalent for the owner |

### Option B: Mergify (and similar apps)

Mergify is a GitHub app with a batching merge queue (batch size, wait time, speculative checks, automatic culprit isolation, priority rules) that works with its own rules file and also with repositories where GitHub's queue is not offered, because it builds its own `mergify/merge-queue/*` branches. Briefly: it covers R1, R3, R4 and R6 well and could cover R2 through queue rules or the same "OpenPocket enqueues one at a time" trick. Against it: a third-party app with write access on every app repo (a new trust and onboarding step), its pricing for private repos is per seat and has to be checked against the owner's budget (free tiers exist for public repositories), and it has no resolvers either (R7 same answer as Option A). It is the candidate if GitHub's queue turns out to be unavailable on the owner's repos but a hosted tool is acceptable.

### Decision

1. **Default: GitHub's native merge queue** wherever the repo supports it. OpenPocket's part is thin: approval and the four-digit code stay as today; on confirmation OpenPocket brings the branch up to date (existing code), applies the "alone" rule, and enqueues the PR; it then watches queue and check state through GitHub and reports to the owner.
2. **Mergify** only if the owner prefers a tool over code for repos where GitHub's queue is not offered.
3. **The custom integration-branch queue (design below) is built only for repos neither tool serves**, and only after the measure-first step shows the saving is worth it. It is not the first thing to build.

**Outcome (2026-11-20, Q3):** the GitHub API shows the owner's repos belong to a personal account (type `User`). Option A is unavailable and the owner does not want to pay for an upgrade or Mergify, so option 3 applies: the custom integration-branch queue, kept small and built in measured steps. Option A stays documented in case the repos move to an organisation.

### Deploy states: use GitHub's, do not invent parallel ones

Today OpenPocket keeps its own `tasks.prod_state` (deploying, approval, schema, failed, live) and reconciles it from run data. The thin-brain version reads GitHub's own objects instead:

- **Queue:** the PR's merge queue state (queued, awaiting checks, merging, removed) and the `merge_group` check runs.
- **Deploy:** the Deployments API for the `production` Environment: deployment statuses `queued`, `in_progress`, `waiting` (the Environment approval, shown today as "needs approving"), `success`, `failure`, `error`, matched on the deployed sha. Apps already deploy through the Environment, so no app change is needed beyond making the deploy job create the deployment (GitHub does this automatically for jobs that name an `environment`).
- `reconcileProd` becomes "read the deployment status for this sha"; `tasks.prod_state` shrinks to a cache of that value plus the two states GitHub has no word for (`schema`: waiting on the database approval; `manual`: the owner's step). Nothing new is invented for what GitHub already reports. The existing `/hooks/deploy` report stays as the fallback for apps without the Environment.

## Design: custom integration-branch queue (fallback, only if A and B do not fit)

### 1. How tasks join

A task joins exactly as today: confirmed `deploy_to_prod` (code or web button) or a `deploy_after` release puts it in `prod_queued` and opens or extends the window. No new user action.

Changes:
- The window becomes the **collection window** of the queue. Default stays short (10 s) for a single task; a project setting `queue_window_seconds` can be longer (suggested 120 s, cap 5 min) so "three tasks over two minutes" end up together. Each join extends it up to the cap, as now.
- A task that joins while a batch is **already being integrated or checked** waits for the next batch (never inserted into a running one: the green result belongs to an exact set of commits).
- Only approved tasks join; nothing unapproved is ever merged (existing rule).
- The queue state moves from memory to a table (`merge_batches`: id, project, state, member task ids, integration branch, tested sha, check run id, created/finished) so a restart does not lose a batch. `resumeProdQueue` keeps working for old rows.

### 2. Building the integration branch

1. At window close, take the members in `orderBatch` order (most overlap first).
2. Create `queue/<project>-<batch id>` from the current `main` sha (`base_sha` stored).
3. Merge each task's PR head into it, one merge commit per task (subject `OpenPocket #n: ...`, so history and `tasksCoveredBy` keep working). Merge commits, not squash, so GitHub marks the PRs merged when `main` fast-forwards.
4. After each merge: conflicts go to conflict handling (below). Nothing is pushed to the task branches or to `main`.
5. Push the integration branch. Because it is not `main`, `deploy.yml` must treat `queue/*` like a PR: run checks, no preview, no deploy (new `queue/**` trigger in the template; `wip/*`-style "deploys nowhere" rule already exists in spirit).

### 3. Conflict handling

Same ladder as part 2 and 3 of the conflict strategy, run where the conflict appears:

1. **Mechanical** (`resolver-script.ts`): lockfiles, generated files, pure additions. Risky files (schema, migrations, auth, secrets, deploy config) are never resolved. Owner's approval is kept for a mechanical resolution.
2. **AI resolver**, one attempt per conflict, only on the conflicted files, checks re-run. An AI resolution clears the task's `resumeDeploy` approval: the task is **dropped from this batch** and asks again; the others carry on.
3. **Unresolved or risky**: the task is dropped from the batch, sent back via the existing `autoRetryConflict` path (the session merges main and fixes it on its own branch), `resumeHeldDeploy` puts it back in a later batch.

Resolution runs in a GitHub Actions job (a workflow `integrate.yml` dispatched by OpenPocket, using the runner's git and the same embedded resolver script), because the API on Cloud Run has no checkout. OpenPocket only reads the result. (Alternative: do merges through the GitHub API in memory; that cannot run resolvers or checks, so rejected.)

An order-dependent clash (A and B conflict only with each other) drops the **later** one in order, so the one with the larger overlap lands first.

### 4. Checks, and when they fail

One check run on the integration branch tip (typecheck, test, build, as the app's `check` job). If green: go to "reusing the result".

If red:
1. **Quick path.** If the failing step or file points at one task (error path appears only in one task's files), re-test the batch without that task. One extra run.
2. **Bisect.** Otherwise test subsets: split the members in half, check each half on its own integration branch (parallel), recurse into the failing half. For n tasks the worst case is about 2·log2(n) extra runs; for 3 tasks that is at most 3 extra runs, and usually a task alone is already green from its PR checks, so a "pair" failing is a clash between two (then the later one is dropped).
3. **Culprit** is dropped from the batch and sent back with the error (`failure.ts` `explainFailure` text, "fails only when combined with #m" when applicable) through `continue_task` on its own branch. Notification per dropped task; the rest of the batch continues on the tested subset (a new, smaller integration branch, checks green already from the subset test, so no further run).
4. Limit: at most 3 bisect rounds per batch; beyond that the whole batch falls back to today's sequential `processBatch` so a bad day cannot block deploys, with a notification.
5. Flaky check suspicion: a red run whose failing step is infrastructure (`explainFailure` says hiccup, `rerun`) is re-run once before any bisect.

### 5. Database and workflow tasks

Assumed: **run alone**, as today (`heavyDeployBlockers`).
- Database tasks need the schema-approval pause between checks and deploy, a plan hash tied to one deploy, and an irreversible step; mixing them makes "drop the culprit" unsafe (the approval covers exact code).
- Workflow/pipeline tasks change how the deploy itself runs, so the combined branch would be tested by a pipeline different from the one it changes.
- Mechanics: they are not collected into a batch; they wait their turn as a batch of one (still fast-forwarded through the queue, so the code path is the same). Tasks queued behind them form the next batch.
- Possible later relaxation: a database task may join a batch if it is the only database task and all others are app-only, with one approval for the batch (already true today: "one approval covers the batch"). Left as Q4.

### 6. Fast-forwarding main and reusing the green result

- When the integration branch is green and `main` is still at `base_sha`: fast-forward `main` to the tested sha (`PATCH refs/heads/main`, force false). `main` now holds exactly the tested commits, so the push-to-main run can skip checks.
- **Reuse:** `deploy.yml`'s `check` job on `push` to `main` first asks "is this sha already green?" (a small step: query check runs for the sha via the API; an integration-branch run of the same sha counts because the sha is identical, since the fast-forward creates no new commit). If green: skip `check`, go straight to the production job and its approval. Without a fast-forward (main moved), the sha differs and checks run as normal.
- If `main` moved meanwhile (a hotfix, a repo-only merge): rebuild once on the new main (re-run integration and checks). One retry; then fall back to sequential.
- PRs show as merged automatically (their heads are ancestors of main). Closing the PR cleans up previews as today.
- Deploy runs once; `deployReported`/`reconcileProd` match on `deploy_sha`, which equals the tested sha. Every member gets the same `deploy_sha` as now.
- The integration branch is deleted after the fast-forward or when the batch is abandoned.

### 7. Native queue vs custom (detail)

| | GitHub merge queue | Custom (this plan) |
|---|---|---|
| Combines several PRs into one check run | Yes, "build concurrency" and "merge limits" (min/max group size, wait time). Group gets one run of `merge_group` checks | Yes |
| Conflict handling | None: a PR that conflicts is dropped from the queue. No mechanical/AI resolvers | Our resolvers on the integration branch |
| Culprit finding | Bisects implicitly: the failing group is removed and the rest re-formed, but retesting is sequential and whole-group | Targeted (quick path, then bisect) |
| Fast-forward / reuse of result | Native: the tested group ref is what lands | We implement it |
| Setup | Rulesets / branch protection with merge queue on `main`. **Requires** an org repo or a plan that supports it (public repos, or GitHub Team/Enterprise for private); `merge_group` trigger in every app workflow | Works on any repo |
| Approval gate | PR approval, not our four-digit code or Environment approval flow; the merge still happens "by the queue", fine for us since approval is already collected | Our own |
| Fit with OpenPocket | Per-repo admin settings we do not control with the current token scope, one more manual onboarding step; external state to read | Everything in OpenPocket |
| Maintenance | None | We own it: more code and tests |

Recommendation: see "Decision" above. The table's conclusion is that the native queue meets R1 to R6 and covers R7 through the existing task-branch resolvers, so the custom queue is a fallback for repos where it is not offered. The template change (`on: merge_group`, plus `queue/**` for the fallback) keeps both open. Raised as Q3.

### 8. Actions minutes saved (estimate)

Assumptions: a check run is about 4 minutes (the template's `check` job has a 15-minute cap; typecheck, test, build), billed per minute on a Linux runner. The prod deploy is the same in both cases and not counted. For a batch of n tasks, ignoring the PR's first check which both flows have:

| Batch size | Today (checks) | Queue (checks) | Saved per batch |
|---|---|---|---|
| 1 | up to 2 (branch update re-run, push to main) | 1 (integration), push reuses it: 1 | about 4 min |
| 3 | 3 branch-update re-runs + 1 push run (some cancelled) ≈ 4 runs ≈ 16 min | 1 run ≈ 4 min (about 8 to 12 with one bisect) | about 12 min (4 to 8 when failing) |
| 5 | ≈ 6 runs ≈ 24 min | 1 run ≈ 4 min | about 20 min |

Real saving depends on how often batches form: if the owner approves tasks one at a time, minutes saved are about one check run per deploy. These figures are estimates; step 1 of the build should record real minutes per batch (run durations from the Actions API) so the claim can be confirmed. Plan for the first month: log, then decide.

The bigger win is not minutes but a green `main` and fewer half-finished batches.

## Migration in small safe steps

Path 1 (native queue, preferred) first; the numbered custom steps below apply only to the fallback.

**Path 1, native queue:** (a) check the account and repo eligibility and the plan (Q3), no code; (b) measure batches today (step 1 below); (c) template: `merge_group` trigger and "sha already green" skip on push to `main` (step 4 below); (d) OpenPocket enqueues instead of merging, behind the `merge_queue` flag, for OpenPocket itself first, with the "alone" rule and send-back on removal from the queue; (e) read the queue and Deployments API states instead of `prod_state` reconciliation (shrink `reconcileProd`); (f) rollout per project.

**Path 2, custom queue:** each step ships behind a per-project flag `merge_queue` (default off; `off` = today's behaviour), is tested, and can be reverted alone.

1. **Measure only.** Record per batch: members, check runs started, minutes (from run timing), conflicts. No behaviour change. Test: unit tests for the recorder.
2. **Persist the queue.** `merge_batches` table (additive, `IF NOT EXISTS`), `ProdQueue` writes to it, resume reads it. Behaviour identical. Test: restart resumes a queued batch.
3. **Integration branch builder, dry run.** `integrate.yml` + OpenPocket service build `queue/<project>-<id>` from the members and report green/red, **without** touching `main`; the old sequential path still does the real merge. Shadow mode lets us compare the outcome with what really happened. Tests: `resolver.test.ts`-style tests against real git repos for merge order, conflict, drop.
4. **Template change.** `queue/**` runs checks only; `check` on push to `main` skips when the sha is already green. Backwards compatible: apps without the change simply re-run checks (no saving, no harm). Re-sync writes it like other template changes.
5. **Fast-forward for single-member batches** (flag on for OpenPocket itself first). Real merge through the queue for a batch of one; cheapest case, exercises the fast-forward and reuse.
6. **Multi-member batches** with conflict handling (mechanical, AI, drop) and the main-moved retry.
7. **Failure handling:** quick path, bisect, culprit send-back, fallback to sequential after 3 rounds.
8. **Rollout** per project, window setting in the web Projects page, History/notice lines ("Combined 3 tasks, one check run"), docs and CLAUDE.md bullet.
9. Optional later: GitHub merge queue as the build step (Q3).

Failure modes to test throughout: main moves during integration; PR head changes after join (re-check `head sha`; mismatch drops the task); server restart mid-batch; integration run cancelled; approval window expiry (task approved by code is valid for the hour only: a task whose approval lapses while waiting is dropped and asks again).

## Open questions
### Q1. Should the merge queue own the whole prod batch (including when tasks are collected), or only the build step, leaving the "Prod deploy train redesign" task to decide when batches form?
Context: that train plan is not on main or any branch yet, so the boundary cannot be checked; two plans owning the window would collide.
Assumed: the train owns who and when; this plan owns turning a batch into one tested commit on main. Whichever lands second adapts.
Type: technical
Answer: the train owns who and when; this plan owns turning a batch into one tested commit on main. Whichever lands second adapts. (Owner accepted this on 2026-11-20.)

### Q2. Should this plan wait for the train plan to be written before any build task starts?
Context: build steps 1 to 4 (measure, persist, dry run, template) do not depend on it; steps 5 to 8 do.
Assumed: yes for steps 5 to 8, no for 1 to 4.
Type: business
Answer: yes for steps 5 to 8, no for 1 to 4. (Owner accepted this on 2026-11-20.)

### Q3. GitHub native merge queue, Mergify, or custom?
Context: owner direction is to lean on existing tools. Native covers batching, culprit isolation and reuse of the tested ref; it has no resolvers (handled on the task branch instead) and may not be offered for repos under a personal account. Mergify is the hosted alternative.
Assumed: native first where the repo supports it; Mergify only if the owner wants a tool for the other repos; custom only if neither fits. Needs one fact from the owner: are the app repos under a personal account or an organisation, and on which GitHub plan?
Type: technical
Answer: Owner believes the repos (kupferco/...) are under a personal account, not an organisation, on the GitHub Free plan. Check this from the GitHub API (is kupferco a User or an Organization, and which plan). GitHub's native merge queue needs organisation-owned repos and is limited on Free for private repos, so if it is not available, do not pay for an upgrade or Mergify: build the small custom queue in OpenPocket instead. Native queue only if it turns out to be available at no extra cost.
Checked 2026-11-20 with the GitHub API: `kupferco` is an account of type `User` (personal), not an Organization. Native merge queue is therefore not available, so the decision is the small custom queue (Decision section, tasks below); no Mergify, no upgrade.

### Q4. Do database and workflow tasks run alone, never in a combined batch?
Context: safer approvals and an unambiguous culprit, at the cost of fewer combined deploys when such a task is in the group.
Assumed: they run alone (as batches of one), the rest combine around them.
Type: technical
Answer: they run alone (as batches of one), the rest combine around them. (Owner accepted this on 2026-11-20.)

### Q5. How long should the collection window be by default?
Context: a longer window combines more tasks but delays the first deploy. Today it is 10 s.
Assumed: 120 s for projects that turn the queue on, 10 s otherwise; hard cap 5 min; owner can change it per project.
Type: business
Answer: 120 s for projects that turn the queue on, 10 s otherwise; hard cap 5 min; owner can change it per project. (Owner accepted this on 2026-11-20.)

### Q6. May OpenPocket fast-forward `main` itself, and is skipping checks on that push acceptable?
Context: the sha is identical to the tested integration commit, so the checks already ran on exactly that code; prod still waits for the GitHub Environment approval.
Assumed: yes, only when the sha is green and `main` was untouched since the batch began.
Type: business
Answer: yes, only when the sha is green and `main` was untouched since the batch began. (Owner accepted this on 2026-11-20.)

### Q7. When a task is the culprit, should the rest ship without it automatically?
Context: shipping the rest without asking is faster; it changes what the owner approved as a set (they approved each task separately).
Assumed: yes, automatically, with a notification per dropped task.
Type: business
Answer: yes, automatically, with a notification per dropped task. (Owner accepted this on 2026-11-20.)

### Q8. Roll out to OpenPocket itself first, then other apps?
Context: OpenPocket has the most tasks per day and its own preview and test setup; apps need the template change.
Assumed: yes (if its repo supports the native queue), OpenPocket first for two weeks, then per-project opt-in; default stays off.
Type: business
Answer: yes (if its repo supports the native queue), OpenPocket first for two weeks, then per-project opt-in; default stays off. (Owner accepted this on 2026-11-20.)

### Q9. Is a 4-minute check run a fair basis for the saved-minutes estimate?
Context: real run lengths per app are unknown until step 1 measures them.
Assumed: yes as a placeholder; the measured numbers replace it after step 1.
Type: technical
Answer: yes as a placeholder; the measured numbers replace it after step 1. (Owner accepted this on 2026-11-20.)

## Suggested tasks

Native queue and Mergify are ruled out (Q3), so the chain builds the custom queue, following the Migration steps. Each task is behind the per-project `merge_queue` flag (default off), and each depends on the one before unless stated.

1. Measure prod batches: record members, check runs, minutes and conflicts per batch, no behaviour change (Migration step 1).
2. Persist the queue: `merge_batches` table, `ProdQueue` writes and resumes from it, behaviour identical (step 2, after 1).
3. Integration branch builder in shadow mode: `integrate.yml` and the service build `queue/<project>-<id>`, report green or red, never touch `main` (step 3, after 2).
4. Template change: `queue/**` runs checks only, and checks on push to `main` skip when the sha is already green. Backwards compatible (step 4, after 1; can run in parallel with 2 and 3).
5. Fast-forward for batches of one, OpenPocket first, database and workflow tasks always alone (step 5, after 3, after 4).
6. Multi-member batches with conflict handling (mechanical, AI, drop) and the main-moved retry (step 6, after 5). Starts only once the train plan's boundary is known (Q2).
7. Failure handling: quick path, bisect, culprit send-back with the error, automatic shipping of the rest with a notification per dropped task, fallback to sequential after 3 rounds (step 7, after 6).
8. Rollout: window setting (120 s default when on) in the Projects page, History lines, docs and CLAUDE.md bullet, then per-project opt-in (step 8, after 7).

## Note from plan #554 (preview-first feature releases)

The feature branch replaces the custom integration-branch queue: the train carries only feature PRs and single-task features, and several approved features go out one after another. The measure-first steps here stay; the combined-branch step is dropped. See `docs/features.md`.
