# Deploying the landing page

The landing page is a static Vite site in `landing/` (copied from the earlier public repo when the project moved, OP #653). No tracking, no cookies, no backend. The legal pages are a separate site in `site/`.

## Local checks

```sh
cd landing
npm ci
npm run build    # output in landing/dist
```

## Vercel settings

`landing/vercel.json` holds the build settings, cache headers and security headers. In the Vercel project set **Root Directory** to `landing`; Vercel then picks up the framework (Vite), `npm run build` and `dist` from that file. Production branch: `main`.

## Manual steps for the owner

1. If the landing page's Vercel project still points at the old public repo with Root Directory `site`, change the repository to the new one and the Root Directory to `landing`, then redeploy.
2. Optional: a custom domain under Project Settings, Domains.
3. When the demo video exists, replace the placeholder block in `landing/index.html` (the `<figure class="video">`) with a `<video>` tag or an embed.
