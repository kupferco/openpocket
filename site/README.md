# Public site (landing page and legal pages)

Static site (plan #481 part 3, OP #502). One Vite site (OP #670): `index.html` is the landing page (`landing/style.css`), `src/` holds the legal pages `/terms`, `/privacy`, which the app and the Dockerfile also read. `build.mjs` runs Vite, then adds the legal pages. See `docs/deploy-landing-page.md`; do not invent another site. The pages link to `<APP_URL>/signup`. The app's `apps/api/src/routes/landing.ts` serves the legal pages from `src/`, not the landing page; its name is kept on purpose.

**Domain (owner decision, OP #663 Q2, 30 Nov 2026):** the domain is `openpocket.cloud` (bought). The landing page and legal pages are the root of it; the app moves to a subdomain (`app.openpocket.cloud`). DNS and the URL changes (`LANDING_URL`, `PUBLIC_URL`, the GitHub App URLs) are a separate later step and are not done yet.

```bash
APP_URL=https://<hosted-app>.vercel.app CONTACT_EMAIL=you@example.com (cd site && npm ci && node build.mjs)   # writes site/dist
```

## Deploy (Vercel)

Create a Vercel project from this repo with **Root Directory** `site`. `vercel.json` sets the build. Set the env vars
`APP_URL` and `CONTACT_EMAIL` (and `LEGAL_UPDATED` when the legal text changes). The app serves the same pages itself at `/terms` and `/privacy`. `LANDING_URL` on the app (default
`https://getopenpocket.vercel.app`) is where a signed-out visitor at the root goes.

## Manual steps for the owner

- Later: point `openpocket.cloud` at the Vercel project (Settings, Domains) and move the app to its subdomain. A separate step.
- Pick and claim the hosted app's `*.vercel.app` name, then set `APP_URL` here and create the GitHub App against it.
- Read the terms and privacy text (`src/terms.html`, `src/privacy.html`). They are plain-language drafts, not legal advice.
- The old `openpocket.vercel.app` address belongs to someone else: nothing here redirects or deletes it.
