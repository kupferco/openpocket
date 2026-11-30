# Sketches

A sketch is a throwaway visual preview made in the conversation before any task. It is not a task:
no number, no notifications, no run, branch, PR or checks, and it never deploys. Only a kept sketch
becomes a real task (later parts of `docs/plans/sketch-stage.md`).

Built so far (part 1, storage):

- Tables `sketches` and `sketch_versions` (`schema.sql`). Sources (HTML, CadQuery, markdown) are
  in Postgres, redacted; PNG and GLB files are in the Cloud Storage bucket `SKETCH_BUCKET`
  (`<prefix>-sketches-<gcp project>`, made by `deploy:ci-setup`, 31-day lifecycle as backstop).
  Without the variable (local, previews) files are refused and sources still work.
- MCP tools: `start_sketch`, `revise_sketch`, `show_sketch`, `list_sketches`, `discard_sketch`.
- Soft cap of 10 versions per sketch; past it `revise_sketch` asks for `confirm_over_cap`.
- Expiry sweep (`sweepSketches`, runs with the task sweep): unkept sketches go 3 days after last
  activity; kept ones 30 days after keeping, with one notification 3 days before, and their
  `drafts/*` branch is deleted with them.
- Part 5, keeping: `keep_sketch` (MCP) writes `drafts/<id>-<slug>/` (source, files, `SKETCH.md`) on a
  `drafts/<id>-<slug>` branch from the default branch through the GitHub API, no run, no PR. The sketch
  becomes `kept`. The agent calls it when the owner says anything meaning "keep this one", and asks if
  unclear. `drafts/*` deploys nowhere (OpenPocket's `deploy.yml` ignores it; app templates only deploy
  `main` and PRs). Only production OpenPocket writes; test copies refuse.
- Links point to `/sketch/<id>/<version>`; the viewer route comes in part 2.

CAD sketches (part 4):

- OpenPocket's server renders CAD itself. `start_sketch` / `revise_sketch` with kind `cad` send the
  CadQuery script to the render connector (`CAD_RENDER_URL`, optional `CAD_RENDER_TOKEN`; contract in
  `cadrender.ts`) and store the four views (`iso`, `front`, `top`, `side` PNG) and `model.glb` as the
  version's files. Artifacts passed by the caller are used instead and no render call is made.
- A failed or slow (90 s) render returns a plain message and creates no version.
- The sketch page shows the renders and an "Open in the 3D viewer" button: the existing viewer at
  `/viewer?sketch=<id>&v=<n>&name=model.glb`, reading the model through the public sketch link (no sign-in).

Onboarding and apps (part 8):

- Per-project kinds: `projects.sketch_kinds` (default `cad`, `ui`, `copy`), set through the project
  patch (`sketchKinds`). `start_sketch` refuses a kind the project doesn't offer and says which are.
- Onboarding writes a "Drafts from sketches" section into every app's CLAUDE.md block (`DRAFT_RULES`,
  `onboard.ts`): read `SKETCH.md` first, integrate the draft and add tests, delete the
  `drafts/<id>-<slug>/` folder in the task's commits, never create `drafts/*` branches. Re-sync
  updates existing apps.
- App template `deploy-cloudrun.yml`: checks and previews skip PRs whose head is `drafts/*`, and
  production deploys only from `main`, so a drafts branch deploys nowhere.
- Sketches read the project's design tokens only (colours, fonts, spacing, corner radius) with
  `read_file`; never component code.
- Advice only: for wiring-heavy requests the agent suggests a task but still sketches if the owner insists.
