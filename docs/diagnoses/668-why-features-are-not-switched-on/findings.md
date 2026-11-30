# Diagnosis: Why features are not switched on

- Task: #668
- Title: Why features are not switched on
- Date: 2026-11-30
- Link: service host

## Summary
Creating a feature fails because the per-project setting `features_enabled` defaults to off and nothing in the web app can turn it on; only the MCP tool `set_project_rules` (argument `features`) and `PUT /projects/:id/feature-rules` can. Removing the switch is a small change in four code places plus one data step, but the feature deploy lock has a few paths that hold it silently, so features should not be made the default for every project until those are closed (confidence: proven for the switch, likely for the lock paths).

**Safe to switch features on for every project today? No.** As things stand, one stuck or cancelled feature deploy blocks every later deploy of that project, and the only way out is a hand tap on "Release the prod lock" (proven by code, never seen in a run). The shortest safe path is: (1) make a going-out feature free itself (no sha, no run, cancelled run), (2) let GitHub's own deploy queue (the `deploy-production` concurrency group, which already exists) be the only serialiser, (3) only then remove the switch and backfill. Section 6 has the full design and the order.

## 6. Can all locks be removed?

Short answer: yes for everything of ours, no for one thing. Every lock we own (database indexes, the feature `going_out` state, the staging slot, the train) can go once a feature is "a branch merged to main". One serialiser must stay, and it already exists in GitHub: the production deploy job's workflow concurrency group (`deploy-production`, `cancel-in-progress: false`, `.github/workflows/deploy.yml:571-573`, same in `templates/deploy-cloudrun.yml:389-391`). It queues by itself, holds no state of ours and cannot get stuck.

### a) Every lock, one-in-flight rule and queue in the production path today

