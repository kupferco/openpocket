# Plan: Autopilot review and plan

- Task: #303
- Title: Autopilot review and plan
- Date: 2026-11-18

## Goal

Today the owner spends his time prompting the assistant to look at tasks and send them back. The goal is an
**autopilot**: OpenPocket handles every technical hiccup itself, within strict limits, and the owner is involved
only for three things:

1. a **business-rule decision** in a plan,
2. something **visual** to look at,
3. a **production deploy approval**, or a step only he can do by hand.

How much he sees is a setting: **Hands-off** (the three things above) or **Involved** (today's behaviour, plus
optional detail). This is a plan; nothing is built yet and no app code changes.

## Related plans (read before writing)

Read on `main` (`plan-task-types.md`, `sketch-stage.md`, `inline-screenshots-on-task-cards.md`) and on the open
branches `feat/review-notification-system` (task 296) and `feat/plan-conflict-strategy` (task 200, now built, parts 1 to 4).

- **Task 296 (notifications)**: it already proposes "round origin: owner or auto", "silent until Needs action",
  "escalate once after automatic retries" and an optional digest. This plan **builds on those rules and does not
  redo them**: section 6 only adds what autopilot needs on top. Where this plan needs a different default
  (the digest), it is raised as Q6.
- **plan-conflict-strategy (task 200)**: conflicts already go mechanical resolver, then AI resolver, then send-back, limited
  to 2 rounds. Autopilot reuses that and does not change it.
- **plan-task-types (kinds)**: autopilot uses the existing kinds (`planning`, `preview`, `review`, `database`, `workflow`)
  and the existing rule that database and workflow changes are heavy.
- **Auto-deploy already exists** (`projects.auto_deploy`, `autodeploy.ts`): per project, off by default, it queues the
  prod deploy when checks pass for light kinds. That is **in tension with the brief's "no auto prod deploy"**; see Q1.
- Task 296's open questions Q1 to Q8 are unanswered at the time of writing; the plan assumes its Assumed answers.

## Settings: Hands-off and Involved

