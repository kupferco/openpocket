# Diagnosis: Why approve dialog differs

- Task: #623
- Title: Why approve dialog differs
- Date: 2026-11-29
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=623

## Summary
Approve opens the "Go live now / Go live after…" sheet only for app deploys; tasks classed as merge-only (planning, diagnosis, repo-only or pipeline change) and the Staging "promote" button get a plain browser `confirm()` with no "after" choice, even when other tasks are deploying. This is a gap in the web app, not a server rule (the API accepts "after" for those tasks), and I am fairly sure it explains task 599.

## Timeline
- Commit 0ea9d04 "OpenPocket #298: Deploy to prod opens one Deploy now / Deploy after sheet" added `deployChoice` in `apps/web/src/tasks.ts`, limiting the sheet to non-merge-only, non-planning tasks (`git log -S deployChoice`).
- Later change types (repo-only, pipeline) and diagnosis tasks were added to `mergeOnly` (`tasks.ts:323`); they inherited the plain confirm.
- 2026-11-29: owner saw only an alert on task 599 (review-only, no preview).

## Root cause
Decision point is `go.deploy_prod` in `apps/web/src/App.tsx:822`:

| Case | Condition | Dialog |
|---|---|---|
| App or database change (preview or not), kind review/preview/database/workflow | `!mergeOnly && !isPlanning` (`tasks.ts:428`) | Sheet: Go live now / after… (`DeployAfterSheet`, App.tsx:1003) |
| Planning task with answered questions | `taskType === 'planning'` | Plain confirm: "Approve …?" |
| Diagnosis ("Merge findings") | `taskType === 'diagnosis'` | Plain confirm: "Merge the findings…" |
| Repo-only change (docs, notes; no pipeline) | `changeType === 'repo'` | Plain confirm: "Approve …?" |
| Pipeline change (workflows, Dockerfile) | `changeType === 'pipeline'` | Plain confirm + pipeline warning |
| Staging "Promote" (`status.key === 'staging'`) | action `promote` (App.tsx:823) | Plain confirm: "goes live for everyone" |
| Approve while checks run (`working`) | still `deploy_prod`, so follows rows 1-5 | same as its type |
| Bulk "Approve selected" (App.tsx ~2499) | separate path | not read in depth, see Could not confirm |

Not factors: whether a preview exists, the "Do it" group, risk, and whether other tasks are going live. The sheet never checks other tasks to decide whether to appear; other tasks only change its text (suggested blocker, from `deployBlockers`, database/workflow only) and the picker list (`deployAfterChoices`).

Task 599 is a review-only "Do it" task with no preview. Its change was most likely classed `repo` (or `pipeline`), so `mergeOnly` was true and only `confirm()` appeared. Is that a bug? Partly. For merge-only tasks the "after" choice is useful (merge after another task is live) and the API does not forbid it: `cannotDeployAfter` (`deployafter.ts:81`) only checks state (`pr_open`, `preview_ready`, `on_staging`), PR and no active run, never change type. So the restriction is only in the UI. The plain confirm was a deliberate #298 choice, not a crash.

Confidence: likely

## Could not confirm
- Task 599's actual `changeType` and `taskType`: no data access. Check: open #599 in the web app (or `task_details`) and read its change type; `repo` or `pipeline` confirms it.
- Whether the bulk "Approve selected" path and MCP `deploy_to_prod` (which takes `after`) differ in what they offer for merge-only tasks. Check: read `bulk('deploy')` in App.tsx and the MCP tool handler.
- Server behaviour for "after" on merge-only tasks was read, not run; a quick API call with `after` on a docs task would settle it.

## Suggested fixes
1. Offer the sheet for every approve (size: small, risk: low, kind: review): drop the `mergeOnly`/planning condition from `deployChoice` and keep wording per type ("Merge" vs "Go live"), so Approve always shows now or after.
2. Use the same sheet for Staging "Promote" (size: small, risk: low, kind: review): route `promote` through `DeployAfterSheet`.
3. Show the sheet only when it matters, otherwise confirm (size: small, risk: low, kind: review): if no other open task is deploying or open, a plain confirm is fine; when any is, always show now/after. Keep this rule in one pure function in `tasks.ts` with a test.
4. Make diagnosis and plan merges honest (size: small, risk: low, kind: review): keep the "nothing is deployed" text inside the sheet so the wording stays correct.
5. Align bulk approve and MCP (size: medium, risk: low, kind: review): same rule for "Approve selected" and a clear reply when "after" is not offered.
6. Add a test (size: small, risk: low, kind: review): in `tasks.test.ts`, assert every task type that has `deploy_prod` also gets the choice when another task is deploying.

## Ruled out
- Preview present or not: not read by `deployChoice`.
- "Do it" group, risk level: no code reads them for this choice.
- Server refusing "after" for merge-only tasks: `cannotDeployAfter` and `GATES.deployAfterFrom` check state only.
- Deploy now/after sheet itself: logic in `DeployAfterSheet` is consistent; blockers apply to database/workflow tasks only.
