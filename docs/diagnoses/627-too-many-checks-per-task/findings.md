# Diagnosis: Too many checks per task

- Task: #627
- Title: Too many checks per task
- Date: 2026-11-29
- Link: https://<your-instance>/?task=627

## Summary

A finished task costs about 21 to 54 billed GitHub Actions minutes (median about 32), against roughly 10 for one full check, one preview and one deploy. About 60% of the sampled minutes are avoidable. Two causes carry most of it: two gate jobs that each bill one minute for about two seconds of work, and checks plus previews started by "merge main into branch" commits. The existing skips (tasks 607 and 534) work where they apply, but they miss in three places. Confidence is high for the numbers and the mechanisms in this repo. It is lower for the claim that other projects pay the "tests run again after merge" cost, because that rests on reading the template and not on runs.

## Timeline

Sample: the 100 newest runs of `deploy.yml` (28 Nov 20:59 to 29 Nov 11:09 UTC, 453 billed minutes, each job rounded up to a whole minute as GitHub bills it). Run links are `https://github.com/kupferco/viber/actions/runs/<id>`.

Where the minutes went:

| Bucket | Billed min | Share |
|---|---|---|
| `changes` job (about 2 s each, 72 runs) | 72 | 16% |
| `visual` job (about 2 s each, 64 runs) | 64 | 14% |
| Full check on a "merge main into" commit | 66 | 15% |
| Preview on a "merge main into" commit | 42 | 9% |
| Light check on a "merge main into" commit | 27 | 6% |
| Full check on other commits | 39 | 9% |
| Preview on other commits | 27 | 6% |
| Light check on other commits | 23 | 5% |
| Failed checks | 25 | 6% |
| Cancelled checks (superseded or PR closed) | 19 | 4% |
| Prod-push checks (full 10, skipped 5, failed 3) | 18 | 4% |
| `deploy` (about 2.2 min, 7 deploys) | 20 | 4% |
| `preview-cleanup` (about 40 s, 11 closes) | 11 | 2% |

Step cost of one full check (run 46255419148, 278 s): `npm run ui:check` 128 s, `npm test` 69 s, build 23 s, typecheck 19 s, Postgres 17 s. A light round is 120 to 190 s. A preview job is 155 to 176 s. A prod `deploy` job is 120 to 145 s.

