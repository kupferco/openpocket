# The task rules in plain English (one page, agreed by the owner)

Task #366 / #391. Each line says what you see and what you do. The owner reviewed every rule and agreed it, with the changes below.
The full table is `rules-draft.md`; the plan is `plan.md`.

**Words you will see.** Three asks, nothing else: **Preview**, **Review and approve**, **Do it**. One main button: **Approve**.
You never see "Merge", "Merge to main" or "Deploy to prod": approving always means it goes live (merging is plumbing, and merging
to main deploys by itself). Every card has kind chips (Database, Code, Workflow; a task can show several) and a risk level.

## When you have something to do (Needs action)

- **Preview**: only when there is something visual to look at (an app screen, 3D models, renders, a sketch). You look at it, then
  tap Approve. The word "Preview" is never used when there is nothing to see. **Agreed.**
- **Review and approve**: nothing visual. A short note says what changed. Docs, plans, pipeline, database-only and
  backend or server-side code changes get **no preview build** and are always this. **Agreed (changed: a database change used to
  keep a preview).**
- **Database-only change with nothing visual**: no preview on the collapsed card. A link may exist in the expanded details as a
  convenience only. Review and approve says what the migration does and whether it loses data. **Agreed (changed).**
- **Do it**: a step only you can do (create an account, add a secret, run a command). It stays here until done; you tap Done and it
  carries on. **Agreed (changed: no "Later" line and no "step that can wait").** To take a blocking step off the list you move the task
  to the Backlog, or set "bring back after task X": when X is live the task returns straight to Needs action, Do it (it does not go
  through In progress, nothing for the machine to run).
- **A planning task**: you answer the questions; nothing is deployed. When all are answered you turn it into tasks or approve the
  plan. **Agreed.**
- **A task never mixes a workflow change with something visual.** If the work needs both, planning splits it into two tasks (this
  replaces the old "workflow change whose real job is 3D models" rule). **Agreed (changed).**
- **Failures**: if the coding session can fix it, OpenPocket sends it back by itself and you do not see it (at most 2 tries); after
  that it becomes **Do it** for you. There is no "Send back to fix" for you. **Agreed (changed).**
- **Merge conflicts and other machine fixes** go by the risk score, not by who made them. An AI fix adds some points. Under the
  project's risk limit it goes through; over it, the task comes back as Review and approve. **Agreed (changed).**
- **After you approve**, if GitHub refuses the merge and updating from main finds nothing new, the task does not come back to you: it
  retries going live. **Agreed (changed).**
- **Buttons you keep:** Approve (main), Backlog, and **Go live after…** (renamed from "Deploy after"), for business timing: hold a
  change until another feature or a moment you pick. Ordering for code reasons is OpenPocket's job, not yours. There is no "approve but
  do not go live". **Agreed (changed).**

## Approvals and risk

- **A database change on prod**: always approved by you (a 4-digit code, or the phone with enhanced security). Unchanged. **Agreed.**
- **Staging is treated like prod**: Review and approve, and if anything deletes data the card says so plainly. A preview never asks.
  **Agreed (changed).**
- **One approval only.** The GitHub production-environment approval is dropped by default; OpenPocket's approval is the one.
  **Agreed (changed; a project can still opt in).**

## When you do nothing

- **Working, queued, awaiting other tasks, in the backlog, going live, live**: nothing to do and no push by default. A per-user
  setting can turn on "tell me when it goes live". **Agreed (changed).**
- **Database and workflow tasks**: one at a time per project, waiting for each other automatically. Kept as is, not optimised. **Agreed.**
- **Rename, move, reformat, or more than 40 files**: waits for every other open task and the others wait for it. Kept. **Agreed.**
- **After you approve**: the task joins a batch (decided in #368 and #369). Conflicts are fixed by the machine first (a script, then the
  AI, 2 tries), and the risk score decides whether you are asked (see above). **Agreed.**
- **A follow-up that finds nothing new in main**: skipped before it starts; the task goes back to where it was with "Already up to date
  with main", no push. **Agreed.**
- **Live or closed for 7 days**: archived automatically (never when paused). Kept. **Agreed.**

## When the machine is stuck

- **Fix at the source first**: every finish must be reported reliably. The safety net below is not the plan. **Agreed.**
- **Safety net**: every 10 minutes it checks tasks with no change for 20 minutes. Each catch is logged as a bug (which event went
  missing), so the patch never hides the real problem. It retries once, quietly, for safe actions only (never merge, deploy or approve).
  Then the task goes to you with a "Stuck:" line, one button and a push. **Agreed.**
- **A state the machine does not recognise**: shown as needing you ("Unknown state"), never as "working". **Agreed.**
- **Agent runs**: no total time limit. After 5 minutes without progress output OpenPocket asks GitHub whether the run is alive and marks it
  stuck only if it is not. **Agreed (changed).**
- **Deadlines** (all tunable per project): checks 15 min, preview 15, staging 15, conflict 10, queued for prod 10, merging 10, prod deploy
  report 10 (real deploys take about 5; this replaces the 20 minutes of #368 Q7). Owner approval and awaiting other tasks: no deadline.
  **Agreed.**

## When the budget is used up

- **Money limit** ($100 a month, can be raised): warnings at 80% and 100%; at 100% new runs pause with the reason on the card. Kept.
  **Agreed.**
- **GitHub Actions budget** ($60 a month across all repos, read from billing): warnings at 50%, 80%, 95% and when projected to run out;
  at 100% new runs pause. Kept. **Agreed.**
- **Budget events always push via ntfy**, with a clear message: what is paused, how much is spent, what to do. **Agreed (changed).**
- **The prod train (waiting for other tasks, a cap, conflicts)**: decided in #368 and #369, not here. **Agreed.**

## Where the rules live

- The **rules** are the schema: one TypeScript file, a typed table of rows (state + event gives next state, owner ask, deadline), the same
  for every project, read by XState, changed by pull request. XState can draw it as a read-only diagram. **Agreed.**
- Each **project's configuration** (deadlines, risk limit, autopilot, train switch, notification preferences) is in database settings,
  editable in the app. Each **task's state** is in Postgres. **Agreed.**

## Changes the owner made in this review

1. Asks are Preview, Review and approve, Do it (replacing Look at it, Approve, Do on the computer, Send back).
2. Preview only for something visual; docs, plans, pipeline, database-only and backend changes get no preview build.
3. Kind chips Database, Code, Workflow on every card (several allowed) plus a risk level.
4. No task mixes a workflow change with a visual change; planning splits them.
5. One action: Approve means live. No merge or deploy words. "Go live after…" replaces "Deploy after".
6. A refused merge with nothing to update retries going live by itself.
7. Blocking owner steps stay in Do it; no "Later" line. Backlog or "bring back after task X" takes them off the list.
8. Failures the agent can fix are sent back by OpenPocket (max 2), then become Do it.
9. Staging is treated like prod; one approval only (no GitHub environment approval by default).
10. Machine fixes go by risk score; an AI fix adds points.
11. No push for the quiet states; optional "tell me when it goes live".
12. Safety net every 10 minutes for tasks idle 20 minutes, each catch logged as a bug.
13. Agent runs: no time limit, a liveness check after 5 minutes of silence. Deadlines set (see above).
14. Budget events always push with what is paused, spent and what to do.
15. Rules as one typed table in code, settings in the database, state in Postgres.
