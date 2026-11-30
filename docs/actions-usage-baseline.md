# GitHub Actions usage baseline

Not measured yet. Run (needs a token with Actions read on the repos):

    GITHUB_TOKEN=... npm run actions:usage -- --owner <login> --days 30 --budget 60 --billing

This overwrites this file with the per-repo and per-workflow table. See `scripts/actions-usage.mjs` (plan #366, step D1).

## D2 CI savings (plan #366, #410)

Before/after numbers need a token, so they are not recorded yet. After this merges and a week of runs, run the command above again and compare the per-workflow table with this one.

What D2 changed (the rules from the plan):

- **R1 reuse by tree.** `deploy.yml`'s check job records `checks-ok-<git tree>` as an artifact after a pass (14 days, only for this repository's own runs). Any later run on the same tree (a re-run, a merge to main with the same tree) finds it and skips the checks.
- **R2 no-change runs push nothing.** `openpocket.yml` does not push when the run ends on the same tree it started from, so no checks or preview run.
- **R3 fail closed.** The deploy job needs `check.outputs.verified == 'true'`: the tree has a recorded pass, its checks just passed, or the PR is docs-only. Anything else does not deploy.
- **R4/R6 paths.** A PR that changes only docs, notes or plans skips the checks (the job still reports) and, as before, the preview.
- **R5/R9 caching.** Already in place: npm cache, Playwright, fonts (#393), Docker layers.
- **Budget.** The $60 monthly Actions budget line and the 50/80/95% warnings already exist (`actionsbilling.ts`, `usagelimits.ts`).
