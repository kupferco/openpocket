# Diagnosis: Why features are not switched on

- Task: #668
- Title: Why features are not switched on
- Date: 2026-11-30
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=668

## Summary
Creating a feature fails because the per-project setting `features_enabled` defaults to off and nothing in the web app can turn it on; only the MCP tool `set_project_rules` (argument `features`) and `PUT /projects/:id/feature-rules` can. Removing the switch is a small change in four code places plus one data step, but the feature deploy lock has a few paths that hold it silently, so features should not be made the default for every project until those are closed (confidence: proven for the switch, likely for the lock paths).

## Timeline
- 2026-11-30: owner tries to create a feature while planning the launch and gets "Features are not switched on for this project." Source: `apps/api/src/releaseengine.ts:87` (`createFeature`); the same text is at `:409` (`requestStaging`).
- Setting introduced as default off in plan #554 part 1 (OP #555): `apps/api/src/settings.ts:75`, `docs/plans/554-preview-first-feature-releases/plan.md:64`. The repo history is one squashed "Initial commit" (`git log`), so the original commit dates cannot be read.
- The lock-release work for the normal train (#647, #659) added `healProdLocks` with a going-out-feature branch: `apps/api/src/service.ts:3397-3449`, run by the sweep step `prod lock` (`apps/api/src/index.ts:209`).
- GitHub runs and Cloud Run logs were not read for this question (see Could not confirm).

## Root cause
**Q1. Where the message comes from.**
- `featureSettings()` (`releaseengine.ts:73-77`) returns `enabled: s.features_enabled === true`. The setting is declared in `settings.ts:75` with `default: false`. Anything that is not an explicit `true` row in `settings` (scope `project`) is off.
- `createFeature` (`releaseengine.ts:87`) and `requestStaging` (`:409`) throw/fail with the message when it is off. `ensureSoloRelease` (`:103`) silently returns null when off, so no task gets a solo feature either.
- Who is meant to set it: the owner, via MCP `set_project_rules` with `features: true` (`mcp.ts:1365-1375`) or `PUT /projects/:id/feature-rules` with `{ enabled: true }` (`routes/admin.ts:1362-1368`, `featureapi.ts:239`). Both need `change_project_settings` on the project. The generic project settings route also lists the key (it is in the typed list).
- **There is no screen.** The web client's `setFeatureRules` (`web/src/api.ts:428`) is only called with `useStaging` / `requireQa` (`web/src/features.tsx:191`); nothing in `web/src` mentions `features_enabled` or sends `enabled`. The only seed that turns it on is the demo bakery project (`seed.ts:371-372`). So for OpenPocket (and any real project) it is off unless someone called the MCP tool; the "New feature" button leads straight to the error.
- Why off for OpenPocket: the default is off and nothing in onboarding, migrations or `schema.sql` sets it (grep of `schema.sql`, `onboard.ts`: only a comment at `schema.sql:1448`). Not read from live data, so a manual row cannot be ruled out, but the error proves it is not `true` today.

**Q2. Every reader of the switch (what "always on" must change).**
1. `releaseengine.ts:73-77` `featureSettings`: return `enabled: true`.
2. `releaseengine.ts:87` `createFeature` check, `:103` `ensureSoloRelease` check, `:409` `requestStaging` check: delete the checks.
3. `previewslots.ts:31`: reads `settings?.features_enabled === true` to list feature versions for the preview host; make unconditional.
4. `featureapi.ts:239` / `routes/admin.ts:1366` / `mcp.ts:1365-1375`: remove the `enabled`/`features` argument (or ignore it) and the setting from `settings.ts:75`; update `docs/features.md`, `CLAUDE.md` (the "Features engine" entry) and the seed.
5. `service.ts:463-465` `startTask`: already calls `ensureSoloRelease` for every task; once on, every new task gets a solo release (one extra row and branch name per task), and errors there are only logged (`console.error('solo feature failed')`), so a failure leaves a task with no release.
6. `removeTask` (`releaseengine.ts:155`) calls `ensureSoloRelease` too; same effect.
- Existing data: tasks created while the setting was off have **no** release. They are not covered by "solo" until backfilled. Nothing re-runs `ensureSoloRelease` for old open tasks, so a one-off backfill (for every open, non-merged task without a `release_tasks` row) is needed, otherwise those tasks keep using the old train path, and `approveIntoFeature` says "This task is not in a feature." (`releaseengine.ts:175`). Merged/Live/Closed tasks need nothing. Projects with the setting already on need nothing. The `settings` rows for `features_enabled` become inert and can stay.
- Careful: CLAUDE.md says "train off by default" (#648): a solo task goes through `approveIntoFeature` + `goOut`, so turning features on for every project moves every project's normal deploys onto the feature engine's lock, not the train's. That is the real size of the change.

**Q3. The feature deploy lock** (`releases.state = 'going_out'`, taken by `claimGoingOut`, `repos/releases.ts:144`; one per project).
Proven from code:
- Taken in one statement before any GitHub call (`releaseengine.ts:285`). Released (set back to `open`) when: the PR merge fails or conflicts (`:300`), an exception is thrown (`:312`), the deploy run finishes OK (`releaseLive`, `:318`) or fails (healer, `service.ts:3441-3446`), or someone taps "Release the prod lock" (`service.ts:3484`). The releases are real and logged in the feature's History for the healer and the button paths.
- The only automatic release is the sweep step `prod lock` (every sweep). The deploy report is a second path but on a failed report only sets `prodState: 'failed'` and **leaves `state = going_out`** (`releasewire.ts:52`); the lock is freed only when the sweep later reads the run.
Paths that can hold the lock silently (likely, by code, not seen in a run):
- (a) **No deploy sha.** The healer skips any going-out feature with `!r.deploySha` (`service.ts:3436`) with no log and no note. `deploy_sha` is written only after the merge (`releaseengine.ts:307`); if the process dies (Cloud Run restart/scale-down) between `claimGoingOut` and that update, the feature is `going_out` with null sha forever; only the manual button frees it. This is the same shape as the old batch that "went live in 0 s".
- (b) **Superseded or cancelled run counts as failure.** `featureRunVerdict` (`prodlock.ts:18-21`) treats every completed non-success conclusion as `failed`, and the healer passes an empty descendant set (`service.ts:3438`, `pickRun(runs, sha, new Set(), null, true)`). If another push to main cancels the feature's `deploy.yml` run (the normal "latest push wins" cancel), the feature is marked failed, reopened as Building and "send the feature on again" even though its commit is deployed by the later run. Whether this really happens depends on the app's concurrency group; unproven.
- (c) **No run found stays `wait` forever.** `featureRunVerdict(null)` returns `wait` (`prodlock.ts:19`); a feature whose push run never started (workflow `paths-ignore` such as `*.md`-only, a run on a different workflow than `contract.prodWorkflow`, a GitHub outage) is never released and never noted. The batch path has `stalledReleasable` with a 20-minute rule (`service.ts:3415-3423`); the feature path has **no deadline and no "no run" rule**.
- (d) The queue: `startNextInQueue` runs only after Live or a failed heal (`service.ts:3445`, `releaseengine.ts:328`); it is not a sweep step of its own, so a feature queued behind a lock that is freed by another route (for example a failed `startGoingOut` that threw) waits until the next heal. The feature's wait is shown only as a History line ("Feature #n is going out", `goingOutBlocker`).
Answer to "would turning it on for every project repeat the stuck / 0 s problem?": the 0 s display problem was the batch's; features have no countdown. But (a)-(c) are the same class (a lock with no deadline and no note), and with solo features on for every project, one stuck solo release would block every later deploy of that project, since `claimGoingOut` allows one going-out release per project. Not proven in a run.

**Q4. What breaks first, end to end.**
1. Create a feature: fails today with the message above (**first break**, proven by code).
2. Add tasks: `cannotJoin` (`releases.ts:84`) refuses merged, running, queued tasks and tasks with follow-ups; tasks must be quiet first. Works once on.
3. Approve into feature: needs the task's checks `passed` unless the project's checks mode allows (`canApproveIntoFeature`); then opens a real PR task-branch to `release/<n>-<slug>` and merge-commits it (`releaseengine.ts:188-192`). A merge conflict goes to the resolver and says to approve again (`:197`): a manual repeat.
4. **Checks and preview on the feature branch: nothing waits for them.** `goOut` (`:269-291`) checks the tasks, staging rules and the lock, but never reads checks or a preview of the feature branch head; `startGoingOut` opens the feature PR and merges it in the same call (`:297-298`). Each task passed its own checks before it went in, but the combined branch is not tested before main. With branch protection (required checks) GitHub will refuse the immediate merge ("not mergeable"/"expected status"), and `mergePull` reports a conflict only for 405/409 matching `conflict|not mergeable` (`github.ts:409-411`), so the owner sees "The feature conflicts with main" or "GitHub would not merge the feature" for what is really "checks have not run yet". Unknown whether the OpenPocket repo has required checks (see Could not confirm).
5. Second approval: `move` -> `goOut` needs role `feature.approve` (`featureapi.ts:203-209`). Fine.
6. GitHub production approval (#661): the feature's push run waits at the `production` environment; run status `waiting` gives verdict `wait` (`prodlock.ts:19`), so the lock correctly stays held. No note says "waiting for GitHub approval" for a feature (tasks get one via `prodState: approval`; features only have `prodState: 'deploying'`, `releaseengine.ts:307`).
7. Merge and deploy: merge commit on main; `/hooks/deploy` or the healer then `releaseLive` marks the feature and every in-feature task live together (`releasewire.ts:47-53`, `:35-41`).
8. Board: tasks in a feature show on the board as normal tasks; `deploy_to_prod` etc. on them says the feature goes out (docs/features.md:41). Solo features are hidden. A feature in `going_out` has no "waiting for GitHub approval" or "no run found" wording on the board (see 6 and Q3c).

**Q5. Where the owner has to step in by hand, and could it run itself.**
- Approve each task into the feature one at a time (could be autopilot's `approveIntoFeature`; the code already has an agent member, `releaseengine.ts:190`, but autopilot does not call it for non-solo features: unproven by run).
- Send the feature on again after a conflict, a failed deploy or "Reopened as Building" (`service.ts:3443-3446` says "send the feature on again"): could re-queue itself once (`goOutRequestedAt`) after a rerun.
- Merge conflicts at approve/take-out go to the resolver, then "approve it again" (`:197`, `:252`): the retry could follow the same `resume_deploy` pattern the train uses (#369/#648).
- "Release the prod lock" for features (a, b, c above): the heal could cover them with the batch's 20-minute no-run rule.
- Staging and QA steps stay manual by design (only with `use_staging`/`require_qa`, default off).

Confidence: likely

## Could not confirm
- Whether a manual `features_enabled` row exists for OpenPocket, and what is in `releases`/`settings` today: no database access. One check: `SELECT project_id, key, value FROM settings WHERE key = 'features_enabled'` and `SELECT id, project_id, state, prod_state, deploy_sha, going_out_at FROM releases WHERE state = 'going_out'`.
- Lock paths (a)-(c): no feature has gone out in OpenPocket (nothing can be created), so no run or log shows them. One check: in a test copy with features on, go out with one solo feature, kill the instance right after the claim, and watch the sweep; and run a feature merge while another push to main cancels its run.
- Branch protection / required checks on `main` of the repo and the exact merge-refusal text: not read (no `gh api` branch-protection read was made). One check: `gh api repos/kupferco/openpocket/branches/main/protection`.
- Cloud Run and GitHub run logs: `scripts/diag-logs.sh` was not run; the question concerns code paths that have never executed, so there is no run to read.

## Suggested fixes
1. Remove the switch (size: small, risk: medium, kind: review): `featureSettings.enabled` always true, delete the three "not switched on" checks (`releaseengine.ts:87,103,409`), the `previewslots.ts:31` condition, the `enabled`/`features` inputs and the setting; update docs and seed. Risk: every project's normal deploys now run through solo features, so do it after fixes 2 to 4.
2. Backfill solo releases for open tasks without one (size: small, risk: low, kind: database): one idempotent additive step at start that calls `ensureSoloRelease` for every open, unmerged task with no `release_tasks` row.
3. Give a going-out feature the batch's safety rules (size: medium, risk: medium, kind: review): in `healProdLocks` treat `going_out` with null `deploy_sha` as not started (release after a short grace, with a History note), apply `stalledReleasable` when no run exists, and write a note instead of `continue` when it skips.
4. Do not mark a feature failed when its run was cancelled by a newer push (size: small, risk: medium, kind: review): pass the descendant runs to `pickRun` or treat `cancelled` as "look at main's later run" like tasks do.
5. Wait for the feature branch's checks before merging the feature PR (size: medium, risk: medium, kind: workflow): `goOut` should queue until the feature head's checks pass (or the full run runs on the feature branch), and say "waiting for checks" instead of the conflict text.
6. Make the feature say what it waits for (size: small, risk: low, kind: preview): set `prod_state` `approval`/`checking` on the release from the run (like tasks) so the board shows "waiting for GitHub approval".
7. Let the sweep also start the next queued feature (size: small, risk: low, kind: review): add `startNextInQueue` per project to the `prod lock` step.
8. Auto-retry after a resolved conflict or failed deploy (size: medium, risk: medium, kind: review): reuse `resume_deploy` so the owner is not asked again when approval and files are unchanged.
9. Show the "Features" toggle until fix 1 ships (size: small, risk: low, kind: preview): add `enabled` to the web rules call; or switch it on for OpenPocket now with `set_project_rules` `features: true` as a stopgap.

## Ruled out
- A role problem: `set_project_rules` and the REST route use `change_project_settings`, and creating uses `feature.manage` through `can()`; the message comes from the setting, not permissions.
- A schema/column default: there is no `features_enabled` column; it is a row in `settings`, default from code only.
- The deploy report path for features is wired: `index`-level `/hooks/deploy` calls `featureDeployReported` (`service.ts:3946`) and matches by `deploy_sha`.
- `claimGoingOut` is atomic (one statement, `NOT EXISTS` going_out), so two features cannot go out at once.
- Merge failure and thrown errors in `startGoingOut` do release the lock (`releaseengine.ts:300,312`).
