# Roadmap

Later features, not in the current build.

- **Move projects between workspaces and organisations** (plan #482 Q9). Not in the MVP: the workspace modal shows the button disabled with "Coming later".
- **OpenPocket on Vercel.** Running OpenPocket itself on Vercel (with Neon) is the planned end state. Google Cloud Run is the temporary host: its service names and URL stay as they are until a custom domain is chosen, and the rename happens together with it.
- **Other deploy targets for apps.** Vercel and others as deploy targets besides Cloud Run, parameterised in `templates/`.
- **A private mirror is not planned.** The earlier idea of a private mirror with a publish script is dropped in favour of one repo.
- **Landing page.** It lives in this repo (monorepo) rather than in a separate one.
- **Task code.** The project task code changes from `VIB` to `OP` when the repository moves, with no alias kept for the old code.
- **Screenshots stay outside the repo.** `ui:check` is the only source and keeps its output out of git.
