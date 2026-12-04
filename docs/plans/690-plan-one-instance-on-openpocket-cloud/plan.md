# Plan: Plan one instance on openpocket.cloud

- Task: OP-652
- Title: Plan one instance on openpocket.cloud
- Date: 2026-12-01
- Link: /?task=OP-652

## Summary

There is one OpenPocket instance. It moves from single mode (admin password, user 1) to multi mode (GitHub sign-in, users and orgs) **in place**, gets its own address on openpocket.cloud, and opens to sign-ups when the owner says so. The owner becomes a normal user who owns the existing data. Everything stays on Google Cloud Run. Moving to Vercel is not part of this plan; it can be reviewed later, after the long jobs and preview slots are understood.

The code for sign-up, `/welcome`, the GitHub App sign-in, orgs and the legal pages exists already (OP-481 and its parts, `docs/hosted-deployment.md`, `docs/github-app.md`). What does not exist is the **conversion of a live single database**: today `modeguard.ts` refuses it on purpose ("the mode cannot be switched by setting the environment variable"). That refusal is the first thing to change, carefully, and it is the riskiest part of this plan.

## Overlap with other plans

- **OP-481 (plan #481)**: this plan replaces its "second hosted instance" idea, and its Q10 (a free `*.vercel.app` address) by openpocket.cloud. `docs/hosted-deployment.md` still describes a separate hosted deployment with a Vercel proxy; it needs rewriting (task 4). Q1 below asks the owner to confirm the replacement.
- **OP-475 / OP-590 (preview hosts, `TUNNEL_DOMAIN`)**: the preview hosts already live on openpocket.cloud (`op.`, `f<N>--op.`). The app's own address must not collide with a project code, and the preview cookie is set for the whole domain. See section 2.
- **OP-434 / OP-482 (orgs, workspaces)**: the owner's org already exists (a trigger makes one per user). This plan reuses it, nothing new in the data model.
- **OP-663 (landing page folder)**: the landing stays in `site/` on Vercel, unchanged.

## 1. From single to multi mode without losing anything (the risky part)

**What is already true.** Single mode has one implicit user, id 1. Every owned row carries `user_id` and `org_id`; a trigger gave user 1 an org of one (owner) and a default workspace. So the owner's data already hangs on "a user and an org". Nothing needs copying. What is missing is that user 1 has no `github_id`, and the instance records its mode in `instance_settings`.

**Mapping, row by row**

| Existing | In multi mode |
|---|---|
| Projects, tasks, features, rounds, history, comments | Stay on user 1 / his org. No change. |
| `GITHUB_TOKEN` (fine-grained token) | Stays as the instance's own read token for now; each project gets an `installation_id` once the owner installs the GitHub App on his repos (re-sync). Until then projects keep working through the token. |
| `CLAUDE_OAUTH_TOKEN` (subscription) | **Refused in multi mode today** (`SINGLE_ONLY`). Owner's coding runs would stop. Needs a decision, Q3. |
| `NTFY_TOPIC`, `NOTIFY_EMAIL` | Also refused in multi mode. Notifications must come from the per-user settings; the owner's ntfy topic moves to his user settings. Q3. |
| Machines (runners), previews, preview secrets | Org-scoped rows; stay. Paired agents keep their credential. They call the address they were paired with, so the old Cloud Run address must keep working (it always does) until each agent has self-updated to the new `PUBLIC_URL`. |
| Claude connector login | Tokens are bound to a user, so they survive, but the connector's address and OAuth issuer change with `PUBLIC_URL`. The owner adds the connector again at the new address (a manual step); the old address and `/mcp/<secret>` URL stop being valid after the switch (that form is single mode only). |
| Every onboarded app repo | Each has the repo secrets `OPENPOCKET_URL` and `OPENPOCKET_HOOK_SECRET` and a webhook pointing at the old address. A **re-sync of every project** after the switch rewrites them (`onboard`, contract check repairs webhooks). Until then the old address keeps receiving. |

**The claim.** The owner's first GitHub sign-in must attach to user 1, not create a new user. Proposed rule, in code, in one place: while the instance is "converting" and user 1 has no `github_id`, the first sign-in whose GitHub login equals the configured `OWNER_GITHUB_LOGIN` (a new env value, set by the owner) takes user 1 and stores `github_id`; after that the rule is off. Anyone else signing in during that window gets a normal new user, never user 1. The check compares the numeric GitHub id, not only the login.

**The admin password.** Keep it working until the claim has happened, then the web login by password is turned off (Q2). `ADMIN_PASSWORD` stays a required boot value (it is today) and stays as a recovery path through the command line only.

**Safe order (nothing is switched live until step 6)**

1. Back up: Neon branch of production (a copy, point-in-time) plus a list of every secret and env value. Rollback depends on it.
2. Build the conversion code (task 1), tested on a Neon **copy** of production data.
3. Run a second Cloud Run service (a preview-style one, `OPENPOCKET_ENV` not production) against that copy in multi mode on a temporary address; sign in with the owner's GitHub, check the claim, projects, history, machines list, features. No GitHub writes (test copies only read).
4. Fix what that shows. Repeat step 3 until clean.
5. Do the domain, DNS and the new GitHub App (sections 2 and 3) while production still runs in single mode. Nothing there affects it.
6. Switch: deploy production with `OPENPOCKET_MODE=multi`, the new `PUBLIC_URL`, the App secrets. The conversion runs once at boot, in one transaction, and writes the mode. Sign in, claim, re-sync every project, re-add the connector, repoint machines.
7. Keep the previous Cloud Run revision and the Neon backup for 14 days.

**Rollback.** Before the claim: redeploy the previous revision with the single-mode env; the database is unchanged except the mode row, which the conversion also records so a revert is a written, tested one-liner (task 1). After the claim and after new users exist: single mode refuses a database with other users (`databaseModeProblem`), so rollback means restoring the Neon backup and losing what happened since. Therefore **stay private until the owner is happy** (section 4): then rollback stays cheap.

## 2. The domain

- **Fact:** the Cloudflare zone for openpocket.cloud already exists (it is the preview `TUNNEL_DOMAIN`: `op.` and `f<N>--op.` records and one `*.` tunnel ingress). openpocket.cloud itself points nowhere.
- **Recommendation: put the app on `app.openpocket.cloud`, keep the root for the landing page.** The landing page (`site/`, Vercel) stays at its Vercel address for now; later the root can point at Vercel with no app change. Putting the app on the root would block that and mix the app's cookies with every preview host.
- **Collision:** preview addresses are `<project code>.openpocket.cloud`. A project whose code is `app` would take the app's name. Reserve `app`, `www`, `api`, `mail` and similar as project codes (small change in `codeClashMessage`, task 2).
- **Cookies:** the session cookie must be host-only on the app host (not `Domain=openpocket.cloud`), and the preview cookie `op_preview` is set for the whole domain and must never be accepted by the app. Check both in task 2.
- **Cloud Run:** map the custom domain to the service (Cloud Run domain mapping, or a global load balancer if the region does not support mappings). Google issues the certificate. Recommend the domain mapping, DNS only, because it is the simplest and has no extra monthly cost; revisit if the region is not supported.
- **Preview hosts keep working:** a specific `app` record wins over the `*.` wildcard ingress; nothing existing is edited. The task checks `op.` and a feature address before and after.
- **Owner by hand (Cloudflare DNS, since that is where the zone is):** verify the domain in Google Search Console / Cloud Run, add the CNAME Cloud Run asks for (name `app`, target given by Google), set it to **DNS only** (grey cloud) so Google can issue the certificate, wait for the certificate, then check the address opens.
- Keep the old Cloud Run address working as a second door during the switch (it cannot be turned off anyway); the OAuth issuer and redirects only use the new `PUBLIC_URL`.

## 3. The GitHub App

A **new App is needed.** The single instance signs in with a personal token and has no App; `docs/github-app.md` says one App per deployment. If the owner already made a test App during OP-481, it can be edited instead (Q5 asks). Create it from `docs/github-app-manifest.json` with the new address as a placeholder `https://app.openpocket.cloud` written only in GitHub's form, not in repo files:

| Setting | Value |
|---|---|
| Homepage URL | the app address |
| Callback URL | `<app address>/auth/github/callback` |
| Setup URL | `<app address>/github/installed`, redirect on update on |
| Request user authorization during installation | on |
| Expire user tokens | on |
| Webhook URL / secret | `<app address>/hooks/github`, a new random secret |
| Where installable | any account |
| Permissions and events | exactly as in `docs/github-app.md` (Contents, Pull requests, Issues, Workflows, Administration, Secrets: read and write; Actions, Checks, Commit statuses, Metadata: read; the nine events listed there) |

Secrets and env values to set on Cloud Run (Secret Manager, `deploy.sh`): `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`; plain: `OPENPOCKET_MODE=multi`, `PUBLIC_URL`, `STARTER_TEMPLATE`, `LANDING_URL`, `OWNER_GITHUB_LOGIN` (new). The existing per-project webhook secrets derive from `ENCRYPTION_KEY`, which must **not** change. Remove `CLAUDE_OAUTH_TOKEN`, `NTFY_TOPIC`, `NOTIFY_EMAIL` only per Q3. `TUNNEL_DOMAIN` and the three Cloudflare values stay as they are.

## 4. Keeping strangers out until ready (no allow-list)

Plan #481 Q4 decided against an invite list, so the gate is **not publishing**, not code: Sign up is not linked anywhere (the landing's button stays pointed at the old target, `APP_URL` is unchanged), the app address is not announced, and `/signup` stays reachable by address only. The weak point: anyone who guesses `/signup` can sign in with GitHub and get an account. To keep that cheap and safe, the new-user path ships with the limits in section 5 from day one, so a stray visitor can do nothing that costs money (bring-your-own AI key, no free trial, see `hosted-deployment.md`). Recommendation in Q4: do not build a gate, and instead refuse new sign-ups with one instance setting `signups_open` (default off, an owner switch in the admin area) so "not ready" is a real state, not an assumption. That is a flag, not an allow-list; the owner flips it when he invites people.

## 5. Before telling the public

- **Cost and abuse limits per user** (bring-your-own key means little direct AI cost, but runs use our Actions-side and Cloud Run time, preview slots and Neon): per-user caps on concurrent runs, tasks per day, projects, and preview slots; rate limits on `/signup`, `/auth/github/callback`, `/hooks/*` and the MCP endpoint; a global kill switch. Builds on `usagelimits.ts` (per-instance today), made per org.
- **Terms and privacy pages**: drafts exist (`site/` and the app's `/terms`, `/privacy`). **Owed:** the owner reads and approves them, the contact address is set (`CONTACT_EMAIL`), and the privacy page says what is stored (GitHub id, repo names, encrypted tokens, task text) and for how long. Deleting an account already exists (`delete_my_account`).
- **Monitoring:** uptime check on `/healthz`, alert on 5xx rate and on Cloud Run restarts, a budget alert on the Google Cloud and Neon bills, an alert on `failed` webhook deliveries (`webhook_log`) and on the sweep not running, and one weekly look at new sign-ups.
- A real end-to-end run with a **fresh GitHub account** (`docs/e2e-signup-checklist.md`, `scripts/e2e-signup.mjs`) before the first outside user.

## 6. Last step: APP_URL on the landing project

Only when the above is done and the owner is happy: in the Vercel landing project set `APP_URL` to the app address and redeploy. That turns on Sign up for the public. Manual, one value.

## 7. What the owner does by hand ("do it" steps)

1. Take the Neon backup and keep a list of all secrets and env values.
2. Add the domain in Google Cloud (Cloud Run domain mapping) and the DNS record in Cloudflare, DNS only; wait for the certificate.
3. Register the new GitHub App from the manifest with the new address; save the App id, slug, client id, client secret, private key and webhook secret.
4. Put those secrets in Secret Manager; set `OWNER_GITHUB_LOGIN`, `PUBLIC_URL`, `OPENPOCKET_MODE=multi`, `STARTER_TEMPLATE`.
5. Make the starter template repo public.
6. Read and approve the terms and privacy text; set `CONTACT_EMAIL`.
7. Run the dry run on the copy (task 1 gives the command), look at it, say go.
8. Switch production, sign in with GitHub (the claim), install the App on his repos.
9. Re-add the Claude connector at the new address; check machines come back.
10. Run the fresh-account test, flip `signups_open` when ready and invite people.
11. Set `APP_URL` on the landing project (last).

## Suggested tasks

Few, bigger tasks. Workflow/deploy-config work and visual work are kept apart.

1. Convert a single instance to multi mode: the one-time, transactional conversion (owner claim by `OWNER_GITHUB_LOGIN`, mode row, reversible before the claim), a dry-run command for a database copy, per-user notification and AI-key settings so `CLAUDE_OAUTH_TOKEN` and `NTFY_TOPIC` are not needed, tests against a copy of seeded single data.
2. Domain, cookies and project codes: reserved project codes, host-only session cookie and preview cookie checks, `PUBLIC_URL` change handling (OAuth issuer, connector, machine agents following the new address), re-sync of all projects to the new address, tests that the preview hosts are unaffected (after 1).
3. Sign-up gate, limits and monitoring: the `signups_open` switch (default off), per-org limits and rate limits, kill switch, health and alert hooks (after 1).
4. Deploy config and docs for the one instance: `deploy.sh` and `docs/hosted-deployment.md` rewritten for one instance on Cloud Run with the app address (no Vercel proxy), manifest and checklist updated, a switch-day runbook with the rollback (after 1, 2).
5. Admin screens for sign-ups, limits and the legal text settings: owner view of new users, limits and the `signups_open` switch (visual, after 3).

## Open questions
### Q1. Do you confirm that plan #481's separate hosted instance and its free Vercel address (its Q10) are replaced by this one instance on openpocket.cloud?
Context: `docs/hosted-deployment.md` and plan #481 still describe two deployments and a Vercel proxy in front of Cloud Run.
Assumed: Yes, replaced. The hosted-deployment doc is rewritten in task 4.
Type: business
Answer: Yes, replaced. Plan #481's separate hosted instance and its free Vercel address are replaced by this one instance on openpocket.cloud. The hosted-deployment doc is rewritten in task 4.

### Q2. After you have claimed your account with GitHub, should the admin password stop working on the web?
Context: Leaving a shared password login on an open instance is a way in that nobody audits.
Assumed: Yes. The web password login is off after the claim; the password stays only for a command-line recovery.
Type: technical
Answer: Yes. After the owner claims the account with GitHub, the web password login is off. Everyone logs in with GitHub every time. The password stays only for command-line emergency recovery.

### Q3. How do your coding runs and notifications work in multi mode, given the subscription token and ntfy topic are refused there?
Context: Multi mode takes an AI key per user and notifies per user. Your own runs currently use your Claude subscription token and your ntfy topic.
Assumed: Your user gets the same things as a per-user setting (your own key or token and your ntfy topic), set once after the claim; the instance-level values are removed. The rule that forbids subscription tokens for other users stays.
Type: business
Answer: Yes. One system, per person. No instance-wide key or notification topic: each user sets their own coding key/token and their own ntfy notification topic once after signing in with GitHub, and the instance-level values are removed. The rule that forbids subscription tokens for other users stays.

### Q4. How do we keep strangers out until you say ready?
Context: Plan #481 Q4 decided against an invite allow-list.
Assumed: Do not link Sign up (leave `APP_URL` for last) and add one instance switch `signups_open`, default off, that you flip when ready. No per-person list.
Type: business
Answer: Keep it simple: no flag and no `signups_open` switch. The Sign up button simply has no link until the owner is ready (leave `APP_URL` for last). Nothing links to the signup page, so strangers can't find it.

### Q5. Is there already a GitHub App from the OP-481 testing that can be edited, or do we create a new one?
Context: An App can have only one callback and setup address; editing an existing one would break whatever uses it now.
Assumed: Create a new App from the manifest. Delete any test App afterwards.
Type: technical
Answer: No new App. Reuse the existing GitHub App "Open Pocket Cloud" (already linked to several of the owner's repos) and edit it: rename it to just "OpenPocket" since it is the product's one App, and point its callback and webhook addresses to the new domain.

### Q6. Should the app live on `app.openpocket.cloud` with the root kept for the landing page?
Context: The zone also serves previews (`op.`, `f<N>--op.`), so the app address must be one level, reserved against project codes.
Assumed: Yes, `app.openpocket.cloud`; the root stays free for the landing page to move to later.
Type: business
Answer: Yes. The app lives on `app.openpocket.cloud`; the root `openpocket.cloud` stays free for the landing page to move to later.

### Q7. Cloud Run domain mapping (simple, DNS only) or a load balancer (more work, more cost, more control)?
Context: Mappings are not available in every region and are a thinner product; a load balancer adds a monthly cost.
Assumed: Domain mapping; switch to a load balancer only if the region or the certificate blocks it.
Type: technical
Answer: Domain mapping (simple, DNS only). Switch to a load balancer only if the region or the certificate blocks it.

### Q8. Is it acceptable that rollback after the first outside user signs up means restoring the backup and losing what happened since?
Context: Single mode refuses a database with other users, on purpose.
Assumed: Yes. That is why nobody is invited until the switch has been live and calm for a week.
Type: business
Answer: Yes, acceptable. Rollback after the first outside sign-up means restoring the backup and losing what happened since. Nobody is invited until the switch has been live and calm for a week; early sign-ups don't matter.

### Q9. What are the first per-user limits?
Context: Needed before sign-ups open; numbers are easy to change later.
Assumed: 2 concurrent runs, 20 tasks a day, 5 projects, 2 warm preview slots per user; sign-up rate limit 10 per hour per address; you can override per org.
Type: business
Answer: Yes. First per-user limits: 2 concurrent runs, 20 tasks a day (a safety cap against runaway loops, not a goal), 5 projects, 2 warm preview slots per user; sign-up rate limit 10 per hour per address; overridable per org.

### Q10. Should the legal pages be reviewed by a lawyer before the public opens, or is your own read enough for the first invited people?
Context: The text is a plain-language draft.
Assumed: Your own read is enough for invited people; a lawyer reviews before any paid plan.
Type: business
Answer: The owner's own read is enough for the first invited people. A lawyer reviews before any paid plan.
