# Plan: Diagnosis task kind

- Task: #510
- Title: Diagnosis task kind
- Date: 2026-11-24
- Link: https://<your-instance>/?task=510

## What this is

When something is broken and nobody knows why, the owner wants a task that **investigates first and changes nothing**. A diagnosis
task reads code, logs, runs and data, traces the problem end to end and reports: timeline, root cause with evidence, what could not
be confirmed, and suggested fixes (listed, never implemented). The owner reads it, then turns it into a fix task or closes it.

Kept small on purpose: one new task type, one rules block, one doc folder, one check, one button. Everything else reuses what exists.

## Where it sits

Today `tasks.task_type` is `change` or `planning` (`plan.ts`), and the card kind (`kind.ts`) is planning, design, preview, review,
database or workflow. #367 ("why tasks get stuck", `docs/plans/stuck-tasks-root-cause.md`) was in practice a hand-made diagnosis,
which is where the idea comes from.

- **A diagnosis is a task type, like planning, not a change kind.** New `task_type = 'diagnosis'`, new kind chip `diagnosis`.
  Like planning it never mixes with the others, so it is outside the "riskiest wins" order (`kind.ts` `RISK`) and never raises
  or lowers another task's kind.
- **How it differs from planning.** A plan decides *what to build* and asks the owner questions. A diagnosis finds out *what is
  wrong* and asks nothing up front: it states findings, with evidence, and what it could not confirm. A plan writes a document the
  owner answers; a diagnosis writes a document the owner reads. It may read live systems (logs, runs, read-only data); a planning
  session only reads the repo and other plans.
