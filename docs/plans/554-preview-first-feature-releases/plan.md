# Plan: Preview-first feature releases

- Task: #554
- Title: Preview-first feature releases
- Date: 2026-11-27 (reworked with the owner's answers, same day; second round answers Q14 to Q17 and comments on features; third round answers Q18 and Q19, no open questions left)
- Link: https://<your-instance>/?task=554
- UI sketches (the target): feature screen https://<your-instance>/sketch/N7FaN1zgCbVq/6, board https://<your-instance>/sketch/CHvJMpoWwwZs/8 (task #540 builds the board). The sketches were read in the follow-up round (Q17): **where they differ from the written UI section, the sketches win**; the UI section below has been updated to match.

## Goal

Today every task walks the whole road alone: preview (built on GitHub), approve, merge, deploy to prod, then copy to staging. For a feature made of five small tasks that is five previews, five full check runs and five prod deploys, which is overkill while the owner is still iterating.

The owner's idea: stay in **preview mode** on the warm preview host (plan #475) and iterate fast: change, preview, change again, with no GitHub preview build and no prod deploy per task. **Production deploys happen per feature, not per task.** When a feature is ready it goes to staging, to prod, or both, following the real-world flow: ready for QA, QA tests on staging, then prod.

This plan adds one idea, the **feature** (a group of tasks that ships together; `release` in code and tables), and one setting, **fast mode** (how many checks run between preview rounds). It reuses put-on-staging, deploy-to-prod, the prod train, the preview host and approvals.

## Decisions (owner answers, 27 Nov 2026)

1. The UI says "Feature"; code and tables say `release` (Q1).
2. A task with no feature is a feature of one under the hood. In the UI it is a normal task going straight to prod; History records it as a one-task feature deploy, so there is **one kind of deploy**. Projects that don't use features keep today's flow (Q2).
3. Each task keeps its own branch. Approving a task merges it into the feature branch with **merge commits, never squash**. The feature has one PR, one full run, one preview of everything. Each task branch also runs as its own version on the warm host (plan #475 dropdown) (Q3).
4. A real **QA role** from the start, and a **staging branch** beside `main`: feature PR merges into `staging`, QA tests, then `staging` merges to `main` for prod. Per-project settings **use staging** and **require QA**, both default off. Staging off: staging is not maintained and may drift, Next goes straight to prod. The framework works with staging from day one. This changes today's rule "main always matches prod" **only for projects with staging on** (Q4).
5. When both are chosen: prod first, then staging catches up (Q5).
6. **Take out** reverts the task's merge commit on the feature branch, re-runs checks and asks before continuing; conflicts go to the conflict resolver then the owner. A **whole-feature revert** adds a commit undoing the feature and deploys the previous state. Two approval points: approve or reject each task into the feature, then one approval for the feature to go out (Q6).
7. Fast mode `cheap`: typecheck, lint, tests of changed files, on the machine. `none` is a per-task choice shown as a chip. Database and workflow tasks ignore fast mode. The full run stays before staging or prod (Q7).
8. Warm host offline in fast mode: **ask**, never choose silently: "Use GitHub now" or "Wait for the machine" (Q8).
9. The feature branch replaces #369's integration-branch queue; ~~the train carries only feature PRs and single-task features~~ **superseded (OP #648, plan #645): features and solo tasks deploy directly through the feature engine's going-out step; nothing needs the train.** Autopilot can take over merging later (Q9).
10. The board from #540 and the sketch (Q10, see Board).
11. Autopilot grows into doing everything, deploys included. Start with merging low-risk tasks into a feature; structure it so autopilot is easy to program later (Q11).
12. A feature belongs to one project (Q12).
13. Several open features per project, but they go out **one after another**, never together (Q13).
14. **Staging holds one feature at a time**; other features wait in a queue and the next goes in when QA approves or rejects. Swapping = revert the current feature off staging, then merge the next. Previews are different: many side by side with an instant dropdown switch. Bundling several features on staging and cherry-picking commits to prod are rejected for now (Q14).
15. QA can view, approve and send back; everyone on the project can comment. Every approve or reject offers an optional reason field (Q15).
16. After a whole-feature revert the feature reopens as Building, tasks and history intact; the revert stays in History (Q16).
17. The sketches win over the written UI section (Q17).
18. **Comments on a feature** (owner's addition): people comment on a feature; comments sit in the feature's History next to approvals and rejections with their reasons.
19. A **rejected or taken-out task stays listed** in the feature, greyed out, with a **Put back in** button, so nothing is lost and the History stays honest (Q18).
20. **The team is notified of feature comments through the existing notification dispatch**: one comment is one event, and each person's own notification settings decide whether and how they hear about it. No second notification system (Q19).

## What exists already (and is reused)

- **Per-task road**: `deploy_to_staging`, `put_on_staging` (Vercel, T30), `deploy_to_prod` (code, approval, GitHub Environment), the durable prod train (#368, `prod_batches`, `prodtrain.ts`).
- **Previews and checks per round**: light rounds (`op-light`, `checks-light-<tree>`), the full run (`checks-ok-<tree>`), `needs_preview` and its switch (`previewrule.ts`, #534).
- **Dependencies**: `depends_on` with `after_ready` (`base` workflow input), `deps.ts`, `deploy_after`, `send_after`.
- **Approvals core** (#439): policies per leg and environment, `approveTask`, `Approved-by:` trailers, member limits for humans and the agent. Not yet gating deploys.
- **Plan #475**: fixed address per project, dropdown of versions (one task branch each), warm slots. Phase 1 is merged.
- **Plans #369 / #368**: queue and train; superseded in part by this plan (Q9).
- **Conflict strategy** parts 2 to 4: mechanical then AI resolver, reused at both levels.

## The idea in one picture

```
 task A ─┐ approve into feature
 task B ─┼─► feature branch ─► one full run ─► (staging ─► QA ─►) prod
 task C ─┘   (previewed warm)                     one deploy per feature
   ▲ fast loop: change, preview, change again (no GitHub build, no prod)
 a task alone = a feature of one: same road, shown as a normal task
```

## Feature model

- Table `releases` (`id`, `project_id`, `org_id`, `number` per project, `title`, `state`, `branch`, `pr_number`, `head_sha`, `solo` (feature of one), `stage`, `staging_state`, `prod_state`, timestamps). `tasks.release_id` is never null once the project uses releases: a task made without a feature gets a `solo` release (hidden in the Features list, shown in History as a one-task feature deploy). Additive, `IF NOT EXISTS`.
- Table `release_events` (the feature's History: `id`, `release_id`, `org_id`, `kind` (`task_approved`, `task_rejected`, `task_taken_out`, `task_put_back`, `qa_approved`, `qa_sent_back`, `moved` (Back/Next), `to_staging`, `deployed`, `live`, `reverted`, `reopened`, `comment`), `task_id` nullable, `actor_user_id`, `reason` nullable, `body` nullable (comment text), `created_at`). One row per approval or rejection with its optional **reason**, and one per **comment**, so the feature History reads as one timeline. A rejected or taken-out task keeps its row in the feature (`release_tasks` state `rejected` / `taken_out`, shown greyed with **Put back in**), so the list and History never lose it. Comments use the task-comment rules (`comments.ts`): any stage, never start a run, listed in `release_details`; the next round's brief of a member task carries the feature's comments under "Feature comments". Everyone with a role on the project may comment (`can(role, 'feature.comment')`, including viewer and QA). **Notifications (Q19)**: adding a comment writes the `release_events` row and raises one `feature.comment` event (feature, project, author, short text) to the existing notification dispatch (`announce`, `notifyrules.ts`, per-user preferences and `notify_live`-style settings, the four-part title/body shape). The dispatch decides per person whether and how they hear about it (push, quiet, nothing); the comment code never picks recipients' channels or sends anything itself, and the author is not notified of their own comment. No new table, channel or preference screen beyond one new event kind in the existing preference list. Additive, `IF NOT EXISTS`.
- Project settings (layered, #366): `use_staging` (default off), `require_qa` (default off; needs `use_staging`), `features_enabled` (default off: today's flow untouched), `checks_mode` (`full` | `cheap` | `none`, per project with per-task override).
- **Joining** (all in the UI design below): picker in New task, selector in the task drawer, "+ Add task" and "New feature" on the feature screen, `start_task` `feature` argument, plan-spawned tasks can be created as one feature. A task **already Live cannot join**. Moving a task in or out needs nothing running or queued (like `scheduleTask`, `moveToBacklog`).
- **A task in a feature only merges into it.** Prod happens only through the feature.
- **Several open features per project; one going out at a time.** Going out = from "Next" onward until Live or taken back. The next waits (`awaiting`-style note "Feature #4 is going out") and starts when the first reaches Live. This is the train's existing one-deploy-at-a-time rule applied to features.
- **Order and conflicts**: tasks merge into the feature branch in approval order; each merge first updates the task branch from the feature branch (mechanical then AI resolver, `autoRetryConflict`), and the feature branch is kept current with `main` (and `staging` when on) the same way. A conflict between two tasks is a conflict round on the later one.
- **Dependencies** (`after_ready`) inside a feature build on the feature branch instead of the blocker's branch.

## Merge flow and the two approval points

0. **Every approve or reject offers a reason field** (task into the feature, QA on staging, the feature going out). The reason is optional but always offered; it is stored on the `release_events` row and shown in History, in the PR comment and in the notification body when set.
1. **Approve into feature** (per task): merge commit of the task branch into `release/<n>-<slug>` (no squash), a real PR task-branch to feature-branch opened by OpenPocket (so history and review stay), only the fast-mode checks needed. **Reject**: the task goes back to Needs action with the reason (if given), nothing merges; A rejected or taken-out task **stays listed in the feature, greyed out** (Q18); **Put back in** (sketch) returns it to *Waiting for you* so it can be approved again. Moving it to another feature or to none removes it from the list; it never blocks Next.
2. **Approve feature** (once): the feature PR (feature branch to the target branch) gets one full run, then the stage chain below. Approvers come from the approval policies (#439); QA is a leg.
3. **Take out** (per task, after merge): revert that task's merge commit on the feature branch, re-run checks, then **ask** before continuing; a conflict goes to the conflict resolver and then the owner. The task becomes Needs action again, with its branch intact.
4. **Revert the whole feature** (after it went out): adds one commit undoing the feature on the target branch and deploys the previous state through the normal pipeline; tasks go back to Needs action, and **the feature reopens as Building with its tasks and history intact** (Q16); the revert stays in History as an event. It never rewrites history.

Why merge commits: one task is one commit to revert; squash would hide task boundaries.

## Stage chain and project rules

The feature screen shows a timeline whose path adapts to two project rules:

| Rules | Path |
|---|---|
| staging off | Building, Live |
| staging on, QA off | Building, On staging, Live |
| staging on, QA on | Building, Ready for QA, QA approved, Live |

**Back** and **Next** promote one stage at a time. Prod is locked until QA approves when QA is required.

- **Staging holds one feature at a time** (Q14). Other features that reach the end of Building wait in a queue ("Staging is busy with feature #3", in order of request). When QA approves or rejects, the slot frees and the next feature goes in. **Swapping** reverts the current feature off `staging` (the same revert machinery as whole-feature revert, on `staging`) and merges the next. Previews are separate: many features and task versions exist side by side on the warm host with an instant dropdown switch. Rejected for now: bundling several features on staging (one unfinished feature would hold the others back from prod) and cherry-picking commits to prod (prod would get code QA never tested, and conflicts). Revisit only if the wait hurts. "Going out" for the one-at-a-time rule therefore means: from Next until Live or taken back, and the staging wait is a queue in front of it.
- **Staging off** (solo default): `staging` is not maintained and may drift; Next goes straight to prod: the feature PR merges into `main`.
- **Staging on**: the feature PR merges into `staging` (Ready for QA / On staging, using `put_on_staging` / `deploy_to_staging`, now acting on the feature), QA tests, QA approves, then `staging` is merged into `main` for prod. Rule change: **with staging on, `main` no longer always equals the last prod deploy while a feature waits on staging**; `main` still only receives what passed staging and equals prod after each deploy. With staging off the old rule stands and today's "merge `main` back into `staging`" step is skipped.
- **Both chosen at once** (staging on): prod deploys first, then staging catches up (`main` merged into `staging`, as today's after-prod copy). A broken staging therefore cannot stop prod, which is the owner's choice; the sheet says so.
- **QA role**: a project member role/leg `qa` (extends #439 policies and `project_members`; `can(role, action)` gets `feature.qa_approve`). QA can **view, approve and send back** (with an optional reason); QA cannot add tasks, edit, or deploy to prod unless also an approver. **Everyone on the project can comment** on a feature (Q15). Notification to QA on Ready for QA.
- **Back** from Ready for QA / On staging to Building: new tasks may join, new commits re-run the full run, staging is redeployed; prod never saw the first version.
- After prod: all member tasks become Live together on one successful deploy for the feature's merge sha (`reconcileProd` already does this for a batch). One database approval per feature.

## Fit with the full run and the train

- **Full run once**, on the feature PR's tree, required before staging **and** prod (`readyToDeploy`, `smartWaits` read the feature head sha). Task PRs into the feature only need what the checks mode says. The full run cannot be switched off by the checks mode.
- **The train carries only feature PRs and single-task (solo) features** (Q9). Plan #369's integration-branch queue is replaced by the feature branch: its measure-first steps stay, its custom combined-branch step is dropped. Several approved features never go out together; they queue one after another (Q13).
- **Autopilot later** takes over the merging (Q11): the approve-into-feature step is one pure function `canApproveIntoFeature(task, feature, settings, member)` fed by the same member limits as people (#439), so autopilot is a caller, not new logic.

## Fast mode: preview-first, with or without checks

| Mode | Between rounds | At the feature's full run | Use |
|---|---|---|---|
| `full` | Today's behaviour (#534) | full | Default; real production apps |
| `cheap` (fast default) | Typecheck, lint, tests of changed files, **on the machine**. No GitHub build or run | full | Normal fast iteration |
| `none` | Nothing; the session commits, the host follows the push | full | Throwaway ideas; shown as a **chip** on the card and History |

`checks_mode` is a layered setting (an org lock may force `full`). It changes when checks run, never whether the feature is checked. Database and workflow tasks always run as `full` and ignore fast mode (they are exclusive and serial already).

**Host offline in fast mode** (Q8): show a prompt, never decide silently: "The preview machine is offline. Use GitHub now (slower, costs Actions minutes) or wait for the machine?" The choice applies to that task round, is recorded in History, and "wait" holds the task in a quiet waiting state until the machine returns (the sweep re-checks).

Risks and containment:

- **A broken task hides in the feature.** The first red full run names the combined tree; the failure message names the last task merged; merge commits make the culprit one Take out.
- **Preview is not the real build** (#475 Q5 dev server): build-only errors show at the feature's full run.
- **`none` has no safety net.** Autopilot never approves a `none` task; the chip stays in History.
- **Cost saved**: no GitHub preview build and no light/full run per round; `GET /usage/preview-savings` can report the share.

## Interaction with plan #475 (no double building)

A preview is built in exactly one place (#475 Q8).

1. **Task preview**: each task branch is its own version in the dropdown (decision 3); GitHub builds nothing when the host serves it.
2. **Feature preview**: the feature branch is one more version (`f<number>--<code>`, listed first, "Preview whole feature"), warmed when it has more than one merged task, evicted when Live. Additive to `previewhost.ts` rules and `preview_slots` (`release_id`).
3. **Staging and prod builds** are not previews; GitHub builds them through `deploy.yml`. The feature's full run builds no preview (the `visual` job reads `OPENPOCKET_PREVIEW_HOST`, #475 task 9).

Order: #475 task 9 must land before GitHub builds are switched off for fast mode. Fast mode is only offered to projects served by a warm host that has proved itself.

## Board (task #540) and UI

The board from #540 and the sketch, owner's answer Q10:

- **Columns**: Needs action, Coding, Checking, Previewing, To staging, Going live, Awaiting, Paused. **Backlog, Live and Archive** sit behind a switch. A **Tasks / Features** tab bar. Features get a **stage timeline**.
- A task merged into a feature is not Ready/Live; it shows a quiet chip "In feature #3" in Previewing/Checking terms of its own state, and goes Live only with the feature's prod deploy.
- **To staging** is the new column for features (and tasks of solo features) on their way through staging; it is empty for projects with staging off.

Top bar and feature screen (read from the sketches, which win over earlier wording):

- **Top bar**: Tasks / Features tabs; Board / List view tabs and the Active / Backlog / Live / Archive switch as a segmented control; the Project filter stays on Features, **Type is greyed out** there. The new button reads "+ New task" or "+ New feature" (a small plus on phones).
- **Features list**: a row per feature with a name, its project, a stage pill and "N of M tasks in" (or "No tasks yet"). Click a row to open the feature; "‹ Features" goes back.
- **Feature screen**, header: name, stage pill, the **Preview whole feature** chip. Left column: **Progress** (stage timeline, each stage with a one-line description, e.g. "QA has approved, so prod is open", "Skips QA. Prod first, then staging catches up", "Straight to prod, staging is not updated"), then **Back**, **Next** (labelled by what it does: "Deploy to staging", "Deploy to prod", "Ready for QA") and **Revert feature** (note: adds a commit that undoes the feature and deploys the previous state; it reopens as Building). Next is held with "N task(s) still waiting, decide them first or leave them out" while tasks wait for approval. Below: **Tasks in this feature** ("N waiting", **+ Add task**), each row with its task state and kind chips and these actions: *Waiting for you* shows **Approve into feature** and **Reject**; *In feature* shows **Take out** (confirms: "This reverts its merge and re-runs the checks"); *Rejected* and *Taken out* show **Put back in**. Then **History**. Right column: **Project rules** (toggles Use staging, Require QA approval; turning staging off turns QA off; note "Solo? Turn both off and Next goes straight to prod. With customers, turn them on. Prod stays locked until QA approves."), and **Checks** (fast mode: cheap checks per task; the full run on the feature before staging or prod, with its result).
- **New: reason field and comments** (not in the sketch yet, added to this task). Approve, Reject, QA approve/send back, Next to prod and Revert all open a small sheet with an optional **Reason** textarea, always shown. **History** on the feature screen is one timeline of approvals, rejections (each with its reason), stage moves, the revert and **comments**, with a comment box ("Comment on this feature") under it for everyone on the project. A new comment notifies the team through the existing notification dispatch, per each person's own settings (Q19).
- **Ways to put a task in a feature** (all four are in the sketch): **Feature** picker in the New task form ("None (goes to prod on its own)", the project's open features, "+ New feature…"); a **Feature** selector in the task drawer that opens on any card or row (disabled for Live tasks with the note "This task is already live, so it can no longer join a feature."; for a task in a feature: "Prod now happens through the feature. This task only merges into it."; for a task in none: "Not in a feature: it goes to prod on its own, recorded as a one-task feature deploy"); **+ Add task** on the feature screen (checklist of unassigned active tasks of that project); and the **New feature** form (name, project, tick unassigned active tasks to include).
- Other: "no checks" chip for `none`; the offline-host prompt; greyed rows for rejected and taken-out tasks with **Put back in**; History rows per feature (merged task X, full run passed, to staging, QA approved, deployed, Live, taken out, reverted, comments); one notification per feature stage in the four-part shape (`#n Project: Feature ready for QA`), not one per member task.
- Everything uses `ui/ui.tsx` only, phone and desktop, light and dark (`ui:check`). Voice-mode MCP answers lead with one plain sentence.

MCP (every agent tool has a web button): `create_feature`, `add_task_to_feature`, `remove_task_from_feature` (Take out), `approve_into_feature`, `reject_from_feature`, `move_feature` (Back / Next), `revert_feature`, `set_project_checks_mode`, `set_project_rules` (staging, QA). `deploy_to_prod` / `put_on_staging` on a task in a feature explain that the feature goes out.

## Overlaps with other plans

- **#475**: additive; depends on its tasks 6, 7 and 9.
- **#369 / #368**: feature branch replaces the integration queue; train's unit is the feature PR (Q9). #369's plan should get a note.
- **#439 approvals**: QA leg, per-task and per-feature approval points, `Approved-by:` trailers on feature merges.
- **#366 rules are tables**: feature and task states and transitions through `lifecycle.ts` and `trainlifecycle.ts` as data; settings through layered settings.
- **#303 autopilot**: approves low-risk tasks into a feature first (Q11); never `none` tasks.
- **#540 board**: builds the columns; this plan adds the Features tab and timeline to it.

## Phases

1. Data, rules, settings, solo features everywhere (no visible change).
2. Feature branch, merge into it, Take out, whole-feature revert, stage chain with staging and QA.
3. Fast mode, offline prompt, preview versions for features.
4. UI (board Features tab, feature screen, pickers), MCP, autopilot hook.

## Suggested tasks (few and big)

1. **Features engine**: `releases` table and `tasks.release_id`, solo features for every task (one kind of deploy), settings (`features_enabled`, `use_staging`, `require_qa`, `checks_mode`), feature branch and PR, approve/reject into the feature with merge commits, Take out, whole-feature revert, one feature going out at a time, the train carrying feature PRs, conflict resolver at both levels, History rows (`release_events`, with the optional reason on every approve/reject and feature comments, `can(role, 'feature.comment')`). Behind `features_enabled`, nothing changes for existing projects. (Covers old tasks 1 to 3.)
2. **Staging, QA and approvals**: staging branch rules per project, the one-feature-at-a-time staging slot with its queue and swap (revert the current feature off staging, merge the next), stage chain (Building / Ready for QA / QA approved / On staging / Live), prod first then staging catches up, the QA role and leg in #439, Back and Next guards, the changed `main` rule for staging-on projects, notifications. (After 1.)
3. **Fast mode and the preview host**: `cheap` and `none` checks on the machine, the chip, the offline-host prompt, feature and task versions on the warm host (`previewhost.ts`, `preview_slots`), pipeline `visual` job skips GitHub builds when the host serves the project (needs #475 task 9). (After 1; parallel to 2.)
4. **Features UI and MCP**: Tasks / Features tab bar and feature list on the #540 board, feature screen with timeline, Back/Next, task actions, "Preview whole feature", rules toggles, all four ways to add a task, greyed Type filter, the optional reason sheet on every approve/reject, feature comments in History and their `feature.comment` event into the existing notification dispatch (no new system), greyed rejected/taken-out rows with Put back in, "+ New feature", all MCP tools, docs (`docs/features.md`, `docs/task-types.md`), cross-notes in #475 and #369. (After 1; needs #540 merged; finish after 2 and 3.)

Autopilot taking over merging is deliberately not a task yet: it comes after task 1 as one small follow-up using `canApproveIntoFeature`.

## Open questions

**All 19 questions are answered. There are no open questions left.** The plan can be merged and the four tasks started.

### Q1. Should the group be called a "feature" in the app, with "release" only in the code?
Context: You said "feature release"; "release" can mean a version number, while "feature" is what you and QA say. The word appears on every button.
Assumed: The UI says "Feature" (Ready for QA, Deploy feature), the code and tables say `release`.
Type: business
Answer: Yes: the UI says "Feature", the code and tables say release.

### Q2. Should a task with no feature choice be its own feature of one, so nothing changes for projects that don't use features?
Context: This keeps today's per-task flow working and makes the new flow opt-in per project (`release_mode`).
Assumed: Yes, per project default `per_task`; OpenPocket itself switches to `per_feature` first.
Type: business
Answer: Yes: a task with no feature is a feature of one under the hood. In the UI it is a normal task going straight to prod; the history records it as a one-task feature deploy, so there is one kind of deploy. Projects that do not use features keep today's flow.

### Q3. Should approving a task in preview mode merge its branch into a feature branch (merge commits, never squash)?
Context: This is the central choice. A feature branch gives one PR, one full run and one preview of the whole feature; the alternatives (separate branches, feature flags) test the combination late or need flags in every app.
Assumed: Yes, `release/<n>-<slug>`, merge commits so one task can be reverted.
Type: technical
Answer: Yes: each task keeps its own branch; approving a task merges it into the feature branch with merge commits (never squash). The feature gets one PR, one full run and one preview of everything. Each task branch also runs as its own version on the warm host (plan 475 dropdown), so people can jump between versions.

### Q4. Who is "QA", and does QA approval on staging come from a person in OpenPocket?
Context: The reference flow has QA test on staging and say yes. Approvals (#439) can name an approver per environment; QA could be you, a colleague with the viewer/contributor role, or just a tap with no separate person.
Assumed: Staging approval is one tap by an approver named in the staging policy (default: the owner); no separate QA role yet.
Type: business
Answer: Yes, build a real QA role from the start. Also support a staging branch alongside main: a feature PR merges into staging, QA tests, then staging is merged to main for prod. Per-project setting: staging on or off, QA required on or off. Solo (staging off): staging is not maintained and may drift; Next goes straight to prod. The framework must work with staging from day one for when there are customers. This changes today's rule that main always matches prod, only for projects with staging on.

### Q5. When you choose "both", should staging go first and prod wait for it, or both start together?
Context: Staging first means a broken staging stops prod; both together is faster when you have already tested.
Assumed: Staging first, prod starts when staging reports success; "at the same time" is a second choice on the sheet.
Type: business
Answer: Prod first, then staging catches up, when both are chosen. Staging may be off by default for now (it costs money and the owner works alone).

### Q6. If one task in a feature turns out bad, is it enough to revert its merge commit?
Context: Merge commits make a revert possible but later tasks on the same files may then conflict.
Assumed: Yes: "Take this task out" reverts its merge on the feature branch, runs the checks and asks before continuing; if that conflicts, it goes to the conflict resolver and then to you.
Type: technical
Answer: Yes: a "Take out" action reverts the task's merge commit on the feature branch, re-runs the checks and asks before continuing; conflicts go to the conflict resolver and then the owner. Also a whole-feature revert that adds a commit undoing the feature and deploys the previous state. Two approval points: approve or reject each task into the feature, then one approval for the feature to go out.

### Q7. Which checks stay on in fast mode, and may a task run with no checks at all?
Context: Fast mode trades safety for speed. The full run before staging or prod stays either way.
Assumed: Fast mode default is `cheap` (typecheck, lint, tests of changed files, on the machine); `none` is a per-task choice with a visible chip; database and workflow tasks ignore fast mode.
Type: business
Answer: Fast mode: cheap checks on the machine (typecheck, lint, tests of changed files); "none" is a per-task choice shown as a chip; database and workflow tasks ignore fast mode. The full run stays before staging or prod.

### Q8. If the warm host is offline in fast mode, should it fall back to the normal GitHub checks and preview, or just wait?
Context: #475 Q8 says one place builds a preview and falls back to GitHub when no warm machine is available. In fast mode that fallback costs the minutes you wanted to save, but waiting blocks you.
Assumed: Fall back to `full` mode and the GitHub preview for that task (built once), with a note on the card; no waiting.
Type: business
Answer: If the warm host is offline in fast mode, do not choose silently: show a prompt asking the user whether to use GitHub now or wait for the machine.

### Q9. Does the feature branch replace the custom integration-branch queue in plan #369, so the queue only batches feature PRs?
Context: #369 (answered: custom integration-branch queue, GitHub's queue unavailable) and this plan both collect tasks on a branch; #368's train would then carry release PRs. Building both unchanged would duplicate the branch and the check.
Assumed: Yes. The feature branch is the integration branch; #369's batching later joins several feature PRs or single-task releases, and its first steps (measure, mark sha green) are unchanged.
Type: technical
Answer: Yes: the feature branch replaces the integration-branch queue ("train") of plan 369; the train only carries feature PRs and single-task features. Autopilot can take over the merging later.

### Q10. What did task #540 decide about the board stages, and where is it?
Context: The brief says to use the board stages from #540, but I found no plan or branch for it. This plan proposes In feature on tasks and a feature card with Building, Ready for QA, On staging, Going live, Live.
Assumed: #540 changes only stage names and layout; the proposed stages above are adapted to whatever it decides.
Type: business
Answer: Use the board from task 540 and the sketch: columns Needs action, Coding, Checking, Previewing, To staging, Going live, Awaiting, Paused; Backlog, Live and Archive behind a switch; a Tasks / Features tab bar. Features get a stage timeline.

### Q11. May autopilot ever deploy a feature, or only merge tasks into it?
Context: Autopilot can approve low-risk tasks and queue docs for prod today; a feature groups several tasks and the risk adds up.
Assumed: Autopilot may merge low-risk tasks into a feature branch but never sends a feature to staging or prod; that is always your tap.
Type: business
Answer: Autopilot may eventually do everything, deploys included, but it grows into that. Start with merging low-risk tasks into a feature; the structure should make the autopilot easy to program later.

### Q12. May tasks from different projects belong to one feature?
Context: A feature that touches an app and its API in two repos would need two prod deploys and a joint order.
Assumed: No, a feature belongs to one project; cross-project ordering stays with "deploy after".
Type: business
Answer: No: a feature belongs to one project.

### Q13. Is one open feature per project the limit you want, or several at once?
Context: Several open features mean several long-lived branches drifting from `main`, and more preview versions on the host; one is simpler but forces unrelated tasks into the same feature or out of it.
Assumed: Several open features allowed, only one going out at a time (the train's rule); tasks outside any feature stay releases of one.
Type: business
Answer: Several open features per project are allowed, but they go out one after another, never at the same time.

### Q14. With staging on, should a feature wait on staging for QA while another feature goes to prod?
Context: Decision 13 says features go out one after another. A feature sitting on staging for days waiting for QA would block every other feature if "going out" includes the QA wait; and `staging` holds only one feature's code at a time.
Assumed: "Going out" starts when a feature is approved to leave Building and ends at Live or Back. Only one feature occupies staging at a time; a second one waits in Building (marked "Staging is busy with feature #3") until the first is Live or sent Back.
Type: business
Answer: Staging holds one feature at a time. Other features wait in a queue. When QA approves or rejects, the slot frees and the next feature goes in. Swapping means reverting the current feature off staging, then merging the next one. Previews are different: many previews can exist side by side with an instant dropdown switch. Considered and rejected for now: bundling several features on staging (one unfinished feature would hold the others back from prod) and cherry-picking commits to prod (prod would get code QA never tested, and conflicts). Revisit only if the wait hurts.

### Q15. What may QA do besides approve?
Context: A real QA role needs a defined reach. Minimal: see features On staging, open the staging link, approve or send back with a note. Larger: also add tasks to the feature.
Assumed: Minimal: view, approve, send back with a note; no task creation, no deploy to prod.
Type: business
Answer: QA can view, approve, and send back, and everyone on the project can comment. Every approve or reject (tasks into a feature, QA on staging, the feature going out) offers a reason field. The reason is optional but always offered.

### Q16. After a whole-feature revert, should the feature stay as a closed record or reopen as Building?
Context: The revert commit undoes the feature on the target branch. Its tasks return to Needs action; the feature itself can either end or be a base to fix and ship again.
Assumed: It reopens as Building with its tasks, so a fixed version goes out through the same road; the revert stays in History.
Type: business
Answer: After a whole-feature revert, the feature reopens as Building with its tasks and history intact. The revert stays in the history.

### Q17. I could not open the two sketch links from here. Is the UI section a faithful reading of them?
Context: The UI section follows your written description only.
Assumed: Yes; anything the sketch shows that differs wins.
Type: business
Answer: The plan could not open the sketches. Where they differ from the written UI section, the sketches win. (Read in the follow-up round from the two sketch links; the UI section now follows them. Differences found: the Board/List tabs and Active/Backlog/Live/Archive switch, the per-task states Waiting for you / In feature / Rejected / Taken out with Put back in, "N of M tasks in" on feature rows, a Revert feature button on the screen, the staged Next button labels, and the Checks box.)

### Q18. May a task that is rejected from a feature wait in it, or must it leave the feature?
Context: The sketch shows a Rejected state with **Put back in**, so a rejected task stays attached to the feature. That blocks nothing, but "Next" is held while tasks wait, and rejected ones do not count as waiting.
Assumed: A rejected or taken-out task stays listed in the feature (greyed) so it can be put back in; it goes back to Needs action as a task and never blocks Next. Moving it to another feature or to none removes it from the list.
Type: business
Answer: Yes. A rejected or taken-out task stays listed in the feature, shown greyed out with a "Put back in" button, so nothing is lost and the history stays honest.

### Q19. Who gets notified of feature comments?
Context: Comments sit in the feature History. Pushing every comment would be noisy; staying silent hides QA's questions.
Assumed: A comment notifies only the feature's approvers and the people mentioned or already commenting (one quiet push, four-part shape), never the whole project; comments never start a run.
Type: business
Answer: The team is notified when someone comments on a feature. A comment creates one event that is dispatched to the notification dispatch center, and each person's own notification settings decide whether and how they hear about it. Reuse the existing notification dispatch and per-person preferences; do not build a second system.
