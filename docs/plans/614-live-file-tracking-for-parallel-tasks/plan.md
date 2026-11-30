# Plan: Live file tracking for parallel tasks

- Task: #614
- Title: Live file tracking for parallel tasks
- Date: 2026-11-28
- Link: https://<your-instance>/?task=614

Planning only. No app code is changed by this document.

**Owner decisions (28 Nov 2026, all seven questions answered below).** Build the foundation only: file tracking as
its own module that can evolve. It records and shows overlaps, nothing more. No ordering, no pausing, no splitting
for now; tasks always carry on. What to do about an overlap (avoid first, then resolve, and how) is a later,
separate job built on the business rules table. That table is created now and holds no rules. Sections 3 and 4
describe the later direction; only what the "Scope now" box says is built now.

## The idea

At the start of a run, before editing anything, the coding session tells OpenPocket which files it plans to
touch. It is information, not a lock. If halfway through it needs another file, it adds it. OpenPocket compares the
lists of all running tasks in a project and reacts to the first overlap the moment it appears, instead of
finding a merge conflict at the end.

## What exists today

- `overlap.ts`: a warning, "Touches files that task N is also changing", computed on `refresh` from the PR's
  files. That only exists after the run has pushed, so it is late.
- `serial.ts`: database and workflow tasks wait one at a time; rename-class tasks are `exclusive`, decided from
  the brief's words or a PR over 40 files. Both are guesses made before or after the run, not during.
- `/hooks/progress`: the session already posts each step to OpenPocket from Claude Code hooks (fire and forget,
  always exit 0). A file list can ride on the same channel.
- `docs/plans/plan-conflict-strategy.md` (branch `feat/plan-conflict-strategy`, built in parts 1 to 4): layer 1
  "prevent: schedule by overlap" already proposes *predicted files* from a planner guess plus an `overlap_policy`
  (`warn` / `queue` / `stack`). This plan replaces the guess with the session's own declaration; the policy idea is
  reused, not redone (Q1).
- `docs/plans/366-central-task-rules-audit`: rules live in one table (`lifecycle.ts`, `gates.ts`, settings
  layers). Any new reaction to overlap must be a row there, not new code scattered in `service.ts`.
- Plans for tasks 607, 612 and 613 (central rules table, project contract) were not on any branch I could read,
  so I could not check this plan against them; see Q6.

## 1. How the agent reports and updates the list

Two options, one recommended.

- **Recommended: a small endpoint, `POST /hooks/files`**, same bearer secret and same fire-and-forget curl as
  `/hooks/progress`. Body: `{task, files: [paths], mode: "set" | "add", reason?}`. The workflow prompt says: "Before
  you edit anything, run `openpocket-files <paths>`; if you later need another file, run it again." The
  `openpocket-files` helper is a tiny script the workflow drops in the runner, so the session does not hand-write
  curl. On a machine run (local agent) it goes through the agent's existing channel to the server.
- Not chosen: an MCP tool for the session. It would need MCP wiring in every app's run, and a hook endpoint is
  already how everything else is reported.
- **Auto-add from the real edits.** A Claude Code `PreToolUse` hook on Edit/Write sends the path being edited to
  the same endpoint with `mode: "add", source: "edit"`. This is the answer to "what if it forgets": the declared
  list is the session's plan, the edit hook is the truth. A file that was edited but not declared is added (and
  counted as "undeclared", see Measurement). The hook already exists as a pattern in `openpocket.yml`.
- **If it forgets and no hook fires** (hook failed, tool blocked): nothing breaks. OpenPocket falls back to today's
  behaviour: the list comes from the PR's files on `refresh`, exactly as `overlap.ts` does now. The task shows
  "File list: from the PR (not reported)".
- Paths are repo-relative, validated (no `..`, no absolute paths, capped at 200 per task), directories allowed as
  `dir/` and treated as a prefix. Generated files and lockfiles are ignored (same list the mechanical resolver
  uses, `resolver-script.ts`).

## 2. Storage and display

- New table `task_files` (additive, `IF NOT EXISTS`): `task_id`, `path`, `source` (`declared` | `edit` | `pr`),
  `first_seen_at`, `released_at`. One row per task and path. A task's rows are "live" while the task is running or
  unmerged; they are released when the task is Live, Closed or Paused (kept for History).
- **No new state.** Overlap is computed from this table by a pure function (`filetrack.ts`, replacing the file
  source of `overlapNote`; same output text, so the existing heads-up keeps working).
