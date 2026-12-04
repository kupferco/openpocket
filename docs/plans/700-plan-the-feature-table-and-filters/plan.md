# Plan: Plan the feature table and filters

- Task: OP-662
- Title: Plan the feature table and filters
- Date: 2026-12-02
- Link: /?task=OP-662

## What this decides

How the Features list (a table) and its filters work, and whether it is built on the same table as Tasks. Nothing is built by this task.

## What exists today (read for this plan)

- **Tasks table.** `TaskTable.tsx` already takes rows, columns and filter chips from its caller (OP #684). `tasktablerules.ts` holds the pure parts: `COLUMN_HEAD`, `listColumns`, `FEATURE_COLUMNS`, `columnsForChip`, `chipCounts`, `rowsFor`. The main Tasks list passes `LIST_CHIPS` (every board stage, then Live); a feature page passes its own chips and columns. The task table is already "one engine, parameters from the caller".
- **Features list.** `FeaturesList` in `features.tsx` is a plain `<ul>` of buttons: title, project, a stage pill (Building, Ready for QA, QA approved, On staging, Live), "N of M tasks done". No filters, no counts, no columns, no responsive squeeze, no archive. It does not use `TaskTable`.
- **Feature data.** `FeatureView` (`featureapi.ts`) has `state` (open, going_out, live, closed), `stage`, `stageLabel`, `solo`, `going`, `prodState`, `tasksIn`, `tasksTotal`, `createdAt`. The list currently hides solo features.
- **Task filters.** Stage chips with counts (Needs action, In progress, Going live, Awaiting, Backlog, Paused, Live), a Project, Type and Feature filter, an Archived button (7 days after Live or Closed, or by hand), and search.
- **Branch `feat/fix-the-task-table-engine` (OP-661, task #698, feature OP-F48)** is changing `TaskTable.tsx`, `tasktablerules.ts` and `board.css` right now so the Tasks page and the feature page share one engine. Any feature-table work must land after it.

## Other plans (checked, no silent divergence)

- **OP-656 (every task lives in a feature).** Says all features appear in the list, one-task ones with a "1 task" count, and a quiet strip when names match. This plan follows that and removes the `solo` filter from the list. OP-656 is not merged yet, so the list rules here must not depend on the word "solo": a one-task feature is just a feature with `tasksTotal = 1` (Q6).
- **Plan #674 (UI rewiring for feature mode).** Defined feature-page stage chips (Needs action, Coding, Checking, ...) and a "Feature: All" filter on the Tasks page, and said solo features are hidden from the list. The hidden-solo rule is superseded by OP-656; the feature-page chips stay as they are. This plan only adds the Features **list** filters (Q7).
- **Plan #554 / `docs/features.md`.** Feature stages (Building, staging, QA, Live) stay the source of truth for the list's "Stage" column.
- **Plan #645 / OP #669.** No deploy lock of ours: "queued to go live" must be read from the feature's own state (going out, waiting for checks, waiting for staging or QA), not from a lock row.

## 1. Filters for features

### Recommended groups

One row of chips above the table, same look and counts as Tasks. Names say what the person can do or wait for, in the same plain words as the task chips.

| Chip | Includes | Plain meaning |
| --- | --- | --- |
| **Needs action** | open features with a task waiting for the owner, a failed check, a failed deploy, a conflict, stuck | something is yours to do |
| **Building** | open features whose tasks are still being coded, checked or approved (stage Building), nothing waiting on you | in development |
| **Going live** | state going_out, checks on the whole branch, on staging, Ready for QA, QA approved, deploying | on its way to prod, nothing for you or waiting for GitHub, staging or QA |
| **Live** | state live, not yet archived | out in prod |
| **Archived** | live or closed features older than 7 days, or archived by hand | button beside refresh, not a chip, like Tasks |

"Queued to go live" from the owner's list is folded into **Going live** (tasks use the same name for merged-or-queued work). "Awaiting" in the owner's list is a task word; a feature has no Awaiting stage of its own: a feature with a task that waits on another task is Building. Empty features (no tasks) show under Building with "No tasks yet".

Counts on every chip, like the task chips (`chipCounts`). Default chip: **Needs action** when it has any, else **Building** (the same "first chip with something" rule as Tasks, if Tasks has one; else All). A closed feature is shown only in Archived. A feature appears in exactly one chip, so counts add up.

### How it relates to the task filters

- Same chip component, same keys style, same search box and project filter (the Features tab already hides Type; keep it greyed).
- A feature's chip is derived from its stage and its tasks' views, in one pure function `featureListStage(feature, taskViews)` next to `featureStageKey` in `tasks.ts`. It reads the existing task views; it adds no new state.
- The chip names deliberately match the task chips where the meaning is the same (Needs action, Going live, Live, Archived), so the two pages feel like one product. "Building" is the feature word for what Tasks call In progress.

Sketch (desktop):

```
Features                                          [Archived] [↻] [+ New feature]
[Needs action 2] [Building 5] [Going live 1] [Live 12]      Search…   Project ▾
┌──────────────────────────────────────────────────────────────────────────┐
│ Feature            Project   Stage         Progress   Updated   Links      │
│ OP-F31 Feature UI  OpenPkt   Building      3 of 4     2h        PR         │
│ OP-F48 Table engine OpenPkt  Needs action  1 of 2     1h        PR         │
│ OP-F50 Fix login   Bakery    Going live    1 of 1     5m        Run ↗      │
└──────────────────────────────────────────────────────────────────────────┘
```

## 2. One engine or two

### Options

**A. One table component with row types (recommended).** `TaskTable` becomes a generic `DataTable` (or keeps its name and gains a `rowType`), whose rows are `{ type: 'task' | 'feature', ... }`. Properties of the type tell the table what a row is: which cells exist, which chips, what a click opens. The chip engine, the status words, the times, the click and touch handling, the keyboard handling, the responsive column squeeze and the filter chip bar are written once.

**B. Two components with a shared helper layer.** `TaskTable` stays, `FeatureTable` is new, they share small helpers (chips, times). Less risk to Tasks while OP-661 is open, but the click, touch and squeeze rules would be written twice and would drift (the exact reason OP-661 exists).

**Recommendation: A**, built in two steps so Tasks never breaks: first make the engine generic with the task type only (no visible change), then add the feature type. It matches the owner's lean, and `TaskTable` already takes rows, columns and chips as parameters, so the step is small, not a rewrite.

### What the engine must support

- **Row types.** `task` (today's `TableRow`) and `feature` (`FeatureView` plus its task views). A row carries its type; a table may mix types in later work, but today a table holds one type.
- **Column sets per type.** Task: select, task, project, feature, stage, status, updated, where, type, links. Feature: feature (ref, title, a quiet strip when it has one task with the same name), project, stage, progress ("N of M tasks", "1 task"), status (why it waits), updated, links (PR, run). `COLUMN_HEAD` gets the feature-only keys (`progress`, `featureTitle`). A caller may still pass a column list (the feature page does).
- **Filters per type.** Each type has its own chip list (`LIST_CHIPS` for tasks, `FEATURE_LIST_CHIPS` for features) and its own `keyOf` for `chipCounts`/`rowsFor`; the chip bar, counts, default chip, search and project filter are shared.
- **Same click and touch behaviour.** One handler: a click or tap on the row opens it (task window or feature page); links, buttons and inputs inside do not (the `closest('a, button, ...')` rule already in use). Same keyboard focus, same hit size on phones.
- **Same responsive squeeze.** The same ordered list of columns that drop first (the OP-F31 work: `c-feat`, `c-type`, `c-proj`), with the type's own order declared in the rules file. Phones show the title, stage and one status line.
- **No copied rules.** A test greps that the feature list does not re-implement the chip bar or the squeeze (same pattern as `gates.test.ts`).

## 3. Fit with OP-656 and plan #674

- All features are listed, including one-task features, with "1 task" in Progress. No "solo" word in the table code.
- When a feature has one task and the names match, the Feature cell shows the name once with a quiet "1 task" tag; the redesign sketches of #674 apply to the feature page, not to this list.
- A feature that is created empty by "Start a task" is not a separate case: it shows as Building, "No tasks yet", until the task arrives or it is deleted or closed.
- The feature row's click opens the feature page, not the task. In the Tasks table the Feature cell already opens the feature; unchanged.
- OP-656 changes what is in `FeatureView` (`solo` dropped later). The list reads `tasksTotal`, never `solo`, so it works before and after.

## 4. Do not duplicate checks across stages

The build tasks below rely on the repository's selector for tests (a change runs only the tests it affects, plus the full run before staging and prod). Each task adds only the pure-rule tests for its own rules (`featureListStage`, chip counts, defaults, the engine's row-type properties) and one `ui:check` addition for the Features list at phone and desktop width. No task re-adds a test that another task or the full run already covers.

## Suggested tasks

1. Feature list rules: add `featureListStage`, `FEATURE_LIST_CHIPS`, counts, default chip and the Archived rule as pure functions with tests (no screen change). (after OP-661 is merged)
2. Generic table engine: make `TaskTable` row-type aware (column sets and chips per type, shared click, touch and squeeze), Tasks unchanged and tested. (after 1)
3. Features list on the engine: replace `FeaturesList` with the table, chips with counts, search, project filter, Archived button, one-task features included, screenshots contract and `ui:check`. (after 2)

Three tasks, each a single PR. Task 1 and 2 are not visual; 3 is the only visual one. No workflow or pipeline change.

## Open questions
### Q1. Should the Features chips be Needs action, Building, Going live and Live, with Archived as a button?
Context: your list was Building, Queued to go live, Live and Archived. Folding Queued into Going live matches the task chips, and Needs action matches the first thing you want to see.
Assumed: Yes: Needs action, Building, Going live, Live, plus an Archived button.
Type: business
Answer: Chips: Building, Deploying, Live. Plus the same Active / Backlog / Archive switch as the Tasks page (Archive is part of that switch, not a separate button). Needs action is not a chip in the owner's answer.

### Q2. Should the Features page open on Needs action, or on Building?
Context: the default chip decides what you see first.
Assumed: Needs action when it has features, otherwise Building.
Type: business
Answer: The first chip that has something in it (for the owner, Building).

### Q3. Is "Awaiting" a feature chip, or only for tasks?
Context: a feature has no waiting stage of its own, so a feature whose task waits would show as Building.
Assumed: Tasks only. No Awaiting chip for features.
Type: business
Answer: No Awaiting chip for features. A feature waiting in the go-live queue (say one going out and three waiting) shows under Deploying, together with the one going out. Keep it simple: fewer chips.

### Q4. Should one table component serve both tasks and features?
Context: this keeps click, touch and squeeze the same in both. The two-component option is safer in the short term but drifts.
Assumed: Yes, one engine with row types, built in two steps so Tasks never changes.
Type: technical
Answer: Yes, one engine with row types, built in two steps so Tasks never changes. The owner wants the feature table and the task table to be the same engine, because today they are quite different.

### Q5. Should the feature table wait for OP-661 (the shared table engine) to merge?
Context: OP-661 is rewriting the same files right now, so building in parallel would conflict.
Assumed: Yes, start after OP-661 merges.
Type: technical
Answer: Yes, start now. OP-661 (shared task table engine) is already merged and live in "Sort out the board issues".

### Q6. Should a one-task feature look exactly like any other feature in the list?
Context: OP-656 says yes, with a "1 task" count and a quiet name when it matches the task. Plan #674 hid them.
Assumed: Yes, listed like any other, with "1 task". This replaces the old hide rule of plan #674.
Type: business
Answer: Yes, a one-task feature is listed like any other feature, showing "1 task".

### Q7. Is it fine to leave the feature page's own chips (Needs action, Coding, Checking...) from plan #674 as they are?
Context: this plan only changes the Features list, not the page inside a feature.
Assumed: Yes, unchanged.
Type: technical
Answer: Yes, the feature page's own chips stay as they are. Only the Features list changes.

### Q8. Which columns should the Features table have?
Context: more columns means more squeezing on phones.
Assumed: Feature, Project, Stage, Progress, Updated, Links. Status and Where are not shown in the list.
Type: business
Answer: Yes. Features list columns: Feature, Project, Stage, Progress, Updated, Links.

### Q9. When does a feature go to Archived?
Context: tasks archive 7 days after Live or Closed, or by hand.
Assumed: The same: 7 days after Live or Closed, or by hand.
Type: business
Answer: Yes, same as tasks: features archive automatically 7 days after Live or Closed, or by hand.

### Q10. Is three bigger tasks the right split?
Context: rules first, then the shared engine, then the Features list. Rules and engine are invisible; the list is the one visual task.
Assumed: Yes, three tasks.
Type: business
Answer: Yes, three tasks: (1) pure list rules, (2) shared table engine with row types (Tasks unchanged), (3) Features list on the engine.