- **How it differs from "Find out what failed" (#470, `failureSteps`, `find-out`).** That is a small built-in action on one
  failed run: it reads the run and gives a sentence. A diagnosis is the bigger tool for things that are not one failed run
  (wrong data, slow page, task stuck, intermittent failure). `find-out` stays as it is; its result may offer "Start a diagnosis".
- **Same lifecycle shape as planning.** No preview, never "No preview yet", status key `diagnosis` ("Findings ready"), stage
  "Needs you". It reuses the planning path in `lifecycle.ts`, `status.ts` and `needs.ts` instead of adding a second path
  (this fits #366: rules stay tables, so the new type is rows in `lifecycle.ts`, not new `if`s).

## Findings document

`docs/diagnoses/<task number>-<slug>/findings.md`, committed on the task's branch, with the same header as plans
(task number, title, date, link). Images or log excerpts beside it in the same folder. Fixed sections, so the card can show them:

1. **Summary**: two plain sentences: what is wrong and how sure we are.
2. **Timeline**: dated events with source (run link, log line, commit).
3. **Root cause**: the cause, and the evidence for it (file and line, log lines, query and result). Confidence: confirmed / likely / guess.
4. **Could not confirm**: what was missing (no log access, data not readable) and the one check that would settle it.
5. **Suggested fixes**: a numbered list, each with size, risk and kind. Listed only.
6. **Ruled out**: what was checked and is fine, so nobody repeats it.

Secrets, tokens and personal data are redacted in the document (same redaction as `/hooks/progress`). The doc is the source of
truth; `tasks.diagnosis_confidence` and the suggested-fix count are a cache for the card, like `plan_answered`.

Why a file and not the PR body: it is versioned, readable over MCP with `read_file`, survives the PR, and a later fix task can cite
it. The PR body gets a short summary and a link to the file.

## What the owner is asked to do

Status "Findings ready". The card shows the summary, the confidence, the suggested fixes as a list and a link to the file.
Buttons:

- **Turn into fix task**: creates a change task (`spawnTasksFromPlan` style, reused) from the chosen suggested fixes. Its brief
  names the findings file and carries the root cause and the picked fixes; it is editable before it starts. The diagnosis is then
  Done (not Live: nothing deploys).
- **Ask more**: a follow-up (`continue_task`) when the findings are thin; same branch, same rules.
- **Close**: nothing is kept on main.
- **Merge findings** (second button, see Q3): keeps the document on main.

## How "no changes" is enforced

Three layers, because the session is an AI and rules alone are not enforcement.

1. **Session rules.** `diagnosisRules` (next to `planningRules` in `plan.ts`) is added to the brief: read only; never edit app
   code, config, workflows or data; never deploy; write only the findings folder; say what could not be confirmed instead of guessing;
   no fixes, only suggestions. Claude Code in the workflow also gets `--disallowedTools` for write/deploy shell commands
   (`gcloud ... update|delete|deploy`, `gh pr merge`, `psql` with anything but SELECT is not available at all, see access below).
2. **Credentials that cannot write.** The strongest rule: the session is given only read-only credentials (next section), so a
   mistake cannot change anything.
3. **A check that fails the run.** A new step in the workflow (after the session, before OpenPocket opens the PR) diffs the branch
   against main. Allowed paths: `docs/diagnoses/<n>-*/`. Anything else fails the run with the file list ("Diagnosis changed app
   files: ..."), the branch is not pushed, and the owner is told in one sentence. The path rule is in one function
   (`diagnosisPaths`, tested) used by the workflow script and by `refresh`, so the same check also covers a branch changed later.
   This touches the workflow, so it is its own build task.

## Read-only access

The aim: a session can answer "what did Cloud Run log at 14:02" and "what did that run do" and cannot change anything.

- **GitHub:** the existing `GITHUB_TOKEN` of the run, with `contents: read`, `actions: read`, `pull-requests: write` (for the PR
  comment only). For a diagnosis the workflow drops `contents: write` from the permissions of the session step; OpenPocket
  does the push itself, as it does today for PRs.
- **Cloud Run / GCP logs:** a dedicated service account `openpocket-diagnosis-reader` with only `roles/logging.viewer` and
  `roles/run.viewer` on the project, reached by workload identity from GitHub Actions (no key file). Nothing from Secret Manager, no
  Cloud SQL or Storage roles. The session gets a small wrapper script `scripts/diag-logs.sh` (`gcloud logging read` with a
  fixed filter template, limit and time window), not raw `gcloud`.
- **Data:** none by default. Database questions are answered from code and logs. If the owner wants live data (Q4), a read-only
  Neon role on a branch copy, never prod.
- **Apps that are not Cloud Run (Vercel, Firebase):** logs through their read-only tokens later; not in the first version.
- **Redaction:** log output passes the same redactor as progress events before the session sees or stores it.
- Fits #480 (runner machine registry): a diagnosis must run on the same runners as any task and never needs a private machine.
  It does not depend on it.

## Board, MCP, voice

- **Board:** kind chip "Diagnosis"; the kind filter gets it; sorted with planning (below real changes needing a decision, since a
  read costs nothing to wait for). Tab Needs action when findings are ready, In progress while running. Create sheet: a third
  choice "Find out why" next to Change and Plan.
- **MCP:** `start_task` accepts `kind: "diagnosis"` (the field planning already uses for the task type is reused, no new tool).
  Extra optional input `symptom` (what the owner saw) and `since` (when it started) are put at the top of the brief. New tool
  `turn_diagnosis_into_task` (`task_id`, `fixes: [1,2]`). `task_status` / `task_details` show the summary, confidence and fix list.
- **Voice:** the reply to `start_task` is "I'm looking into it. It will read and report, it won't change anything." Finished:
  "Diagnosis ready for #n: it looks like <summary>, I'm fairly sure / not sure. Say 'fix it' to turn it into a task." The
  notification title follows `formatTitle`: `#n Project: Findings ready`, next step "Read it, then fix or close".
- **Autopilot (#303):** never approves, merges or turns a diagnosis into a task; it is a Needs-you item by rule.
  Raised as Q5 because #303 has a kinds table.

## Can a diagnosis be merged?

Either answer works with the code that exists. Default proposed: **it can be merged** (document only; the check above guarantees
that) and goes Live at once like a plan, because findings are useful history and later fix tasks cite them. Close removes it.
Merging never deploys and never needs prod approval.

## Overlaps with other plans

- **#366 central rules** (`docs/plans/366-central-task-rules-audit/plan.md`): its layer 2 turns kinds into flags. A diagnosis
  is a task type, not a flag, and is added as rows in the lifecycle tables once #366 lands; until then it follows planning.
  Raised as Q6.
- **#303 autopilot**: see Q5.
- **plan-task-types** and `docs/task-types.md`: this adds a third task type; the doc must be updated.
- **#367 / stuck-tasks-root-cause**: the template for the findings format; no conflict.

## Build tasks, in short

See "Suggested tasks" below. The first is pure logic with tests, the second is the workflow, the last two are screens.

## Open questions
### Q1. Should "diagnosis" be a task type (like planning), not just a new kind chip?
Context: A type changes the rules and lifecycle (no preview, own doc, own buttons); a kind is only a label.
Assumed: Yes, a task type, shown with its own kind chip, outside the "riskiest wins" order.
Type: technical
Answer: Yes, a task type, shown with its own kind chip, outside the "riskiest wins" order.

### Q2. Should findings live in `docs/diagnoses/<n>-<slug>/findings.md` instead of only the PR body?
Context: A file is versioned, readable over MCP and citable by the fix task; the PR body would hold only a short summary.
Assumed: Yes, the file, plus a short summary and link in the PR body.
Type: technical
Answer: Yes, the file, plus a short summary and link in the PR body.

### Q3. Can a finished diagnosis be merged into main (document only), or should it only be closed?
Context: Merging keeps findings as history; closing keeps main clean. Either way nothing deploys.
Assumed: It can be merged (goes Live at once like a plan) or closed; the owner picks.
Type: business
Answer: It can be merged (goes Live at once like a plan) or closed; the owner picks. Owner wants to keep them for history.

### Q4. May a diagnosis read live data, or only code, logs and GitHub runs?
Context: Live data helps with "wrong numbers" bugs but needs a read-only database role, and personal data may appear in findings.
Assumed: Only code, logs and runs in the first version; data access later, on a branch copy, never prod.
Type: business
Answer: Only code, logs and runs in the first version; data access later, on a branch copy, never prod.

### Q5. Should autopilot (#303) be forbidden from acting on a diagnosis, including turning it into a fix task?
Context: Plan #303 has a table of which kinds autopilot may handle alone; a diagnosis decides what gets built, so it is the owner's call.
Assumed: Yes, never; a diagnosis always waits for the owner.
Type: business
Answer: Yes for now: autopilot never acts on a diagnosis, including turning it into a fix task; it always waits for the owner. Later this should become a setting on autopilot, so the owner can allow it in the future.

### Q6. Should the diagnosis rules wait for #366 (rules as tables) or follow the planning path in the current code first?
Context: #366 reshapes kinds into flags and moves rules into `lifecycle.ts` tables; building before it means a small amount of rework.
Assumed: Build now by following the planning path; move the rows into the tables when #366 lands.
Type: technical
Answer: Build now by following the planning path; move the rows into the tables when #366 lands.

### Q7. Is the read-only Google Cloud service account (logging viewer and run viewer only, no key file) acceptable?
Context: It needs a one-time setup by you in Google Cloud and a repo variable per app; without it the session can read only code and GitHub runs.
Assumed: Yes; set it up once, and diagnoses work without logs until then, saying so under "Could not confirm".
Type: business
Answer: Yes; set it up once, and diagnoses work without logs until then, saying so under "Could not confirm". The owner says OpenPocket Cloud runs on Vercel, so read-only Vercel log access should be covered too, alongside Google Cloud and GitHub.

### Q8. Is the button wording "Turn into fix task" and the card label "Findings ready" right?
Context: The wording is read aloud and shown on the board.
Assumed: Yes: "Findings ready", "Turn into fix task", "Ask more", "Close".
Type: business
Answer: Yes: "Findings ready", "Turn into fix task", "Ask more", "Close".

## Suggested tasks
1. Diagnosis rules and path check: add `task_type = 'diagnosis'`, `diagnosisRules`, `diagnosisPaths` (allowed-path function), the findings format parser (summary, confidence, fixes) and lifecycle/status rows, with tests; no workflow, no UI.
2. Diagnosis workflow guard: in `openpocket.yml` and its template, drop write permission for diagnosis runs, add the "Diagnosis changed app files" check step and the read-only log wrapper `scripts/diag-logs.sh` (after 1).
3. Diagnosis MCP tools: `start_task` `kind: "diagnosis"` with `symptom`/`since`, `turn_diagnosis_into_task`, `task_status` / `task_details` output and voice wording (after 1).
4. Diagnosis on the board: kind chip, filter, "Find out why" in the Create sheet, findings card with "Turn into fix task", "Ask more", "Close" and "Merge findings" (after 3).
5. Diagnosis docs: update `docs/task-types.md` and the app CLAUDE.md block with the diagnosis rules (after 2).
