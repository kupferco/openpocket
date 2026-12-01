# Runbook: move the project to a fresh public repository

Plan #650, phases 2 to 5. Tools: `scripts/export-fresh.sh`, `scripts/cutover-check.mjs`, the "Move to another repository" action
(project modal, MCP `move_project_to_repository`). Placeholders: `OLD` = the current private repo, `NEW` = the new repo,
`SERVICE_URL` = the running service address. Cloud Run names and URL (prefix `viber`) do not change.

## Decisions this runbook follows

- Fresh-history copy of `main`; no rename or history rewrite of the old repo.
- The existing public repo `NEW` is deleted and re-created **private**; it becomes public as the very last step, after the scans pass.
- Before deleting it, everything the owner uses is copied: its landing page is already in `site/`, `LICENSE` and `CONTRIBUTING.md` are in the tree.
  Check the old repo once more for anything else (`gh api repos/NEW/contents`, its Vercel project and its settings) before the delete.
- Screenshots are not copied and not stored in any repo. The project code is already `OP` (OP #665: switched once by `codeswitch.ts` when the server started, no alias kept, recorded as an activity entry "Task code changed from VIB to OP"). Nothing to do at the cut-over; the old `VIB-n` refs no longer resolve.
- `OLD` is renamed `viber-archive`, made private and archived, and kept forever.

## Phase 1: before you start

1. Merge the ready open PRs of `OLD`, close the rest. Note the ones still wanted to re-create as tasks in `NEW`.
2. No task running, queued, awaiting, on staging or merged but not Live (the move action refuses otherwise).
3. This change and the move action are live on the running service.

## Phase 2: make the new repo

1. Delete the old public `NEW` (after the check above), then create `NEW` empty and **private**, default branch `main`.
2. Tick `NEW` on the fine-grained token; add it to the GitHub App's repositories; add it to the Claude GitHub connector.
3. Export and push:
   ```bash
   EXPORT_AUTHOR_EMAIL=<id>+<user>@users.noreply.github.com scripts/export-fresh.sh --ref main --push git@github.com:NEW.git
   ```
   One commit, no overlay file, no screenshots, a `gitleaks` scan before the push (skipped with a warning if gitleaks is missing: then run it yourself).
4. On a clean clone of `NEW` run `gitleaks detect` and `trufflehog git file://. --only-verified`, and make sure CI is green there (`gitleaks` workflow, the term guard `scrub.test.ts`).
5. Copy the repo configuration: Actions variables (`GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `GCP_PROJECT`, `GCP_REGION`, `SERVICE_PREFIX`, `TUNNEL_DOMAIN`,
   `CLOUDFLARE_*`, `OPENPOCKET_*` as `OLD` has them), the environments `production` (with the owner as required reviewer), `staging`, `viber-staging`, and branch
   protection on `main` requiring the check `check`. **Leave the `GCP_*` variables empty for now.**
6. Run `REPO=NEW npm run deploy:ci-setup` (adds `NEW` to the workload-identity binding and creates the environments).

## Phase 3: rehearse

1. Set the `GCP_*` variables on `NEW` and push a throwaway branch: it deploys a preview to `viber-staging`. Open it.
2. `node scripts/cutover-check.mjs --repo NEW --old OLD --url SERVICE_URL`. Fix every `FAIL` line; do the `MANUAL` lines.

## Phase 4: cut over (about an hour, no new tasks)

1. Re-check there is nothing in flight.
2. Empty the `GCP_*` variables on `OLD`. (Two repos must never deploy one service.)
3. Push the last tree to `NEW` `main`, approve the production deploy in GitHub. The same URL serves a new revision.
4. In OpenPocket run "Move to another repository" for the project (`confirm`), then `check_project_contract`, then re-sync.
   Switch the project code to `OP` here.
5. `node scripts/cutover-check.mjs --repo NEW --old OLD --url SERVICE_URL` must be clean (the old repo line proves it no longer deploys).
6. Start a tiny docs task in `NEW` and take it to Live. Ask Claude through the GitHub connector to read the repo, a PR and the Actions run.
7. Point the landing page's Vercel project at `NEW` with Root Directory `site` (`docs/deploy-landing-page.md`; `landing/` no longer exists).

## Phase 5: make public, retire the old repo

1. Only now make `NEW` public, after the scans and the clean `cutover-check`.
2. Rename `OLD` to `viber-archive`, keep it private, archive it. Add a README line "moved to NEW". Do not delete it (apps may still use its legacy report action).
3. Remove the old webhook, its secrets and variables, its workload-identity member and its environment reviewers; revoke any token that names only it.
4. Delete the local mirrors and work folders of `OLD` on the owner's machines.

## Rollback

Until step 4 of phase 4 nothing changed in OpenPocket: refill the `GCP_*` variables on `OLD` and empty them on `NEW`.
After it: route Cloud Run traffic to the previous revision (`gcloud run services update-traffic <service> --to-revisions <previous>=100`),
move the project back with the same action pointing at `OLD` (not archived yet), and refill/empty the variables as above.
Never archive or rename `OLD` before phase 4 is verified.

## Checklist before stopping work in the old repo

A real task went Live from `NEW` through the production gate; `check_project_contract` is green and the webhook shows deliveries; re-sync lists no app on the
legacy report action (or the old repo's Actions access is kept on purpose); the connector reads `NEW`; no open PR or task in flight on `OLD`; gitleaks and the term guard pass in `NEW`; the rollback is understood.
