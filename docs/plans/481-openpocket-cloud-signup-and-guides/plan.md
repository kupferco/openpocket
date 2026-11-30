# Plan: OpenPocket Cloud signup and guides

- Task: #481
- Title: OpenPocket Cloud signup and guides
- Date: 2026-11-24
- Link: OpenPocket task 481

## Goal

A stranger lands on the getopenpocket landing page, taps **Sign up**, and without help reaches a first task that is previewed,
approved and live, in the cloud. This plan audits what exists, lists the gaps, plans the landing page and the per-service guides,
and splits the work into small build tasks. It changes no app code.

## Sources read

- Release plan: the old release plan (since removed) (journey 3.1, steps E1-E6) and the old release plan (since removed) (T52 hosted config, T53 Vercel/Neon OAuth, T54 landing, T55 monitoring).
- Shipped: `docs/github-app.md`, `apps/api/src/githubsignin.ts`, `routes/githubauth.ts`, `routes/account.ts`, `routes/engine.ts`, `apikey.ts`, `vercelconnect.ts`, `neonconnect.ts`, `modeguard.ts`, `orgs.ts`, `permissions.ts`, `schema.sql` (orgs, `org_invites`, approvals).
- Other open plans (read on their branches): #480 runner machine registry (`origin/feat/runner-machine-registry`), #455 team UI mock (`origin/feat/m-team-ui-mock-designs`), `origin/feat/team-ui-design-mock` (the #472 mock code), `docs/saas-plan.md` and `docs/open-source-plan.md` (older SaaS/open-source plans on branches).

I did not run anything against a live hosted deployment, so "done" below means "the code and tests exist", not "someone completed it end to end in production".

## 1. The journey, step by step

Status key: **done** (code exists and is tested), **partly**, **missing**, **broken** (exists but contradicts another part).