- **Board and status:** the existing heads-up line on the card now appears while the task is still running and
  names the files and the other task ("Touches files that task 612 is also changing: service.ts. Both are running.").
  `task_status` gets a short "Working on" line (first five files, "and N more") and `task_details` the full list
  with source and time. The History round for the run records the final list, so "files per round" stops being only
  the PR's files.
- The progress feed gets one quiet line when the list changes. No push notification for a list change.

## 3. What OpenPocket does on an overlap

**Scope now (Q2, Q3, Q4): warn only.** Overlaps are recorded and shown. No task is ordered, paused or split by
file tracking, and no setting changes that. The table below is the later direction, not part of the foundation
build. Who waits when two overlap (Q3) is also left to that later job.

Most overlaps are two tasks adding to the same hub file (`App.tsx`, `service.ts`, `mcp.ts`, `schema.sql`,
`CLAUDE.md`), which the conflict plan found to be mostly additive and mechanically resolvable. So the default is
gentle, and stronger actions are per project settings.

| Action | When | Who decides |
|---|---|---|
| **Warn** | any overlap | automatic; card line plus one notice to the owner |
| **Order** (the later task waits for the earlier one to be Live or Ready) | setting `overlap_action = order` and the shared file is not additive | automatic once the owner picked the setting |
| **Pause** the later task | setting `pause`, or the shared file is on the never-mechanical list (`schema.sql`, migrations, auth, deploy config) | later job; automatic for the never-mechanical list only if the owner switched it on; otherwise asks |
| **Suggest splitting** | three or more tasks on one file, or one task whose list is over 40 files | suggestion only, text on the card |

- "Later" = the task that reported the file second. The first reporter keeps running; nothing is killed.
- Order reuses `depends_on` with the automatic marker (`Dep.auto`) and the `awaiting` state, so Start anyway and
  Stop waiting already exist. Pause reuses `stopped`/Paused with a plain reason, and Continue resumes.
- Default (and for now the only behaviour): **warn only**, matching "warn first" in the conflict plan. The owner can raise it per project through
  the settings layers, and an org can lock it.
- A task already mid-run cannot be pulled back cleanly, so Order after the run started means: stop at the next
  safe point (Paused with a reason), and resume when the other is Live, on the same branch with main merged in.
  That costs a round; it is only used when the owner has chosen it.

## 4. How it relates to what exists

- **The "Touches files that task N is also changing" heads-up:** same text and place, new earlier source. It is
  not a second warning; `overlap.ts` takes its file lists from `task_files`.
- **One at a time for database and workflow tasks, exclusive tasks:** unchanged. They stay as kind-based gates in
  `gates.ts` because they must wait before a run starts. File tracking covers what kind guessing misses (a
  "preview" task that also edits `schema.sql`). A declared `schema.sql` / `.github/` file can raise the task's
  kind, which then applies the existing serial rule (only raises, as `kind.ts` already does).
- **Conflict strategy plan:** its layers 2 to 4 (mechanical and AI resolution, sync before Ready) stay. This plan
  replaces only its "predicted files" part with real declarations, and feeds layer 1's `overlap_policy` (Q1).
