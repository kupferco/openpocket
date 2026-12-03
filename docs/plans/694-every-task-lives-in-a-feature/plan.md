# Plan: Every task lives in a feature

- Task: OP-656
- Title: Every task lives in a feature
- Date: 2026-12-01
- Link: /?task=OP-656

## The one rule

**Every task that can change the app lives in a feature. A task's pull request merges into its feature's branch, never into `main`. A feature's pull request is the only thing that merges into `main`.** A feature with one task is still a feature. There is one kind of feature, one set of stages and one set of rules; "solo" disappears from the words, the code and the screens.

Whenever a task is created it gets a feature named after the task (renameable), unless the owner picks an existing one. The owner never has to create a feature first, and never has to know one exists when the work is small.

## What exists today (read for this plan)

`releaseengine.ts`, `releases.ts`, `taskrules.ts`, `featureapi.ts`, `docs/features.md`, `service.ts` (`startTask`, `enqueueProd`, `soloGoOut`, the PR step).

- OP #669 already gives every task a feature: `startTask` calls `ensureSoloRelease` (a `releases` row with `solo = true`). So "every task has a feature" is mostly true in the database. What is **not** true is the rule behind it:
  1. **The task's PR is opened against `main`** (`createPull(..., project.defaultBranch, ...)`, `service.ts` PR step). That is the OP-632 failure: the PR is a normal PR to `main`, so anyone (or the board's older paths) can merge it and it ships by itself, outside its feature. Same for the hand-merged PRs: GitHub's Merge button works on a PR into `main`, and the board's record then disagrees with the code.
  2. The feature branch `release/<n>-<slug>` is created only at approve time (`approveIntoFeature` → `ensureBranch`), and a second PR (task branch to feature branch) is opened and merged at that moment. A task therefore has two PRs in its life, the first one pointing at the wrong place.
  3. **Two deploy paths.** A solo task goes out through `soloGoOut` (approve into feature and go out in one call, from `enqueueProd`); a real feature goes through `goOut`. `checksGate` returns early for `r.solo`, so a solo feature skips the whole-branch check that a real one waits for; `addTask` and `joinAtCreation` refuse a solo feature; `previewslots.ts`, the Features list and `featureapi.ts` filter `solo` out; the deploy event says "One-task feature deploy."
  4. Wording: `soloTitle`, "solo feature", "a feature of one", "hidden in the list" in code, `docs/features.md`, `CLAUDE.md` and plans #554/#645/#674.