A typical task, #619 "Why task location flickers" (41 billed min):
- 28 Nov 21:45. Merge-main commit 406cb17. Full check 326 s plus preview 166 s ([46193240919](https://github.com/kupferco/viber/actions/runs/46193240919)). A cancelled sibling run billed 3 min ([46193232513](https://github.com/kupferco/viber/actions/runs/46193232513)).
- 29 Nov 09:59. Merge-main commit 8cb9223. Light check 188 s plus preview 163 s ([46250110102](https://github.com/kupferco/viber/actions/runs/46250110102)).
- 10:25. Merge-main commit 768a2be. Light check 122 s plus preview 165 s ([46252258454](https://github.com/kupferco/viber/actions/runs/46252258454)).
- 10:31. Prod push af3d4d6. Full check again, 278 s, then deploy 126 s ([46252721437](https://github.com/kupferco/viber/actions/runs/46252721437)).
- 10:31. Cleanup, 41 s ([46252721689](https://github.com/kupferco/viber/actions/runs/46252721689)).
- Every commit on this branch from the 28th on was a merge of main.

A worse one, #577 "Fix toast on phones" (54 billed min, 6 merge-main commits: 0f9ba2e, 48a8a67, 30d75c9, 5387de7, 4eeaecc, plus an earlier one):
- Five check runs between 09:58 and 10:56: light, full (failed in `ui:check`), full (failed), light, full (failed), light, full.
- Four previews of 174 to 175 s.
- Failure runs: [46250683790](https://github.com/kupferco/viber/actions/runs/46250683790), [46252192625](https://github.com/kupferco/viber/actions/runs/46252192625), [46253428490](https://github.com/kupferco/viber/actions/runs/46253428490).
- Prod push: reused, 8 s ([46255169263](https://github.com/kupferco/viber/actions/runs/46255169263)).

#613 shows the daisy-chain effect (38 min): commits 457ebb3 (10:10), 50aecfe (10:24) and a10f55a (10:31). Each is a merge of main made after another task merged. Each got a full check of 305 to 325 s, and the last two a preview of 163 to 173 s ([46251044056](https://github.com/kupferco/viber/actions/runs/46251044056), [46252201638](https://github.com/kupferco/viber/actions/runs/46252201638), [46252768355](https://github.com/kupferco/viber/actions/runs/46252768355)). A fourth merge (0fc0f2e, 11:04) started again at the end of the sample.

#618 shows the batch race:
- 09:39. [46248491396](https://github.com/kupferco/viber/actions/runs/46248491396): the PR check on 40b0fe4 (merge-main commit) ran 209 s and was cancelled.
- 09:39. [46248494211](https://github.com/kupferco/viber/actions/runs/46248494211): the prod push started 3 s after it and ran a full check (262 s) plus deploy.
- Result: a full check was paid twice on practically the same tree, once of it thrown away.

Prod-push reuse (`checks-ok-<tree>`):
- Hit, 7 to 26 s: #585, #596, #607, #616, #577.
- Miss, 262 to 278 s: #618 and #619.
- Failed at 87 s: #622 ([46254079374](https://github.com/kupferco/viber/actions/runs/46254079374)).

The agent sessions ran on a machine, not on GitHub, in this window. The last `openpocket.yml` run in the list is from 26 Nov, so none of the agent's own typecheck/test/build runs are in these figures.

## Root cause

Five separate causes, largest first.

1. **Gate jobs bill a minute each for nothing.** `changes` (`.github/workflows/deploy.yml:42`) and `visual` (`:474`) are separate jobs that each run for about 2 s. GitHub rounds each job up to 1 min, so every PR event pays 2 min before any real work. This is 136 of 453 min (30%). A cancelled run still pays them (about 3 min billed for 1 to 8 s of check).

2. **Every merge of main into a branch re-runs checks and the preview, and these merges are frequent.**
   - `refresh` merges main into the branch when GitHub reports a conflict, or when main changed a file the PR also touches (`apps/api/src/service.ts:1380`, rule at `:1368`).
   - `deployToStaging`, the prod batch and `checkDeployAfter` call `syncWithMain` again (`service.ts:2152`, `:2533`, `:2108`).
   - Each merge is a new head, so `check` and `preview` run (`on: pull_request: synchronize`).
   - Main moves about every 10 minutes while tasks are chained, which changes the tree of every open PR. Tree reuse cannot help, because the tree really did change.
   - In the sample, 14 of the 23 preview builds and 20 of the 35 checks that ran (light or full) were on merge-main commits. That is 135 min, 30%.
   - GitHub's `refs/pull/N/merge` is already "branch plus current main", so the required check tests the merged result without OpenPocket committing the merge.
   - The overlap rule ("main changed a file this PR touches") is wide in this repo. `service.ts`, `App.tsx` and `schema.sql` are touched by many tasks, so it fires often even when the merge is clean.

3. **The batch updates the branch and merges at once.** `processBatch` merges main into the branch, then merges the PR straight away. The PR check for the new head starts and is cancelled when the PR closes (#618: 209 s lost). The prod push then has no recorded result for that tree and runs the full check from scratch (262 s).

4. **A light pass cannot stand in for the full check, and the prod push cannot use it.**
   - #619's last PR run (768a2be) was a light round. The `rest` path ("only full tests and ui:check") fires only for the `unlabeled` event (`deploy.yml:128-148`), not for a push.
   - So the prod push re-ran typecheck, tests, build and the browser check from nothing (278 s), although typecheck and build had passed on the same tree (the `checks-light-<tree>` artifact).
   - The full check before prod must stay (task 607 rule); the waste is the typecheck and build repeat, about 45 s, plus the cancelled or duplicated full runs in cause 3.

5. **Coarse "needs the browser check / a preview" rules.** `ui:check` is 128 s of a 278 s check. It runs for anything under `apps/web/` (`deploy.yml:187`), including `*.test.ts` and pure logic files such as `apps/web/src/live.ts` and `tasks.ts`. The preview rule (`:512`) has the same breadth: `apps/web/*` is visual. #619 (an API push-payload fix plus `live.ts`) got a full check with `ui:check` and three previews. In this repo almost every task touches `apps/web/`, so the 607 path-skip rarely fires.

**Other projects (from the template, not from runs).** `templates/deploy-cloudrun.yml` only records `checks-light-<tree>`. It has no `checks-ok-<tree>` record and no reuse on `push` to main (lines 118-135, `check` before `production` at `:334`). A full pass on the PR is run again on main after merge, which is the "tests before merge and again after merge" the owner described. It also has no docs-only skip in `check` beyond `changes`.

Not seen in this repo: the "around ten minutes each" figure. Full checks here are 4.2 to 5.5 min (up to 5.5 with queueing). See Could not confirm.

Confidence: confirmed (for causes 1 to 4 in this repo's own pipeline; likely for cause 5's share and for the other-projects claim)

## Could not confirm

- **"About ten minutes".** No run in the sample is that long. It could be an app built from the template, or an older run. Check: `scripts/diag-logs.sh github runs` for an app repo, or list its `check` job durations.
- **Why `refresh` or the batch merged main in a given case** (no overlap, or a conflict that GitHub reported and then cleared). The OpenPocket server log was not read (no Cloud Run access in this run). Check: `scripts/diag-logs.sh cloudrun logs --service viber --since 12h` for lines near 10:24 and 10:31.
- **Agent session cost.** The agent's own typecheck/test/build before its last commit (CLAUDE.md) and the `Sync with main before Ready` re-checks (`openpocket.yml:832`, `:917`) run on the machine or on GitHub. No GitHub agent runs after 26 Nov, so not measured. Check: the runner's run log, or `openpocket.yml` run lengths on a project that still uses GitHub for coding.
- **Real billing.** Billed minutes are the job duration rounded up per job, not the GitHub billing report. Check: the Actions usage report (`scripts/actions-usage.mjs`).
- **#622's prod failure** (test failed at 87 s on the prod push while its PR check at 10:45 also failed). Not traced; it may have been forced.
- **Whether `refs/pull/N/merge` tree equals the main tree after a merge commit in every case.** The hits (5 of 8 prod pushes) say yes when main did not move. A direct check: compare `HEAD^{tree}` in the PR run with the one in the prod push.

## Suggested fixes

1. Fold `changes` and `visual` into `check` (size: small, risk: low, kind: workflow): make them first steps of the existing job (or one shared gate job) so a PR event pays one job minute, not three. Saves about 130 of 453 min (about 30%).
2. Do not merge main into a task branch unless GitHub says it conflicts (size: medium, risk: medium, kind: workflow): drop the `staleOverlap` update in `refresh` and the update before staging or batch for clean merges, since `refs/pull/N/merge` already tests branch plus main. Saves up to about 130 min (about 30%) and most of the daisy-chain reruns.
3. No preview and no full check for a merge-main-only head (size: medium, risk: low, kind: workflow): key `preview-built-` and the check reuse on the branch's own diff, so a head whose own changes did not change reuses the last preview and light pass. Saves about 40 to 70 min (about 10 to 15%) even if fix 2 is not done.
4. Do not merge in the same moment as a branch update (size: small, risk: low, kind: workflow): in `processBatch`, after `syncWithMain` returns `updated`, wait for the new head's check, or skip the update when it is clean. Avoids the cancelled PR run plus the full push check (about 8 min on #618).
5. Reuse typecheck and build from `checks-light-<tree>` on the prod push (size: small, risk: low, kind: workflow): apply the `rest` path to `push` too. Saves about 45 s per prod push.
6. Add `checks-ok-<tree>` record and reuse to `templates/deploy-cloudrun.yml` (size: medium, risk: low, kind: workflow): lets other projects skip the full run on main when the PR tested the same tree. Saves one full suite per task for every template app.
7. Narrow `ui:check` and the preview rule (size: medium, risk: medium, kind: workflow): only `*.tsx`, `*.css`, pages and styles trigger them, not `apps/web/**/*.test.ts` or logic files. Saves about 130 s a check and a preview on non-visual web changes.
8. Set one label and one push per round (size: small, risk: low, kind: workflow): the `labeled`/`unlabeled` events start extra runs that are cancelled or skipped (#613 had 5 runs in one minute). Cancelled runs cost 19 min in the sample.
9. Split `ui:check` from `npm test` into parallel jobs (size: small, risk: low, kind: workflow): the same minutes, but about 2 min less wall-clock per full check, which shortens the daisy chain.
10. Skip `preview-cleanup` when no preview was ever built (size: small, risk: low, kind: workflow): about 11 min in the sample.

## Ruled out

- **The existing reuse is broken.** It works: `checks-ok-<tree>` made 5 of 8 prod pushes finish their check in 7 to 26 s. The misses are explained by a light last run (#619) and by the batch race (#618).
- **Docs-only skip.** The `changes` job and the `docs` branch in `check` skip docs-only PRs. No docs-only run did a real check in the sample.
- **Starter template check.** It is skipped when `templates/starter` did not change; it did not show as a step over 3 s in any full check I sampled.
- **`npm ci` and setup cost.** 3 to 5 s with the npm cache. Chromium and fonts come from cache.
- **Previews for non-visual tasks in general.** `visual` skips docs, tests and `.github` (36 of 100 runs skipped); the waste there is the wide `apps/web/*` rule (cause 5), not previews of backend-only tasks.
- **Push runs on `feat/**`.** `branches-ignore` already stops the duplicate push run for feature branches.
- **Prod deploy job.** About 2 min, once per batch, built with a layer cache; nothing to cut.