- **Mirror lock seen on 28 Nov (#604 fix):** a different problem. That was two runs on the *same machine* sharing
  one git mirror's config lock, fixed in the agent. File tracking is about the same *source files* in different
  worktrees and does not touch the mirror. One link only: OpenPocket can show "two runs on this machine" next to an
  overlap, since both come from the same machine. I would not use file tracking to fix mirror locking.
- **Central rules table and project contract (607, 612, 613):** the settings and the action table in section 3
  become rows in `lifecycle.ts` / `gates.ts` and keys in `settings.ts`, with `gates.test.ts` guarding against copies.
  If the project contract names files or areas that need extra care (for example "schema.sql needs approval"),
  the never-mechanical list should be read from the contract instead of hard-coded (Q6).

## 5. Measurement

Written as `task_rounds`-adjacent events (small `file_events` rows), shown on the History page and in the weekly
activity line:

- Overlaps detected while both tasks were still running ("early"), versus found only on the PR ("late").
- What was done: warned, ordered, paused, split suggested, ignored by the owner.
- **Conflicts avoided** = early overlaps where the later task finished with no merge conflict with main. Counted
  against the conflict rounds already recorded (`conflicts.ts`) for the same file pairs.
- **Conflicts missed** = a conflict round on a file that was never declared by either task.
- Declaration quality: share of edited files that were declared first; share of tasks that never reported.
- Cost: minutes a task waited because of Order or Pause, so the owner can see the price of the safety.

## 6. Risks

- The model forgets or lists too little: the edit hook corrects it, and the PR fallback remains.
- The model lists too much (whole directories "to be safe"): cap the list, count and show it; a list over 40 files
  becomes a split suggestion rather than an exclusive lock.
- False alarms train the owner to ignore warnings: warn only on files that are actually edited or declared by two
  live tasks; ignore generated files and lockfiles.
- Order or Pause adds waiting; default is warn, and Start anyway is one tap.
- Extra endpoint calls: tiny, fire and forget, never block the run.
- Multi-org: lists are per project and visible only inside it.

## Suggested tasks

Foundation only, two build tasks (Q2, Q4, "fewer and bigger"):

1. **File tracking module and reporting.** A separate module (`filetrack.ts`, pure rules, with its own repo file) so it can evolve: `POST /hooks/files`, the `openpocket-files` helper, workflow prompt and edit hook (paths only, Q5), the `task_files` table with 14-day removal, PR fallback, release of files when the task is Live, Closed or Paused while open PRs without a running task stay live (Q7), overlap computed from it and feeding the existing heads-up (`overlap.ts`), a fixed never-mechanical list in code (Q6), and the empty business rules table (schema only, no rows, nothing reads it yet). Server and workflow change in one task because the halves are useless apart.
2. **Show and measure.** `task_status` "Working on" line, `task_details` list, board chip and overlap note, `file_events` rows with early versus late overlaps and declaration quality, History line. Warn only; no actions.

Later, each its own job: overlap rules and the avoid-then-resolve strategy on the rules table, moving the never-mechanical list into the table or project contract, who waits, and any pausing.

## Open questions
### Q1. Should this replace the "predicted files" and `overlap_policy` idea in the conflict strategy plan?
Context: `plan-conflict-strategy.md` layer 1 guesses files with a planner call and adds `warn`/`queue`/`stack`. Real declarations make the guess unnecessary, and two parallel mechanisms would confuse the board.
Assumed: Yes. Use the session's declared files and edits instead of a planner guess, and keep `warn`/`order` (queue)/`stack` as the setting values.
Type: technical
Answer: Yes. Replace the predicted-files guess with declared and edited files.

### Q2. Should the default on an overlap be only a warning?
Context: Most overlaps are two tasks adding to the same hub file, which the mechanical resolver usually handles. Ordering or pausing costs waiting time.
Assumed: Warn only by default; order and pause are per-project settings the owner switches on.
Type: business
Answer: Foundation only. File tracking is a separate module that can evolve. Default is warn only: record and show overlaps. Later the strategy becomes avoid first, then resolve; how is decided later as its own job.

### Q3. Who decides which task waits when two overlap?
Context: Either the later reporter waits automatically, or the owner is asked each time.
Assumed: The task that reported the file second is the one that waits, but only when the owner has chosen order or pause for the project; otherwise it is a warning and the owner decides.
Type: business
Answer: Not decided now. The task that reported a file second waits only once ordering rules exist, which is a later job.

### Q4. May a run in progress be paused because of an overlap?
Context: Pausing mid-run wastes the work done so far and needs a follow-up round to resume. Without it, ordering only works for tasks not started yet.
Assumed: Yes, but only when the owner chose pause for the project, or the file is on the never-mechanical list (schema, migrations, auth, deploy config).
Type: business
Answer: No pausing of running tasks for now. Tasks carry on; overlaps are only recorded and shown. Rules come later as a separate dedicated job. Create the business rules table now but put no rules in it.

### Q5. Is the auto-reported edit hook acceptable on every app run?
Context: It sends the path of every file the session edits to OpenPocket (paths only, never contents). It is what makes the list trustworthy when the session forgets to declare.
Assumed: Yes, paths only, repo-relative, kept with the task and removed 14 days after it ends like progress events.
Type: technical
Answer: Yes. The edit hook may send repo-relative file paths only, never contents, kept with the task and removed 14 days after it ends.

### Q6. Should the never-mechanical list come from the project contract, once tasks 607, 612 and 613 land?
Context: I could not read those plans, so I cannot tell whether they define per-project sensitive files or a rules-table shape this plan must follow.
Assumed: Yes. Start with a fixed list in code (`schema.sql`, migrations, auth, secrets, deploy config), and move it to the contract when 607/612/613 define one, with the actions as rows in the central rules table.
Type: technical
Answer: Yes. Start with a fixed never-mechanical list in code and move it into the rules table/contract later.

### Q7. Should file tracking also warn about overlap with an already open PR that has no running task?
Context: Merged-but-not-live and Ready tasks hold files too; today's heads-up covers them through PR files.
Assumed: Yes, keep their files live until the task is Live, Closed or Paused, as the current heads-up does.
Type: technical
Answer: Yes. Keep files of open PRs without a running task live until the task is Live, Closed or Paused, as today's heads-up does.
