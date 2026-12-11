# Switch day: the one instance goes to `app.openpocket.cloud`

Plan #690 (OP #652), part 2 (OP #726). Config and rules behind each step: `docs/hosted-deployment.md`, `docs/convert-to-multi.md`, `docs/github-app.md`.
Nothing is switched live before step 8. Write the time next to each step; stop at the first thing that does not match.

## Before (any day, production keeps running in single mode)

1. [ ] **Backup.** Neon: make a branch of the production database (a point-in-time copy) and name it `pre-switch-<date>`. Save a list of every secret and env value (names only) of the production service.
2. [ ] **Domain.** Verify `openpocket.cloud`; the app is reached through a Cloudflare Worker, not a Cloud Run domain mapping (see `docs/hosted-deployment.md`): a proxied `app` record and the Worker route `app.openpocket.cloud/*`; `https://app.openpocket.cloud/healthz` answers.
       Check `op.openpocket.cloud` and a feature address still open.
3. [ ] **GitHub App.** Do not edit its addresses yet. Make sure the client secret, private key and webhook secret are at hand (or generate new ones, store them in step 4).
4. [ ] **Secrets.** In Secret Manager: `<prefix>-github-app-id`, `-slug` (the new slug after renaming), `-client-id`, `-client-secret`, `-private-key`, `<prefix>-github-webhook-secret`.
5. [ ] **Repo variables** (Settings, Secrets and variables, Actions, Variables): `OPENPOCKET_MODE=multi`, `PUBLIC_URL=https://app.openpocket.cloud`, `STARTER_TEMPLATE`, `LANDING_URL`, `OWNER_GITHUB_LOGIN` (your GitHub login), `CONTACT_EMAIL` (shown on the legal pages) and optionally `LEGAL_UPDATED`. Do not trigger a deploy yet.
6. [ ] **Starter template** repo is public. **Legal pages:** read `/terms` and `/privacy` yourself and make sure the repo variable `CONTACT_EMAIL` is set (the deploy passes it to the service; your read is enough for the first invited people; a lawyer before any paid plan).
7. [ ] **Dry run** on a copy: `DATABASE_URL=<copy of production> OWNER_GITHUB_LOGIN=<your login> npm run convert -w @openpocket/api -- dry-run --copy` (`docs/convert-to-multi.md`). Read the output; it rolls back. Say go.

## Switch

8. [ ] **Edit the GitHub App** (settings page of "Open Pocket Cloud"): name `OpenPocket`, homepage, callback, setup and webhook URLs as in `docs/hosted-deployment.md`. From now on sign-in works only on the new address.
9. [ ] **Deploy production**: push to `main` or run the deploy workflow on `main`. The boot converts the database once (mode row `multi`, `converting`). The log says so; `https://app.openpocket.cloud/healthz` answers.
10. [ ] **Claim.** Open `https://app.openpocket.cloud`, sign in with GitHub as `OWNER_GITHUB_LOGIN`: you take user 1 with all existing data. The web password login is now off (command-line recovery only: `DATABASE_URL=<prod> npm run convert -w @openpocket/api -- recover`, 30 minutes).
11. [ ] **Install the App** on your repos (Account, Install). Projects keep working through the token until each has an installation.
12. [ ] **Re-sync.** Starts by itself within 5 minutes (sweep step `public address`): every project's repo secret `OPENPOCKET_URL` and webhook now point at the new address; a notification says "Moved to the new address", or lists the projects to re-sync by hand from Projects. Spot check one repo's webhook (recent deliveries are 2xx).
13. [ ] **Connector.** Add the Claude connector again at `https://app.openpocket.cloud/mcp` (sign in with GitHub). Remove the old one.
14. [ ] **Machines.** The Machines page shows each machine back online within a few minutes (agent 1.9.4 follows the new address by itself). One that stays offline: `agent.mjs` pairing again.
15. [ ] **Personal settings.** On the Profile screen (avatar menu) set your own Claude API key (a subscription token is not accepted on the hosted instance; use your own paired machine for that) and your own ntfy topic. Then remove `CLAUDE_OAUTH_TOKEN` (`<prefix>-claude-oauth-token`) and `NTFY_TOPIC` from the service and Secret Manager.
16. [ ] Check: board, a running task, a preview link on `op.openpocket.cloud`, a feature, History. Start one small real task end to end.

## After

17. [ ] Keep the previous Cloud Run revision and the Neon backup for **14 days**.
18. [ ] Live and calm for **a week**: nobody invited before that. Then `node scripts/e2e-signup.mjs https://app.openpocket.cloud` and the fresh-account test (`docs/e2e-signup-checklist.md`).
19. [ ] **Last:** set `APP_URL` to `https://app.openpocket.cloud` on the landing Vercel project and redeploy. That is the only thing that turns Sign up on for the public.

## Rollback

| Where you are | What to do |
|---|---|
| Before step 8 | Nothing changed for users. Unset the repo variables; production is as before. |
| After 8, **before the claim (step 10)** | Edit the App back to the old addresses. Revert the database mode: `npm run convert -w @openpocket/api -- revert`. Set the repo variables back (`OPENPOCKET_MODE` and `PUBLIC_URL` unset) and redeploy the previous revision (`gcloud run services update-traffic <service> --to-revisions=<previous>=100`). |
| After the claim, no outside user | Same, but `revert` refuses once user 1 has a GitHub id: restore the Neon backup, redeploy the previous revision, set the App's addresses back, run **Re-sync** on every project (the repo secrets point at the new address until then), pair machines to the old address if needed. |
| After an outside user signed up | Restore the Neon backup and lose what happened since (accepted: nobody is invited during the first week). Then as above. |

The old Cloud Run address works throughout, so webhooks and agents never lose their door while this is going on.
