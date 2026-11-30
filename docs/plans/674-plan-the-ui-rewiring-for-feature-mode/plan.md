# Plan: Plan the UI rewiring for feature mode

- Task: #674
- Title: Plan the UI rewiring for feature mode
- Date: 2026-11-30
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=674

## What this is

A UI refactor and rewiring only. Two approved sketches go into the real app:

- **Feature view**: "Feature view with its own task table" (`yJDNoBo864Hw`, v13).
- **Task window**: "Task window inside a feature" (`TK_YRM_bXtMU`, v7).

The sketches are not redesigned. The board, the Tasks page and every engine behind them (release, deploy, checks, status) keep working as today. Features are already always on (#669), so there is no switch to build. Where the sketches and today's `features.tsx` (OP #558) differ, the sketches win.

Read for this plan: the sketches (both pages, text and layout), `taskrules.ts`, `status.ts`, `apps/web/src/tasks.ts`, `featureapi.ts`, `features.tsx`, `TaskModal` in `App.tsx`, and every plan in `docs/plans/` (see "Other plans" below).

## What the sketches ask for, against what exists

**Feature view (sketch 1)**

| Sketch element | Today | Work |
|---|---|---|
| Tabs Tasks / Features, List / Board, Search | Tabs exist (`ft-tabs`), `FeaturesList` | Keep; restyle to the sketch |
| "Feature: All ▾" filter on the Tasks page | none | New filter, same pattern as Type |
| Feature tag on a task row (`ftag`) | none | Read from the task's feature |
| Feature page: Progress box, Live line, feature preview, Back / Approve feature | `FeatureScreen` has the path, Back/Next, preview | Re-layout; the words come from `STAGE_WORDS` / `featureapi.ts` as today |
| Task table inside the feature, stage chips, "+ Add task" | A plain `TaskRow` list with state chips | Replace with the Tasks page table, filtered to the feature, plus the feature-level stage chips |
| **Runs with** box (machine and agent, locked while a task runs) | Does not exist. Machine is per project (`placement.ts`), model is per machine or project (`models.ts`) | New: see "Runs with" |
| Project rules (staging, QA) | `rules` on the feature, toggles exist | Move into the right-hand box |
| Checks box | `checks_mode` per project and per task | Read-only text for the feature, from the rules file |

**Task window (sketch 2)**: today's `TaskModal` already has Preview, Checks (`checksChip`, `setChecksMode`), the Feature accordion, History, Files, Comments and the three-dots menu from `actionsFor`. New: the **Part of feature** strip, the **Checks Full/Cheap/None** choice moved into the cog (Task settings, with preview toggle, Runs alone and Type), the blue primary button with **Approve into feature** and **Merge now / Merge after…**, and the "Machine and agent: set by the feature" line. The follow-ups, Files, Feature and Comments blocks stay as today (the sketch says so).

## Rules: where each one lives

The hard rule: no business logic in screens. Screens call a function and draw the answer.

### Reused as they are (no change)

- `taskrules.ts`: `taskFacts`, `needsGroup`, `hasVisual`, `KIND_RULES`, `isStuck`, `NEEDS_*` labels. The feature page and task window use the same facts as the board.
- `status.ts`: `taskStatus`, `boardGroup`, `cardChips`, `mergedNotLive`, `closeBlocker`, `archiveBlocker`. Status text and chips are not rewritten.
- `tasks.ts`: `viewOf` (the stage of one task), `BOARD_STAGES`, `chipsOf`, `actionsFor` / `ActionKey` / `ACTION_LABEL` (the menu and buttons), `canSchedule`, `canBacklog`, `canArchive`, `approveWords`, `sortNeedsActionFirst`, `matchesKind`, `matchesView`.
- `featureapi.ts`: `FeatureTaskView.actions` (approve / reject / take_out / put_back, the server decides), `STAGE_WORDS`, `path`, `next`, `canBack`, `canRevert`. These already hold the feature's own rules, so the page does not repeat them.

### New rules (few, each with a test)

1. **Feature stage chips** (`tasks.ts`, `FEATURE_STAGES`, `featureStageOf(views)`, `featureStageCounts(tasks)`). The chips on a feature page are: Needs action, Coding, Checking, Previewing, Awaiting, Paused, In feature. Each task's stage is `viewOf(task)` mapped through one table (waiting → Needs action, coding, checking, previewing, awaiting, paused as they are; a task approved into the feature, or live in it → In feature). The feature's own headline stage is the most urgent stage of its open tasks (Needs action first, then Coding, Checking, Previewing, Awaiting, Paused, else In feature). No second engine: it only reads `viewOf`. Tests: a table of task states to chip, the order of urgency, an empty feature, a rejected or taken-out task (never counted), a solo feature (hidden from the list as today).
2. **Feature filter** (`tasks.ts`, `matchesFeature(task, featureId | 'none' | 'all')`, `featureOptions(tasks, features)`). One function for the Tasks page filter and the feature page's table. Tests: all, none, one feature, solo features not offered.
3. **Task window sections** (`tasks.ts`, `windowModel(task, feature)`). One pure function returns what the window shows: whether the Part of feature strip shows and its text (feature title, stage, "1 of 3 in"), the primary button and its two choices (Approve into feature, or Merge now / Merge after… for a task with no feature), which menu items show (from `actionsFor`, nothing else), which cog rows show (Checks choice hidden for database and workflow tasks, per `fastmode.ts`; preview toggle hidden for planning and diagnosis; Runs alone), and the "set by the feature" note. The screen maps over the result. Tests: golden cases for the sketch's three states (Waiting for you, No preview needed, Already in the feature), a task with no feature, a database task, a planning task, an archived task, a task running.
4. **Runs with** (`taskrules.ts`, `effectiveRunsWith(feature, project)` for the precedence, `runsWith(feature, project, machines)` and `AGENT_CHOICES` for the box). Returns the machine choices (each online machine, GitHub, Cloud when it exists), the agent choices (connected ones selectable, the rest greyed "not connected yet"), the current value (the feature's own, else the project's), and `locked` with the reason when any task of the feature is running. Both the page and the server check the same function. Tests: precedence (feature over project over default, each with `source`), locked while running, project fallback, a machine that is not allowed for the project is not offered, an unknown agent is refused.
5. **Feature checks text** (`taskrules.ts`, `featureChecksLine(mode)`). The words in the Checks box ("Every round runs the full checks…"), one per mode. A test per mode, so the sentence and the real behaviour in `fastmode.ts` cannot drift apart.

If a rule turns out to need a data field the rules do not have yet, the field is added to the API row (`featureapi.ts` / the task mapping), never worked out in the screen.

### Runs with: what is stored and what it steers (Q1 answered: yes, it steers)

The feature's machine and agent choice steers where its runs go. Precedence, one rule: **feature, then project default, then today's behaviour when nothing is set.** No task-level override (maybe later, not built, not planned).

- **Stored**: two additive nullable columns on `releases` (`machine_id`, `agent`), `IF NOT EXISTS`, plus `PUT /features/:id/runs-with` using `can(role, 'feature.manage')`. The columns are their own follow-up task after #672 (task 3 below).
- **Project default**: editable in project settings (the project modal) by reusing what exists: the project's placement preset (`always_github`, `cheapest_first`, `fastest_finish`, read by `placeRun`) and its model setting `run_on_opus` (`models.ts`), shown as one "Runs with" default row. No new project column unless the owner later wants a pinned machine per project; the row writes the existing settings through the existing `settings.ts` path.
- **The precedence rule lives in the central rules files**, not in screens or `service.ts`: one pure function in `taskrules.ts`, `effectiveRunsWith(feature, project)`, returns `{ machineId | preset, agent, source: 'feature' | 'project' | 'default' }`. `runsWith` (the box) and the dispatch both call it, so the box shows exactly what a run will do.
- **Engines otherwise unchanged**: `dispatchClaudeActions` passes the result of `effectiveRunsWith` to `placeRun` and `models.ts` as one more input in front of the project's, the same way `runners.model` already wins over the project. `placeRun`, the engines and the fall-through rules are not edited. With nothing set the answer is exactly today's.
- Agents other than Claude (Copilot, Codex, Gemini, Grok) are listed because the sketch has them; only the connected ones are selectable, others greyed "not connected yet".

## Build order, and keeping the app working

Every step ships on its own, behind no switch, and the app works after each one.

1. **Rules and tests first (no screen change).** Add rules 1 to 5 above and their tests. Nothing reads them yet, so nothing can change. (Plan change for #672: this goes first inside it; see below.)
2. **Feature view (#672).** Tabs and the Feature filter, the feature page with Progress box, task table with stage chips, Project rules and Checks boxes, all read from the rules. The existing `FeatureScreen` actions (approve, reject, take out, put back, Back, Next, revert, comment) keep calling the same endpoints. Runs with is shown, read-only, in this step (the project's value, from `effectiveRunsWith` with no feature value).
3. **Runs with, steering (own task, after #672).** The two columns, the endpoint, the dispatch input via `effectiveRunsWith`, the lock, the editable box, and the project default row in project settings. Server and page use the same rules.
4. **Task window (#673, after #672).** One window used from the Tasks page, the Board and the feature page: strip, cog, primary button, menu from the rules. `TaskModal` stays the one component; the feature page opens the same one rather than a copy.
5. **Clean-up.** Remove the old `TaskRow` list and the Feature accordion once the strip covers them; update `docs/features.md`, screenshots (`.openpocket/screenshots.json` pages and states), and the `ui:check` assertions.

How to keep it working: no endpoint is removed or changed in shape, only added to; the new tab and filter default to today's view; each step is its own task and PR, so one can be reverted alone; `ui:check` runs the Tasks, Board, a feature page and the task window at phone and desktop width, light and dark.

## What could break, and how we check

| Risk | Check |
|---|---|
| The feature stage chips disagree with the board's columns | Rule 1 is built on `viewOf`; a test runs every status key through both and expects the same stage. |
| A button shows that the server refuses (or the reverse) | The window model reads `actionsFor` and `FeatureTaskView.actions` only; a test per sketch state; the server stays the final check. |
| Solo features appear in the feature list | Test that `solo` features are hidden from the list and the filter, and shown inside the window as no strip. |
| A second copy of a rule creeps into a screen | `gates.test.ts` already greps for copies of gate rules; add a test that the new screens import the rule functions and hold no stage, kind or action tables of their own. |
| The cog moves Checks and breaks the per-task choice | Same `setChecksMode` call and endpoint; database and workflow tasks still ignore it; autopilot never approves a `none` task (existing tests stay green). |
| Runs with changes where a run goes | With no value set the placement input is unchanged; a test that a feature with nothing set places exactly like today; precedence tested in `effectiveRunsWith` and once through dispatch; locked while a run is active. |
| Phone layout scrolls sideways or the boxes overlap | `ui:check` at phone width, no horizontal overflow; the sketch's phone layout is the target (right boxes stack below). |
| The window differs between Tasks page, Board and feature page | One component and one `windowModel`; a `ui:check` step opens the same task from all three. |
| Engines touched by accident | The diff of `releaseengine.ts`, `releases.ts`, `prodlock.ts`, `fastmode.ts`, `status.ts` (behaviour), `service.ts` is reviewed empty except the one placement input in step 3; full tests run (not the affected-only selection) on each step's final round. |

## Effect on the two existing build tasks

- **#672 (feature view, running now): changes.** Add rules 1, 2 and 5 and their tests as its first commit, and have the page read them. The Runs with box is read-only there (shows the project's current machine and agent through `effectiveRunsWith`, labelled "set by the project"). Nothing in it needs to be thrown away. If its first round has already hand-written stage chips or a filter in the screen, move them into `tasks.ts` in a follow-up round of #672.
- **#673 (task window, waits for #672): changes.** Add rule 3 (`windowModel`) to its scope as the first commit, and take the Part of feature strip from rule 1 and the "set by the feature" note from rule 4 (`effectiveRunsWith(...).source`). Once the Runs with task has landed the note is true for every task; before that it reads "set by the project". It still waits for #672 and does not wait for the Runs with task.
- **New task 3 (Runs with, steering, with the two columns)** is not in either: its own follow-up task after #672, able to run beside #673.

## Other plans

Read: all folders in `docs/plans/` on main and the one other open planning-style branch visible on origin (`feat/merge-and-close-for-plans-and-diagnoses`, a build task, no plan).

- **#554 (preview-first feature releases)**: this plan builds on its part 4 UI and says the sketches win over its written UI section, as #554 itself decided (Q17). The "Preview whole feature" button and Back/Next stay as #554 defined them. No conflict.
- **#366 (central task rules audit)**: this plan follows it (rules in the central files, screens read them). No conflict.
- **#475 / #590 (previews on the preview host)**: the Feature preview box shows the same fixed-address link (`f<n>--<label>`) that #557 already makes. Nothing new from this plan. No conflict.
- **#480 (runner machines)**: Runs with reuses its machine list and placement; the only overlap is that a feature's machine becomes one more input to placement. Settled by Q1: it steers, feature over project over default.
- **#645 (rethink the train with features)** and **#369 (merge queue)**: they change how features go out, which this plan does not touch. If #645 renames a stage, the feature chips in rule 1 follow `viewOf`, not the release stage, so they are not affected.

## Defaults decided (stated, not asked: the answer was obvious)

- The sketches are built exactly as drawn; the phone layout stacks the right-hand boxes below the table.
- Agents that are not connected (Grok, and others without keys) show greyed with "not connected yet"; they are not selectable.
- The Feature filter defaults to All; Type stays greyed on the Features tab as today.
- A solo feature (a feature of one) shows no strip and no feature tag: the window looks like a normal task.
- A task with no feature uses the same blue button, with Merge now / Merge after… as in the sketch's third state.
- Rejected and taken-out tasks stay in the feature table, greyed, with Put back in, as today.
- Locking the Runs with box while a task runs applies to the whole feature, not only the task that is running.
- Steps 1, 2, 4 and 5 are visual or logic only; step 3 touches the database (two additive columns), so it is its own task.

## Suggested tasks

1. Feature and window rules: add the feature stage chips, Feature filter, window model, Runs with and Checks text rules to `tasks.ts` / `taskrules.ts`, each with tests (no screen change). Folded into the first commit of #672 and #673 if they have not started that part.
2. Feature view (this is #672): tabs, Feature filter, feature page with Progress, task table with stage chips, Project rules and Checks, reading the rules above. (after 1)
3. Runs with per feature (follow-up after #672): two additive columns on `releases`, endpoint, `effectiveRunsWith` in `taskrules.ts` as the one precedence rule, one extra input to placement and model choice in `dispatchClaudeActions`, the lock while running, the editable box on the feature page and the project default row in project settings (existing preset and model setting). No task-level override. (after 2)
4. Task window (this is #673): Part of feature strip, Checks choice in the cog, blue button with Approve into feature / Merge now / Merge after, menu from the rules, one window from every page. (after 2)
5. Clean-up and docs: remove the old feature task list and Feature accordion, update `docs/features.md`, the screenshots contract and `ui:check`. (after 3 and 4)

## Open questions
### Q1. Should a feature's machine and agent choice change where its runs go in the first release, or only be stored and shown?
Context: The sketch's Runs with box implies every task and check of the feature runs on the chosen machine and agent. Steering runs adds one input to placement and model choice (small, but it touches how runs are dispatched); store-and-show is safe but would look like a setting that does nothing.
Assumed: Steer the runs, with the feature's choice winning over the project's and nothing set meaning exactly today's behaviour (task 3 above).
Type: business
Answer: Yes, it steers. The project sets the default machine and agent, the feature overrides it. Precedence: feature, then project default, then today's behaviour. No task-level override for now. The two columns are in scope as their own follow-up task after #672. The project default is editable in project settings, reusing the existing machine and agent setting. Engines otherwise unchanged; the precedence rule lives in the central rules files.
