# Plan: Plan file-conflict sequencing for tasks and features

- Task: OP-714
- Title: Plan file-conflict sequencing for tasks and features
- Date: 2026-12-05
- Link: /?task=OP-714

Planning only. No app code is changed by this document.

## Summary

The owner's idea: know which task and which feature touches which files, and use that to avoid conflicts by ordering the work instead of fixing conflicts afterwards. Two owner requirements shape the plan: **one central conflict engine** (one module, one data model, one set of rules, asked by every part of the board) and **scoped by workspace and project** (it never mixes data between them, and inside a project it sees all tasks and all features together).

Recommendation, simplest first:

1. **One module `conflictengine.ts`** (pure rules, plus a thin wire file) with one input (file sets per task and per feature, from the data that already exists) and one output (a verdict per task and per feature: `free`, `hold until X`, `merge X first`, `conflict`).
2. **Slice 1 (task level, inside a feature):** a task whose files overlap with another *running* task of the same feature is held (`awaiting`, automatic dependency) until that task is approved into the feature, then it runs from the feature head. This is the owner's "hold task 2, run task 1, approve task 1 into the feature, then run task 2".
3. **Slice 2 (feature level):** a project-wide feature overlap view, a warning on the feature page and table, and one automatic step: before a feature is approved to go out, `main` (or the overlapping feature's branch) is merged into it, so the conflict is found and resolved on the feature side.
4. Everything else (predicting files from the brief, ordering whole features, machine placement by overlap) is later and each is one separate optimisation.

## 1. What exists today (read from the code)

Verified in `apps/api/src`. This plan does not redo any of it; it moves the decisions behind one engine (section 6).

| Part | Where | What it does exactly |
|---|---|---|
| File record per task | `filetrack.ts`, `filetrackwire.ts`, `repos/taskfiles.ts`, table `task_files` (`task_id, path, source declared/edit/pr, declared_at, released_at`) | The session declares files (`POST /hooks/files`) and an edit hook reports each edited file (paths only). `effectiveFiles` = reported files plus the PR's files, else the PR's files only. Lockfiles, screenshots and folders (`dir/`) are ignored. Cap 200 per task. Rows removed 14 days after the task ends. `holdsFiles` says which tasks still hold files: everything open until Live, Closed or Paused. |
| "Overlaps" line and chip | `overlap.ts` `overlapNote`, `filetrackwire.ts`, `tasks.overlap`, `tasks.overlap_with`, web chip "Same files as ..." and Files section | Warning only. Compares one task's files with every other task of the **project** that `holdsFiles` (not only the same feature). Text "Touches files that OP-n is also changing (...)". Each pair is recorded once in `file_events` as `early` (both running, both reported) or `late`. Nothing waits. |
| "Conflicts with" line | `conflicts.ts` `conflictWithNote`, `service.ts` `noteFailure` | After GitHub reports a merge conflict, lists up to 3 other tasks (merged first) whose latest files include the same paths. Reads `latestFiles`, a different source from `task_files`. Also writes a `task_rounds` conflict row (`recordConflict`: files, type, resolution open / mechanical / ai / dani). |
| Conflict resolver | `resolver-script.ts` (mechanical), the workflow's AI step, `neverauto.ts` (never-mechanical list), `service.ts` `syncWithMain`, `autoRetryConflict`, `releaseengine.ts` `approveIntoFeature` (a conflicting merge into the feature goes to `deps.sendBackConflict`: clean update first, else the resolver, then the owner) | Fixes a conflict **after** it exists. The never-mechanical list is read in two places (`filetrack.neverMechanical`, resolver). |
| "Waits ... big rename or move running alone" | `serial.ts` `autoWait`, `gates.ts`, `service.ts` `applyOneAtATime` | Decided from the brief's words or a PR over 40 files (`exclusive`), and from kind (database/workflow one at a time). Adds automatic `after_live` dependencies (`Dep.auto`). No knowledge of real files. |
| Chain and awaiting | `deps.ts` (`depends_on` criteria `after_live`, `after_merged`, `after_ready`; `Dep.auto`), `checkAwaiting`, `releaseAwaiting` (service.ts), OP-708 fixes for late releases, `readyNow` | A task in `awaiting` starts when every dependency is met. `after_ready` builds on the blocker's branch (workflow `base` input). This is the mechanism to **reuse** for holds. |
| Tasks start from the feature head | `service.ts` near line 490: a change task with no `after_ready` dependency gets `baseBranch = feature.branch`; the run input `base` carries it; the workflow merges the base in before the session | So a task that **starts after** an earlier one was approved into the feature already sees that work. The gap is only tasks that run at the same time. |
| Feature overlap | `docs/plans/694-every-task-lives-in-a-feature/plan.md` section 5 and Q5 (answered: overlap only warns, first come first served) | Planned: union of each feature's files, "Shares a.ts with OP-F31", chip in the Features list. Not built as far as I can see (no feature-level overlap code in `releases.ts` or `featureapi.ts`). |
| Staying current with main | workflow step "Bring in the latest default branch", `refresh` (`syncWithMain` on GitHub-reported conflicts), prod batch update, feature stale rule in plan 694 (`feature_stale_days`) | Merges main into a **task** branch on every run and before staging/prod. For a **feature** branch: the going-out step merges `main` into the feature once on conflict (`releaseengine.ts` ~line 442). No early, planned merge. |
| Placement | `placement.ts` | Chooses a machine (speed, cost, asleep). It knows nothing about files and should stay that way (Q9). |

### What is planned elsewhere

| Plan | Relation |
|---|---|
| `614-live-file-tracking-for-parallel-tasks` (built as OP-634/635/655/693) | The file record. Its section 3 listed order / pause / split actions as "later, a business rule". **This plan is that later job**, so it must not diverge: warn-only stays the default until the owner answers Q1. |
| `694-every-task-lives-in-a-feature` | Task = always in a feature; section 5 warns on feature overlap and says "later" for ordering. Q5 answer: warn only, first come first served. This plan proposes going beyond warn only for the **merge main first** step (Q4). |
| `700-plan-the-feature-table-and-filters` | Defines the Features table columns and the Needs-action filter. The overlap chip lives there. Same files as this plan's slice 2 UI; sequence after it (Q8). |
| Members plan OP-713 | **I could not find it** on the default branch or on any remote branch I could read. Used only for scope: the engine keys on org (workspace) and project, and takes the user only for "who did it", as plan 434 does. If OP-713 changes the key model (for example project-level membership), the engine follows `scope()`, because every read goes through it (Q7). |
| Warm machine, OP-F68 (plan `710-warm-machine-and-shared-context`, branch `feat/feature-sessions-on-the-owner-s-machine`) | One agent session per feature, resumed across its tasks, one slot per feature. Two tasks of a feature running at once would then share one session and one folder, so **file conflicts inside a feature are even worse there**: the hold rule in this plan is a precondition for parallel tasks in a feature session (Q9). Also: warm-slot placement (`warm: fresh/stale/cold`) is a placement input and not a conflict input; I keep them apart. |
| `633-run-fewer-tests-per-change` | `affected-tests.mjs` already has an import graph; the "predict files" option (section 2) can reuse nothing from it, but both read a changed-files list. No conflict. |

### What is missing

1. A single place that answers "may this task run now?", "what must go first?" and "is this feature going to conflict?". Today six places each answer part of it, from three different file sources.
2. Any reaction to an overlap: nothing waits on file overlap, ever.
3. Feature-level overlap (planned in 694, not built).
4. Merging main or another feature into a feature **before** the end.
5. Workspace/project keys on the file record itself (`task_files` has only `task_id`; scope is implicit through the task).

## 2. The record of files (one data model)

**One input: a `FileSet` per task, and per feature.** Nothing new to collect first; build on `task_files`.

```
FileSet {
  orgId, projectId,                 // keys, always set
  subject: { kind: 'task' | 'feature', id },
  paths: string[],                  // cleaned (filetrack.cleanPaths)
  source: 'edited' | 'declared' | 'pr' | 'predicted',   // the strongest source present
  freshAt: timestamp                // when the newest row or PR read happened
}
```

How each source is built, strongest first (the engine takes the union and keeps the strongest label):

| Source | Built from | When available | Stored |
|---|---|---|---|
| `edited` | the edit hook (`task_files` source `edit`) | while the session runs | `task_files` (exists) |
| `declared` | the session's declaration (`POST /hooks/files`) | the start of the run | `task_files` (exists) |
| `pr` | the pull request file list (`github.pullFiles`), read on `refresh` | after the first push; also for an approved task | `task_rounds` files today; this plan writes them to `task_files` source `pr` (the column is already reserved) |
| `predicted` | a guess from the brief (file names mentioned, the plan's file list) | before the first run | **not built first** (Q2). Optional later; weak and noisy, so it never holds a task on its own |

- **A feature's FileSet** is the union of the FileSets of its tasks that are approved into it (their merged PR files) plus, for tasks still running, their declared and edited files. It is derived when read and cached on the feature row; it is never a second source of truth. The never-listed rules apply as today (lockfiles, screenshots, folders ignored).
- **Where it is stored:** `task_files` stays the only table. One additive change: `org_id` and `project_id` columns filled by trigger from the task (the pattern of plan 434: a trigger fills `org_id`, a test checks it), with an index `(org_id, project_id) WHERE released_at IS NULL`. No feature table of files; the feature view is a query over its tasks (`tasks.release_id`).
- **How fresh:** a hold decision needs the other task's files "now". Rule: `edited` and `declared` rows are live (hook latency, seconds). A task that reported nothing falls back to the PR's files, read at most every refresh (the sweep, 2 minutes). `freshAt` older than 15 minutes for a **running** task with no report shows "files not reported" and is treated as "no information" (never as a hold reason: unknown never blocks, Q3).
- **Granularity:** the same file only (as `pathsOverlap` today). Whole folders never count (OP-693 D). Same file does not always mean conflict (two tasks adding different lines to a hub file merge cleanly), so the engine keeps a **weight** per shared path from existing data: `additive-hub` (the mechanical resolver's union rule applies, for example `CLAUDE.md`, a route list) versus `exclusive` (anything else). In slice 1 every shared file counts the same; the weight is the one later optimisation (Q5).

## 3. Task level: hold, then merge the feature in, then run

### The rule (one rule, no special cases)

> A task that is about to start (or restart) in feature F is **held** while another task of F is **active** (queued or working) and the two FileSets share a file. It is released when that other task is approved into F (or closed, failed, or paused: it no longer holds its files, `holdsFiles`/`isActive` as today). It then runs from the feature head, so it already contains the other task's work.

Implementation reuses what exists:
- The hold is an **automatic dependency** (`Dep.auto`, criterion `after_merged_into_feature`, a new criterion value next to `after_ready`) and state `awaiting`, exactly like `autoWait` in `serial.ts` does for exclusive and heavy tasks. Start anyway and Stop waiting already exist. The reason text is "Waits for OP-n: both change `a.ts`." (`tasks.wait_reason`).
- "Merge the feature into the task branch, then run" needs **no new step** for a task that has not started: it is cut from the feature head (`baseBranch = feature.branch`) and the workflow merges the base in before the session. For a task that **is mid-run** when the overlap appears, the step is a follow-up on its own branch: pause at the next safe point, merge the feature branch in when the other task is approved, continue. That is the same `claimScheduled` / `releaseScheduled` path as "Run after..." (`schedule_instruction` default "merge main, resolve conflicts keeping both sides, run the checks, commit"), only with the feature branch as the thing to merge.
- Slice 1 does **only the not-started case**: a hold at task start, decided from `declared`/`pr`/`edited` files of already-active tasks. A task that is already running when an overlap first appears is left to carry on (warn as today), the pause-and-merge step is slice 2 of the task level (Q4).

### Size and risks

- **Size of the change:** about one new pure file (about 150 lines), one wire file (about 80), a hook-up in `applyOneAtATime` (service.ts, 10 lines), one new `Dep` criterion in `deps.ts`/`checkAwaiting`/`releaseScheduled`, tests. No schema change in slice 1 apart from the two key columns.
- **A hold needs files that exist.** At the very start of a task nothing is declared yet (the session declares in its first minute). So the start-time hold can only use what the *other* task reported. Two tasks started within the same minute both see nothing and both run. This is accepted: the second one starts, declares, and the engine can still hold it **before its first edit** only if the declaration reaches the server first, which needs a re-check after declaration. Simple version: a re-check when `/hooks/files` receives the first declaration; if it now overlaps an active task, the run is stopped and the task goes to `awaiting` (a stop costs seconds, not a round). Q4 asks whether to build this in slice 1 or accept the miss.
- **False holds** (a hub file touched by everyone) would serialise the whole feature. Mitigations: `additive-hub` weight later (Q5); a cap, no more than 3 automatic holds per task (`MAX_AUTO_WAITS` pattern); the owner can always "Start anyway".
- **Chains:** A holds B, B holds C, so a feature becomes serial. That is the price of the rule and is visible ("Waits for OP-n"). Holds are by task number order (earlier task wins), so there is never a loop (`wouldCycle` still guards).
- **Long-running task:** a task that takes hours holds its followers hours. Rules: (a) a held task is Awaiting, not Paused, and shows the blocker's age; (b) after a limit (setting `overlap_hold_max_minutes`, default 120) the hold turns into a warning and the task starts anyway (the old behaviour), with a History line; (c) the owner can approve the blocker earlier or start the held one.
- **Planning and diagnosis tasks** hold nothing and are never held (no code files).

## 4. Feature level: global overlap, warning, merge main first

### The global overlap view

`conflictVerdictForFeature(project)` returns, for every pair of **open** features of the project, the shared files (`FileSet` union, section 2), with each feature's age. Output per feature:

- `free`
- `merge-first: <main | OP-Fn>`: shares files with something already ahead of it (main is ahead if it moved on those files since the branch point; the other feature is ahead if it is further along: on staging, going out, or approved earlier)
- `conflict`: GitHub says the feature branch does not merge into main today (`pullDetail.conflicts`, plan 694's `feature_stale_days` read)

Shown on the **feature page** ("Shares `a.ts`, `b.ts` with OP-F31, which goes out first") and as a **chip in the Features table** (plan 700 columns), and in Needs action only for `conflict` (not for a plain overlap: warn, do not nag). The owner's earlier answer in plan 694 Q5 (warn only, first come first served) still holds for the *order features go out*: nothing here orders features, it only moves the conflict to the feature side.

### The automatic "merge main (or the other feature) into this feature first"

- **When:** just before the owner can approve the feature to go out: the sweep's feature step (the same place `startWaitingFeatures` and the `checking` state live, `releaseengine.ts`) runs the engine; if the verdict is `merge-first X`, it merges X into the feature branch with the existing `mergeBranch` (a merge commit, never a rebase), which re-runs the feature checks (`featurechecks.ts`). The verdict becomes `free` after a clean merge and checks pass.
- **Who triggers it:** the sweep, automatically, when a feature reaches "Ready to go out" (all tasks approved). The owner can also tap "Bring in main now" on the feature page earlier. Never at approve time silently (the owner sees "Bringing in main first" as a state, like `checking`).
- **Merging another feature's branch** (feature into feature) is riskier than main: it couples two unfinished features, and if the other one is reverted, this one carries its code. Default: **main only**. Feature-to-feature only when the other feature is already **Live-bound** (approved and going out). Anything earlier stays a warning (Q6).
- **Who resolves conflicts:** the same chain as today and no new resolver: `mechanical` script, then the AI step, then the owner. The conflict is then a feature-side event: a task of the feature is sent to the resolver (`sendBackConflict` pattern) with the feature as the target. The `never-mechanical` list goes to the owner at once.
- **Cost of doing it early:** one extra merge and one checks run per overlapping feature (not per task). An overlap that never conflicts costs the merge commit and the re-run of the checks; the saving is that the conflict is found in the feature while the context is warm and not in the deploy.

## 5. What to build first

**The smallest useful slice is the engine plus the task hold, with the engine used by the existing warnings.** It changes behaviour in one place (a held task), replaces three duplicated lookups with one, and everything after it is an added rule on the same module.

Cost:
- **GitHub Actions minutes:** slice 1 adds **none** and removes runs: a held task starts later but runs once, instead of running, conflicting and being sent back (each send-back is a full run, plus a conflict round). Slice 2 adds one merge and one feature-checks run per overlapping feature, only when the verdict is `merge-first`. No new workflow file or step for the engine itself; the hook endpoint exists.
- **AI usage:** slice 1 adds none to tasks that are not held. A hold saves a conflict-fix run (an AI resolution is about 1 session). The edit hook and `/hooks/files` already exist and cost nothing extra. A pause-and-merge for a task already running (later) costs one follow-up round; avoid it by default.
- **Server load:** the engine reads `task_files` and the tasks list per project (200 rows cap already in `filetrackwire.ts`). No new polling.
- **What would raise cost:** prediction from the brief (Q2) would add an AI call per task; not recommended first.

Files that change:
- New: `apps/api/src/conflictengine.ts` (pure), `conflictenginewire.ts` (reads `task_files`, tasks, features through `scope`), `conflictengine.test.ts`.
- Changed: `filetrack.ts` (keeps path rules only, `overlapsOf` moves behind the engine), `overlap.ts` (becomes the text of a verdict), `filetrackwire.ts` (heads-up and `file_events` read the engine), `serial.ts` and `service.ts` `applyOneAtATime` (the engine is asked next to `autoWait`; `autoWait` keeps only the brief/kind-based exclusive rule until Q5), `conflicts.ts` / `service.ts` `noteFailure` ("Conflicts with" reads the same FileSets), `deps.ts` (new criterion), `releaseengine.ts` (slice 2), `schema.sql` (two columns, one index, a trigger), `gates.ts` (the new gate rows as data), `lifecycle.ts` only if a new transition appears (none expected: `awaiting` already exists).
- Web (slice 2, visual): feature page line and table chip (`features.tsx`, `featureapi.ts`), task card line text. Kept apart from the workflow part.

## 6. One central engine (owner requirement)

### The shape

```
ask(scope, subject)  ->  Verdict

scope   = { orgId, projectId }        // required; no default, no "all projects"
subject = { kind: 'task', id } | { kind: 'feature', id } | { kind: 'project' }

Verdict =
  | { kind: 'free' }
  | { kind: 'hold', until: Subject[], files: string[], reason: string }   // wait for X
  | { kind: 'merge_first', target: 'main' | { feature: id }, files: string[] }
  | { kind: 'conflict', with: Subject[], files: string[], resolver: 'mechanical' | 'ai' | 'owner' }
```

- **One input:** `FileSet`s (section 2) of every open task and feature of the project, plus the task and feature **states** already stored (never new states).
- **One output:** a verdict per task and per feature, with a plain reason (`reason` is the text the board shows, so wording is in one place).
- **Pure core, one wire file:** `conflictengine.ts` has no database and no GitHub (like `filetrack.ts`); `conflictenginewire.ts` loads the sets and caches them per `(orgId, projectId)` for one sweep. Tests are pure, plus one repo-scanning guard (below).

### Workspace and project keys (owner requirement)

- **The data model:** `task_files` gets `org_id` and `project_id` (filled by trigger from the task, checked by a test, the plan-434 pattern). The org is the owning unit; the workspace is the grouping inside it (`projects.workspace_id`), and a project belongs to exactly one workspace and org. The engine's key is `(org_id, project_id)`; `workspace_id` is read from the project when a view groups by workspace (the future cross-project view is out of scope, Q7).
- **Every query takes the scope:** the wire functions accept only `Scope = { orgId, projectId }` (a branded type produced by `scope(userId, orgId)` plus a project the caller may see: `visibleProjects`). There is no function without it. Queries read `WHERE org_id = $1 AND project_id = $2`; `task_files_live` gets `(org_id, project_id)`.
- **Never mixes:** a test builds two orgs with the same file paths and the same project codes and asserts that no verdict, chip, hold or note refers to the other org's task; a second guard (like `gates.test.ts`) fails if code outside the engine imports `overlapsOf` or `pathsOverlap`. Webhook and background callers (no user) pass the scope from the task's project row, never from a request.
- **Inside a project it sees everything:** one load of all open tasks and features of the project, so a task-to-task, task-to-feature and feature-to-feature question is answered from the same sets.
- **Multi-user on the hosted instance:** nothing in the engine reads a user; a colleague with project access gets the same verdict. Roles only decide who may *act* (Start anyway, Bring in main now), through `can()` as today.

### Every place that decides about overlaps or conflicts, and how it moves

| Place today | Decides | After |
|---|---|---|
| `overlap.ts` `overlapNote` + `filetrackwire.ts` (heads-up, `overlap_with`, `file_events`) | The "Touches files..." text and the chip | Reads the engine's verdict for the task. Text produced once by the engine; `overlap_with` becomes the verdict's `with`. `overlap.ts` is deleted or reduced to the formatter. |
| `filetrack.overlapsOf` / `pathsOverlap` | Whether two files overlap | Moves into the engine; the guard fails any other use. |
| `conflicts.ts` `conflictWithNote` and `noteFailure` | "Conflicts with ..." after GitHub reports a conflict | Same engine call with `conflict` verdict (its own list used `latestFiles`, a different source, which is removed). `conflictFileType` stays (it classifies, it does not decide). |
| `serial.ts` `autoWait` (exclusive, heavy), `gates.ts` | Hold from brief words, kind or 40+ files | Stay as **one more input** of the same verdict: the engine returns the combined `hold`. The 40+ files rule reads the FileSet size. The brief-words rule stays until a project can declare it (not now). The engine owns the output, `serial.ts` keeps the table of kinds. Duplicated "wait" text removed. |
| `deps.ts` / `checkAwaiting` / `releaseAwaiting` | Chain and awaiting release | Unchanged mechanism; the engine only **creates** automatic deps. Release stays in `checkAwaiting`, now asking the engine "is the hold over" so a hold never outlives its reason (OP-708 style late releases). |
| Conflict resolver: `syncWithMain`, `autoRetryConflict`, `sendBackConflict`, `resolver-script.ts` | How a conflict is fixed | Unchanged. The engine only says **when** (merge first) and **who** (`resolver` in the verdict: `neverauto.ts` => owner). `neverMechanical` in `filetrack.ts` is removed in favour of `neverauto.ts` alone. |
| `releaseengine.ts` `approveIntoFeature` conflict branch and going-out merge of main | What happens on a conflict at approve and at going out | Approve asks the engine first (`merge_first`/`conflict` earlier in the flow); the existing conflict branches stay as the safety net. |
| Feature page and table (plan 694 section 5, 700) | Feature overlap warning | Read the engine's feature verdicts; no own calculation. |
| Notifications (`announce`, `notifyrules.ts`) | When to tell the owner about a conflict | One event kind from the engine (`overlap.verdict`), quiet by default, push only for `conflict` the owner must resolve. |
| Placement (`placement.ts`) | Machine choice | **Not moved** (Q9): it answers where, the engine answers whether and when. |

## 7. Order of work and how it fits the other plans

Slice 1 (engine + task hold) first, then slice 2. Do not start slice 2's screens before plan 700's table is built (same files). Build the engine before the warm-machine feature sessions (OP-F68) put several tasks of one feature into one session, or those tasks will conflict inside one folder.

## Open questions
### Q1. Should an overlap hold the later task (not just warn), starting with the same-feature case?
Context: plan 614 and plan 694 Q5 decided "warn only for now"; the owner now wants sequencing. This reverses part of that, for tasks in the same feature only.
Assumed: Yes. Hold the later task while an earlier task of the same feature is active on the same file; features themselves stay warn-only first come first served.
Type: business
Answer: Yes. Hold the later task while an earlier task of the same feature is active on the same file, and show a warning on it saying why it is held and what it waits for. Features themselves stay warn-only, first come first served.

### Q2. Should the first slice use only reported and PR files, and leave guessing files from the brief for later?
Context: guessing costs an AI call per task and is often wrong; it only helps for the first minute of a task.
Assumed: Yes. Declared, edited and PR files only; prediction is a later, separate optimisation.
Type: technical
Answer: Yes. Declared, edited and PR files only; prediction is a later, separate optimisation.

### Q3. When a running task reported no files, should it block nothing (unknown means free)?
Context: a task with no report can still conflict, but holding others for a guess would stall the board.
Assumed: Yes. Unknown never holds anything; it shows "files not reported".
Type: technical
Answer: Yes. Unknown never holds anything; it shows "files not reported".

### Q4. Should slice 1 also stop a task that has just declared files overlapping a running one, or only decide at start?
Context: two tasks started in the same minute both see no files. Stopping at first declaration catches this; it needs a stop and a hold in the same step.
Assumed: Decide at start only in slice 1; catch the first-declaration case in a small follow-up task. A task already mid-run is never paused for an overlap that appears later.
Type: technical
Answer: Decide at start only in slice 1; catch the first-declaration case in a small follow-up task. A task already mid-run is never paused for an overlap that appears later.

### Q5. Should all shared files count the same, or should hub files that merge cleanly (CLAUDE.md, route lists) not hold anything?
Context: same file does not always mean conflict; counting hubs would serialise a whole feature.
Assumed: In slice 1 every shared file holds. A second optimisation adds the "additive hub" weight from the mechanical resolver's rules.
Type: technical
Answer: In slice 1 every shared file holds. A second optimisation adds the "additive hub" weight from the mechanical resolver's rules.

### Q6. May the engine merge `main` into a feature automatically before it goes out, and another feature's branch only when that one is already going out?
Context: merging early finds the conflict on the feature side, but coupling two unfinished features is risky.
Assumed: Main automatically (sweep, when the feature is ready to go out, plus a "Bring in main now" button). Another feature only after it is approved and going out; before that, a warning.
Type: business
Answer: Yes. When a feature is ready to go out (plus a "Bring in main now" button), the engine first merges main into the feature branch automatically. If there is no conflict, it then runs the checks once, on the merged result; never run checks before the merge and again after it. If there is a conflict, it fixes the conflict first (the conflict resolver), then runs the checks once on the fixed result. Another feature's branch is only merged in after that feature is approved and going out; before that, only a warning.

### Q7. Is a single project the right largest unit for the engine, with a cross-project view left out?
Context: the owner asked for workspace and project keys on every query and everything inside a project; a view across projects of one workspace would be a separate decision. Also, the members plan OP-713 could not be found, so the keys follow `scope()` and may need adjusting to it.
Assumed: Yes, project only. Please point me to the OP-713 plan if it changes how access to a project is decided.
Type: business
Answer: Yes — per project only. No cross-project view; tasks in different projects never share files.

### Q8. Should the screens (feature page line, table chip) wait until the Features table plan (700) is built?
Context: both change the same files; building in parallel would conflict.
Assumed: Yes. Engine and task hold first, screens after the table build.
Type: business
Answer: Yes. Engine and task hold first, screens after the table build.

### Q9. Do you agree that machine placement stays out of the engine, and that parallel tasks in one feature session (OP-F68) wait for slice 1?
Context: placement chooses where a run goes; the engine decides whether and when. Warm-machine feature sessions put a feature's tasks into one folder, where overlap is worst.
Assumed: Yes to both.
Type: business
Answer: Yes to both.

### Q10. What is the longest a task may wait for an overlapping task before it starts anyway?
Context: a long task would hold followers for hours; a limit turns the hold back into a warning.
Assumed: 120 minutes, a project setting (`overlap_hold_max_minutes`), with a History line when it expires.
Type: business
Answer: No timeout. A held task never starts until the task it waits for is done. No overlap_hold_max_minutes setting.

### Q11. Does this plan overlap another open plan I should reconcile?
Context: it continues plan 614 (the "later job"), answers the "later" in plan 694 section 5, shares screens with plan 700 and depends on plan 710 (warm machine, OP-F68). I could not read OP-713.
Assumed: Plan 614 and 694 are superseded where they say "warn only"; the rest is unchanged. 
Type: business
Answer: Plan 614 and 694 are superseded where they say "warn only"; the rest is unchanged.

## Suggested tasks
1. Conflict engine core: the pure module with FileSets, verdicts and a scope key, plus the scope-guard tests; no behaviour change yet.
2. Scope the file record: `org_id` and `project_id` on `task_files` by trigger, write PR files as `pr` rows, and move the heads-up, the chip and "Conflicts with" behind the engine, removing the duplicated lookups (after 1).
3. Hold on overlap inside a feature: automatic dependency at task start and release when the other task is approved into the feature (after 2).
4. Catch the first declaration: stop and hold a task whose first declaration overlaps a running one (after 3).
5. Feature overlap verdicts in the API: project-wide feature-to-feature and feature-to-main overlap, no screens (after 2).
6. Bring in main before going out: the sweep step that merges main into a ready feature, re-runs checks and routes conflicts to the resolver (after 5).
7. Overlap screens: feature page line, Features table chip and the task card text from the engine's verdicts (after 5; after the Features table build of plan 700).