| # | What | Where | What it protects against | Confidence |
|---|------|-------|--------------------------|------------|
| 1 | `prod_batches_one_inflight`: one batch per project in departing/merging/deploying/stalled | `schema.sql:707` | Two production deploys of one project at once; a batch merging while another one deploys | proven (index) |
| 2 | `prod_batches_one_open`: one open batch per project | `schema.sql:706` | Two boarding lists for one train; tasks split over two batches | proven |
| 3 | `prod_batch_members_one_live`: a task is on one live batch | `schema.sql:722` | A task merged twice | proven |
| 4 | Feature lock: `releases.state = 'going_out'`, taken by `claimGoingOut` (one per project) | `repos/releases.ts:144`, `releaseengine.ts:285` | Two features (and solo features) merging to main and deploying at once; a feature being merged while another deploy is not finished | proven. **Not backed by a unique index** (unlike staging): the `NOT EXISTS` check is one statement but in Postgres' default isolation two concurrent claims can both pass. My earlier "claimGoingOut is atomic" in Ruled out is too strong: it is atomic per row, not across rows. Likely, unproven in a run |
| 5 | Feature queue: `goOutRequestedAt`, `goingOutBlocker`, `nextToGoOut`, `startNextInQueue` | `releaseengine.ts:283-289,332`, `releases.ts:181` | Order of waiting features; nothing is lost while the lock is held | proven |
| 6 | Staging slot: `releases_one_on_staging` (this one is a real unique index) plus queue | `schema.sql:1590`, `repos/releases.ts:160` | Two features on the one shared staging environment (data and code) | proven. Only matters with `use_staging` (default off) |
| 7 | Direct-deploy turn rule `directPlan`: wait for any batch or going-out feature that is not yet merged; supersede a code deploy; never stop a heavy one | `directdeploy.ts:30-41`, `service.ts:2411-2468` | Two merges racing on main; stopping a database/workflow deploy midway | proven |
| 8 | Heavy gate: database/workflow tasks wait for each other and for exclusive tasks (`heavyDeployBlockers`, `serial.ts`) | `deployafter.ts:96`, CLAUDE.md "Parallel by kind" | Two schema changes or two pipeline changes running together | proven |
| 9 | Deploy-after / send-after / awaiting (`tasks.deploy_after`, `checkDeployAfter`) | `service.ts:2641` | A task going out before the ones it was told to wait for | proven |
| 10 | Train timers: window, smart wait, `train_max_wait_seconds`, `train_deploy_deadline_seconds`, `stalled` | `prodtrain.ts`, CLAUDE.md | A half-finished batch (members joining late, checks still running); a deploy that never reports | proven; train is off by default (#648) |
| 11 | Job lease: `FOR UPDATE SKIP LOCKED` on `jobs` and `tickBatch` lease | `jobstore.ts:30`, `prodtrain.ts:186` | Two server instances running one tick | proven; this is not a deploy lock, it is plumbing and it expires by itself |
| 12 | GitHub: `deploy-production` concurrency group, `cancel-in-progress: false` | `deploy.yml:571-573`, `templates/deploy-cloudrun.yml:389-391` | Two production deploy jobs at once; the later queued run replaces an older queued one and builds the latest `main` | proven (file). It is the real production serialiser already |
| 13 | GitHub: Environment `production` required reviewer (#661) | `deploy.yml:563` | A deploy nobody confirmed; a merged commit going out without the second human tap | proven (file); not read from GitHub settings |
| 14 | GitHub: merge itself. Each merge to `main` is atomic on the ref; a stale PR that conflicts is refused (405/409) | `github.ts:409-411` | Two merges racing on `main` (they just land one after the other) | proven by how Git refs work, not by a run |
| 15 | Healers: `healProdLocks`, `stalledReleasable`, "Release the prod lock" button | `service.ts:3397-3484` | The locks above getting stuck | proven. These exist because 1 and 4 can get stuck |

Not found: a GitHub merge queue (no `merge_group` use for deploys: `merge_group_base` in `deploy.yml` is for tests only, "nothing deploys"), and no branch-protection read (see e).

### b) Does the feature-branch model make each one unnecessary?

The model: a feature is a branch; each task merges into it (approval 1); the feature goes to main as one unit (approval 2); a task alone is a feature of one.

- **1 and 2 (batch indexes), 3, 10 (train timers): unnecessary.** A batch exists to put several tasks into one deploy. A feature is exactly that, built ahead of time on its own branch. With no batch there is nothing to hold in flight. They are off by default already (#648); delete with the rest of the train code after the soak.
- **4 (feature lock) and 5 (queue): unnecessary as our state.** Its only real job is "two merges to `main` and two deploys at once". Merges to `main` are serialised by Git itself (14). Deploys are serialised by the concurrency group (12), which queues instead of failing. If you want the board to say "waiting for the deploy before it", read it from GitHub (the run list) instead of keeping a state that can go stale. Keep one thing: a feature that conflicts with `main` after another feature landed must be updated from `main` first. GitHub's "update branch" does that; the existing conflict resolver (`resolver-script.ts`) already handles the mechanical cases.
- **7 (direct-deploy turn rule): unnecessary, except "do not stop a heavy deploy midway".** Today a newer task stops (cancels) the running code deploy. With `cancel-in-progress: false` nobody is cancelled and the queued run builds the latest `main` anyway, so "latest merge wins" happens by itself and the supersede code (`supersedeDeploys`, `cancelRun`) can go. Heavy deploys are never stopped because nothing is ever stopped.
- **8 (heavy gate): keep, but only as a merge-time check, not a deploy lock.** Two schema changes into `main` at once is a merge-order problem (conflict), not a deploy problem. Without the lock it becomes "approve the second one after the first is live", the same as `after_live` today. Risk of dropping it: unknown. Keep it for now.
- **9 (deploy-after): not a lock**, it is the owner's own ordering. Keep.
- **6 (staging slot): keep while staging is a single shared environment.** It protects shared data, not production. It is a unique index and releases itself with the feature (proven in code). Off by default. Not part of the production path once `use_staging` is off.
- **11: keep** (lease with a timeout, cannot get stuck).
- **12 (concurrency group): keep. This is the one thing that must still serialise.** Two production deploys of one project at the same moment must never run together (two deployment service revisions, two database applies). It queues by itself, survives a server restart, and needs no cleanup. Note the group name `deploy-production` is the same for the whole repo, which is per project here.
- **13 (GitHub production approval): keep; this is the second approval.** It must not become a lock of ours: the run waits (`waiting`) and the task shows "waiting for approval". Today only a task shows that, a feature does not (finding Q4.6).
- **14 (merge race on `main`): no lock needed.** Add GitHub's merge queue or "require branches up to date" only if required checks are on for `main`; unknown (see e).
- **15 (healers): disappear with 1, 4, 5.** Keep the "Release" button until then.

Can GitHub do it with no lock of ours? Yes: concurrency groups (queue), Environment reviewers (approval), merge atomicity (race on `main`), and optionally a merge queue (checks on the combined result). What nothing but our code does: showing the owner where a task is. That must come from reading GitHub (run status for the merge sha), not from a state we have to release.

### c) Lock-free flow, step by step

**A task alone (a feature of one, hidden):**
1. Task is ready (checks pass, preview checked). Board: Needs action, "Approve".
2. Approval 1: the owner taps Approve. The task branch merges into its own feature branch (solo: `release/<n>-<slug>`). Board: "Approved". Hand step: the tap.
3. Approval 2 is the same tap for a solo task (no separate branch to inspect). The feature branch is merged into `main` with a merge commit. If main moved and there is a conflict: the resolver runs (mechanical, then AI); if risky, Needs action "Fix the conflict" (this is the one extra hand step, same as today).
4. The merge commit starts `deploy.yml`. The concurrency group queues it behind a running deploy. Board: "Going live, waiting for the deploy before it" (read from GitHub runs for `main`).
5. The deploy job waits at the `production` Environment: board "Waiting for approval on GitHub" (#661). Hand step: the owner's GitHub approval, or switched off per project when #661's toggle is off.
6. Run succeeds for the merge sha (or a later descendant): task Live. Run fails: Failed, with the reason and "Retry deploy". Cancelled by an unrelated cause: treated as "look at the later run", never as a lock.

**A task inside a feature:**
1. Each task passes its own checks and preview. Approval 1 per task: merges into the feature branch. Board: "In feature #n". Hand step: one tap per task (autopilot may do it for low risk).
2. The feature branch is tested as a whole. A full check on the feature branch must pass (today nothing waits for it, finding Q4.4). Board: "Feature #n: checks running / passed". No hand step.
3. Approval 2: "Go live" on the feature. The feature branch merges into `main` (merge commit). Same steps 4 to 6 as above.
4. When the run for the merge sha is green, the feature and all its tasks go Live together (`releaseLive` today).

Where the owner steps in by hand: the two approvals (task into feature, feature to production), plus the GitHub production approval when switched on. The only other stops are real problems: a conflict the resolver may not touch (schema, auth, secrets, deploy config) and a failed deploy. Both say what to do. Nothing needs "Release the lock" or "Send the feature on again", because there is no lock and a feature that was queued by GitHub just starts.

### d) What would change in the code, in order, with risk

Keep every step small and separate. Never put the first four in the same task as the deploy workflow.

1. **Make the board read GitHub for "waiting".** Add `prod_state` `approval` / `waiting_deploy` to a release from the run list (like tasks). Size small, risk **low**. Pure display, nothing is removed.
2. **Self-healing for a going-out feature (a, b, c of Q3).** No sha after a short grace -> release with a note; no run after 20 minutes -> note and release; a cancelled run -> follow the later run; `startNextInQueue` also from the sweep. Size medium, risk **medium** (touches the lock that blocks every deploy). This is the minimum before features are on for everyone.
3. **Close the claim race.** Back `claimGoingOut` with a partial unique index on `releases (project_id) WHERE state = 'going_out'` like staging, and treat `23505` as "not claimed". Size small, risk **medium** (index creation fails if two rows are already going out; check first: `SELECT project_id, count(*) FROM releases WHERE state='going_out' GROUP BY 1 HAVING count(*) > 1`). Do it once and only if the lock stays for a while; skip if step 6 follows soon.
4. **Check the feature branch before the merge.** `goOut` waits for the feature head's checks and says "waiting for checks" (Q4.4). Size medium, risk **medium**. Own task.
5. **Remove the switch and backfill solo features** (Suggested fixes 1 and 2). Size small, risk **medium** (every project's normal deploy now goes through solo features). Only after 1 and 2 are live and have gone out once on a test copy.
6. **Stop using our state as the lock.** `goOut` merges to `main` without `claimGoingOut`; "waiting" comes from step 1's read; `going_out` becomes only a display state set by the merge and cleared by the run result (Live/failed), never a precondition. Size medium, risk **high** (the first change that removes protection; depends on 12 being proven in a run: two merges in a row, second one queued, neither cancelled). Do not do it before that run is seen.
7. **Drop the supersede/cancel path** (`supersedeDeploys`, `cancelRun`) once the group queues. Size small, risk **medium**.
8. **Delete the train** (`prodtrain.ts`, `prod_batches*`, `healProdLocks` batch branch, timers) after the soak (#648 says the code stays until then). Size large, risk **medium** but wide. Keep the table for history.
9. **Deploy workflow changes (only here, alone):** keep `deploy-production` with `cancel-in-progress: false` for `main`; optionally key it per project in shared workflows (already per repo). Do not combine with 6 to 8, because a workflow edit is re-checked before every run and reaches every app without a re-sync (CLAUDE.md), so a mistake lands everywhere at once. Risk **high** if touched; today nothing needs to change in it. The preview-host variable, the `visual` job and the report steps must not be touched in the same task either.

Must not be touched in the same task as the deploy workflow: the lock code (steps 2, 3, 6), the report step to `/hooks/deploy`, the Environment approval name (`OPENPOCKET_PROD_ENVIRONMENT`), and the feature switch removal.

### e) What is proven, likely or unknown, and what I could not check

- **Proven (read in the repo):** the locks and indexes in the table (1 to 3, 6, 11), the feature lock and its release paths, the concurrency group on `main` with `cancel-in-progress: false`, the Environment approval in the workflow, the direct-deploy rules, `supersedeDeploys` cancelling runs.
- **Likely:** that the `deploy-production` group alone is enough to keep two deploys apart (it is GitHub's documented behaviour: one running, one pending, an older pending run is replaced). That `claimGoingOut` can double-claim under concurrency (no unique index; a real double claim needs two requests in the same milliseconds). That merging to `main` without our lock would be safe.
- **Unknown:** whether `main` has required checks or "up to date" branch protection (merge refusal wording, whether a merge queue is worth it); whether the `production` Environment really has a required reviewer today; whether older repos still have a deploy workflow without the concurrency group (apps copy the template once; `contract.ts` does not check the group); what is in `releases` and `prod_batches` in the live database now; whether a deploy run was ever replaced in the pending slot in production.
- **Not checked, no access:** logs (`scripts/diag-logs.sh` not run), the database, GitHub settings (branch protection, Environments). One check each: `gh api repos/kupferco/openpocket/branches/main/protection`, `gh api repos/kupferco/openpocket/environments`, and the two SQL reads in "Could not confirm".
- **Correction to my earlier findings:** "Ruled out: `claimGoingOut` is atomic" holds only per row; see table row 4.

## Timeline
- 2026-11-30: owner tries to create a feature while planning the launch and gets "Features are not switched on for this project." Source: `apps/api/src/releaseengine.ts:87` (`createFeature`); the same text is at `:409` (`requestStaging`).
- Setting introduced as default off in plan #554 part 1 (OP #555): `apps/api/src/settings.ts:75`, `docs/plans/554-preview-first-feature-releases/plan.md:64`. The repo history is one squashed "Initial commit" (`git log`), so the original commit dates cannot be read.
- The lock-release work for the normal train (#647, #659) added `healProdLocks` with a going-out-feature branch: `apps/api/src/service.ts:3397-3449`, run by the sweep step `prod lock` (`apps/api/src/index.ts:209`).
- GitHub runs and deployment service logs were not read for this question (see Could not confirm).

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
- (a) **No deploy sha.** The healer skips any going-out feature with `!r.deploySha` (`service.ts:3436`) with no log and no note. `deploy_sha` is written only after the merge (`releaseengine.ts:307`); if the process dies (deployment service restart/scale-down) between `claimGoingOut` and that update, the feature is `going_out` with null sha forever; only the manual button frees it. This is the same shape as the old batch that "went live in 0 s".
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
- deployment service and GitHub run logs: `scripts/diag-logs.sh` was not run; the question concerns code paths that have never executed, so there is no run to read.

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
- `claimGoingOut` is one statement with `NOT EXISTS`, but with no unique index behind it two simultaneous claims could both pass (see section 6, row 4). Not proven in a run.
- Merge failure and thrown errors in `startGoingOut` do release the lock (`releaseengine.ts:300,312`).
