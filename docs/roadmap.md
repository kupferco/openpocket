# Roadmap

Later features, not in the current build.

- **Move projects between workspaces and organisations** (plan #482 Q9). Not in the MVP: the workspace modal shows the button disabled with "Coming later".
- **OpenPocket on Vercel.** Running OpenPocket itself on Vercel (with Neon) is the planned end state. Google Cloud Run is the temporary host: its service names and URL stay as they are until a custom domain is chosen, and the rename happens together with it.
- **Other deploy targets for apps.** Vercel and others as deploy targets besides Cloud Run, parameterised in `templates/`.
- **A private mirror is not planned.** The earlier idea of a private mirror with a publish script is dropped in favour of one repo.
- **Landing page.** It lives in this repo (monorepo), in `site/` together with the legal pages (OP #670; `landing/` is gone). Next: the domain `openpocket.cloud` (bought) for the landing page at the root, the app on a subdomain (`app.openpocket.cloud`), with `LANDING_URL`, `PUBLIC_URL` and the GitHub App URLs changed together. Not done yet.
- **Task code.** Done in OP #665: OpenPocket's own task code is `OP` (it was `VIB`), switched once at start by `codeswitch.ts` with no alias kept, so `VIB-625` no longer resolves and `OP-625` is the same task. Numbers were not changed. Still to come: PR titles, commit subjects and run names use the ref (plan #657 steps 3 and 4).
- **Screenshots stay outside the repo.** `ui:check` is the only source and keeps its output out of git.
