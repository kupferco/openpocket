# Plan: task types visible on every card

Status: planning only. No code changes in this task.

## Problem

Today a task has two dimensions (`docs/task-types.md`): the **task type** (`change` or
`planning`, chosen at creation, `tasks.task_type`) and the **change type** (`database`,
`app`, `pipeline`, `repo`, detected from the PR's files by `changetype.ts`). The owner only
learns what a task is, and what they will have to do, late: a database change is noticed when
prod stops for schema approval, and "nothing to try" shows up as "No preview yet" or a
Review link after the fact. The goal: one clear **kind** chip on every card from the moment the
task exists, that says what the owner will be asked to do, and that is corrected when reality differs.

## 1. Proposed types

One user-facing field, `kind`, with these values. Planning stays as it is; the others
rename and extend the existing change types so there is one vocabulary, not two.

| Kind | Chip | Means | Owner is asked to | Buttons | "Done" |
|---|---|---|---|---|---|
| `planning` | Planning | Writes `docs/plans/*.md`, no code | Answer open questions | Answer, Create tasks, Merge plan | Plan merged or tasks created |
| `preview` | Preview | UI/app change with something to try | Open the preview, try it | Try the preview, Deploy to prod, Send back | Live on prod |
| `review` | Review | Code, docs, config, CAD with nothing to try | Read the changes | Review changes, Merge to main | Merged (and Live if it deploys) |
| `database` | Database | Schema or data change | Read what changes, approve on prod | Try the preview, Approve database change, Deploy to prod | Live, schema approved |
| `workflow` | Workflow | CI, deploy config, Dockerfile, secrets, manual steps | Review, maybe run steps by hand | Review changes, Merge to main, Done re-run deploy | Merged and pipeline green |

Mapping from today's change types: `app` → `preview` (or `review` when there is no preview
and nothing runs), `repo` → `review`, `database` → `database`, `pipeline` → `workflow`.

Other kinds considered, **not** proposed for the first version:
- `spike` (throwaway experiment, never merged): would be a flag on `review`, see Q4.
- `fix`/`bug` and `chore`: describe intent, not what the owner must do, so no distinct owner action.
- `manual`: already a stage ("Fix on the computer"), not a kind. A workflow task may *carry* steps.

### Multiple kinds

A task has one **primary kind** (the chip) and a set of **also** kinds (small secondary chips,
"Also: database"). Primary is the riskiest by this order: `database > workflow > preview > review`;
`planning` is exclusive (a planning task never gains others; if it changes code it is flagged as a mistake).
This is today's `classifyChange` order with `workflow` and `database` made explicit, and it keeps
`tasks.change_also`.

## 2. How a kind is set

Three sources, each stored, so the card can say how sure it is.

1. **Chosen** at creation (`start_task` `kind`, the web Create sheet, Backlog edit). Source `chosen`.
2. **Predicted** from the brief when nothing was chosen. A cheap keyword heuristic first
   (schema, migration, table, column → database; workflow, deploy, secret, CI, Dockerfile → workflow;
   plan, spike, investigate, "write a plan" → planning; README, docs, CAD, notes → review; else preview if the
   project has a preview setting, else review). Source `predicted`; shown as "Preview (guessed)" and
   editable with one tap. No model call in v1 (Q2).
3. **Detected** from the diff by `refresh`, reusing `classifyChange`. Source `detected`. This is the truth
   once files exist.

### When reality differs

- Detected wins over predicted. Detected also wins over chosen **when it is riskier**
  (e.g. a `review` task that touches `.sql` becomes `database`). The card shows
  "Changed from Review to Database: the PR changes a migration", and History records it as a
  round event. The notification for that task says so, because the owner's next step changed.
- Detected is **less** risky than chosen: keep chosen, show the detected kind as "Also"/note
  (a `database` task that only touched docs stays `database` until the owner changes it) (Q3).
- Never downgrade away from `database` or `workflow` automatically once detected.
- A preview that is reported later turns a predicted `review` into `preview`.

Storage (additive, `IF NOT EXISTS`): `tasks.kind text`, `tasks.kind_source text`
(`chosen|predicted|detected`), `tasks.kind_also text[]` (reuse `change_also` semantics),
`tasks.kind_changed_from text`. `task_type` and `change_type` stay as they are in the first release
and `kind` is derived into the API's task mapping; they are removed in a later cleanup.

## 3. Interaction with existing features

- **Review vs Preview label (task 196):** the label is a function of `kind`: `preview`/`database`
  say "Try the preview"; `review`/`workflow` say "Review changes". `deeplink.ts` stays the source of
  the link. A `preview` task with no preview link remains "No preview yet".
- **Auto-deploy when checks pass (task 196):** allowed only for `preview` and `review`, only when
  the project opted in. **Never** for `database` or `workflow`, including when they are only in
  `also`, and including a predicted/changed kind. The guard is one function, `canAutoDeploy(task)`,
  checked at the point of the merge so a late kind change cancels a queued auto-deploy. Planning
  tasks never deploy.
- **Bulk actions (task 197):** selection filters by kind ("select all Review"). A bulk deploy
  or merge skips `database` and `workflow` tasks and lists them as "needs you one by one",
  consistent with the one confirmation/approval each of those needs.
- **Notifications:** `formatTitle` stays `#n Project: status`; the body's next step uses the kind
  (e.g. "Approve the database change" vs "Read the changes"). A kind change is its own notification.
  Archived and backlog tasks stay silent as today.
- **Needs-action grouping:** tabs stay (Needs action, In progress, Deploying, ...). Inside Needs action,
  group or sort by kind so the heavier ones (database, workflow) are first, with the chip on each card. A kind
  filter sits next to the project filter and works in the Archived view too.
