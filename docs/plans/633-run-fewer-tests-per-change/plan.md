# Plan: Run fewer tests per change

- Task: #633
- Title: Run fewer tests per change
- Date: 2026-11-29
- Link: https://<your-instance>/?task=633

## Summary

The API suite is 170 files and about 1,282 `test(` blocks (the brief says 1,370; the difference is parameterised tests) run by `tsx --test src/*.test.ts` in about 70 s. It runs in full on the PR (final round) and again on the prod push unless `checks-ok-<tree>` was recorded. Task 628 already removed most of the *overhead* around tests (gate jobs, wide web rules, `rest` on push). What is left is the test step itself. Recommendation: keep node's runner, add one import-graph "affected tests" selector that the existing targeted round and the final PR check share, run the full suite once on the PR tree (reused by tree after merge, as today) plus a nightly full run as a safety net, and make failures name the test. Do not move to Vitest now.

## What exists today

Read for this plan: `docs/diagnoses/627-too-many-checks-per-task/findings.md`, `docs/actions-usage-baseline.md`, `docs/faster-task-runs.md`, `.github/workflows/deploy.yml`, `templates/deploy-cloudrun.yml`, `CLAUDE.md`, git history of #607, #610, #625, #628. **Not readable from this session:** tasks 565 and 423 (backlog tasks, nothing in the repo and the task tool was not permitted). Their rows below come from the brief's one-line descriptions only; Q1 asks the owner to paste or confirm them.

