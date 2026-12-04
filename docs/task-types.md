# Task types

Every OpenPocket task has two independent dimensions.

| | What it says | Values |
|---|---|---|
| **Change type** | What the pull request touches (decided by OpenPocket from the PR's files, `changetype.ts`) | database, app, pipeline, repo-only |
| **Task type** | What the task is *for* (chosen when it is created, `tasks.task_type`) | `change`, `planning`, `diagnosis` |

## Change task (default)

Today's behaviour: a coding session builds a change on `feat/<name>`, OpenPocket opens the PR,
a preview is deployed, and the owner tries it, then deploys or sends it back.
A change task with no preview link is "No preview yet".

## Planning task

The session writes a **plan document** (`docs/plans/<task number>-<slug>/plan.md`, images beside it, header with task number, title, date and link) and changes no app code. A finished plan is merged into main with the normal deploy flow (same code); it goes Live at once, since there is nothing to deploy. Plans made before this stay where they are.
It has **no preview**, so OpenPocket never shows "No preview yet": the plan and its open
questions are what is reviewed. Status key `plan`, label "Plan ready", stage "Needs you".

### Plan format

The brief given to a planning session (`planningRules` in `plan.ts`) asks for:

```md
## Open questions
### Q1. Which database should it use?
Context: why it matters.
Assumed: Postgres on Neon
Answer: _open_

## Suggested tasks
1. Schema: add the tables
2. UI: build the screen (after 1)
```

A question is answered when its `Answer:` line holds anything other than `_open_`.

### Answering

- The card shows the plan, a progress line ("4 of 15 answered") and one card per question.
  Each card has **Accept assumed** (one tap) or a typed answer.
- An answer is written into the plan on the task's branch as one commit
  (`OpenPocket #n: Answer Q3 in the plan`). **The document is the single source of truth**:
  OpenPocket only caches the counts (`plan_answered`, `plan_total`) and re-reads them on refresh.
- Answers are locked while the session is running, and after the PR is merged or closed.
- MCP: `start_task` with `type: "planning"`, `answer_plan_question`, `plan_to_tasks`.

### When every question is answered

The card offers one next action, two ways:

1. **Turn the plan into change tasks.** The split comes from `## Suggested tasks` and can be
   edited (titles, descriptions, order, "starts after"). Each created task gets the whole plan
   in its brief; a task that waits for an earlier one is created Awaiting (`after_live`).
2. **Merge the plan as is** ("Merge plan to main"), like any docs-only PR.

Merge is not offered while questions are open. Nothing is removed from a planning task's
card: history, timeline, follow-ups, pause, close and archive all work as for change tasks.

## The next action

Every card states the single next action at the top ("Next: …", `nextAction` in
`apps/web/src/tasks.ts`), from the task type and state. Planning tasks say it from the
questions answered; others from the status.

## Kind: what the owner is asked to do

Every card carries one **kind** chip from the moment the task exists (`kind.ts`,
`tasks.kind`, shown by `KindChip`): `planning`, `preview`, `review`, `database` or `workflow`.
A task may also carry lesser kinds ("Also database"). The kind is chosen, predicted from the
brief ("guessed") or detected from the PR's files; the diff corrects a guess and only ever
raises the risk by itself. The change-type words stay in the task details.

### Ordering in Needs action

Inside the Needs action tab (`sortNeedsActionFirst`, `apps/web/src/tasks.ts`) tasks are
sorted by kind, heaviest first: database, workflow, planning, preview, review, then tasks
with no kind yet. Inside one kind the chosen order (newest or oldest first) is kept. Other tabs
are not grouped. A kind filter beside the project filter works in every tab and the archive view.
`npm run ui:check` writes its screenshots to the git-ignored `docs/screenshots/`; they are never committed.

## Features

A task can belong to a feature (a group that goes to prod together): see `docs/features.md`. A task in a feature only
merges into it; prod happens through the feature.


## Diagnosis task

Finds out what is wrong and **changes nothing** (plan #510, `diagnosis.ts`). The session reads code, runs and logs and writes one findings document,
`docs/diagnoses/<task number>-<slug>/findings.md` (images and log excerpts beside it). It has no preview, so OpenPocket never shows "No preview yet".
Status key `diagnosis`, label "Findings ready", stage "Needs you". Autopilot never acts on a diagnosis (no re-runs, send-backs, approval, or turning it into a task);
this becomes an autopilot setting later.

**Starting one.** MCP `start_task` with `kind: "diagnosis"` (optional `symptom` and `since` go first in the brief; the reply says it will read and report and change
nothing). On the board the Create sheet's Kind list has "Find out why", which shows "What did you see?" and "Since when?". The card shows the kind chip
"Diagnosis" (also a filter in Type).

**Reading it.** `refresh` caches the confidence and the suggested-fix count (`tasks.diagnosis_confidence`, `diagnosis_fixes`). The card has a Findings panel (summary,
how sure, numbered fixes with size and risk, the full document) and four buttons: **Turn into fix task** (a sheet to pick the fixes, all by default),
**Ask more** (a follow-up on the same branch), **Close** and **Merge findings** (keeps the document on main; goes Live at once, never deploys).
`task_status` and `task_details` list the summary, confidence and fixes; the spoken line is "Diagnosis ready for #n: ... I'm fairly sure. Say 'fix it' to turn it into a task."

**Turning it into a task.** `turn_diagnosis_into_task` (MCP; web `POST /tasks/:id/diagnosis/fix-task`) makes one change task, not started (Needs action), from the picked fixes
(`start: true` starts it). Its brief names the findings file and carries the root cause and the fixes. Pressing twice makes one task (it claims `plan_spawned`).
Autopilot never calls it. `GET /tasks/:id/diagnosis` reads the findings.

Merged or closed: the owner may **merge** it (document only, kept on main for history; it goes Live at once, nothing deploys) or **close** it.

### Findings format

```md
## Summary            two plain sentences: what is wrong and how sure we are
## Timeline           dated events with their source
## Root cause         the cause and its evidence; ends with `Confidence: confirmed | likely | guess`
## Could not confirm  what was missing and the one check that would settle it
## Suggested fixes    1. Title (size: small, risk: low, kind: preview): what to do
## Ruled out          what was checked and is fine
```

`parseFindings` reads the summary, the confidence and the fixes (a cache for the card, like the plan counts); the document stays the source of truth.

### How "no changes" is enforced

1. **Session rules**: `diagnosisRules` is added to the brief, with the marker line `OpenPocket-Task-Type: diagnosis`.
2. **No write credentials in the session**: for a diagnosis the workflow removes the checkout's push credential and denies write commands
   (`git push`, `gh pr merge|close|edit|create`, `gh api`, `gh run rerun`, `gcloud ... deploy|update|delete`, `vercel deploy|env|rm`, `psql`, ...). GitHub cannot change a job's token
   permissions per run, so `contents: write` is still on the workflow; the push step uses its own token after the session.
3. **A check that fails the run**: the step "Diagnosis changed app files" lists the files the branch changed (and uncommitted ones). Anything outside
   `docs/diagnoses/<task number>-<slug>/` (`diagnosisPaths`) fails the run, resets the branch and pushes nothing.

### Read-only logs

`scripts/diag-logs.sh` (the workflow writes a copy to `$DIAG_LOGS`, kept in step by a test) reads GitHub runs, Google Cloud logs and Cloud Run (`gcloud logging read`,
`gcloud run services describe`) and Vercel deployments and logs (REST `GET`). No key file: GitHub uses the run's token, Google Cloud the signed-in
read-only service account (`logging.viewer`, `run.viewer`, workload identity), Vercel a read-only token in `VERCEL_READONLY_TOKEN`. A source that is not set up
answers `NOT AVAILABLE: <why>` and the findings list it under "Could not confirm". Output is redacted.