- **Status keys** (`status.ts`) are unchanged; the kind decides copy and buttons, not the stage.
- **Backlog/awaiting:** the chip shows from creation, so a parked task already says what it will ask of the owner.

## 4. API and MCP

- `start_task`: optional `kind` (`planning|preview|review|database|workflow`). Omitted → predicted.
  `task_type: planning` keeps working as an alias for `kind: planning` for one release.
- `editBacklogTask` / new MCP `set_task_kind {task_id, kind}`: owner override (source `chosen`). Spoken form:
  "make task 12 a database task".
- `list_tasks`: `kind` filter (one or several), and each row carries `kind`, `kind_also`, `kind_source`.
  `task_status`/`task_details` open with the kind in the first plain sentence ("A database change, waiting for your approval").
- Web: chip on every card, kind filter, kind in the Create sheet (default "Let OpenPocket guess").
- Voice: answers lead with the kind word only when it changes what the owner does.
- `/api/tasks` JSON adds `kind`, `kindAlso`, `kindSource`; old fields stay for one release.

## 5. Migration of existing tasks

On start, additive and idempotent, like the round backfill:
1. `task_type = 'planning'` → `kind = 'planning'`, source `detected`.
2. `change_type` set → map (`app`→`preview`, `database`→`database`, `pipeline`→`workflow`, `repo`→`review`); `change_also` mapped the same. Source `detected`.
3. Tasks with no files yet (backlog, awaiting, just started) → predicted from the brief with the same heuristic, source `predicted`.
4. No task is moved between stages and no notification is sent by the backfill.
Rollback: the new columns are ignored by the old code.

## 6. Risks

- Prediction is wrong and the owner trusts it: mitigated by the "(guessed)" label and by detection correcting it.
- Two vocabularies during the transition: mitigated by deriving `kind` in one mapping function.
- A late kind change racing with auto-deploy: the guard runs at merge time, not at queue time.
- Keyword heuristics misfire on briefs that merely mention "database": prefer under-claiming; the diff decides.

## Suggested tasks

1. Kind model and detection: add `tasks.kind*` columns, `kind.ts` (map from change types, riskiest-wins, change rules, History event), backfill existing tasks, and unit tests.
2. Kind prediction from the brief: keyword heuristic for new tasks and backlog edits, source `predicted` (after 1)
3. Kind chip and filter in the web UI: chip and "Also" chips on every card, kind filter, kind in the Create and Backlog sheets, Review/Preview labels from kind (after 1)
4. Kind in API and MCP: `start_task` `kind`, `set_task_kind`, `list_tasks` filter and fields, voice-friendly summaries (after 1)
5. Kind-aware safety: `canAutoDeploy` guard for task 196, bulk-action skips for task 197, kind-specific notification text and kind-change notification (after 1)
6. Needs-action ordering and docs: sort/group by kind, update `docs/task-types.md` and CLAUDE.md, and screenshots in `ui:check` (after 3)

## Open questions
### Q1. Should the five kinds be planning, preview, review, database and workflow?
Context: this is the vocabulary the owner sees on every card; renaming later touches the UI, MCP and voice phrases.
Assumed: Yes, exactly those five, with `workflow` covering CI, deploy config, Dockerfile, secrets and manual steps.
Answer: Yes, exactly those five, with workflow covering CI, deploy config, Dockerfile, secrets and manual steps. A task can carry more than one kind (e.g. preview + database).

### Q2. Should the first version predict the kind with a keyword heuristic, not a model call?
Context: a model call is more accurate but adds cost and latency to task creation and can fail.
Assumed: Keyword heuristic now, shown as "guessed"; the diff corrects it. Revisit if it is wrong often.
Answer: No: use a model call to classify the kind from the brief from the start (a small, cheap call), shown as predicted; the diff still checks and corrects it. Getting the kind wrong is too risky to rely on keywords.

### Q3. If the diff is less risky than the chosen kind, should the chosen kind stay?
Context: e.g. a `database` task that ends up only changing docs. Staying is safe but may ask for an approval that is not needed.
Assumed: Keep the chosen kind and show what was detected; only the owner lowers it.
Answer: Keep the chosen kind and show what was detected; only the owner lowers it.

### Q4. Should a throwaway spike or experiment be its own kind?
Context: spikes are never meant to be merged, so "Merge to main" is the wrong button.
Assumed: No new kind for now; treat it as `review` and let the owner Close it.
Answer: No new kind for now; treat it as review. By default spikes live in the project's spikes/ folder and are usually merged to main to keep them (as an existing app already does), unless the brief says where they should go. The owner reads the findings and merges or closes it.

### Q5. Should auto-deploy ever be allowed for database or workflow kinds, even with approval?
Context: task 196 auto-deploys when checks pass; these kinds already need an approval step on prod.
Assumed: Never auto-deploy them; they always wait for the owner, one at a time, also in bulk actions.
Answer: Never auto-deploy them; they always wait for the owner, one at a time, also in bulk actions.

### Q6. Should a kind change after the diff send a notification?
Context: it can change what the owner must do (e.g. review became database), but may be noisy.
Assumed: Yes, only when the change makes the kind riskier, once per task per change.
Answer: Yes, only when the change makes the kind riskier, once per task per change.

### Q7. Should the kind chip replace the existing change-type wording on cards, or sit beside it?
Context: showing both is confusing, but removing the old wording changes screens the owner already knows.
Assumed: Replace it; the old change-type words stay only in the task details.
Answer: Replace it; the old change-type words stay only in the task details. Links must not be lost: the Preview chip still opens the preview and Review still opens the changed files.
