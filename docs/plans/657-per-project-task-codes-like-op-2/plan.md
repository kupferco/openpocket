# Plan: Per-project task codes like OP-2

- Task: #657
- Title: Per-project task codes like OP-2
- Date: 2026-11-30
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=657

## Summary

Most of the data side of this already exists (OP #438, plan #434 part 1). Each project has a short `projects.code` (default: first three letters of its name, made unique per org), its own counter (`projects.task_counter`) and each task has `tasks.project_number`, so `task.ref` is `VIB-12`. Renaming a code is one update (`renameProjectCode`, `PUT /projects/:id/code`) and the old code is kept in `project_code_aliases`; `GET /refs/:ref` resolves any current or old ref to a task. `docs/roadmap.md` and `docs/move-to-openpocket.md` already plan "switch the code to `OP`" at the repo move, with no alias kept.

What is **not** done is everything people see and type. The board, task modal, History, PR titles, commit subjects, run names, branch/preview links, notifications and every MCP tool still use the global `tasks.id` (`#656`). So this task is mostly a rollout of an existing identifier, not a new numbering scheme. Two things need a decision: what the numbers of existing tasks become, and how the global number keeps working.

Overlaps with other plans, raised as questions: plan #650 Q9 (should `VIB` become `OP`; the roadmap already says yes, no alias), plan #590 (preview names `t<task>--<code>.<domain>` use the code and the global number), plan #475/#552 (preview switcher, `?task=`), plan #554 (feature refs and merge trailers use `task.ref`), plan #434 (project codes, Jira-style refs, kept as is). No other open plan renumbers tasks.

## 1. How a project gets its code and counter

Already built: code is set at project creation by a trigger (first 3 letters of the name, `2`, `3`... on a clash within the org), unique per org; counter is a database trigger that assigns the next `project_number` on insert; owners/admins can rename the code. Not built: choosing the code when the project is created (first-run, `add_project`, project modal shows no code field yet), checking the format in the UI (2 to 8 letters/digits, `cleanProjectCode`), and a clash message.

Recommendation: keep the default, add a "Task code" field to Create project, the first-run "Start project" step and the project modal, with a live preview ("OP-1, OP-2..."). Codes are 2 to 4 letters by default (short to say aloud); the database allows up to 8. Counter never reuses numbers (no gaps filled, deleted or closed tasks keep theirs).

## 2. Existing tasks: renumber or alias

Today `project_number = COALESCE(user_task_number, id)`, so existing tasks already have refs, but they are the old global numbers with a prefix: this task would be `VIB-657`, not `OP-1`. Two options:

- **A. Keep the old numbers as the ref (recommended).** OpenPocket's tasks become `OP-1`... only for new ones? No: after the code switch OpenPocket's history is `OP-1` to `OP-656` (same numbers, new prefix) and the next task is `OP-657`. Nothing is renumbered, so every `#461`, "OpenPocket #461: ...", branch name, trailer, commit subject and `?task=461` still points at the same number. Other projects (Pond, TeraPay) start their codes at their old global numbers too (`PD-23`, `TP-450`), so numbers are unique and no longer short for old tasks but are short from here on only if counters restart, which they do not. Honest downside: the owner's stated goal (short numbers for voice) is met by the prefix and by new projects, not by OpenPocket's own `656`.
- **B. Renumber each project from 1 in creation order.** `OP-1` to `OP-N`; keep the global number as a permanent alias (`tasks.id` stays the key and is already unique). Short numbers everywhere, but every old PR title, commit subject, branch name and note says a different number than the board, which is exactly the confusion this task wants to remove (the `#450` mix-up) turned around. Needs a one-time mapping table and a "was #461" line on each old task.
- **C. Hybrid:** A for tasks that exist, but start the counter of any project with fewer than 100 tasks over from 1 (small projects are cheap to renumber).

Recommendation: A for the live instance, B only for tasks nobody references (none are safe to assume). Q2.

In every option the global `tasks.id` remains the primary key, the alias, and what every workflow, webhook and hook keeps sending. Nothing that is machine-read changes in the first rollout.

## 3. Where the number appears and what changes

Rule: **display and typing use the ref; storage and machine-to-machine keep the global id** until a later, optional step. A ref is always shown with its code (`OP-12`), never as `#12`, so it cannot be confused with a PR number or a global id.

| Where | Today | Change |
| --- | --- | --- |
| Board rows, History, task modal, cards, tabs, overlap chips ("Same files as #n"), awaiting text ("Waits for #N"), feature screen | `#<id>` (features screen already shows `task.ref`) | Show `ref`. Add `ref` to the task and round API shapes (already on feature and machine-run shapes). |
| Notifications (`formatTitle`, ntfy title `#n Project: status`) | `#<id>` | `OP-12 Task title: status`. The project is in the code, so the project word can shorten. |
| PR titles `OpenPocket #461: title`, merge subjects `OpenPocket #29, #30: ...`, commit subjects, run names (`tasktitle.ts`, `PREFIXED`) | global id | Open question Q3. Recommendation: new titles `OP-12: title` (the code replaces the word "OpenPocket", which also fits other projects), and `prefixTitle`, `titleIsTask`, `hasTaskPrefix`, the run-name expression and `matchesTask` accept both forms so old PRs and runs are still found. The `OpenPocket #n:` form is added to `legacy.ts` (removed later in one place). |
| Brief lines `OpenPocket-Task: <id>`, PR body trailer, `untracked.ts` | global id | Keep, the workflow and every deployed app copy parse it. Optionally add `OpenPocket-Ref: OP-12` next to it (informational). Never change the `Task:` value. |
| Branch names `feat/<slug>` | slug only | No change (no number in them). |
| Workflow dispatch inputs and `/hooks/*` payloads (progress, run, preview, deploy, files, nightly) | `task` = global id | No change in step 1. A later option: also accept `ref`. Apps' own `openpocket.yml` copies are re-synced before every run, but custom apps are not, so the id stays authoritative. |
| Preview host (`previewaddress.ts`, `t<n>--<label>.<domain>`, switcher dropdown, `?task=&path=`, `~/.openpocket/preview/<repo>/<task>`) | global id, and the dropdown showed its own counter (task #656 fixes the dropdown to show the real number) | Keep the id in URLs and folders (existing links keep working, nothing to migrate on the machine). The dropdown and page title show the ref. New address form `op-12--<label>` is not recommended. |
| Web links `/?task=657`, plan/diagnosis headers (`Link:`), `GET /tasks/:id` | global id | Keep `?task=<id>`; also accept `?task=OP-12` (resolve with `resolveRef`). New links written into plan headers stay `?task=<id>` (see Q6). |
| Plan and diagnosis folders `docs/plans/657-slug`, `docs/diagnoses/<n>-slug` | global id | Keep (the folder name is a stable file path); heading text uses the ref. |
| MCP tools with `task_id` (`list_tasks`, `task_status`, `task_details`, `start_task` `depends_on`, `continue_task`, `deploy_to_prod`, `schedule_task`, `answer_plan_question`, `turn_diagnosis_into_task`, `after`/`goes_live_with` lists, and the rest) | `z.number().int()` | Accept either a number or a string ref: add one helper (`taskIdArg`) that takes `number | "OP-12" | "op 12"` and resolves in the caller's org, and use it for every tool in one pass (a test greps that no tool keeps a raw `z.number()` task id). Replies lead with the ref ("OP-12 is ready..."); the id is included after it. |
| Merge trailers, `Approved-by`, approvals messages (`task.ref` already used) | ref | No change. |
| Webhook log, History export, usage, activity feed | id | Add the ref column/field; ids stay. |

Old PR titles and branch names are never rewritten.

## 4. How people say and type it

- Typed: `OP-12`, case-insensitive, `op12`, `op 12`, `OP-012` all resolve (the pattern `cleanProjectCode` + digits; a small `parseRef`, shared by the web and MCP).
- Voice: "OP twelve" (speech-to-text gives `OP 12`, `op12`, `o p 12`). Tool replies for voice use letter-by-letter codes: "O P twelve". Codes should avoid words that sound like numbers or each other ("TWO", "TEN").
- A **bare number** (`12`, `#12`): Recommendation, accept it only when it resolves to exactly one task in the caller's org **and** the caller has one project, or a project is given or implied (the project filter on the board, the project of the current conversation); otherwise reply "Which project, OP-12 or PD-12?" and list the matches. While existing tasks keep their old global numbers (option A), a bare number is almost always unique (global numbers never collide); once counters differ (new project numbers restart at 1) collisions begin, so the question must be asked. `#<n>` in web search keeps matching the global id for one release.
- The old `VIB-12` keeps resolving through `project_code_aliases` (see Q1).

## 5. Migration steps, risks and rollout

Order (each step ships alone, the earlier ones change nothing people rely on):

1. **Read side.** `ref` on every API shape and `taskIdArg` in MCP (accepts a number as before and a ref), `parseRef` + resolver shared with the web, `?task=<ref>` links. Pure additions. No data change, no output change.
2. **Show the ref.** Board, modal, History, notifications, MCP replies, preview dropdown (with #656), feature screen. Web and API text only. Screenshots and `ui:check` updated.
3. **GitHub text.** New PR titles, merge subjects, run names; matchers accept old and new; legacy entry. Re-sync updates each app's `deploy.yml` run-name expression (the workflow file is re-checked before every run), apps on old copies keep working because the title is still found by id (`OpenPocket-Task:`), not by title. Risk: `titleIsTask` is used to find runs; a missed form makes a run "not found" and a task stuck, so this is the one risky step: ship it with the matcher change first in a separate release, then change the written form.
4. **Code choice.** Task code field on project creation/first run/project modal; `add_project` takes `code`; uniqueness message.
5. **Switch `VIB` to `OP`** (the repo move's step "Switch the project code to OP", `docs/move-to-openpocket.md`). One `PUT /projects/:id/code`. Alias: the roadmap says none; the existing function always keeps one. Q1.
6. **Later, optional.** Accept `ref` in hook payloads and dispatch inputs; stop writing `#<id>` anywhere new.

Risks: (a) two meanings of one number during the switch (`#461` and `OP-461` are the same task under option A, so no clash; under B they differ), (b) the previews and machine folders are keyed by the global id, so any change to that key means re-warming every slot, (c) voice recognition of "OP" (`op`, `up`, `oh pee`) needs a fuzzy parse and a confirm-back line, (d) a user-chosen code that reads badly or is rude (blocklist, owner/admin only), (e) apps' own CLAUDE.md and workflow copies still say `#n` until re-synced, (f) a code rename changes every ref in history at once, which is why the old code stays as an alias.

## 6. Interaction with task #656 (preview dropdown shows the real task number)

#656 is a small fix and should not wait. It should show `task.ref` (falling back to `#<id>` if the ref is missing) so it is already right after step 2 of this plan; the preview folders, `t<id>--<label>` addresses and `?task=` keep the global id, which is not touched here. If #656 ships first with `#<id>`, step 2 changes that one string; no rework of routing. Q7 asks if you want that.

## Open questions

### Q1. Should `VIB` become `OP` with no alias, as the roadmap and plan #650 Q9 say, or keep `VIB-12` working as an alias?
Context: `docs/roadmap.md` says no alias; `renameProjectCode` always keeps the old code as an alias and `resolveRef` uses it. Old references in notes, PR bodies and history say `VIB-n`.
Assumed: Switch to `OP` and keep the alias (it costs nothing and nothing breaks); only stop showing it. This changes the roadmap line, not the plan #650 answer.
Type: business
Answer: Owner decision: no alias. Switch VIB to OP and do not keep VIB-12 working as an alias. This matches the roadmap and plan #650 Q9.

### Q2. When tasks get their per-project number, should existing tasks keep their old global number (OP-656 stays 656) or be renumbered from 1 per project?
Context: keeping avoids every old link, PR title and note changing; renumbering gives short numbers (OP-1) but old text says another number.
Assumed: Keep the old numbers for existing tasks (option A); new projects start at 1; OpenPocket continues at OP-657.
Type: business
Answer: Owner decision: keep the old numbers for existing tasks (option A), no renumbering and no alias. OpenPocket continues at OP-657. New projects start at 1 with their own counter (for example PFM-1, PFM-2).

### Q3. Should new PR titles, commit subjects and run names become `OP-12: title` instead of `OpenPocket #12: title`?
Context: it makes the prefix match the code and fit other projects, but every title matcher and the apps' run-name expression must understand both forms for a while.
Assumed: Yes, `OP-12: title`, both forms recognised, old form moved to `legacy.ts`.
Type: technical
Answer: _open_

### Q4. May a bare number (`12`, `#12`) still be accepted, and what if two projects have it?
Context: voice and old habits say "task 12". Safe only when it picks one task.
Assumed: Accept a bare number only when it matches exactly one task in the org (or the project is clear from context), otherwise ask which project; keep `#<n>` matching the old global number for one release.
Type: business
Answer: _open_

### Q5. Should the owner choose the code when a project is created, and what are the limits?
Context: today it is made from the name and can only be changed later in the project modal by an owner/admin.
Assumed: Yes, a field with default from the name, 2 to 4 letters (database allows 8), letters and digits, no word that sounds like a number, unique in the org.
Type: business
Answer: _open_

### Q6. Should plan and diagnosis headers and `?task=` links keep the global number, with the ref only as text?
Context: the header format `Link: <url>/?task=657` is fixed by the brief template; changing it touches the brief, every plan document and apps' copies.
Assumed: Keep `?task=<id>` in links and folder names (the ref accepted too); show the ref as text. No change to the header format.
Type: technical
Answer: _open_

### Q7. Should #656 show the ref (`OP-12`) right away, or the plain number until this plan lands?
Context: #656 is a small fix. Showing the ref needs the ref on the task shape, which is already there for features, not yet for the preview slots.
Assumed: Ship #656 with `#<id>` now; this plan's step 2 changes it to the ref.
Type: technical
Answer: _open_

### Q8. Does plan #650's repo move wait for this task, or is the code switch (step 5) a separate step in the move's cut-over?
Context: `docs/move-to-openpocket.md` Phase 4 lists "Switch the project code to OP"; step 5 here is the same action.
Assumed: Step 5 stays in the cut-over; steps 1 to 3 can ship before or after the move.
Type: business
Answer: _open_

## Suggested tasks

1. Refs on the API and MCP: add `ref` to every task and round shape, a shared `parseRef`/`taskIdArg`, and let every MCP tool, `?task=` and search accept `OP-12`, `op 12` and numbers, with a test that no tool keeps a raw id.
2. Show refs in the board and notifications: board, modal, History, overlap chips, awaiting text, ntfy titles and the preview dropdown use the ref (after 1).
3. Recognise both title forms: PR title, merge subject and run-name matchers and the app template accept `OP-12:` and `OpenPocket #12:` (writes still the old form); old form listed in `legacy.ts` (after 1).
4. Write the new title form: new PR titles, commit instructions in the workflow brief and merge subjects use `OP-12:` and re-sync updates apps' run-name (after 3). This one is a workflow change: review and approve only, no UI in it.
5. Task code on project creation: field in Create project, first run and the project modal, `add_project` `code`, uniqueness and format messages (after 1).
6. Switch `VIB` to `OP`: change the code once on the live instance, keep the old one as an alias, update docs and roadmap (after 2 and 4; follows plan #650's cut-over).