| Piece | What it does | Where |
|---|---|---|
| #607 CI efficiency (live) | R1 reuse by tree: a pass is stored as artifact `checks-ok-<tree>` (14 days); any run on the same tree skips checks. R2 no-change runs push nothing. R3 deploy needs `verified`. R4/R6 docs-only PRs skip checks. R5 Postgres only for `ui:check`. R6 sync-staging folded into deploy. | `deploy.yml` step "Reuse this tree's result", `docs/actions-usage-baseline.md` |
| #479 in-between rounds (live) | A follow-up carries label `op-light`: typecheck + *targeted tests* + build, no browser check, no preview, pass recorded as `checks-light-<tree>`, never a full check. Final round (label removed) runs the full suite and `ui:check`. | `docs/faster-task-runs.md`, step "Targeted tests (in-between round)" |
| Targeted tests (in the #479 round) | Name-based: `foo.ts` to `foo.test.ts` only, plus `legacy.test.ts` and `scrub.test.ts` as guards. Not import-based: a changed `lifecycle.ts` runs `lifecycle.test.ts` but not the 20 tests that import it. | same step in `deploy.yml` |
| #534 preview rule and `checks-light` reuse (live) | Preview only for visual tasks; light pass reused by the preview switch and by the final round (`rest`), which then runs only full tests plus `ui:check`. | `previewrule.ts`, `deploy.yml` |
| #610 two failing guard tests (live) | Fixed old-name references so guard tests (`legacy.test.ts`) pass. Shows the cost of repo-wide guard tests: they read many files and break when unrelated tasks add text. | commits `6d142b2d`, `e3604900` |
| #627 diagnosis, #628 fix (live) | Found about 60% of the minutes avoidable. #628 folded `changes` and `visual` into `check`, narrowed `ui:check` to real web files, reuses typecheck/build from `checks-light` on the prod push, waits for the batch's new run, records `checks-ok-<tree>` in the template. Still open from the 10 suggested fixes: #2 do not merge main unless it conflicts, #3 reuse for merge-main-only heads, #8 one label per round. | `findings.md` "Suggested fixes", `deploy.yml` |
| #625 auto switch off useless previews (going live now) | `previewrule.ts` also treats database-only changes as no preview. Touches previews only. | commit `f0993019` |
| #565 change types and regression control (backlog, planning) | Not readable. Per the brief it is about change types and regression control, so it likely wants to decide *how much testing a change type earns*. | brief only |
| #423 task flow efficiency score (backlog) | Not readable. Per the brief it measures task flow efficiency; test time would be one input. | brief only |
| #366 D1 `actions:usage` script | Measures Actions minutes per workflow; the only way to confirm any saving here. | `scripts/actions-usage.mjs` |

Where they overlap or conflict:

1. **Two ideas of "which tests".** The targeted round picks tests by file name; the final round and the prod push run everything. Anything smarter (import graph) would be a third selector unless it replaces the name rule. This plan makes it *the* selector.
2. **Reuse is by tree, selection is by file list.** `checks-ok-<tree>` and `checks-light-<tree>` say "this exact tree passed". A test selector says "these tests are enough for this diff". They compose, but the artifact must say what was run (full or selected), or a selected pass could be mistaken for a full one. Today `checks-light` already carries that distinction; a selected pass on the PR must not become `checks-ok`.
3. **#628 attacked overhead, not tests.** `npm test` is 69 s of a 278 s full check; `ui:check` is 128 s. This plan only touches the 69 s (plus web/agent tests). It does not reopen #628's open items (merge-main rules, label events); those stay a separate task.
4. **Guard tests defeat selection.** Tests that read many repo files (`legacy`, `gates`, `guides`, `notifytable`, `rawstate`, `transitions`, `vault`, `scrub`) depend on files they do not import. Import-graph selection misses them; they must be an always-run list (today two of them are, hard-coded).
5. **#565 and #423 may define the same thing from another side** (what a change type earns; a score). See Q1 and Q2.

What this plan replaces, extends or leaves alone:

- **Replaces:** the name-based "Targeted tests" shell loop (one selector for light and final rounds).
- **Extends:** `checks-light` / `checks-ok` records (they also store what ran); the failure text (`explainFailure`, `knownCause`).
- **Leaves alone:** tree reuse (R1), docs-only skip, the full-check-before-prod rule from #607, `ui:check` and preview rules (#534, #625, #628), usage limits, the merge-main work (#627 fixes 2, 3, 8).

## Options

Numbers: the full API suite is about 69 s of the 278 s full check; Actions bills each job to the minute, so saving 40 s inside one job only shows in minutes when it crosses a minute boundary. Time saved below is per check run and is an estimate, not measured.

### Option 1. Run only tests related to changed files (import graph)

- **How.** A small script builds the import graph for `apps/api/src` (and `apps/web/src`), maps changed files to reverse-dependent test files, adds an always-run list (guard tests, and every test when a "global" file changes: `package-lock.json`, `tsconfig`, `schema.sql`, `.github/workflows/`, test helpers, `lifecycle.ts`-style hub files above a fan-out threshold). Then `tsx --test <files>`.
- **Tools considered.** Vitest `--changed` / `related`, Jest `--findRelatedTests` and `madge` / `dependency-cruiser` / TypeScript's own `ts.createProgram` import resolution. Nx or Turborepo "affected" works at package level only (three packages here: api, web, agent), so it would skip whole packages but not tests inside `api`, where nearly all tests live. Its caching gives the same as tree reuse. Not worth the dependency.
- **Effort.** Small to medium: about 150 lines of Node using the TypeScript API (no new dependency), plus tests for the selector.
- **Saving.** Typical task touches 2 to 6 source files. A hub file (`service.ts`, `types.ts`) is imported by many tests, so the median selected set is probably 15 to 40% of the suite; about 40 to 55 s of the 69 s on most PR runs. Hub changes still run most of it.
- **Risk.** Medium. Misses: dynamic imports, tests that read files (guards), test-only data files, JSON/SQL fixtures. Mitigation: the always-run list, fail-open to the full suite on anything unknown, and the nightly/post-merge full run (option 3) catching a miss.

### Option 2. Move from node's runner to Vitest

- **What it takes.** Every test file imports `node:test` and `node:assert`; 170 + 6 files and the `agent` package. Vitest has a different `test`/`describe`/`mock` API (`mock.method`, `t.mock`, `t.after`, `describe` skips and snapshot-free asserts all differ), a different module mocking model (`vi.mock` hoisting vs. none), and runs in workers by default, which breaks tests that rely on shared process state, `process.env` or a single DB. Tests that spawn real git repos (`resolver.test.ts`) and read files by relative path need checking one by one.
- **Gains.** `--changed` / `related` built in, a watch mode, better failure output, per-file parallelism (may cut 69 s to about 30 s on 2 cores; GitHub's standard runner has 2 vCPUs).
- **Effort.** Large: a codemod can do the imports, but fixing mocks and env-order assumptions across 1,300 tests is days of agent runs and many conflicting PRs while other tasks add tests.
- **Risk.** High at the cut-over (silently weaker assertions if `assert` shims differ), low after.
- **Verdict.** Not needed for any of the five asks: option 1 and 5 can both be done on node's runner. Revisit only if Q5 says the owner wants Vitest for its own sake.

### Option 3. Full suite once, after merge, or nightly

Today: full on PR (final round), reused by tree on the prod push when the tree is identical; otherwise full again (a miss when main moved). Variants:

- **3a. Selected tests on the PR, full only on the prod push (after merge).** Saves the most before merge; a miss is found after merge, when prod deploy is gated on `check`, so it blocks the deploy, not prod itself. But it fails a batch for everyone and costs a revert-and-fix round. Risky with the train (#368) batching tasks.
- **3b. Selected on the PR, full on the PR's final round, never again (rely on tree reuse).** Already the case when the tree matches. No new saving.
- **3c. Selected tests on every PR run, the one full run on the final round of the PR (the run before approval), nightly full on `main` as the net.** Prod push reuses the final tree's `checks-ok` as now; when main moved and the tree differs, run the *selected* set for the merge diff plus the guard list on the push, not the full suite. The nightly run catches what selection missed.
- **Effort.** Small once option 1 exists (it is a workflow condition and a schedule trigger).
- **Risk.** 3a medium-high, 3c low-medium. The #607 rule "the full check before prod can never be switched off" is what 3c relaxes on the push; it needs an explicit owner decision (Q3).

### Option 4. How it fits the existing targeted round and tree reuse

One model, three levels, one script (`scripts/affected-tests.mjs`):

| Where | Tests run | Recorded as |
|---|---|---|
| In-between round (`op-light`) | affected set | `checks-light-<tree>` (as now) |
| Final PR round (label removed, nothing recorded for the tree) | **full** | `checks-ok-<tree>` (as now) |
| Prod push, tree has `checks-ok` | none (reuse, as now) | none |
| Prod push, tree has no record (main moved) | affected set for the merge diff vs. the last recorded tree, plus guards (needs Q3) | `checks-ok-<tree>` only if the affected set equals the full set; otherwise `checks-affected-<tree>` |
| Nightly on `main` | **full** | an issue / notification on failure |

The artifact content becomes a small JSON ({tests run, mode: full or affected}) instead of the tree string; the verdict step treats only `full` as `checks-ok`. Fail-open everywhere: no list, unreadable graph, any error means full.

### Option 5. A clearer failure summary that names the failing test

- **Today.** `npm test` runs node's default reporter. On GitHub (no TTY) that is TAP, where failures are buried in thousands of lines and the tail shows only the totals; `explainFailure` / `knownCause` then has to guess from the log tail.
- **Proposal.** Use two reporters at once (`--test-reporter=dot` to stdout for a short log, `--test-reporter=./scripts/test-reporter.mjs` for a file): a custom reporter writes one line per failure (`FAIL apps/api/src/foo.test.ts > test name: assertion message, file:line`) to the job summary (`$GITHUB_STEP_SUMMARY`), as `::error file=...,line=...::` annotations (visible on the PR), and as the last lines of the log, so the existing log-tail reader finds a known cause. Re-print failures once at the end of the run. Works for the node runner, so no Vitest needed.
- **Effort.** Small. **Saving.** No minutes, but removes the "find the failing test" round (usually a diagnosis run, #527) and gives `failure.ts` a precise cause. **Risk.** Low (stdout format only; the process exit code is unchanged). `npm test` for web and agent get the same reporter.

## Recommendation

One coherent approach, in this order:

1. **Failure summary first** (option 5): smallest, no risk, and it makes every later step safer because a missed or failing test names itself.
2. **One affected-tests selector** (option 1, with the always-run list and fail-open) replacing the name-based shell loop in the in-between round. Same script runs in `deploy.yml` and `templates/deploy-cloudrun.yml` (the template needs it copied, so it reaches apps later, like #628's copies).
3. **Full suite only at the final PR round, plus a nightly full run on `main`** (option 3c). The prod push reuses by tree, and only when the tree is new does it run the affected set (Q3). The #607 rule changes from "full check before every prod" to "the tree was fully checked once, and anything since is covered by the affected set and the nightly".
4. **Stay on node's runner** (option 2 not done now).

Expected effect, per task: in-between rounds drop from "name matched tests" (already small, about 10 to 20 s) to "import matched tests" (a bit larger, safer: about 20 to 40 s) so *this* round slightly costs more for much better coverage; the final PR round is unchanged (full); the prod push after a main move drops from about 70 s of tests to about 25 s; nightly adds one full run (about 5 min) a day. Net Actions minutes per task: small (roughly 1 to 3 min), because #628 already took the big overhead. The honest finding: **the test step is no longer the main cost**; `ui:check` (128 s) is, and it is out of scope here. If the aim is wall-clock time for the owner, running `npm test` and `ui:check` in parallel jobs (#627 fix 9) saves more than any test selection.

Not recommended: Vitest migration, Nx/Turborepo, dropping the final full run before merge.

## Measuring

- Record per run: tests selected, tests total, test-step seconds (from the reporter, written to the job summary and to `usage`).
- Before/after with `npm run actions:usage` (D1) over a week, as `docs/actions-usage-baseline.md` already asks for. Nothing has been measured after #628 either, so take a baseline first.
- A miss counter: a nightly failure that the selector would not have run. If more than one in a month, widen the always-run list.
- Ties to #423 (efficiency score) if it exists as designed: test seconds per task becomes one input, not a second metric.

## Overlap with other open plans

Read `docs/plans/*` on main. No plan on main covers test selection. `docs/plans/366-central-task-rules-audit` (D1/D2) is the origin of R1 to R6 and is extended, not contradicted. `docs/plans/368-prod-deploy-train-redesign` and `369-merge-queue-for-combined-deploys` decide when a prod push happens and whether a queue builds a merge group: if 369 tests a merged group before main, the "prod push with a new tree" case in option 4 may disappear (Q4). `docs/plans/475-rethink-how-previews-work` and `590` concern previews, not tests. Other open planning branches were listed with `git branch -r`; none about tests or checks exist except `origin/feat/plan-conflict-strategy` (conflict resolution re-runs checks, which this plan's affected set would serve).

## Suggested tasks

1. Failing test names in CI output: custom node test reporter, job summary and annotations, last-lines recap, `knownCause` reads it (`apps/api/src`, `scripts/`).
2. Affected-tests selector script: import graph, always-run list, fail-open, tests for the selector (script and tests only, no workflow change).
3. Use the selector in the in-between round and the prod push, record what ran in the artifact (after 1, after 2): workflow change in `deploy.yml`.
4. Nightly full run on main and failure notification (after 3): workflow change.
5. Same selector and records in the app template (after 3): workflow change in `templates/deploy-cloudrun.yml`.
6. Show test seconds and selected/total in the task card History (after 3): visual change, UI only.

## Open questions

### Q1. Can you paste or confirm what tasks 565 (change types and regression control) and 423 (task flow efficiency score) decided?
Context: this session could not read them. If 565 already defines which tests a change type earns, the selector should follow it instead of file paths.
Assumed: neither decides anything about test selection yet, so this plan goes ahead and they adopt it later.
Type: business
Answer: Neither 565 (change types and regression control) nor 423 (task flow efficiency score) has been built; both are unexecuted backlog planning tasks. But 565 overlaps strongly with this plan: it also decides which checks run from what a change touches (change types by path). Treat them as ONE design: this plan and 565 must be merged into a single model (change types and the affected-test selector together), not two layers. 423 only measures (see Q2). Also related: the live file tracking plan (task 614, a register of which task/agent is working on which files, to reduce conflicts). The plan should check how file tracking and the selector share the same "which files does this change touch" data, and not duplicate it.

### Q2. Should test time become an input to the efficiency score (423) rather than a new metric?
Context: avoids two scoreboards for the same thing.
Assumed: yes, test seconds and selected/total are recorded now, and 423 reads them later.
Type: business
Answer: Yes. Keep it the same metric: test seconds and selected/total are recorded now as inputs to the task flow efficiency score (423), not a new metric. The owner considers that score an important metric, so 423 reads them later.

### Q3. Is it acceptable that a prod push on a new tree runs only the affected tests (plus the nightly full run) instead of the full suite?
Context: this relaxes the #607 rule "full check before every prod". It is where most of the saving after merge comes from, and where a miss would block a batch.
Assumed: yes for apps in this repo, once the nightly run exists; no, keep full on the push, for apps built from the template until they have run the selector for a while.
Type: business
Answer: Yes for apps in this repo, once the nightly full run exists: a prod push on a new tree runs only the affected tests. Keep the full suite on the push for apps built from the template until they have run the selector for a while.

### Q4. Will the merge queue (plan 369) test a merged group before main moves?
Context: if yes, the "push with a new tree" case mostly disappears and option 3c needs less.
Assumed: not decided, so build 3c as written and revisit after 369.
Type: technical
Answer: Yes: test the merged group before main moves, for batches of two or more tasks (skip for a batch of one). Keep it one rule, not a new rule system: the same selector takes the union of all files changed in the batch and runs the tests affected by any of them, plus the always-run guard tests. It costs one extra run per batch and catches changes that are safe alone but break each other. Matters more once tasks are bundled into features. Coordinate with the merge queue plan (369).

### Q5. Do you want Vitest for its own sake (watch mode, speed, UI) or only for fewer tests?
Context: Vitest is a large migration of 1,300 tests and is not needed for the five asks.
Assumed: only for fewer tests, so stay on node's runner.
Type: business
Answer: Only for fewer tests. Stay on node's test runner and follow the recommendation (custom import-graph selector, no Vitest). The owner is open to an open source framework only if it clearly makes life easier; revisit later if the selector proves hard to maintain.

### Q6. Is a nightly full run on `main` (about 5 min a day) acceptable, and who is told when it fails?
Context: it is the safety net for selection misses and costs about 150 Actions minutes a month.
Assumed: yes, a push notification through `announce`, with the failing test names.
Type: business
Answer: Yes to a nightly full run on main, but the frequency must be a per-project setting, not fixed. Options per project: full suite on every deploy, on every feature deploy, or once a day in the evening. Reason: the owner plans to bundle tasks into features and deploy a feature in one batch, so deploys will be less frequent and he wants control. Default for now: nightly. Failure notification as assumed: a push notification through announce, with the failing test names.

### Q7. Should the guard tests (legacy, gates, guides, notifytable, rawstate, transitions, vault, scrub) always run?
Context: they read files they do not import, so selection cannot see them; they cost about 10 s together.
Assumed: yes, a named always-run list in one file, with a test that fails when a new file-reading test is not listed.
Type: technical
Answer: Yes: the guard tests (legacy, gates, guides, notifytable, rawstate, transitions, vault, scrub) always run, as a named always-run list in one file, with a test that fails when a new file-reading test is not listed.

### Q8. Should `npm test` and `ui:check` run as parallel jobs (diagnosis 627 fix 9) as part of this?
Context: it cuts about 2 minutes of wait per full check, more than test selection does, but adds one job-minute rounding and is a separate pipeline change.
Assumed: no, leave it to the 627 follow-ups.
Type: technical
Answer: Yes: run npm test (unit tests, about 1 minute) and ui:check (browser layout checks, about 2 minutes) as parallel jobs, as part of this plan, instead of leaving it to the 627 follow-ups. It saves wall-clock waiting time, not Actions minutes, since both still run.
