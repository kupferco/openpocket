# Faster, cheaper task runs (OP #479)

Done in two parts.

**1. Dependency caches.** The task workflow (`openpocket.yml`, written by `onboard.ts`) caches `~/.npm` and
`~/.cache/pip` with `actions/cache`, keyed on lockfiles / requirements / pyproject, with a prefix fallback. A miss
only costs the download. App pipelines (`deploy-cloudrun.yml`) already use `setup-node` `cache: npm`.

**2. In-between and final rounds.** A follow-up on an open PR is an *in-between* round: OpenPocket puts the label
`op-light` on the PR before the run pushes (`roundmode.ts`, `service.runFollowups`). The pipeline
(`deploy.yml`, `templates/deploy-cloudrun.yml`) then runs typecheck, the tests that belong to the changed files
(plus the repo-wide guard tests) and the build; no browser layout check, no preview, and the pass is not recorded
as a full check. The first round and every round without the label are *final*: full suite and preview as before.
- The round becomes final when the owner approves, marks ready, deploys to staging or prod, or taps "Run full check
  and preview" (MCP `run_full_check`, `POST /tasks/:id/full-check`). OpenPocket removes the label; the pipeline
  re-runs on the `unlabeled` event with everything on.
- Gate: `readyToDeploy` (staging, prod, put on staging) refuses while the last round was in-between, even when forced.
  The first attempt only removes the label and says the full check is running; the existing check-state rules then
  decide on the next attempt. Pushes to main/staging are never light.
- Every failure falls back to full: no label (API error, preview env) means the full check and preview.
- The task card shows "In-between round" or "Final round" (`tasks.round_mode`) and the button.
- Not done: the agent declaring a task ready on its own (the owner's actions end the round).

Expected saving per in-between round: the full test suite (about 2-4 min here) and, for visual changes, the
browser layout check and preview deploy (about 5-10 min), so roughly 5-12 minutes of Actions time per round.
These are estimates from the pipeline steps, not measured runs.

- **R5, the throwaway Postgres starts only for the browser step.** The `services:` block on `check` is gone; a step starts
  `postgres:16` with `docker run` and waits up to 60 s for `pg_isready` just before `ui:check`. If it does not come up the step fails,
  so the check fails (never a silent skip). Checks that skip the browser step no longer start a database (about 10 to 20 s each).
  Caches are as before; no build-output cache (not profiled), and the Docker `mode=max` cache entry is the one to watch against the 10 GB limit.
- **R6, `sync-staging` folded into `deploy`.** Two last steps of the `deploy` job (checkout with the push token, merge main into
  staging) replace the separate job: one runner start less per prod deploy. They run only after the deploy steps succeeded, on `main`,
  and not when `OPENPOCKET_STAGING_SYNC` is `off`. They are `continue-on-error`: a main/staging clash shows as a red annotation
  ("Staging is NOT up to date with prod") but does not fail the run, because prod's Live state is read from this run's conclusion and
  prod did deploy. Before, a clash failed the separate job and so the run; the visible cost is that a clash no longer turns the run red,
  and the Staging status in OpenPocket (`stagingsync.ts`, compare against main) is where "behind" shows up.

Not done, on purpose:
- R4.3 (no preview for repo-only PRs) is covered by the `visual` job and #534. R7 and
  the `templates/deploy-cloudrun.yml` copy of the R4 filters reach apps later.
- **Not run before merge:** the new `deploy.yml` steps (Postgres start, folded sync) only run on GitHub. Locally they are checked for
  valid YAML and by the repo guard tests (`stagingsync.test.ts`, `smartchecks.test.ts`, `previewrule.test.ts`, `livecheck.test.ts`).
  The first PR check and the first prod deploy after merge are the real test; the verdict step still fails closed (`verified` is true only
  after a recorded pass, a docs-only PR or a successful check).
- A replay test over real run history needs GitHub access; not run here, and nothing was measured after the change.

## Test names in the log and the affected-tests selector (plan #633, part 1)

- `scripts/test-reporter.mjs` runs next to the spec reporter in every `npm test`. At the end it prints one `FAIL <file> > <test>: <message> (<file>:<line>)` line per failure (the last lines of the log, which `knownCause` turns into "The test … in … failed"), writes the list to `$GITHUB_STEP_SUMMARY`, and adds `::error` annotations on GitHub. `OPENPOCKET_TEST_RESULT=<file>` stores `{tests, passed, failed, seconds, failures}` as the input for the task flow efficiency score (#423).
- `scripts/affected-tests.mjs` (`npm run tests:affected -- --files a.ts b.ts`, or `--base origin/main`, `--json`) maps changed files to the tests that import them (transitively) or name them as a literal path. The guard tests in `scripts/always-run-tests.mjs` always run; `affected-tests.test.mjs` fails when a test that scans files is missing there. Unknown means the full suite (lockfiles, `package.json`, tsconfig, a deleted code file, an error). A batch of tasks passes one `--files` group each and gets the union. Not wired into the workflows yet (parts 2 and 3).