- There is **no deploy lock of ours** any more (OP #669): GitHub's `deploy-production` concurrency group is the only serialiser. So "the lock" in this plan means that group, and the one-feature-at-a-time staging slot. Both already apply to every feature equally; the plan keeps it that way.

## 1. Lifecycle (task and feature)

**Task:** created → feature chosen or made (branch `release/<n>-<slug>` created from `main` right then) → coding run on `feat/<task>` → task PR opens **against the feature branch** → checks and preview on the task PR → *Approve into feature* merges it (merge commit, as today) → in feature.
**Feature:** Building (tasks arriving) → *Approve feature* → checks on the whole feature branch (the full run, never switchable off) → staging and QA only if the project rules say so → feature PR merges into `main` → deploy → Live → closed. A task is Live when its feature is.
**Close:** a task closed before it is approved leaves the feature; the feature stays open while it has tasks and is closed when empty (Q6).

**One-task feature on the board.** The two chores must read as one. Proposal: when a feature has exactly one task and the project's rules need no staging or QA, the task card's main button is **Approve and go live** (one tap, one confirmation, today's deploy sheet). It does two engine steps in order (approve into feature, then feature approve with the whole-branch checks wait) and History records both rows. With staging or QA on, the button reads **Approve into feature** and the feature page takes over, as for any feature. The feature page exists for every feature but is not the front door for a one-task feature: the Tasks list is. In the Features list a one-task feature shows like any other ("1 of 1 tasks in"); it is visible there (the "one place to see everything"), with the tag "1 task" rather than a different kind. No "solo" anywhere.

## 2. What changes in the engine

1. **Feature at creation, every entry point.** One function `featureFor(task, chosenFeatureId)` (replaces `ensureSoloRelease` and the `joinAtCreation` branch in `startTask`) called by every creator: `start_task` and the board (`startTask`), backlog and awaiting tasks (feature made when created, not when started), sketches made real (`start_sketch`/`make_sketch_real`), `plan_to_tasks` and `spawnTasksFromPlan` (all tasks of one plan in **one** feature named after the plan, unless the owner splits them; Q3), `turn_diagnosis_into_task`, `track_pull_request` (an untracked PR is retargeted, see 3), follow-ups (`continue_task`, steer: same task, same feature, nothing new), and the dependency chain: a task that `depends_on` another task goes in that task's feature by default. A test lists every `createTask` caller and fails when one skips `featureFor` (same pattern as the `taskIdArg` test).
2. **PR base = feature branch.** The PR step opens the task PR with base `release/<n>-<slug>`. The task branch is cut from the **feature branch head** (not `main`) through the workflow's existing `base` input, so the second task of a feature builds on the first. The workflow's "bring in the latest default branch" step stays (it keeps the feature current with `main`). `approveIntoFeature` stops opening a second PR: it merges the task's own PR (`mergePull` on `t.prNumber`), so one task has one PR. A second guard: the PR check/`refresh` reads a task PR whose base is not its feature branch as wrong and fixes it (retargets via GitHub's change-base call) once, quietly.
3. **Nothing can reach `main` except a feature PR.** A repo-level safety net, because the board cannot stop a human clicking Merge: the ruleset (set by onboarding, already writes the workflow and secrets) restricts merges into `main` to PRs whose head branch starts with `release/`. For the owner's own repos this is one manual step the first time (Q7). Without it, hand-merging a task PR now merges into the feature branch, which is harmless (it is only an early approve) and `refresh` records it as "approved into the feature on GitHub".
4. **One going-out path.** Delete `soloGoOut`, the `r.solo` early returns (`checksGate`, `addTask`, `joinAtCreation`), the `solo` column use and the "One-task feature deploy" text. `enqueueProd` for a task becomes: approve into feature (if not yet), then `goOut`. `deploy_to_prod` on a task says "the feature goes out" for every task (today only for tasks in real features). The opt-in train (`train_enabled`) and its tables are out of scope and stay until their soak ends.
5. **The lock.** Unchanged and now uniform: one `deploy-production` concurrency group per project in GitHub (FIFO, `cancel-in-progress: false`), per-feature claim (`claimGoingOut`), one staging slot per project. A one-task feature takes the staging slot only when the project uses staging, exactly like any other.
6. **"Use staging" and "Require QA approval" for a one-task feature.** The same project rules apply, no exemption. With either on, every feature, including a one-task one, waits for staging and QA. This is the deliberate cost of "one set of rules"; the hotfix path (section 4) is the answer to speed.

## 3. What happens to what exists

- **Migration, one idempotent step at start** (`backfillFeatures`, replaces `backfillSoloReleases`), additive and safe twice:
  - Every `releases` row with `solo = true` stays as an ordinary feature; the flag is no longer read anywhere. Column dropped in a later clean-up (schema is additive). Titles are already the task titles.
  - Every open task with no feature gets one (as `backfillSoloReleases` does today).
  - **Open task PRs that target `main`** (OP-632 and the like): the feature branch is created from `main`, the PR's base is changed to it through GitHub, and the task's History gets one row "Retargeted to feature OP-F<n>". If the PR cannot be retargeted (closed, fork) it is left and shown in Needs action. Tasks already merged to `main` and waiting for their deploy are not touched: they finish through their existing deploy and become Live as today.
  - Tasks in real features: unchanged (their PR is already merged into the feature branch or still open to `main`; the latter are retargeted by the same step).
- **Tasks list.** The Feature column and the "In feature" chip now show for every task. The old rule "a solo feature shows no strip" (plan #674) is replaced: every task shows **Part of feature OP-F<n>** with its feature name; for a one-task feature that equals the task name, so the strip is quiet (one line, no extra box) when the names match.
- **Features list.** All features appear, solo ones included, with a "1 task" count. `featureapi.ts` no longer filters `solo`; `previewslots.ts` and `featureversions.ts` stop excluding them (one-task features may use a feature preview version only when the task preview is not enough, Q8).
- **MCP.** `start_task` description: "every task is put in a feature; pass `feature_id` to choose, else one is made". `deploy_to_prod`, `put_on_staging`, `deploy_to_staging`, `list_features`, `add_task_to_feature` descriptions lose "solo", "no feature". `add_task_to_feature` works on any task, moving it from its auto feature (which is closed when empty).
- **Docs.** `docs/features.md`, `CLAUDE.md` (the "Features always on" and "Features engine" entries), plan notes in #554/#645/#674 get a one-line pointer to this plan; `lifecycle` docs updated. A grep test (like `legacy.test.ts`) fails if "solo feature" or "feature of one" appears outside this plan and history.

## 4. Edge cases

- **Hotfix that must go out alone and fast, without a second path.** A hotfix is just a task in its own one-task feature (that is the default, so it is alone by construction: its PR touches only its own branch and `main`). "Fast" is a setting of the feature, not a path: an **Urgent** mark on the feature (task or feature page, one tap, owner/admin) that (a) sorts it first in Needs action and Going live, (b) lets it skip staging and QA when the project has them on (`skipStaging` already exists; QA skipped needs an explicit confirm and is written to History), (c) offers the one-tap Approve and go live, (d) never skips the whole-branch full checks. It cannot jump GitHub's deploy queue, and it says so ("another deploy is running; yours starts right after"). Same engine, same stages, one extra flag.
- **Diagnosis and planning tasks (no code).** Recommendation: **no feature**. They change only `docs/diagnoses/` or `docs/plans/`, deploy nothing, and today "Merge findings"/"Merge plan" is a docs merge. A feature would add a branch, a PR and a deploy event for nothing. The rule says "every task that can change the app"; a diagnosis or planning task cannot (the workflow already fails a diagnosis that touches app files). Their PR keeps targeting `main`. If a plan is turned into change tasks, those get a feature (Q3). If the owner prefers zero exceptions, the alternative is a feature whose deploy is a no-op because docs-only pushes deploy nothing; I do not recommend it (Q2).
- **A task in several features.** Not allowed: a task has one feature (as today, `tasks.release_id`). Work needed in two features is two tasks. The UI says so when someone tries.
- **Moving a task between features (OP-642).** Allowed while the task is not merged into its feature branch (open PR: retarget its base; in-feature: Take out first, then add elsewhere, as today). It is the same action as "choose another feature" at creation. The auto-created feature is closed if it becomes empty. I could not find OP-642's final rules on main; this plan only requires that its move uses `featureFor`'s retargeting, and asks the build task to follow whatever 642 settled.
- **Deleting an empty feature (OP-646).** A feature with no tasks and no merged work is deleted for real (branch removed); with history it is closed. An auto-created feature that becomes empty is closed/deleted automatically so the list does not fill with empty names. Same note about 646's exact rules.
- **Features open for days.** The feature branch drifts from `main`. Rules: the existing "bring in main" step runs on every task run and before going out; a feature older than a setting (default 7 days, `feature_stale_days`) shows "Open for N days, N commits behind main" on its page and in Needs action once, and the sweep merges `main` in when it can do so without conflict. Nothing closes it by itself. Auto-created one-task features rarely stay open because the one-tap approve covers them.
- **A task closed after the feature went Live,** or a Revert: unchanged from today's engine.

## 5. Overlap and ordering between features

OP-655 gave per-file overlap (`task_files`, folder-only entries ignored). With everything in features the question moves from task-to-task to **feature-to-feature**, and two cheap rules fall out:

1. **Within a feature** a task is cut from the feature head, so overlap with earlier tasks of the same feature is not a conflict but a dependency: later tasks see the earlier ones. The "Touches files task N is also changing" warning stays for tasks of the *same* feature that run at the same time.
2. **Between features** the overlap is computed over the union of each feature's declared/edited/merged files (same `overlapsOf`, nothing new). Shown on both feature pages ("Shares `a.ts`, `b.ts` with OP-F31") and as a chip in the Features list. Behaviour is **warn only first** (consistent with plan #614 Q2 and OP-655); the going-out step already handles a conflict by merging `main` into the feature once, and the order features go out is decided by whoever approves first. A setting for ordering ("wait for the overlapping feature to be Live") is a later step, not built here (Q5).

## 6. Fit with the Features list redesign and other plans

- **Features list redesign** (not started; sketches `yJDNoBo864Hw` and `TK_YRM_bXtMU` via plan #674; the "solo feature" sketch `k_PpqdEc2y6p` is discarded). The Features list becomes the one place to see everything: every task appears under its feature; the Tasks list gains the Feature filter and column for all tasks. Plan #674's "solo features hidden / no strip" defaults are replaced by this plan (see Q4). Plan #672/#673 builds in flight are not blocked: their only solo-dependent parts are the hidden-list test and the strip rule, which become "all features listed" and "quiet strip when names match".
- **#554** (feature engine): this plan completes it; decision "solo features, one kind of deploy" is made true by step 4 above.
- **#645** (train off, Q9 solo goes through the feature engine): consistent; this plan removes the remaining solo special case (`soloGoOut`).
- **#614/OP-655** (overlap): used in section 5; does not change it.
- **#657/#686** (refs): features are `OP-F<n>`, tasks `OP-<n>`; nothing changes.
- **#674**: overlaps (listed above) and needs the Q4 answer.

## 7. Build order: few, big tasks

See Suggested tasks. Four tasks, in this order, because each leaves the app working:

- Task 1 changes the model and flow underneath, with no screen change; tasks 2 to 4 are what the owner sees.
- The pipeline/ruleset change is its own task (a workflow/config change must not share a task with a visual one).

**By hand:** (a) answer the open questions; (b) one time per repo, the GitHub ruleset that allows merges into `main` only from `release/*` branches (the plan's task 3 writes it; creating a ruleset needs admin on the repo, Q7). Nothing else: the migration retargets open PRs by itself.

## Suggested tasks

1. One rule in the engine: `featureFor` at every creation entry point, feature branch made at creation, task PR opens against and merges into the feature branch (one PR per task), going-out path unified (`soloGoOut`, `r.solo` gates and wording removed), `backfillFeatures` migration that retargets open PRs, MCP descriptions, grep test, `docs/features.md` and `CLAUDE.md`. Tests for each entry point and the retarget.
2. Hotfix and one-tap flow, still logic only: the Urgent mark, Approve and go live for a one-task feature, stale-feature rules and auto-close of empty auto features, feature-to-feature overlap in `taskrules.ts`. (after 1)
3. Guard `main` (workflow/config): onboarding writes the ruleset that allows merges into `main` only from `release/*` heads, the re-sync checklist line and the cutover check. (after 1)
4. Screens: Feature column, "Part of feature" strip and chip for every task, Features list showing all features with the count, Approve and go live button, Urgent mark, stale and overlap lines, merged with the #674 build (feature view and task window). (after 2)

## Open questions
### Q1. Should a task's pull request always target its feature branch, with the task branch cut from the feature head?
Context: this is the core of the rule and the fix for OP-632. The alternative (task PR to `main` as now, feature branch only at approve) keeps two kinds of PR.
Assumed: Yes. The PR targets the feature branch and the task branch starts from the feature head.
Type: technical
Answer: Yes. A task's PR targets its feature branch, with the task branch cut from the feature head. The task merges into the feature first, then the feature merges into main.

### Q2. Do diagnosis and planning tasks (no app change) get a feature?
Context: they deploy nothing; a feature would add a branch and a PR for a document. The rule "every task" would have one stated exception.
Assumed: No. Only tasks that can change the app get a feature; diagnosis and planning PRs keep merging their documents into `main`.
Type: business
Answer: Yes. Diagnosis and planning tasks also live inside a feature. No exceptions: every task lives in a feature. Separate owner concern kept: do not run the same GitHub Actions checks twice across stages; split checks by stage.

### Q3. When a plan is turned into several change tasks, do they share one feature named after the plan?
Context: today each becomes its own task; with the rule each needs a feature, and one plan usually ships together.
Assumed: Yes, one feature named after the plan, unless the owner picks otherwise on the sheet.
Type: business
Answer: Yes. Tasks created from a plan live in the same feature the plan task belongs to (the plan itself is in a feature, per Q2), not a new one per task.

### Q4. May this plan replace the "solo feature shows no strip, hidden from the list" defaults of plan #674 (feature view and task window, builds OP-672/OP-673)?
Context: #674 says a feature of one is hidden in the Features list. The new rule says everything is in the list.
Assumed: Yes. All features are listed; the strip is one quiet line when the feature name equals the task name. #674's two defaults are marked superseded.
Type: business
Answer: Yes. All features are listed; the strip is one quiet line when the feature name equals the task name. #674's two defaults are superseded.

### Q5. Should overlap between features only warn for now?
Context: ordering features by overlap is possible later; warning matches plan #614 Q2 and OP-655.
Assumed: Yes, warn only, with the order decided by who approves first.
Type: business
Answer: Yes. Overlap only warns. Features go into main first come, first served, and the owner can send a feature to go live first.

### Q6. Is an auto-created feature closed or deleted when its only task moves away or is closed?
Context: otherwise the Features list fills with empty names. OP-646's rules for deleting an empty feature were not on main when this was written.
Assumed: Yes: deleted when it has no history of merged work, closed otherwise, following OP-646 where it says otherwise.
Type: technical
Answer: No, not automatically. An empty feature stays until the owner acts. The existing delete button stays; the app may offer a one-tap "close it?" as a convenience.

### Q7. May OpenPocket write a GitHub ruleset that allows merges into `main` only from `release/*` branches, once per repo?
Context: without it a person can still merge a task PR by hand; with the new base it only lands in the feature branch (harmless), but a mistaken PR straight to `main` would still be possible. The ruleset needs repo admin.
Assumed: Yes, offered at onboarding and re-sync as a checklist line; the owner taps it once per repo, never forced.
Type: business
Answer: Yes, as a project setting: a toggle in the project's configuration, so the owner or admin decides whether to enforce it. The owner will enforce it on his own projects.

### Q8. Does a one-task feature get a separate "whole feature" preview?
Context: the task preview already shows the same code. A feature preview version costs a warm slot on the preview host.
Assumed: No. Only features with two or more merged tasks get the feature version (as today).
Type: technical
Answer: Every feature gets its own preview, even with one task. A toggle in the feature rules box (next to staging) switches it off, and it starts switched off until the feature has real code (for example while it only holds a planning task). When a task merges into its feature, the task's own preview is deleted.

### Q9. May the Urgent mark skip QA, or only staging?
Context: the hotfix path must be fast without a second path. Skipping QA is a real loss of a control.
Assumed: Staging yes; QA only after an explicit confirm by an owner/admin, written to History. Whole-branch full checks are never skipped.
Type: business
Answer: No Urgent mark. Instead the feature rules box gets a toggle for staging and a toggle for QA, so the owner chooses per feature whether it goes through them. Whole-branch full checks are never skipped.

### Q10. Should the one-task feature button read "Approve and go live" with staging and QA off?
Context: today it is two taps (approve, then deploy). One tap with one confirmation makes a one-task feature feel like a task.
Assumed: Yes. With staging or QA on, it reads "Approve into feature" and the feature page continues.
Type: business
Answer: Accepted as assumed (button wording not discussed). Added by the owner: when the last task in a feature is done, the app asks "go live with this feature, yes or no?". Yes starts the going-out; no leaves the feature open until the owner decides. Features never close by themselves.

### Q11. Does this overlap another open plan?
Context: it contradicts #674's solo defaults (Q4) and completes #554 and #645 (solo through the feature engine); it uses #614/OP-655 unchanged. I did not find another open planning task on the same subject.
Assumed: No further conflict once Q4 is answered.
Type: business
Answer: Accepted as assumed (not discussed): no further conflict now that Q4 is answered.
