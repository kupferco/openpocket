# Plan: Move Viber into OpenPocket

- Task: #650
- Title: Move Viber into OpenPocket
- Date: 2026-11-29
- Link: https://<your-instance>/?task=650

Planning only. No code, settings, workflows, repos or secrets were changed to write this.

## Summary

Recommendation: **a fresh-history copy of Viber's `main` into a freshly created public `kupferco/openpocket`, after a scrub, then a quiet cut-over of the same running Cloud Run service to deploy from the new repo, then archive the old repo privately.** Nothing about the running OpenPocket Cloud moves: the database (Neon), the Cloud Run services, their URL, the Secret Manager secrets, the GitHub App and the app repos' secrets all stay as they are. Only three things change: *which repo builds and deploys the service*, *which repo the "Viber" project row points at*, and *where Claude reads code, PRs and Actions*.

Why this one: Viber's history, branches, PR bodies and 644 brief-quoting bot commits cannot be made public safely (see 649), and a rename or history rewrite makes all of that public at once. A fresh copy publishes only code, and the public repo has almost nothing to lose (17 commits, docs only, no forks, stars, issues or PRs).

## Sources read

- `docs/openpocket/plan.md` and `docs/openpocket/tasks.md` (older release plan: private mirror, Vercel + Neon port, tasks T1 to T57).
- `docs/diagnoses/649-secret-scan-before-going-public/findings.md` (on branch `feat/secret-scan-before-going-public`, PR #357, not yet on `main`).
- `CLAUDE.md`, `.github/workflows/deploy.yml` and `openpocket.yml`, `openpocket.config.json`, `overlay/`, `apps/api/src/config.ts`.
- Other open plans: `docs/plans/*/plan.md` on `main` and the plan branches (#591, #645, #369, #554, #455, #509). Only `docs/plans/481-openpocket-cloud-signup-and-guides/plan.md` and the older release plan touch this (see section 8).
- Read-only GitHub look at `kupferco/viber` and `kupferco/openpocket` (file list, commit authors, workflows, PR count). I could not read repo secrets, variables, environments, webhooks (token lacks `admin:repo_hook`) or the Cloud Run setup: those are marked "check" below.

## 1. What differs today, and what must carry over

| | `kupferco/viber` (private, 1798 commits, 81 `origin/feat/*` branches, 15 open PRs) | `kupferco/openpocket` (public, MIT) |
|---|---|---|
| Content | The whole product: `apps/api`, `apps/web`, `apps/agent`, `templates/`, `scripts/`, `Dockerfile`, `docs/` (guides, plans, diagnoses, screenshots), `overlay/`, 682 tracked files | 17 files: `README.md` ("early days, nothing built"), `LICENSE`, `CONTRIBUTING.md`, `CLAUDE.md`, `.gitleaks.toml`, `.pre-commit-config.yaml`, `docs/`, `site/`, workflows `gitleaks.yml` and an old `viber.yml` |
| History | Personal emails as authors, other projects' ids, brief-quoting bot commits | 17 commits: 6 by `claude[bot]`, 5 by the GitHub no-reply address, **6 by a studio email** (already public) |
| Role | Source of the running OpenPocket Cloud. `deploy.yml` builds and deploys the Cloud Run services, gated by repo variables (`GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCP_PROJECT`, `GCP_REGION`, `SERVICE_PREFIX`, `TUNNEL_DOMAIN`, ...) and the environments `production`, `staging`, `viber-staging` | Nothing runs from it |
| Also is | An onboarded project of itself: the "Viber" project (`VIB-n`, task numbers up to 650) in OpenPocket's own database | Not a project |

Must carry over (all of it is **code or docs**, none of it is data):

1. Source on `main`: apps, templates, scripts, `Dockerfile`, `docs/guides` (the Dockerfile copies it), `docs/*.md` still true, `docs/plans/*` and `docs/diagnoses/*` (decision: keep, see Q3).
2. Workflows: `deploy.yml` (parameterised by variables, so a fork self-skips), `openpocket.yml` (the coding workflow; every onboarded app gets a copy through re-sync, so its text matters), `.github/actions/report` (legacy, apps still use it).
3. CI extras the public repo already has and Viber lacks: `.gitleaks.toml`, `.pre-commit-config.yaml`, `CONTRIBUTING.md`, `LICENSE`, `SECURITY.md` (planned in T45).
4. Repo-side configuration that is **not** in git and must be recreated: Actions variables and secrets, the three environments and their reviewers, branch protection on `main`, the GCP workload-identity binding for the new repo name, the GitHub App's and the fine-grained token's access to the new repo, the repo webhook (OpenPocket recreates it, see section 4).
5. Not carried: history, branches, PR and Actions history, briefs, `task_rounds` text (all stay in the database or in the archived repo).

Nothing in the **database** moves. The database is shared: OpenPocket Cloud already is the "Viber" project's owner, so "move over tasks and settings" reduces to updating one project row and a handful of task rows (section 4).

## 2. Options

| | A. Fresh-history copy into `kupferco/openpocket` (recommended) | B. Rewrite Viber's history and make it public | C. Rename Viber to `openpocket` (and make it public) |
|---|---|---|---|
| Scrub | Code only, one pass before the copy | `git filter-repo` over 957+ commits, emails mapped, 232 branches deleted | None possible: history, branches, PR bodies, Actions logs, hidden `refs/pull/*` all become public |
| What leaks | Only the tree | PR bodies, comments and Actions logs (not rewritable), hidden PR refs, cached SHAs | Everything 649 lists, plus every brief and plan discussion |
| Hashes and PRs | New repo, PR numbers restart at 1; old PRs stay in the archived repo | Every hash changes; the 15 open PRs break; the repo would have to be recreated anyway to drop PR refs | Kept, including secrets, variables, environments, App installation and the WIF binding (repo id unchanged) |
| Effort and risk | Low to medium; one-time repo setup | High: easy to miss something, irreversible once public | Lowest effort, **highest exposure**; not acceptable with the 649 findings |
| Reversible | Yes until the old repo is deleted | No | No once public |

The only advantage of C is that GitHub-side settings survive. A recovers that cheaply, because onboarding and `npm run deploy:ci-setup` already write variables, secrets and the WIF binding (section 3). B is what 649 rated "large, high risk" and the older plan already rejected (`plan.md` section 13: "never `filter-repo` the old repo").

A middle path that I do **not** recommend: rename Viber to `openpocket` and keep it **private**. It keeps history and settings and fixes naming, but does not make the repo readable to Claude's GitHub connector (the stated blocker) and does not make the product open source in practice.

## 3. How things move, with least downtime

The principle: **the live service never stops, and its address never changes.** Cloud Run keeps serving the current revision while the new repo builds and deploys the next one into the same services. The risky step is the first production deploy from the new repo, which is a normal Cloud Run revision swap that can be rolled back by routing traffic to the previous revision.

| Piece | What happens | Downtime |
|---|---|---|
| **Cloud Run services** (`<prefix>`, `-staging`, previews) | Unchanged names and URL (`servicePrefix` stays `viber`, a deliberate decision in `CLAUDE.md`). The new repo's `deploy.yml` deploys into them. The image tag uses `github.event.repository.name`, so images land under a new name in Artifact Registry; that is harmless. | None |
| **GCP access** | The workload-identity pool trusts a repo by name. Add `kupferco/openpocket` to the deployer's binding with `npm run deploy:ci-setup` (check what it does for an existing project) and set the same repo variables on the new repo. Remove the old repo's binding at retirement. | None |
| **Two repos deploying one service** | The real hazard. `deploy.yml` self-skips without the `GCP_*` variables, so: set variables on the new repo only when ready, and empty them on the old repo at the same moment. Nothing else needs to be done to stop the old pipeline. | None |
| **Database (Neon)** | Not touched. Schema is additive and applied on start. | None |
| **Secrets** | Runtime secrets live in Secret Manager and are mounted by the Cloud Run service, not by the repo: unchanged, **no rotation needed** (649: no live secret was exposed). Repo Actions secrets for the new repo (`OPENPOCKET_URL`, `OPENPOCKET_HOOK_SECRET`, `OPENPOCKET_PUSH_TOKEN`, the Claude OAuth token) are written by onboarding's re-sync of the self project from the instance's own env. Optionally rotate `MCP_SECRET`, `HOOK_SECRET` and the ntfy topic (649 suggestion 9); doing it at the same time would also need the connector and every app re-synced, so do it separately, later. | None |
| **GitHub App** | Webhook URL, callback and setup URL point at the Cloud Run URL: unchanged. Only its repository access matters: check it is "all repositories" or add the new repo. | None |
| **Repo webhook** (#612) | Each project gets its own webhook, created by onboarding and repaired by the `project contracts` sweep. After the project row points at the new repo, `check_project_contract` creates it. The old one is removed when the old repo is archived. | Seconds, covered by the 1-minute sweep |
| **Fine-grained PAT** (`GITHUB_TOKEN`) | The standing one-manual-step rule applies: tick the new repo on the token, otherwise OpenPocket cannot write to it. | None, if done before the flip |
| **The "Viber" project row** | One `UPDATE` through a proper function: `repo_owner`/`repo_name` to the new repo, `workflow` and contract values re-read. Keeps `VIB` code, task numbers, settings, approvals and history. | Seconds |
| **Open PRs and in-flight tasks** | Drain first: merge or close the 15 open PRs (list in Q6) and let nothing run. A task that cannot finish is **recreated** from its brief in the new repo, not moved (a branch has no shared history with the new repo, so a PR cannot be re-pointed). Done tasks keep their old PR links, which keep working while the archived repo exists for the owner. | A quiet period of about an hour with no new tasks |
| **Local machines** (agent mirror, preview host) | They clone per repo (`~/.openpocket/mirrors/<owner>/<repo>.git`, work and preview folders keyed by repo). The new repo gets new clones by itself; the old ones can be deleted. The `OPENPOCKET_PREVIEW_HOST` variable and `.openpocket/dev.sh` come with the copy. | None |
| **Apps that report through the legacy action** `kupferco/viber/.github/actions/report` | The action has to stay reachable: a private repo needs "Accessible from repositories owned by the user" under Actions settings, and **an archived repo still works**. Re-sync lists these apps as Checklist lines; move them to the inline curl step, or to the new repo's action, then remove the old setting. Do this before deleting the old repo. | None |
| **Claude connector** (MCP) | Points at the service URL: unchanged. The *separate* GitHub connector must be given the new public repo (that is the whole point). | None |

How OpenPocket Cloud keeps working during the swap: it is the same Cloud Run service throughout; the cut-over is one deploy of the same code from a different repo. Verify first on `viber-staging` (a non-`main` branch push of the new repo deploys there and creates a real preview service), then on `main`.

## 4. The cut-over inside OpenPocket (the one build the app needs)

A small admin function **"move this project to another repository"** (`scope.projects`, MCP tool, REST, web button on the project modal, owner/admin only, confirm required):

1. Checks the target: installation and token can read it, the setup marker or workflow file exists (re-sync writes it), the target is not already a project of the same org.
2. Refuses while any task of the project is running, queued, in `prod_queued`, `merged` but not Live, or `awaiting`. (The drain is therefore enforced, not just agreed.)
3. Updates `projects.repo_owner/repo_name`; adds the old repo name to a new `projects.previous_repos` list so old PR URLs and `Viber #n` titles keep resolving in History; leaves `tasks.pr_url` as written.
4. Runs onboarding re-sync (workflow, CLAUDE.md block, secrets) and the contract check on the new repo, and writes one History line.
5. The old repo's webhook is removed (best effort) and listed as a Checklist line if it could not be.

It is reusable later for any project whose owner renames or moves a repo, which is why it is worth a task and not a one-off SQL statement. Settings, approval policies, autopilot choices and runner/machine rows hang on the project id, so they follow without work.

## 5. The scrub list from 649, and what must happen before the copy

The fresh repo already drops: the personal emails as authors (about 320 + 67 commits), the other project's identifiers and customer names (history only), the owner's GCP project id in 10 old commits, the 644 brief-quoting commit messages, 232 branches and the hidden PR refs. What remains is the **tree**. Do these in Viber, as tasks, **before** the copy:

| # (649) | Item | Action before the copy |
|---|---|---|
| D2, suggestion 6 | `docs/openpocket/plan.md` and `tasks.md` spell out private identifiers and the owner's emails as a clean-up list | Rewrite as a short public roadmap (or drop the two files and keep the strategy privately); no names, no emails, no ids |
| D3, suggestion 7 | Owner defaults in `.env.example`, `apps/api/src/config.ts`, `scripts/deploy.sh` (personal email, sender) | Empty or required values; `NOTIFY_EMAIL` and `NOTIFY_FROM` off unless set; `scrub.test.ts` extended to fail on them |
| D4 | The owner's GCP project the owner's GCP project id and Cloud Run host the instance's Cloud Run host (about 14 places in the tree, including plan and diagnosis headers) | Placeholders in code and docs; the `Link:` header in plans and diagnoses uses the instance URL, so change the header rule to a relative `?task=n` or `PUBLIC_URL` (the plan format is in OpenPocket's own brief template: ask in Q3) |
| D5 | The owner's first name on about 151 lines, owner rules in `CLAUDE.md` | `ownerName` setting (default "the owner"); personal rules only in `overlay/CLAUDE.private.md`, which stays git-ignored in the copy; check `CLAUDE.md` for any remaining personal rule |
| D6, suggestion 2 | 62 unchecked screenshots in `docs/screenshots/` | Do not copy. `npm run ui:check` regenerates them from seeded fake data in the new repo; look at the generated set once before publishing |
| A (scanner) | Two fake values: `ENCRYPTION_KEY` test value in `apps/api/package.json`, `sk-ant-api03-whatever` in `firstrun.test.ts` | Allowlist in `.gitleaks.toml` (already present in the public repo) with a comment; do not rotate |
| Suggestion 8 | No scanner in CI | `gitleaks.yml` and the pre-commit hook from the public repo into the copy; fails the build on anything new |
| 649 "could not confirm" | PR bodies, issues, Actions logs; real `ENCRYPTION_KEY` never set from the test value; hidden PR refs | One manual pass: `trufflehog github --include-prs` or a read of recent PR text; confirm the production `ENCRYPTION_KEY` in Secret Manager is not the 2-character test value. These do not block the copy (they are not copied), but do block deleting the old repo and any reuse of its content |
| D7 | `claude[bot]` commit messages quote task briefs | Gone with the history. **Going forward** the same would repeat in the public repo, so change the workflow text so commit subjects and bodies state what changed, never the brief (workflow task) |

One new finding that 649 could not have: once the "Viber" project points at a **public** repo, everything OpenPocket writes there is public: PR descriptions, `docs/plans/*` and `docs/diagnoses/*` (these contain the owner's business reasoning and live URLs), commit messages, Actions logs and comments. See Q3.

## 6. Migration steps, order and risk

Phase 0, decisions (owner): answer the open questions.

Phase 1, prepare in Viber (tasks 1 to 3 below; about 2 days of runs). No downtime, no repo changes. Includes the 649 clean-ups and the move function.

Phase 2, make the new repo ready (owner, about 1 hour), while Viber keeps running:
1. Create the target (Q2): public `kupferco/openpocket`, empty, MIT, default branch `main`.
2. Tick it on the fine-grained token; add it to the GitHub App's repositories; add it to the GitHub connector for Claude.
3. Run the export script (task 3): `git archive` of Viber's `main`, minus `overlay/CLAUDE.private.md`, minus `docs/screenshots/`, one commit with the GitHub no-reply identity (the same address the public repo already uses), push.
4. Run gitleaks and trufflehog on a clean clone; check the term guard (`scrub.test.ts`) passes in the new repo's CI.
5. Set the repo variables and environments from the old repo (copy list in the runbook), branch protection, but **leave the `GCP_*` variables empty** so nothing deploys yet.

Phase 3, rehearse (no production effect): set the `GCP_*` variables on the new repo and push a throwaway branch: it deploys a preview to `viber-staging` through the new workload-identity binding. Open it, run the runbook's checks (`cutover:check`).

Phase 4, the cut-over (owner, quiet period, about 1 hour):
1. Stop new tasks; wait until no task is running, queued, merged-not-live or awaiting (the move function enforces it). Merge or close the open PRs first.
2. Empty the `GCP_*` variables on the **old** repo.
3. Merge the last Viber commit, push the same tree to the new repo `main` (nothing new should differ from the export), deploy to production with the normal gated environment approval. The same URL serves a new revision.
4. Run "move project to another repository" for the Viber project; run `check_project_contract`; re-sync.
5. Start a tiny docs task in the new repo and take it to Live (the proof that run, PR, preview, merge and deploy report all work from the new repo). Ask Claude, through the GitHub connector, to read the repo, a PR and the Actions run.

Phase 5, run on it, then stop working in Viber (section 7).

**What must be true before stopping work in Viber:** (a) a real task has gone to Live from the new repo through the production gate; (b) `check_project_contract` is green and the repo webhook shows deliveries; (c) re-sync reports no app still on the legacy action (or the old repo's action access is kept on purpose); (d) the Claude GitHub connector reads the new repo, its PRs and Actions; (e) no open PR, no task in flight on the old repo; (f) the scrub guards and gitleaks pass in the new repo's CI; (g) a rollback was rehearsed (re-fill the old repo's `GCP_*` variables and deploy, or route Cloud Run traffic to the previous revision).

| Risk | Effect | Handling |
|---|---|---|
| Both repos deploy | Races on one service | Variables emptied on old repo first; checklist line in runbook |
| First production deploy from the new repo fails (WIF, variable, environment) | Old revision keeps serving | Rehearsal in phase 3; rollback is routing traffic to the previous revision |
| Token or App cannot see the new repo | OpenPocket cannot write to it after the flip | `cutover:check` reads access before the flip; the move function refuses |
| Briefs and plans become public | Business reasoning visible | Q3, workflow rule for commit text, a short note in the README |
| Apps still on the legacy report action | Previews and deploy reports from those apps stop reporting | Re-sync Checklist lines; keep the old repo's Actions-access setting until clear |
| Something private is found in the copy afterwards | Cannot be unpublished (forks, caches) | The two scanners on a clean clone before the push; screenshots regenerated and looked at; repo can stay private (empty or not yet public) until checked: **create the new repo private, make it public as the last step of phase 2** |
| Task refs and old PR links | Old `VIB-n` / PR numbers repeat in new repo | `previous_repos` list; PR numbers restart but tasks are identified by task id |

## 7. The old Viber repo afterwards

Recommended: rename it to `kupferco/viber-archive`, keep it **private**, archive it (read-only). It is the store for briefs, PR discussion and Actions history. Keep it for 90 days, then decide to delete (not before the legacy report action is gone from all apps, and the 649 outside-git checks are done). After the cut-over:
- remove its repo webhook, secrets and variables, its WIF binding and its environments' reviewers; revoke any token that names it;
- leave a README pointer: "moved to `kupferco/openpocket`";
- delete the local mirrors and work folders for it on the owner's machines.

Do not delete or rename it **before** phase 4 is verified; renaming first would also rename the old repo's links that live apps still use.

Cleanups that follow (task 5): delete the legacy names layer (`apps/api/src/legacy.ts`, the planned D2 step) after a quiet release; mark `docs/openpocket/plan.md` T42 to T51 as superseded; update `CLAUDE.md` where it says Viber is the old repo.

## 8. Fit with other plans

- **`docs/openpocket/plan.md` and `tasks.md` contradict this plan.** They assume a private mirror (`openpocket-private`, T42 and T43 `publish.sh`/sync-down), Vercel + Neon as OpenPocket's own host (T38 to T40), and a retirement of Viber as step D1. This plan keeps one repo, keeps Cloud Run as the host and does not run a mirror. The owner's context (OpenPocket Cloud first, self-hosting means forks, other deploy targets later) matches this plan. Raised as Q7.
- **`docs/plans/481-openpocket-cloud-signup-and-guides/plan.md`** already says the hosted code runs on Cloud Run and supersedes T52 and T54; consistent. It does not mention where the code lives, so nothing there changes.
- **Open task PRs (#300 landing page and legal pages; the landing page now lives in `site/`, Root Directory `site`, OP #670, #345, #346, #351 train with features, #353, #355, #356, #357)** all land in the old repo. They must be merged or closed in the drain; none of the open plans depends on the repo name.
- **#591 (how Viber reads GitHub)** is read-only analysis about timing; unaffected.
- **Roadmap "other deploy targets"** (`docs/roadmap.md`): the copy keeps `Dockerfile`, `scripts/deploy.sh` and `deploy.yml` as the Cloud Run target, parameterised; a Vercel or other target later is a new task. Not decided here.

## 9. Suggested build tasks

Five, in order. The move function and the scrub are separate because the scrub must be merged before the copy and the function must be live before the flip. No suggested task mixes workflow and visual changes.

## Open questions
### Q1. May we publish by a fresh-history copy of Viber's latest `main`, rather than rewriting Viber's history or renaming it?
Context: this is the central choice; the fresh copy drops personal emails, other projects' ids, branches and brief-quoting commits without any filtering, and a rename or rewrite publishes or risks them.
Assumed: Yes, fresh copy (option A); no rename and no history rewrite.
Type: technical
Answer: Yes, fresh copy (option A); no rename and no history rewrite.

### Q2. May we delete and re-create the existing public `kupferco/openpocket` (17 docs-only commits, 6 with a studio email) instead of pushing on top of it?
Context: it has no forks, stars, issues or PRs; re-creating removes the old commits and the old `viber.yml`, and the copy starts from one commit with the GitHub no-reply identity. Pushing on top would keep the studio email in history. The email is already public, so this only stops it spreading.
Assumed: Yes. Create it private first, make it public as the last step of phase 2 after the scans pass.
Type: business
Answer: Yes, delete and re-create kupferco/openpocket, private first, public as the last step after the scans pass. But first check whether the repo holds the landing page (or anything else the owner uses) and copy it into the new repo before deleting.

### Q3. Is it acceptable that every future task brief, PR description, plan and diagnosis of the OpenPocket project becomes public?
Context: once the project points at a public repo these are public by default, and `docs/plans/` and `docs/diagnoses/` contain business reasoning and the instance URL in their headers. Options: accept and write briefs for a public audience; keep sensitive planning in tasks that do not commit to the repo; or move plans and diagnoses to a private notes repo.
Assumed: Accept it, with two rules: commit messages state the change and never quote the brief, and the plan header's `Link:` stays as the brief requires today (it is the instance URL, already shown to anyone who uses it).
Type: business
Answer: Accept it, for OpenPocket's own repo only; other projects OpenPocket hosts are not affected. Commit messages state the change and never quote the brief; the plan header's Link stays as the brief requires today.

### Q4. Should the Cloud Run service names and URL (prefix `viber`) stay unchanged for now?
Context: renaming them changes the URL, which means re-syncing every app (their `OPENPOCKET_URL` secret), the GitHub App URLs, the OAuth allow-list and the Claude connector; the older plan ties a rename to buying a domain.
Assumed: Yes, keep. Rename together with the custom domain (`PUBLIC_URL`) as a separate later decision.
Type: business
Answer: Yes, keep the Cloud Run service names and URL (prefix viber) unchanged for now. Rename together with the custom domain as a separate later decision.

### Q5. What happens to the old repo: rename to `viber-archive`, private, archived, delete after 90 days?
Context: it holds every brief, PR discussion and Actions log; those must not become public, and live apps may still use its legacy report action.
Assumed: Yes, as written; no deletion until the legacy report action is gone from all apps and the outside-git secret checks are done.
Type: business
Answer: Rename the old repo to viber-archive, make it private and archive it, and leave it archived forever; no deletion planned.

### Q6. May the 15 open PRs be merged or closed before the cut-over, with anything unfinished re-created as a new task in the new repo?
Context: a branch cannot be moved to a repo with new history; the move function also refuses while tasks are in flight. Open now: #300, #328, #330, #338, #341, #343, #345, #346, #349, #350, #351, #353, #355, #356, #357 (this plan's own PR will be one more).
Assumed: Yes; merge the ones that are ready, close the rest and re-create the ones you still want.
Type: business
Answer: Yes. Merge the ones that are ready, close the rest, and re-create the ones still wanted as new tasks in the new repo.

### Q7. May this plan supersede the older release plan's private mirror and Vercel steps (`docs/openpocket/plan.md` section 14 and tasks T38 to T44, T50, T51)?
Context: that plan has `openpocket-private`, a `publish.sh` mirror and a Vercel + Neon port of OpenPocket itself; this plan has one repo and keeps Cloud Run. Nothing silently diverges: I am asking.
Assumed: Yes. Mark those tasks superseded; keep Vercel and others as future deploy targets on the roadmap.
Type: business
Answer: Yes, this plan supersedes the older release plan's private mirror steps (section 14 and tasks T38 to T44, T50, T51). But the Vercel steps are NOT dropped: OpenPocket itself should end up running on Vercel. Running on Google Cloud is only temporary; moving everything to Vercel stays on the roadmap as a planned later step.

### Q8. May the 62 screenshots be left behind and regenerated in the new repo?
Context: they come from seeded data but nobody has looked at them; regenerating means a reviewed set of about 20 and nothing old.
Assumed: Yes, regenerate and look at them once before the repo goes public.
Type: business
Answer: Yes, leave the 62 screenshots behind. Going forward, screenshots should not be stored in the repo at all; keep them outside it (for example cloud storage). Regenerating them in the new repo is not wanted.

### Q9. Should the project code `VIB` (task refs `VIB-12`) change to something like `OP`?
Context: "one name" suggests yes, but changing the code makes every old reference in History, PRs and notes stop matching.
Assumed: Keep `VIB` for existing tasks for now; allow a new code later with the old one kept as an alias.
Type: business
Answer: Switch to the new code OP at the cut-over, with no VIB alias and no alias checks in the code. Old VIB tasks stay behind in the archived Viber repo. Do not keep legacy code for a couple of days of overlap.

### Q10. When should the cut-over happen, and may it run on a quiet day with about an hour of "no new tasks"?
Context: phase 4 needs no task running and the owner at the keyboard for the production approval and the connector checks.
Assumed: The first quiet day after tasks 1 and 2 are live; you do phases 2 to 4 in one sitting.
Type: business
Answer: Yes, as soon as possible, as soon as the first two build tasks of the plan are live. No need to wait for a quiet day: the owner is the only user, and he wants to share OpenPocket with people soon. About an hour of no new tasks during the cut-over is fine.

### Q11. Is there an interim way to let Claude read the current private Viber repo (for example adding it to the GitHub connector) while the move happens?
Context: the stated blocker is that Claude cannot read the private repo through the connector. If that is a setting and not a platform limit, it would remove the urgency; the plan does not depend on it.
Assumed: No interim; do the move.
Type: technical
Answer: No interim access; just do the move as fast as possible.

## Suggested tasks
1. Scrub for going public: replace the owner's defaults, ids, first name and instance host in code and docs, rewrite or drop the two old release-plan docs, extend the term guard (`scrub.test.ts`), allowlist the two fake test values, add README sections "Run your own" and "Where this came from", and make `ui:check` the only source of screenshots (review kind; no `.github/` files).
2. Move a project to another repository: admin function, REST, MCP tool and a button in the project modal, with the in-flight refusal, `previous_repos`, re-sync, contract check, History line and tests (code, plus one small web change in the same task is fine; this one has no workflow files).
3. Fresh-copy export and public CI (workflow kind): `scripts/export-fresh.sh` (`git archive`, minus overlay and screenshots, single commit with the no-reply identity), `gitleaks.yml` and the pre-commit hook from the public repo, `scripts/cutover-check.mjs` (variables, environments, WIF binding, App and token access, webhook, connector), a runbook `docs/move-to-openpocket.md` with the phase 2 to 5 steps and rollback, and the `openpocket.yml` text change so commit messages never quote the brief (after 1).
4. Cut-over support for the owner: the checklist items that must run by hand (create repo, visibility, settings, the move, the first task), listed as Todo/Step lines in this task's pull request and kept as a checklist task, no code (after 2 and 3).
5. After the move: remove `legacy.ts` and the old names after one quiet release, mark T38 to T51 of the older plan superseded, update `CLAUDE.md` and the roadmap, delete local mirrors (after 4, and only after the "stop work in Viber" conditions hold).
