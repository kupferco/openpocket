# Deploying the landing page

The landing page and the legal pages (terms, privacy) are one static site in `site/` (OP #670; the landing page came from the earlier public repo, OP #653, and lived in `landing/`, now deleted). `site/index.html` is the landing page, `site/landing/style.css` its styles, `site/src/` the legal pages. `node build.mjs` runs Vite for the landing page, then copies the legal pages beside it and fills their placeholders. No tracking, no cookies, no backend. Note: the app's `apps/api/src/routes/landing.ts` serves the legal pages from `site/src`, not the landing page; its name is kept on purpose.

**Domain (owner decision, OP #663 Q2, 30 Nov 2026):** the domain is `openpocket.cloud` (bought). The landing page and legal pages are the root of it; the app moves to a subdomain (`app.openpocket.cloud`). DNS and the URL changes (`LANDING_URL`, `PUBLIC_URL`, the GitHub App URLs) are a separate later step and are not done yet. The landing links only to `<APP_URL>/guides` and `/signup` for now; there is no docs section on the site.

## Local checks

```sh
cd site
npm ci
npm run build    # output in site/dist: /, /terms, /privacy
```

## Vercel settings

`site/vercel.json` holds the build settings, cache headers and security headers. In the Vercel project set **Root Directory** to `site`; Vercel then picks up `npm ci`, `node build.mjs` and `dist` from that file. Set `APP_URL` and `CONTACT_EMAIL` there for the legal pages. Production branch: `main`.

## Manual steps for the owner

1. If the landing page's Vercel project still points at the old public repo with Root Directory `site`, change the repository to the new one and the Root Directory to `site` (also when it already points at this repo with `landing`), then redeploy.
2. Later, once the domain step is planned: add `openpocket.cloud` under Project Settings, Domains, and update the app's URLs (see the domain note above). Not part of the folder move.
3. When the demo video exists, replace the placeholder block in `site/index.html` (the `<figure class="video">`) with a `<video>` tag or an embed.