A new per-project setting `projects.autopilot`: `involved` (default, today's behaviour) or `hands_off`.
An owner-wide default (`owner.autopilot_default`) applies to new projects. Everything below marked **(hands-off)**
applies only in that mode; the mechanical retries (sections 2 and 3, items marked "both") are safe enough to run in
both modes, with the same caps. A per-owner kill switch pauses all autopilot actions at once (section 7).

Involved mode also gets the "technical owner" detail: every automatic action is a line in the feed, and optionally in
the digest (section 6).

## 1. Inventory: what happens today

"Today" is read from the code (`service.ts`, `sweep.ts`, `resume.ts`, `autodeploy.ts`, `recheck.ts`, `dispatchwatch.ts`,
`failure.ts`, `plan.ts`, `needs.ts`). "Auto" means the system already does it without the owner.

| # | Situation | Today | Owner touch today |
|---|---|---|---|
| 1 | Merge conflict with main, before Ready | Merged in the workflow, mechanical resolver, then AI resolver (2 rounds); leftovers or risky files notify (plan-conflict-strategy 2 to 3) | Only when it fails: Needs action |
| 2 | Merge conflict at prod deploy | `autoRetryConflict`, 2 tries, `resumeHeldDeploy` | Only after 2 tries, or an AI fix on approved code (asks again) |
| 3 | Conflict GitHub reports on an open PR | `refresh` tries the update from main by itself | Only if it cannot merge cleanly: "Send back to fix" |
| 4 | Failing tests / lint / typecheck after the first run | Task shows "Send back to fix" with the reason (`failure.ts`); owner taps it or asks the assistant | **Yes, every time** |
| 5 | Failing checks after a follow-up | Same; a follow-up that changed nothing with red checks re-runs CI once (`recheck.ts`) | Yes, unless the re-run turns green |
| 6 | Same failure again after a no-change follow-up | Flagged "Same failure again, sending it back won't help" | Yes |
| 7 | Cancelled check run | `explainFailure` says "cancelled", `rerun: true`; owner taps re-run | **Yes** |
| 8 | Flaky / hiccup (timeout, apt exit 100, network) | Plain reason + "re-run the failed jobs"; `rerunFailedChecks` exists but is manual | **Yes** |
| 9 | Preview deploy cancelled or failed as a hiccup | `rerunPreview` exists, manual | **Yes** |
| 10 | Preview deploy never reported (no `/hooks/preview`) | Task is "No preview yet" (`nopreview`) with PR link as fallback | **Yes** |
| 11 | Dispatch never produced a run | `dispatchwatch`: retried once after 2 min, then fails with a reason, Needs action | Only after the retry |
| 12 | Follow-up finished with no change | PR comment and notification with the final answer; red checks re-run once (#5) | Yes: he reads why and decides |
| 13 | First run finished with no changes, or failed | "No changes" / "Send back to fix", Needs action | **Yes** |
| 14 | Push to GitHub failed | "Send back to fix", Needs action (296 #11) | Yes |
| 15 | PR stuck (checks pending too long, run never starts, waiting run) | The sweep reconciles state; `waiting` shows "needs approving"; nothing detects "pending for hours" | Only if he notices |
| 16 | Kind guessed wrong | Kind is "guessed" from the brief and only ever **raised** from the diff; a push goes out (296 #16) | He sees the push; a kind guessed too heavy is never lowered |
| 17 | Task waiting on others (`awaiting`) | Sweep starts it when dependencies are met; a blocker that closed, failed or archived sets `dep_block` and needs attention | Only on `dep_block` |
| 18 | Heavy kinds queue (`serial.ts`), exclusive tasks | Automatic waiting with a visible `wait_reason` | No |
| 19 | Plan questions with an obvious default | Every Q-block is an answer card; each needs an answer or one tap on Assumed | **Yes, every question** |
| 20 | Review-only task (code review, no visual, no risk) | Lands in Needs action > Review; he reads, merges or sends back | **Yes** |
| 21 | Plan with all answers | Offers to create change tasks or merge the plan | Yes |
| 22 | Ready for you (checks green, preview) | Waits for him; with `auto_deploy` on and a light kind it queues prod by itself | Yes, unless auto-deploy |
| 23 | Prod deploy | Code or confirm, window batching, GitHub Environment approval, DB approval | Yes, by design |
| 24 | Prod deploy failed | Plain reason, `rerun` hint; prod never re-runs itself | Yes |
| 25 | Deploy reported nothing / stuck `deploying` | `reconcileProd` reads GitHub runs; 45 min safety timeout on the queue | Only if it fails |
| 26 | Manual step only he can do | "Fix on the computer", copyable commands, Done re-runs | Yes, by design |
| 26a | Manual step pending **and** failing checks or conflict | Card shows only the manual step, no Send back (OpenBlah 133) | **Yes**, and the red checks are found later |
| 27 | Task Live or Closed | Auto-archived after 7 days | No |

The common thread: items 4 to 10, 13, 14, 19 and 20 all end with the owner reading something technical and tapping a
button (or asking the assistant to). Those are what autopilot removes.

## 2. Proposed hands-off behaviour

A single idea: every automatic step is a **round with an origin of `auto`** (matches task 296 rule 3), has an **attempt
counter per cause**, and a fixed cap. At the cap the task goes to Needs action with **one plain sentence** and the
autopilot stops touching it. Never a loop: counters live on the task, are not reset by the autopilot itself, and reset
only when the owner acts (follow-up, Continue, steer).

| # | Situation | Hands-off behaviour | Cap, then |
|---|---|---|---|
| 4, 5 | Failing tests, lint, typecheck, build | Send back automatically (`continue_task`, origin `auto`) with the failing step and the key error lines in the brief (`failureBrief`, already built for follow-ups). The brief says "fix only this, run the checks, commit". | 2 tries per task. Then Needs action: "The checks keep failing on <step>: <one-line reason>." |
| 6 | Same step and error again after a no-change send-back | Do not send back a third time | Escalate immediately |
| 7 | Cancelled check run (not by the owner) | Re-run once (`rerunFailedChecks`). A run cancelled because the owner paused or because a newer commit superseded it is not re-run | 1 re-run, then escalate |
| 8 | Flaky hiccup (`failure.rerun`: timeout, apt, network) | Re-run the failed jobs once, **before** any send-back (a code bug would not look like a hiccup). **Both modes.** | 1 re-run, then treat as item 4 once, then escalate |
| 9 | Preview deploy cancelled or hiccup | Re-run the preview workflow once (`rerunPreview`). **Both modes.** | 1 re-run, then escalate |
| 10 | Preview not reported | If checks passed and no preview URL after N minutes (default 15), re-run the preview deploy once; if still nothing, escalate with "The preview didn't come up; open the PR to look" | 1 re-run |
| 1 to 3 | Conflicts | Unchanged (already automatic, 2 rounds). Autopilot adds nothing, only counts them toward the one "attempts" total shown on the card | existing 2 rounds |
| 11 | Dispatch produced no run | Unchanged (one retry) | existing |
| 12 | Follow-up finished with no change | If it was an automatic send-back: counts as a failed attempt, no second try on the same cause. If owner-asked: show the final answer as today | n/a |
| 13 | First run: no changes / failed | Failed as a hiccup: re-run once. No changes: Needs action with the final answer (the brief may be unclear; that is a real owner decision) | 1 re-run |
| 14 | Push to GitHub failed | Re-push once (task 296 Q4, same idea) | 1 retry |
| 15 | PR stuck (checks pending or run `queued` more than 30 min, no activity) | Sweep notices "no progress for 30 min": cancel and re-run the checks once; stuck at `waiting` for GitHub approval is not stuck, it is the owner's | 1 re-run |
| 16 | Kind guessed wrong | When the diff shows a **lower-risk** kind than guessed, hands-off lowers it (only `preview` / `review` / `planning`, never away from `database` or `workflow` once detected from the diff), noted in the feed. Raising stays automatic and always notifies. | n/a |
| 17 | Waiting on others | Unchanged; additionally on `dep_block` from an **archived or no-change blocker** hands-off may start the task without the dependency, because nothing is left to wait for. A **failed or closed** blocker stays with the owner | n/a |
| 26a | Manual step plus failing checks or conflict | Fix the checks or conflict first (auto send-back, or a Send back button in Involved); then the manual step. A step not needed to merge becomes a later to-do (section 5c) | Section 2 caps |
| 19 | Plan questions | See section 4 | n/a |
| 20 | Review-only task | See section 3 | n/a |

A "try" is one send-back round. The caps are per task, summed over causes: **at most 2 automatic send-backs and
3 automatic re-runs in total** (default, adjustable per project, see Q4). If the caps are reached the task shows
"Autopilot gave up: <sentence>" and is Needs action.

## 3. Which kinds can skip the owner

"Skip" means the **review step** (looking at the diff and tapping merge or approve) is done by the autopilot.
The deploy path is the normal one afterwards: checks, preview, merge, deploy. Nothing here merges to prod.

| Kind / type | Hands-off | Why |
|---|---|---|
| Review-only (code review, no visual, no risk) | **May skip.** Auto-approve the review step when: checks pass, no conflicts, no steps listed for the owner, the session's `OpenPocket-Safe:` line does not say unsafe, no workflow or database file in the diff, and change type is `repo` or `app` without a visual | He gets nothing to look at |
| Docs-only (repo-only) | May skip | Nothing runs |
| Tests-only (diff touches only test files / test config) | May skip | Cannot change behaviour |
| Spike (a task marked spike: result is a branch or a note, not shipped) | May skip the review; result is a summary he can read later | Not shipped |
| Planning | Not skipped; handled by section 4 | Business rules are his |
| Preview (visual) | **Never skips**: he looks at it | Brief point (b) |
| Database | **Never** | Data loss; approval on prod is a rule |
| Workflow (CI, deploy, Dockerfile, secrets) | **Never** | Changes how deploys run |
| Pipeline-type changes, anything needing `OpenPocket-Manual` / `Step` | **Never** | Needs his hands |
| Prod deploy | **Never** | Approval rule, below |

What "auto-approve the review step" does, in terms of today's code: the task is treated as if the owner had tapped
"Merge to main" up to the point of the **deploy request**. That request then follows today's path: if the project has
`auto_deploy` on, it is queued like today; otherwise the task sits in a quiet "Approved by autopilot, ready to deploy"
state (not Needs action, no push), and the next prod deploy he approves picks it up as part of his normal batch (Q1).
Each auto-approval is stamped on the task (section 7) with the reasons it qualified.

## 4. Plan questions in hands-off mode

A planning task's Q-blocks already have `Assumed:`. Today each needs one tap. Hands-off:

- Each question is classified when the plan is read: **business** (money, price, who sees what, wording to
  customers, legal, what the product should do, priorities) or **technical** (which library, schema shape, naming,
  structure, how to test, where to put the code). The planning session itself labels each Q-block with a
  `Kind: business` or `Kind: technical` line; the planning prompt (`plan.ts`) asks for it. A missing label counts as
  business (fail safe: ask).
- **Technical** question: answered automatically with the assumed default, written into the plan on the task's branch
  (`Answer: <assumed> (autopilot, default)`), like the owner's own answers (`plan_answered` updated).
- **Business** question: shown as an answer card, as today.
- If every question is technical, the owner sees no Answer step at all: the plan goes straight to "offer change tasks".
  Whether the tasks are then **started automatically** (versus him tapping "create tasks") is Q3.
- The card says "3 technical questions answered with defaults" with a link to read them, and any answer can be
  changed afterwards (it becomes a follow-up on the plan, as today).
- A technical default that touches **money, data deletion, security or privacy** is never auto-answered even if the
  planner labelled it technical (keyword guard, same style as `schema-words.ts`).

## 5. Always involved in hands-off mode

The three things only. Ranked as the card and Needs action already group them (`needs.ts`):

- **Answer**: business questions only.
- **Preview**: a visual change to look at.
- **Prod deploy approval**: unchanged. Confirmation code, enhanced security, GitHub Environment approval, database approval.
- **Do on the computer**: manual steps and secrets.
- **Database change** and **Workflow change**: these always ask (they are the "never skip" kinds above), because they
  need an explicit approval for safety, not because they are a visual or a business rule.

## 5b. Tasks that wait on a fixing task

Rule for the whole of Needs action: **it holds only tasks that truly need the owner.** Anything that is waiting on
another task belongs in Awaiting, with the reason on the card.

Case: a merged task's prod deploy fails (for example #302 failed at `ui:check`) and a fixing task is created (#305).
Today #302 stays in Needs action as a failed deploy, although the owner can do nothing until #305 ships.

Proposed behaviour (both modes):

- When a fixing task is created for a task whose prod deploy failed (autopilot or the owner starts it, or the brief
  names the failed task), OpenPocket links them: `tasks.goes_live_with` on the original = the fixing task's id.
  Detection: the fixing task is started from the failure (`continue`-style "fix the failed deploy" action), or
  its brief or `depends_on` names the failed task; the owner can also link by hand ("Goes live with...").
- The original task moves to **Awaiting** with the line **"Goes live with #305"**, no push, no Needs action entry.
- When #305's prod deploy is confirmed successful (same `deployReported` / `reconcileProd` path), the original task is
  marked **Live automatically**, with a History round "Live with #305" (reusing `mark_task_live`'s effect, origin `auto`).
  This works only if the fixing task's merge contains the original's merge commit (it builds on main, so it does).
- If #305 fails, is closed or archived: the link is dropped and #302 returns to Needs action with the failure
  sentence, as today. Never stuck silently.
- Audit: both tasks show the link; the Live round names the fixing task.

Audit of the rest of Needs action (same principle): a task in `awaiting` for dependencies, serial queue
(`wait_reason`) or a scheduled start is never in Needs action; `dep_block` is the only dependency case that is, because
the owner must decide. A review of `needs.ts` for any other "waiting on a task" case is part of suggested task 9.

## 5c. Manual steps together with failing checks

Case: a task in "Do on the computer" also has failing checks or a conflict (OpenBlah 133: manual step pending and
typecheck failing). Today the card shows only the manual step, with no "Send back" button, so the owner does the
manual step and then finds the red checks.

Rules (both modes):

- **Fixable things come first.** Failing checks and conflicts are always sent back before the owner is asked to do a
  manual step. Hands-off: automatic send-back under the caps of section 2 (items 4 to 6). Involved: the card shows a
  **Send back** button above the manual step, with the failure sentence. The task is not shown as only "Do on the
  computer" while something the coding session can fix is open.
- **The manual step waits, it is not lost.** It stays on the task (commands, secrets) and becomes the card's main
  action once checks are green and there is no conflict. If the autopilot gives up (caps reached), the task shows both:
  "Autopilot gave up: <sentence>" and the manual step.
- **A manual step that is not needed to merge must not block.** Examples: a scheduler job for a server that is not
  deployed yet, a one-time script for a later feature. Such a step becomes a **later to-do** on the task: the task is
  Ready (or Live) as normal, and the to-do shows as a small non-blocking line with the copyable commands and a "Done"
  tap, and in the daily summary. Only a step that the deploy or the merge actually needs (a secret the pipeline reads,
  a permission the deploy fails without) stays "Do on the computer".
- **How "needed to merge" is decided.** The session or the app's report marks each step as `blocking` (default for
  anything from a failed deploy, `::openpocket-manual::` markers and `OpenPocket-Manual:` lines) or `later`
  (new marker `OpenPocket-Later:` in the final answer, or `later: true` on the report). The planning and workflow
  prompts ask the session to say which one it is. When unsure, it is blocking: it is safer to ask than to skip.
- Needs action ordering: send-back for red checks outranks a manual step on the same task.

## 6. Notifications and the summary

Builds on task 296; the autopilot adds no new pushes. In hands-off mode, the push list is **exactly**:

1. A business question is waiting (a plan is Needs action > Answer).
2. A visual is ready to look at (Ready for you with a preview).
3. A prod approval is needed: the deploy code, the GitHub approval, the database approval.
4. A step only he can do (Fix on the computer).
5. The autopilot gave up on a task (one plain sentence, "Autopilot gave up on #n: <sentence>"). This is the **only** addition and it is a Needs action by definition.

Everything else, including each automatic send-back, re-run, default answer and auto-approval, is **feed only**.
Task 296 rules apply: state checked at send time, one push per task and stage, no "Nothing to do" pushes.

**Summary of what the autopilot did**: an on-demand view ("What did autopilot do?", also an MCP tool
`autopilot_summary`) listing, per project and per day: tasks sent back and why, re-runs, default answers,
auto-approvals, and the ones it gave up on. A short **daily digest** (one push or email, at a time he picks) is the same
text and is off by default (Q6; it ties to 296 Q3, whose assumed answer is also "feed only for now").

## 7. Guardrails

- **No automatic prod deploy**, ever, by the autopilot itself. Whatever `auto_deploy` does today is separate and is
  governed by Q1. Deploy confirmation (the four-digit code), enhanced security, the GitHub Environment `production`
  approval and the database approval are untouched. The autopilot cannot call `deploy_to_prod`, `confirm`, or
  `approve_database_change`.
- **Attempt caps** (section 2), counted per task in `task_rounds` by origin `auto`. Never reset by the autopilot.
- **Budget caps**: a daily cap on automatic runs per project and per owner (default 10 and 30 coding runs per day;
  Q4), and the existing serial rules for heavy kinds still apply. Over the cap, the task is Needs action with
  "Autopilot paused for today to limit usage".
- **Kill switch**: one toggle in the web app (and MCP `autopilot_off`, which like enhanced security can switch it
  off but not on from voice). Off stops every autopilot action immediately and in-flight automatic rounds are not
  restarted. Per project and for the whole owner.
- **Audit trail**: every automatic action is a `task_rounds` row with origin `auto`, the cause, the attempt number, the
  action (sent back, re-ran, answered, approved, lowered kind) and the reason. Shown in History and in `task_details`.
  Auto-approvals list the facts that qualified (checks passed, no risky files, kind, safe line).
- **Fail safe**: any doubt (missing kind, missing label, unknown failure, manual steps, "unsafe" line, risky file,
  `exclusive`, `dep_block` from a failed blocker) leaves the task with the owner.
- **Never touches**: database, workflow, secrets, deploy config, production, other projects.
- **Staging and preview copies** of OpenPocket still only read GitHub (`OPENPOCKET_ENV`); autopilot actions that write are blocked there.
- **Archived or paused** tasks (owner paused) are never touched.

## 8. How it could be built

Small, in order, each testable with pure functions like `autodeploy.ts` (a pure `autopilotVerdict(task, settings)`
returning `{action, why}`, called from the sweep and from the failure and preview paths):

1. Setting and kill switch, audit row origin.
2. Hiccup re-runs (cancelled, flaky, preview, push retry): both modes, lowest risk.
3. Automatic send-back for failing checks with the error in the brief, caps and escalation sentence.
4. Stuck detection in the sweep.
5. Review-only auto-approve and the kinds table.
6. Technical question auto-answer.
7. Summary view and optional digest; notification list.

Everything is in `apps/api/src/` (new `autopilot.ts`, hooks in `sweep.ts` / `service.ts`), schema additive
(`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`), a settings control on the web Projects page.

## Open questions
### Q1. When a review-only or docs task is approved by autopilot, should it also go to prod by itself, or wait for your next deploy approval?
Context: Today `auto_deploy` (off by default) can queue light tasks to prod when checks pass, which conflicts with "no automatic prod deploy". This decides whether that existing switch stays, goes away or is limited.
Assumed: It waits for your next prod approval and rides along in that batch; the existing auto-deploy switch stays as it is, off, and autopilot never turns it on.
Answer: Make it a setting. Default for users: stop and ask them to review (e.g. a plan or doc) before it goes live. The owner opts out: he doesn't want to read plans or docs (plans are mainly to organise the agent), so for him low-risk tasks autopilot approves (docs, plans, review-only) go live by themselves without a deploy approval.

### Q2. With nine apps and no real customers, may hands-off mode be switched on for every project at once?
Context: Easier for you, but a mistake would repeat nine times. Caps and the kill switch limit the damage.
Assumed: Yes, one owner-wide default of Hands-off for all current and new projects, and you can set one project to Involved.
Answer: Autopilot has its own settings, per project (on/off, risk threshold, which job kinds it may do). Plus autopilot templates: the user creates a template once and applies it to any or all projects; new projects can start from a chosen template. No separate global switch.

### Q3. When a plan has only technical questions, should the follow-up change tasks start by themselves?
Context: Starting them automatically removes your last tap, but starts real work from a plan you never read.
Assumed: No. The questions are answered for you, but you still tap "Create tasks" once, since you want to see what will be built.
Answer: Owner's model for the whole autopilot (applies across this plan): OpenPocket has one correct default flow for everyone: technical plan questions go to the user, who decides to answer them or let the agent; once answered, it goes to review and the user approves before tasks are created. Autopilot is NOT hard-coded rules in each feature. It is one separate engine, an agent the user turns on/off, that watches Needs action and, where it judges it can do the job itself, does it in place of the human (answer technical questions, approve, create tasks, deploy low-risk work...). The user chooses which kinds of jobs the agent may do for them. Owner: on, doing as much as possible.

### Q4. How many automatic tries and how much automatic work per day is acceptable before it must stop and ask you?
Context: Each try is a coding run on your subscription; the limit protects usage and avoids loops.
Assumed: 2 automatic send-backs and 3 re-runs per task, and 10 automatic runs a day per project, 30 across everything.
Answer: Accept the suggestion: 2 automatic send-backs and 3 re-runs per task, 10 automatic runs a day per project, 30 across everything, then stop and ask.

### Q5. Which kinds of work may be approved without you seeing them: review, docs, tests and spikes only?
Context: Anything that is not visual and not risky could skip you; database, workflow, manual steps and prod never do.
Assumed: Yes, review, docs, tests-only and spikes may skip you. Everything visual, database or workflow still asks.
Answer: Not fixed by kind. OpenPocket gives every change a risk score. Autopilot (a feature users switch on/off) has settings: a risk threshold (auto-approve below X) and per-category choices (database, workflow, visual, docs...). Owner's settings for now (no customers yet): auto-approve everything except visual changes, which he always wants to see; he'll tighten this once he has customers. Also: review all the automations already built into OpenPocket (auto send-backs, conflict resolver, reruns, etc.), and plan to switch them off and hand them over to the single autopilot engine.

### Q6. Do you want a daily summary of what autopilot did, or only to look it up when you want?
Context: This ties to task 296's open question about a digest; both plans should agree on one answer.
Assumed: Look it up on demand only, no daily message, until you miss it.
Answer: Out of scope here. Summaries of what autopilot did belong to the separate reporting work, backlog task #324 (plan reporting). For now: look it up on demand in the audit log/feed, no daily message.

### Q7. If autopilot gives up on a task, do you want a phone notification for each one?
Context: It is a real "needs you" moment, but with nine apps it could become noisy. The alternative is to show it in Needs action only.
Assumed: Yes, one short message per task that autopilot gave up on.
Answer: Yes. When autopilot hands a task back (out of tries, or hit something it isn't allowed to decide), send one short push per task; it lands in Needs action. Respect the notification settings from plan 296.

### Q8. Should a plan question that touches money, customer data or privacy always come to you, even if the planner thinks it is a technical detail?
Context: It protects the business rules you care about, at the price of an occasional extra question.
Assumed: Yes, always ask you for anything about money, customer data, privacy or security.
Answer: Changes touching money, payments, customer data, privacy or security are automatically scored high risk. No hard-coded lock or ceiling: the autopilot settings decide, and the UI recommends against enabling high-risk work. Note: autopilot only approves/deploys code changes; runtime actions like a GDPR right-to-be-forgotten deletion are deterministic app flows, not AI actions.

### Q9. Should autopilot lower a task's risk label when the finished work turns out to be simpler than guessed?
Context: A task guessed as heavy that turned out to be a small change would stop asking you; today labels only ever go up. This changes the rule from the earlier task-types plan, which said detection only raises.
Assumed: Yes for preview, review and planning labels; never for database or workflow, which stay once detected.
Answer: Yes: autopilot may lower the risk score when the finished work is simpler than guessed, for preview, review and planning; never lower database or workflow once detected.

### Q10. Do you want the "Involved" mode to show you more than today (every automatic action as a line on the task) or the same as today?
Context: More technical owners may want detail; you do not.
Assumed: Show every automatic action as a quiet line in the task's history, with no extra notifications.
Answer: Yes, every automatic action shows as a quiet line in the task's history (audit log), no extra notifications.

### Q11. When a fix for a failed prod deploy goes live, should the original task be marked Live by itself?
Context: The original change is already in production code-wise; it only became live when the fix deployed. Marking it automatically means one less tap, and it reads "Goes live with #305" until then.
Assumed: Yes, it moves to Awaiting as "Goes live with #305" and becomes Live on its own when the fix is live; if the fix fails, it comes back to Needs action.
Answer: Yes. The original task moves to Awaiting "Goes live with #fix" and becomes Live by itself when the fix is live; if the fix fails, it returns to Needs action.

### Q12. If a manual step is not needed to merge (for example a scheduler job for a server that is not live yet), may it become a later to-do instead of blocking the task?
Context: Today any manual step puts the task in "Do on the computer" until you tap Done, even when the change could merge and ship without it.
Assumed: Yes, it becomes a later to-do shown on the task and in the summary; only steps the merge or deploy needs block it.
Answer: If a manual step isn't needed for the merge or deploy, autopilot splits it out: it creates a new separate task just for that manual action (with the context and, where useful, a dependency on what it waits for) and lets the original task finish and close. Only steps the merge or deploy truly needs block the task.

## Decisions and resulting tasks

All 12 questions are answered (see Answers above). The owner's answers changed the shape of the plan: instead of the
per-feature rules in sections 2 to 5c, there is **one autopilot engine** that watches Needs action and does the job
itself where it may. It became tasks **#334 to #339**, replacing the "Suggested tasks" list below:

- One autopilot engine watching Needs action, instead of per-feature rules (Q3).
- Per-project autopilot settings (on/off, risk threshold, allowed job kinds) with reusable templates; new projects can
  start from a template; no global switch (Q2).
- A OpenPocket risk score per change, with a threshold and per-category permissions. No hard lock: the UI warns on high
  risk. Money, customer data, privacy and security are automatically high risk (Q5, Q8, Q9).
- The owner sees only visual changes; everything else is approved by autopilot for his settings (Q1, Q5).
- Limits: 2 send-backs and 3 re-runs per task, 10 automatic runs a day per project, 30 in total, then ask (Q4).
- One push when autopilot hands a task back (Q7); every automatic action is a quiet audit line in History (Q10).
- Summaries and reporting are separate work, #324 (Q6).
- Goes live with the fix (Q11), and manual steps not needed to merge are split into their own task (Q12).
- Review the automations already in OpenPocket (auto send-backs, conflict resolver, re-runs) and move them into autopilot.

## Suggested tasks (superseded by the tasks above)

1. Autopilot setting, kill switch and audit: project and owner setting (Hands-off / Involved), switch in the web app and MCP, round origin `auto` with cause and attempt count.
2. Re-run hiccups by itself: cancelled and flaky checks, failed preview deploy and failed push re-run once (after 1).
3. Auto send-back on failing checks: send back with the failing step and error, 2 tries, then one plain sentence in Needs action (after 1).
4. Stuck and unreported previews: sweep detects a PR or preview with no progress and re-runs once (after 2).
5. Auto-approve review-only work: review, docs, tests-only and spikes skip the review step under the rules in section 3 (after 1).
6. Auto-answer technical plan questions: planning prompt labels each question, technical ones take the assumed default (after 1).
7. Autopilot notifications and summary: the "gave up" push, the "What did autopilot do?" view and MCP tool, optional daily digest (after 3, and after task 296's notification work).
8. Lower the kind when the diff is simpler than guessed (after 1).
9. Goes live with: link a failed-deploy task to its fixing task, show it in Awaiting, mark it Live when the fix is live, and audit Needs action for other tasks that only wait on another task (after 1).
10. Fix first, manual step second: show Send back (or auto send-back) when a manual step and failing checks or a conflict coexist, add the `later` manual step flag and the later to-do line (after 3; the display part has no dependency).