| # | Step | Status | Evidence and gap |
|---|---|---|---|
| 1 | Visitor sees a landing page | **missing** (in this repo) | No landing page source in this repo. T54 in the old release plan (since removed) planned it and was never built. Section 2 covers where it lives. |
| 2 | Taps **Sign up** | **missing** | No button, no target. The web app's only sign-in is the admin password form (`apps/web/src/App.tsx` login, `routes/admin.ts` `/login`), which is single mode. |
| 3 | Creates an account (Sign in with GitHub) | **partly** | Done: `githubsignin.ts`, `routes/githubauth.ts` (`/account/signin`, `/auth/github/callback`), user row by `github_id`, tokens in the vault. Missing: it is only reached through the Claude connector's `/authorize` (`oauth.ts`), not as a direct "Sign up" start; after sign-in there is no web session landing for a multi-mode user (the web UI is admin-password based). No signup gate (T52's allow-list / `OPEN_SIGNUP`) in code. |
| 4 | Creates or joins an organisation | **partly** | Done: every user gets an org by trigger (`orgs.ts`, #438), roles and `can()` (`permissions.ts`), `org_invites` table. Missing: no invite routes or accept page, no org name/rename screen, no members page; reads still filter on `user_id` (CLAUDE.md, #438). "Create" is automatic and "join" is not buildable yet. |
| 5 | Connects GitHub (App install) | **partly** | Done: manifest and permissions in `docs/github-app.md`, `/github/installed` chooser page, webhook receiver. Missing: a hosted-production App registered with real URLs (manual, owner), the install step reachable from the web UI (it is reached after sign-in only), and an in-app explanation of "Only select repositories". |
| 6 | Adds a first project/repo | **partly** | Done: `/github/projects` creates the `projects` row and opens a setup PR with `.openpocket/project.json` and rules; `/github/repos/new` creates a repo from the starter. Missing: the setup PR must be merged by the user before the first task, and nothing says so; no status "setup PR waiting". |
| 7 | Sets the coding engine key (Anthropic API key) | **partly** | Done: `routes/engine.ts` `/engine/api-key`, `apikey.ts` validates shape and live, stores only as the repo secret `ANTHROPIC_API_KEY`, refuses subscription tokens in multi mode (`config.ts`). Missing: no guide text for where the key comes from or what spend limit to set; the engine page is server-rendered and not linked from onboarding. The Copilot alternative exists (`/engine/copilot`). |
| 8 | Sets preview/deploy provider (Vercel) | **partly** | Done: pasted-token connect (`vercelconnect.ts`, `POST /connections/vercel`), project link, preview pick-up, Hobby notice. Missing: the one-tap OAuth version (T53, waits on Vercel approval), a point-of-need prompt in the UI, token-scope guide. |
| 9 | Sets database key (Neon), only when needed | **partly** | Done: pasted key connect, branches `main`/`preview-seed`/`staging`, `needs-database` check, just-in-time prompt (`justintime.ts`). Missing: guide, and Neon OAuth (T53). |
| 10 | Runs first task: preview | **partly** | Done on the personal instance. For a new hosted user: the claude_actions workflow is written with the user's key (`apikey.ts` `apiKeyWorkflow`), previews come from Vercel. Untested end to end for a stranger; the starter-template path is the likeliest to work. |
| 11 | Approves | **partly** | Approvals core exists (#439) but CLAUDE.md says it is not wired to web screens, MCP tools or deploy gating. For a solo new user the owner-fallback applies, but the screen to approve in hosted web is missing (the web UI is admin-password only). |
| 12 | Goes live | **partly** | `putonstaging.ts` and `prodschema.ts` exist for Vercel apps; promote with code. Missing: the web path for a multi-mode user, and a plain "your app is live at ..." end screen. |
| 13 | Where do they work afterwards? | **broken** | The product's main surface for hosted users is the Claude connector (voice/chat) while the web board is admin-password only. The Team UI mock (#472) assumes a signed-in web board per org. A hosted user therefore has no web board today. This is the biggest gap and decides most of the order below. |
| 14 | Limits and free tier | **partly** | `userlimits.ts`, `usagelimits.ts` exist; a new user sees none of it and no "free tier" copy. |
| 15 | Legal and abuse | **missing** | T52 needs E1 (privacy, terms, entity) before production; nothing in the repo. Needed before open signup. |

Summary: the building blocks (GitHub sign-in, App install, project creation, API key, Vercel and Neon connect) exist as server-rendered pages and APIs.
What is missing is the **front door** (landing, Sign up), the **web session for a multi-mode user**, **orgs you can join**, and **guides**.

## 2. Landing page

- **Source:** I found no landing page in this repo, and no reference to `getopenpocket` or `openpocket.vercel.app` anywhere in it (searched code and docs). The page lives in some other repo or Vercel project that I cannot see from here. The owner has to say which (Q1).
- **Which deployment is current:** I cannot tell from here. Assumption: the getopenpocket deployment is current, because the old `openpocket.vercel.app` shows "temporarily paused", a Vercel Hobby state that appears when a project is paused for limits or by its owner.
- **Old deployment:** do not leave a paused page on a public URL. Preferred: add the old hostname as a domain on the current Vercel project with a permanent redirect, or delete the old project if nothing links to it. Decision in Q2.
- **Sign up button:** a link to `https://<app>/signup` on the OpenPocket instance (not a form on the landing page), so the landing page stays static and has no secrets. `/signup` is a small server page: one sentence, the two facts ("uses GitHub only to find your repos and open pull requests", "you bring your own Claude API key"), a **Continue with GitHub** button into the existing `/account/signin` flow with a new `return_to=/welcome`.
- **Where it lands:** `/welcome`, a checklist page (section 4), not the board.
- **Closed beta first:** `/signup` checks the allow-list (T52 design). A refused person sees plain words and a "join the waiting list" mailto, no error code.
- The page also keeps the "Add to Claude" connector URL from the release plan (3.1 step 1) as a second button, because the connector is how voice use starts.

## 3. Guides

Rules for every guide: short numbered steps, one action each, exact button names, a screenshot per page that is hard to find, the minimum permission, a "check it worked" step, and "if it did not work" with the two likeliest errors.
Each guide exists twice from one source: **in the app** at the point the key is asked for (a collapsible "How do I get this?" under the field) and **as a docs page** `docs/guides/<service>.md`, rendered at `/guides/<service>`.
One markdown file per guide feeds both, so they cannot drift (a test fails if a field has no guide).

| Guide | Where the key comes from | Minimum permission | Check it worked |
|---|---|---|---|
| **GitHub account and App install** | github.com sign-up if needed, then OpenPocket's "Install" page | Install on **only selected repositories**; the App's permissions are fixed by `docs/github-app.md` | Repo chooser lists the repo chosen |
| **Anthropic API key** | console.anthropic.com, API Keys, Create Key, add a few dollars of credit first, set a monthly spend limit | A normal API key (not a Claude subscription token: refused by `apikey.ts`) | OpenPocket says "Key ending ...1234 works" (`validateKey`) and the repo shows the `ANTHROPIC_API_KEY` secret |
| **Copilot (alternative engine)** | github.com/settings/copilot | Copilot Pro or better | Engine page says "Copilot: found" |
| **Vercel** | vercel.com sign-up with GitHub; Account Settings, Tokens, create token scoped to the one team | Token with the team scope, expiry 90 days | OpenPocket lists the team, "Hobby is for non-commercial use" notice shown |
| **Neon** | console.neon.tech, Account settings, API keys | Personal key (org keys when available) | OpenPocket shows the project with `main`, `preview-seed`, `staging` |
| **Your first project** | the setup PR: where to find it, why to merge it | none | Project shows "Set up" |
| **Approve and go live** | the approval and the four-digit code | n/a | "Live" with the link |

Not guided yet because not needed for the first task: Twilio/WhatsApp codes, custom domains, ntfy.
In-app placement: the `/welcome` checklist shows each step as done / next / later, and each tool or just-in-time prompt links to its guide.
OAuth buttons (T53) replace the Vercel and Neon token steps when approved; the guide keeps the token path for self-hosters.

## 4. The first-run checklist (`/welcome`)

Five items, each with its guide and a done check read from real state:
1. Signed in with GitHub (always true here).
2. Organisation named (default "<GitHub login>'s projects", editable).
3. GitHub App installed on at least one repo.
4. Project added and setup PR merged.
5. Anthropic API key (or Copilot) set.
Then: **Start your first task**, with a suggested brief ("Change the heading text") and the plain line about Vercel and Neon appearing only when needed.
Vercel and Neon are **not** on the checklist: they are prompted when the first preview or database need arises (existing `justintime.ts`, plan decision 24).

## 5. How it fits other work, without blocking on it

- **Team UI (#472 mock, #455 plan):** the mock has orgs, workspaces, projects, users, approvals and an avatar menu. This plan only needs three things from it: a signed-in web shell (a user menu and one board), an org name field, and Users with Invite. Build those on the **existing** pages first (plain server-rendered pages like `/account` and `/engine`), keep the URLs stable, and move them into the mock's shell when it is built. **Naming conflict:** CLAUDE.md says the owning unit is the org and never "workspace"; the #455 plan has orgs and workspaces. Raised as Q5. Nothing here uses the word "workspace".
- **Runner machine registry (#480):** it adds a machine choice per project. For a new cloud user the only machine is GitHub Actions (built-in, always on), so signup needs nothing from it. The guides only need one sentence ("runs on your GitHub Actions minutes"). When #480 lands, add an optional "faster on your own computer" guide after the first task, not before.
- **Overlap to flag:** #480 and this plan both want a "where your task runs" and an "API key" screen; keep the key in `/engine` as today and let #480 add machines next to it. #455 has an Admin > Org settings page that would hold "GitHub" and "keys"; the key guide should live under whichever page owns the key, not twice.
- **Older plans:** the old release plan (since removed) T52, T54 and T55 describe hosted config, landing and monitoring in Vercel/personal-instance terms (`OPENPOCKET_MODE=hosted`). The code uses `multi` and runs on Cloud Run. This plan assumes T52's signup gate and T54's landing are folded into the tasks below and supersedes them. Q3 asks.

## 6. Gap list (short)

1. No landing page in the repo, no Sign up target (`/signup`).
2. No web session for multi-mode users; the board is admin-password only.
3. No way to join an org: `org_invites` has no routes or page; no members or org-name screen.
4. No signup gate or abuse limit (T52 `OPEN_SIGNUP`, allow-list).
5. No guides, no checklist, and the engine, Vercel and Neon steps are not discoverable.
6. Setup PR merge is not explained or tracked.
7. Approvals not wired to a web screen for a hosted user.
8. Hosted GitHub App, domain, legal text and Anthropic spend guidance are manual owner steps.
9. End-to-end test of the whole path with a fresh GitHub account does not exist.

## 7. Risks

- Hosted users spend their **own** Anthropic money; a task loop could be expensive. Per-user limits exist (`userlimits.ts`) but nothing shows them at signup. Guide must say to set a spend limit at Anthropic.
- Vercel Hobby non-commercial terms and Neon free-tier limits are the user's accounts, not ours; say so once, in plain words.
- Open signup before legal text and monitoring (E1, T55) is a risk; keep the allow-list until then.

## Suggested tasks

1. Hosted web session: a signed cookie session for multi-mode users who signed in with GitHub, a user menu with sign out, and the existing board scoped to their projects (no new visuals beyond a menu).
2. Signup gate: allow-list of GitHub logins plus an `OPEN_SIGNUP` flag, refused sign-ins show plain words (after 1).
3. `/signup` and `/welcome` pages (visual): the Sign up target, the first-run checklist reading real state, using the existing sign-in (after 1, after 2).
4. Org name and invite: org rename, routes and accept page for `org_invites`, members list with roles, inviting by link (after 1).
5. Guide system: one markdown source per guide, rendered in-app as "How do I get this?" and as `/guides/<service>`, with a test that every key field has a guide (visual).
6. Write the guides: GitHub, Anthropic key, Copilot, Vercel, Neon, first project, approve and go live, with screenshots (after 5).
7. Setup PR status: show "Merge the setup PR" on the project and block the first task with a plain reason until merged (after 3).
8. Approve and go live in the hosted web: approve, the four-digit code and the live link as web screens for a signed-in user (after 1).
9. Landing page change: Sign up button to `/signup`, the Add to Claude button, plain facts, in whichever repo holds the page (after 3).
10. Redirect or retire the old openpocket.vercel.app deployment (a Vercel setting; decision Q2).
11. Hosted deployment config doc and boot checks: `docs/hosted-deployment.md`, hosted GitHub App registration steps, secrets list (workflow/deploy config, separate from the visual tasks).
12. End-to-end signup test: a script and checklist run with a fresh GitHub account against staging, from landing to live (after 3, 4, 6, 7, 8).
13. Vercel and Neon OAuth buttons replace pasted tokens where approved (T53; after 6).

## Open questions
### Q1. Where is the getopenpocket landing page source, and is it a separate repo?
Context: it is not in this repo, so I cannot plan its edit or check its current state.
Assumed: it is a separate small repo deployed on Vercel, and task 9 is made there by pointing a task at that repo.
Type: business
Answer: Not a separate repo, as far as the owner knows: it's in the OpenPocket monorepo and deployed on Vercel. Check the repo to confirm where the landing page source is, and do task 9 in the monorepo.

### Q2. Should the old openpocket.vercel.app address redirect to the new landing page or be deleted?
Context: it currently shows "temporarily paused", which looks broken to anyone with an old link.
Assumed: redirect it permanently to the getopenpocket page, then delete it later.
Type: business
Answer: openpocket.vercel.app is not ours; it belongs to someone else. Ignore it: no redirect, no deletion. Find our actual current Vercel address in the repo/config instead.

### Q3. Should this plan replace T52 (hosted config) and T54 (landing page) in the release plan?
Context: those tasks use `OPENPOCKET_MODE=hosted` and Vercel hosting; the code today uses `multi` mode and Cloud Run, so the old tasks no longer match.
Assumed: yes, the tasks here replace T52's signup gate and T54, and T52's legal and domain steps stay as your manual steps.
Type: business
Answer: Yes, this plan replaces T52's signup gate and T54. Also add a task that writes the legal documents (terms of service, privacy policy) as pages on the landing page. The OpenPocket domain setup (registering/pointing the getopenpocket domain) is the owner's manual step: add it as a manual "do it" task for the owner.

### Q4. Who may sign up on day one: only people you invite, or anyone?
Context: open signup needs privacy text, terms and monitoring (E1, T55) that do not exist yet.
Assumed: invite-only by GitHub login allow-list until legal text and monitoring are done.
Type: business
Answer: Open signup for anyone from day one. Don't build a temporary invite allow-list: almost nobody knows it exists yet, so the risk is tiny and it's not worth building something only needed for a short time.

### Q5. Do we use "workspace" in the product, given the org-only rule in CLAUDE.md and the #455 plan?
Context: #455 has orgs and workspaces; CLAUDE.md says the owning unit is the org and never "workspace". This plan avoids the word.
Assumed: org only for now; workspaces wait for the Team UI decision.
Type: business
Answer: Yes, use workspaces. Decided in Team UI plan #482: workspace is a level between org and project from the start; every new org gets one default workspace with the org's name. Update CLAUDE.md's org-only rule to match.

### Q6. Must a new user bring their own Anthropic API key, or should you pay for a small free trial?
Context: bring-your-own is already built and costs you nothing; a free trial needs money limits and abuse controls.
Assumed: bring your own key; no free trial in this round.
Type: business
Answer: Bring your own key; no free trial in this round.

### Q7. Is Copilot offered as an equal choice to the API key on the first screen?
Context: it removes the key step for people with Copilot but is a second path to test and explain.
Assumed: API key first; Copilot listed as "Already have Copilot?" below it.
Type: business
Answer: Separate two choices: where work runs (GitHub Actions by default; own machines can be added later via #480) and which AI to use. For the AI, show tick boxes: Claude, GitHub Copilot, Codex. Users can tick one or several. Each ticked option asks for its API key/credential, with a "how to get this" help shown in a modal on the same screen (not a link away) so users stay in the journey; only link to a separate page if the instructions are too long for a modal.

### Q8. Should the first run end at the preview, or must the checklist go all the way to live?
Context: going live needs a Vercel production setup and the approval code, which is the hardest part for a beginner.
Assumed: the checklist ends at the first approved preview; "Go live" is a second guide shown after it.
Type: business
Answer: The first-run checklist goes all the way to live, as a guided demo. It runs one first task that generates a standard template landing page, then shows "Here's your landing page preview" with the link, explaining that after every task you get a preview like this. It then asks the user to approve, explaining what approval does. On approval it pushes live and says "It's live now" with the live link. Each step clearly says we're just showing how things work.

### Q9. Do hosted users get the web board at all, or only Claude and the connector?
Context: step 13 of the audit; the web board is admin-password only, and building a hosted board is the largest task.
Assumed: yes, a minimal board for signed-in users (tasks 1 and 8), because approvals and previews need a screen.
Type: technical
Answer: Yes, hosted users get the full OpenPocket web UI, not a minimal board. Connecting Claude via the custom connector is optional, for those who want to drive OpenPocket from Claude (as the owner does).

### Q10. Which URL is the hosted app: the current Cloud Run address, or a new app.getopenpocket domain?
Context: the GitHub App's callback and setup URLs are tied to it and are painful to change later.
Assumed: register a custom domain first, then create the hosted GitHub App against it.
Type: business
Answer: The hosted OpenPocket app uses a free Vercel domain (*.vercel.app), e.g. open-pocket.vercel.app or openpocket-app.vercel.app; the owner will pick and claim the exact name later. getopenpocket is only for the landing page. Create the hosted GitHub App against that Vercel address. Each user project also gets its own free Vercel domain for the app it builds.
