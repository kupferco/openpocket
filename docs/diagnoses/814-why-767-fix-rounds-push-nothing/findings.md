# Diagnosis: Why 767 fix rounds push nothing

- Task: OP-775
- Title: Why 767 fix rounds push nothing
- Date: 2026-12-14
- Link: /?task=OP-775

## Summary
Every fix round (GitHub workflow, local machine agent, and the app's own `syncWithMain`) merges the project's default branch (main), never the branch the pull request targets, so a conflict with the feature branch `release/98-...` is never touched and nothing is pushed. This is likely the cause for question 1; I could not read the run logs, so the reason one round failed (question 2) is not confirmed.

## Timeline
- 2026-12-11: OP-765, OP-760, OP-761 merge into `release/98-feature-board-updates-vi` (history of the PR branch's base: `git log` of that branch).
- 2026-12-12 17:26 and 17:28: the last two commits on the OP-767 branch (`b6b895b` "merge main", `95776cb`). Its merge base with main and with the feature branch is `50df675`, i.e. the branch holds current main as of then.
- 2026-12-12: pull request #192 (base `release/98-...`) is reported conflicting (`gh pr view 192`: `CONFLICTING` / `DIRTY`, still so on 2026-12-14).
- 2026-12-14 10:40 round (job 622): "finished without changing anything ... `origin/main` is the merge base, `git merge origin/main` said Already up to date" (PR comment).
- 2026-12-14 10:48, 11:04, 11:06 rounds (jobs 623, 630, 633): PR comments "The follow-up run failed." with no reason.
- Feature branch has moved on: 11 commits (OP-763, OP-762, OP-772 merges) are on `release/98-...` and not on the OP-767 branch; main is 15 ahead of it.

## Root cause
The pull request's base is the feature branch, but every "bring in the latest branch" step is hard-wired to the default branch:

- GitHub workflow `.github/workflows/openpocket.yml:34` sets `BASE` to `github.event.repository.default_branch`; the step "Bring in the latest default branch" (lines 80-102) does `git merge origin/$BASE`. The `base` input (`FROM`, line 35) is only read once, to choose where a brand new branch starts (lines 56-66). The same text is written into every app by `onboard.ts:205-227`, and the later "Sync with main" and "Resolve conflicts with AI" steps (lines 1030-1231) also use `$BASE`.
- Local machine agent `apps/agent/openpocket-agent.mjs:1642` uses `p.base` only to start a new branch; line 1667 merges `origin/${p.defaultBranch}` and the conflict hint in the brief (lines 360-361) says "merging ${p.defaultBranch}".
- The app's own conflict fix, `syncWithMain` (`apps/api/src/service.ts:2251-2262`) and the batch update (`service.ts:3118`), call `github.mergeBranch(..., project.defaultBranch, ...)`.
- The send-back text itself (`UPDATE_FROM_MAIN_BRIEF`, `service.ts:3104`; "Fix merge conflict (clash with main)", `apps/web/src/featurelistrules.ts:129`) says "default branch"/main. The brief does carry a `Base: release/98-...` line (`service.ts:208`), but nothing acts on it before the session starts, and the pre-merge of main finds nothing to do because the branch already has main.
- A conflict with the feature branch exists only against `origin/release/98-...`, so the session starts with a clean tree, sees nothing to fix, and either reports "already up to date" (round 10:40) or has nothing to commit.

Confirming data: the branch contains main (merge base `50df675` is main's head at that time), and PR #192 targets the feature branch and is `CONFLICTING`.

Question 1: the fix merges main, because the default branch is the only branch any merge step knows; the PR base is stored as `tasks.baseBranch` (`service.ts:506`, `515`) but only used as the start point and in the brief line.

Question 2: the three failed rounds are not explained by what I could read (see below). Nothing in the code above fails when the base is a feature branch, so I do not know whether they share this cause.

Question 3: see fix 1.

Confidence: likely

## Could not confirm
- Why rounds 623, 630 and 633 failed: the run logs (`run-log` jobs 618 to 633) live in the app, which I cannot reach, and `diag-logs.sh` only lists GitHub runs and cloud logs. One check: read the last lines of job 623's log (failing step name) in the task's run log.
- Whether the conflict is real now: a local `git merge-tree` of `origin/release/98-...` into the OP-767 branch is clean at today's tips, although GitHub still says `CONFLICTING`. GitHub's flag may be stale, or the conflict was resolved by later feature commits. One check: re-read `mergeable` on PR #192 after any push to either branch.
- Which runner (GitHub or local machine) took the rounds; both paths have the same flaw.

## Suggested fixes
1. Merge the pull request's real base in every fix round (size: small, risk: low, kind: workflow): pass one value, the PR's base branch (`task.baseBranch`, else the default branch), as the merge target everywhere a run or the app merges "main": the workflow's `BASE` (keep the default branch only for the diff and file-list steps), `onboard.ts` copy of the step, the agent's `merge` at line 1667 and brief text, and `syncWithMain` / batch `mergeBranch`. Add a test that two projects with a feature-branch PR both merge the PR base.

## Ruled out
- The send-back brief itself being wrong about which task: it names the right task and branch.
- The branch lacking main: it already contains main (`50df675` is the merge base), so "Already up to date" was true.
- A second PR or a different base: PR #192 has base `release/98-feature-board-updates-vi` and head the OP-767 branch.
- A textual conflict with main: none, merge base is main's head of that time.
