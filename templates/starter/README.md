# OpenPocket starter

Vite + React front end, Node functions in `api/` (Vercel), tests with `node --test`.

```sh
npm install
npm run dev        # front end
npm test
npm run build      # writes public/build-version.json, typechecks, builds
```

`src/VersionToast.tsx` polls `/build-version.json` every 10 s and shows
"New version ready: refresh" (preview deployments refresh by themselves).
Schema changes go only in `db/schema.sql`. Agent rules are in `AGENTS.md`,
`CLAUDE.md` and `.github/copilot-instructions.md`.
