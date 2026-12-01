# Plan: Site or landing folder decision

- Task: #663
- Title: Site or landing folder decision
- Date: 2026-11-30
- Link: (the task page on the owner's OpenPocket instance; address left out)

## Summary

`site/` and `landing/` are **not duplicates**. They hold different things, and both are real. `landing/` is the marketing page (a Vite site). `site/` is the legal pages (terms and privacy), and those are also baked into the app's Docker image. Recommendation: **one folder, `site/`**, holding the landing page and the legal pages as one static public website. `landing/` is merged into it and deleted. The signup page `/signup` stays in the app, not in the static site.

## 1. What exists today

| | `landing/` | `site/` |
|---|---|---|
| Contents | `index.html` (77 lines), `src/style.css`, `package.json` (Vite 6), `vercel.json`, `.gitignore` | `src/terms.html`, `src/privacy.html`, `src/style.css`, `build.mjs`, `vercel.json`, `README.md` |
| Build | `npm ci && npm run build` (Vite, `dist/`) | `node build.mjs` (copies `src/`, fills `{{APP_URL}}`, `{{CONTACT_EMAIL}}`, `{{UPDATED}}`; no dependencies) |
| Origin | Copied from the old public repo in OP #653 | Written in OP #502 (plan #481 part 3) |
| Deployed | Own Vercel project, intended Root Directory `landing`, address `getopenpocket.vercel.app` (`docs/deploy-landing-page.md`, `docs/move-to-openpocket.md` step 7). Whether the Vercel project was already re-pointed is the owner's manual step and I cannot see it | A Vercel project with Root Directory `site` is described in `site/README.md` as something to create; I found nothing saying it exists. Separately, the app serves the same files itself at `/terms`, `/privacy` and `/legal/style.css` |
| Has a Sign up button | No. Links only to GitHub | n/a. Its pages link to `<APP_URL>/signup` and `<APP_URL>/` |
| Links to terms/privacy | No | Each other |

What depends on each:

- **`landing/`**: only docs (`docs/deploy-landing-page.md`, `docs/move-to-openpocket.md`, `docs/roadmap.md`, `site/README.md`, CLAUDE.md "Legal pages" entry). No code, workflow, Dockerfile or script reads it. The app only knows its *address*: `LANDING_URL` (`config.ts`, `.env.example`, default `https://getopenpocket.vercel.app`), used by the root redirect in `index.ts` and asserted in `scripts/ui-check.mjs` and `scripts/e2e-signup.mjs`.
- **`site/`**: `Dockerfile` (`COPY site/src site/src`), `apps/api/src/routes/landing.ts` (reads `site/src`, `SITE_DIR` override) and `landing.test.ts`, `site/build.mjs`, `.env.example`, `docs/hosted-deployment.md`. `deploy.yml` and `templates/deploy-cloudrun.yml` only list `site/*` among the paths that count as visual (preview rule). No workflow builds or deploys either folder; Vercel does, from its own project settings.
- No firebase, static-preview or Cloud Run hosting config touches either folder. Preview type `static` (`templates/static-preview.yml`) is for apps OpenPocket builds, not for this site, so it is not involved.

Naming problem the migration left: the file `routes/landing.ts` serves the *legal* pages, while the *landing page* is `landing/`. That is the confusing part.

## 2. Recommendation: keep `site/`, merge `landing/` into it

Why `site/` and not `landing/`: it already holds the code the app depends on (Dockerfile, `routes/landing.ts`, tests), so keeping it avoids touching the image and the app route. The old public repo's Vercel project already used Root Directory `site`. "Site" covers landing and legal pages. `landing/` would force renaming the legal source the app reads.

Target layout (one Vercel project, Root Directory `site`):

```
site/
  index.html            landing page (from landing/index.html)
  landing/style.css     landing styles (from landing/src/style.css; renamed to not clash with legal style.css)
  src/                  legal pages exactly as today (the app and the Dockerfile keep reading site/src)
  build.mjs             vite build for the landing, then the existing placeholder step for src/*.html into dist/
  package.json, vercel.json  (from landing/, headers and cache rules kept)
  README.md
```

Steps (in order, each its own task, see Suggested tasks):

1. Move `landing/` files into `site/`, merge `package.json`/`vercel.json` (Vite multi-page: `index.html` plus the legal pages as extra inputs, so one `dist/` has `/`, `/terms`, `/privacy`). Delete `landing/`. Keep `cleanUrls`, the cache and security headers.
2. Update docs and CLAUDE.md that say `landing/` or "separate Vite site" (`docs/deploy-landing-page.md`, `docs/move-to-openpocket.md` step 7 and the plan-650 drain step, `docs/roadmap.md`, `site/README.md`, the CLAUDE.md "Legal pages" entry and `LANDING_URL` wording). Rename `routes/landing.ts` to `routes/legal.ts` only if the owner wants (Q3); not needed.
3. Owner, in Vercel: set the landing project's Root Directory to `site` (or create the project), redeploy, check the preview.
4. Only then add the domain.

Risks:

- **Vercel Root Directory**: if the live landing project is already `landing`, deleting the folder breaks its next deploy until step 3 is done. Do step 3 in the same window as the merge, or merge the move first and leave `landing/` as a one-line redirect file for one release (no: simpler is the owner switching the setting right after merge; the live page stays up on the last good deployment).
- **Redirects**: no URL changes. `/` stays the landing, `/terms` and `/privacy` appear on the static site as well as on the app, and the app's root redirect still goes to `LANDING_URL`, so nothing needs a redirect. The old `openpocket.vercel.app` is someone else's and is left alone (plan #481 Q2).
- **Placeholders**: the legal pages carry `{{APP_URL}}`; the Vite build must run the same replacement and fail on an unknown placeholder, as `build.mjs` does. Add a test or build check.
- **Dockerfile / deploy workflow**: unchanged as long as the legal sources stay in `site/src`. Moving them would be a pipeline change and is avoided.
- **Preview rule**: `site/*` is already visual, so a change here gets a preview only if it has a preview type that serves it; with none, it is Ready on checks and the owner reviews the Vercel preview of the PR. Worth saying in the task.
- **Plan #650 / `docs/move-to-openpocket.md`** say Root Directory `landing` (see Q1).

## 3. Where the signup journey lives

- **Landing page** (marketing, one Sign up button): `site/index.html`, static, no secrets, no cookies. The button is a plain link to `<APP_URL>/signup`. It needs a Sign up link and links to terms and privacy added (it has neither today).
- **Intro page with "Continue with GitHub"**: stays `/signup` in the app (`routes/welcome.ts`, already built, server-rendered). It must be served by the app because it starts the GitHub OAuth redirect with state and cookies and then goes to `/welcome`. Putting it on the static site would mean a second page that still has to call the app. The journey steps after it (`/welcome`) are the web app, as plan #481 decided.
- **Docs and guides**: the guides are `docs/guides/*.md`, rendered by the app at `/guides` (one source, in-app modal and public page, plan #481 part 2). Keep it that way; the landing links to `<APP_URL>/guides`. Product docs beyond guides stay in the repo's `docs/` for now; no docs section on the static site until the owner asks (Q4).
- **Same domain**: the static site owns the root of the OpenPocket domain; the app lives on a subdomain (for example `app.<domain>`) and is the `APP_URL`/`PUBLIC_URL` and GitHub App address. Reason: the app uses cookies, CSP and `/api`, and an app-under-a-path setup needs a proxy rewrite from the static host. Today the app is on a free `*.vercel.app` name (plan #481 Q), so this only becomes real when the domain is bought; until then the two have different hosts and the root redirect (`LANDING_URL`) already connects them. When the domain exists, `LANDING_URL` becomes the root, `PUBLIC_URL` the subdomain.

## 4. Overlaps with other plans

- **#481 (signup and guides)**: Q1 said the landing page is in the monorepo; this plan agrees. Its task 9 ("Landing page change: Sign up button to `/signup`") has not been done; this plan keeps it as a task after the move. Its "legal pages on the landing page" answer fits one `site/`.
- **#650 (move into OpenPocket)** and `docs/move-to-openpocket.md` step 7 say Root Directory `landing`. If `site/` is kept, they are updated; raised as Q1 rather than changed silently.
- Other open plans (#296, #303, #325, the branches `catchier-readme-for-newcomers` and `per-project-task-codes-like-op-2`) do not touch either folder.

## Suggested tasks

1. Merge the landing page into site: moves `landing/` into `site/` as one Vite site with the legal pages, deletes `landing/`, keeps `site/src` for the app and the Dockerfile unchanged (a build change, no UI change).
2. Update docs and CLAUDE.md for the one folder: fixes `docs/deploy-landing-page.md`, `docs/move-to-openpocket.md`, `docs/roadmap.md`, `site/README.md`, CLAUDE.md and plan 650's drain step (after 1).
3. Landing page Sign up call to action: a Sign up button to `<APP_URL>/signup` plus terms and privacy links in the footer of `site/index.html` (visual; after 1).
4. Owner step: point the Vercel project's Root Directory at `site` and redeploy (manual, after 1).
5. Domain: root for the site, subdomain for the app, update `LANDING_URL`, `PUBLIC_URL` and the GitHub App URLs (manual, after 4 and Q2).

## Open questions
### Q1. Do you accept `site/` as the one folder and `landing/` deleted?
Context: Plan #650 and `docs/move-to-openpocket.md` currently say the landing's Vercel Root Directory is `landing`; choosing `site/` changes them. The alternative (keep `landing/`, move the legal pages into it) means changing the Dockerfile and the app route.
Assumed: Yes, `site/` is the one folder; the docs are updated and the Vercel Root Directory becomes `site`.
Type: business
Answer: Yes, `site/` is the one folder; the docs are updated and the Vercel Root Directory becomes `site`. Owner accepted the recommendation (30 Nov 2026). Note: task #667 (landing page and signup) is paused and was building into `landing/`; it must move into `site/` when resumed.

### Q2. Should the app move to a subdomain of the OpenPocket domain, with the landing at the root?
Context: This decides where the signup journey lives once the domain is pointed. Until then the app stays on its `*.vercel.app` name and nothing changes.
Assumed: Yes, landing at the root, app on `app.<domain>`, set up only when the domain is bought.
Type: business
Answer: Yes, landing at the root, app on a subdomain (app.<domain>). Owner update (30 Nov 2026): the domain has been bought, it is openpocket.cloud, so the subdomain setup is no longer waiting on a purchase. Do not set it up in this task; it is a later step.

### Q3. Do you want the confusing file `routes/landing.ts` renamed to `routes/legal.ts`?
Context: It serves the legal pages, not the landing page; the rename is small but touches imports and tests.
Assumed: No, leave the name; mention it in the docs.
Type: technical
Answer: No, leave the name; mention it in the docs.

### Q4. Should product docs get a public section on the site now?
Context: Guides already have public pages in the app at `/guides`; anything more is extra build and upkeep.
Assumed: No, the landing links to `/guides` on the app and nothing else for now.
Type: business
Answer: No, the landing links to `/guides` on the app and nothing else for now.
