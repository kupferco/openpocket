# OpenPocket project memory

Curated map. Rules live in `CLAUDE.md` (read it; it holds the deliberate decisions per task). Intro: `README.md`.

## Architecture
- Stack: npm workspaces, TypeScript. Express 5 API, Postgres (`pg`, Neon), XState for lifecycle, React 19 + Vite web app, one Cloud Run service. source: package.json
- `apps/api/src/` flat (about 500 files, `x.ts` + `x.test.ts`; pure rules in `x.ts`, DB/GitHub glue in `xwire.ts`). source: apps/api/src
- `apps/api/src/routes/` Express routers (admin `/api`, hooks, githubhook, oauth, runner, firstrun, sketch, landing). source: apps/api/src/routes
- `apps/api/src/repos/` SQL per table (tasks, projects, rounds, releases, orgs, settings...). source: apps/api/src/repos
- `apps/web/src/` admin UI: board, features, admin area (`team.tsx`), first run. Shared pure rules with the API (`taskref.ts`, `taskrules.ts`). source: apps/web/src
- `apps/agent/` the local runner agent (`openpocket-agent.mjs`), self-updates; built by `scripts/build-agent.mjs`. source: apps/agent
- `templates/` workflows copied into app repos; `scripts/deploy.sh` Cloud Run deploy; `site/` public landing + legal (own Vercel project). source: templates
- `docs/` plans (`docs/plans/<n>-<slug>/`), guides (`docs/guides/`, served by the app), `docs/features.md`, `docs/machines.md`, `docs/project-contract.md`, `docs/roadmap.md`.
- `.openpocket/` project.json (database none, health `/api/me`), `dev.sh` (preview start), `screenshots.json`. source: .openpocket/project.json

## Entry points
- Server: `apps/api/src/index.ts` (boot, mounts routes, applies `schema.sql` each start). source: apps/api/src/index.ts
- Task logic: `service.ts` (~5.5k lines: start/continue/refresh, deploys, sweep). source: apps/api/src/service.ts
- MCP tools: `mcp.ts` (one tool per voice action; task args take refs). source: apps/api/src/mcp.ts
- Onboarding of app repos: `onboard.ts` (workflow, CLAUDE.md block, secrets, webhook). source: apps/api/src/onboard.ts
- Schema: `schema.sql`, additive and `IF NOT EXISTS` only. source: apps/api/src/schema.sql

## Where the rules live
- Lifecycle states/transitions: `lifecycle.ts`, `transition.ts`, `stuck.ts`. source: apps/api/src/lifecycle.ts
- Status shown to people: `status.ts`; change kind `changetype.ts`, `kind.ts`; preview rule `previewrule.ts`.
- Roles: `permissions.ts` (`can()`); orgs `orgs.ts`; approvals `approvals.ts`; settings `settings.ts`, `settingslayers.ts`.
- Features (releases): `releases.ts`, `releaseengine.ts`, `staging.ts`, `fastmode.ts`, `conflictengine.ts`.
- Deploy/prod: `prodtrain.ts`, `prodlock.ts`, `directdeploy.ts`, `proddeploy.ts`, `deployafter.ts`.
- Failures: `failure.ts`; conflicts `conflicts.ts`, `resolver-script.ts`; autopilot `autopilotengine.ts`.
- Old pre-rename names live only in `legacy.ts`; `legacy.test.ts` fails otherwise, so never write them elsewhere, memory included. source: apps/api/src/legacy.ts

## Commands
- `npm run api` (:8080), `npm run web` (:5180), `npm run typecheck`, `npm run build`, `npm test` (api, web, agent, scripts), `npm run ui:check` (needs local Postgres), `npm run test:affected`.
- Single API test: `npm run test:only -w @openpocket/api -- src/x.test.ts` (env vars preset in the script). source: apps/api/package.json
- CI: `.github/workflows/deploy.yml` (unit, browser, check, deploy); `openpocket.yml` runs the coding sessions. source: .github/workflows/deploy.yml

## Glossary
- Task ref `OP-12` (per project, `tasks.project_number`) vs `tasks.id` (global, machine-read). source: apps/api/src/taskref.ts
- Feature = release in code/tables; `OP-F31` ref. Every task is in a feature. source: apps/api/src/releases.ts
- Round = one row in `task_rounds` (start, follow-up, deploy, stop). Paused = state `stopped`.
- Going live = merged, prod deploy not yet reported; Live only after the declared run succeeds.
- Machine = runner (GitHub Actions or a local agent). Preview host = machine serving previews.
- Modes: single (one owner) and multi (hosted, GitHub App sign-in).

## Gotchas
- Tests that scan the repo (`gates.test.ts`, `legacy.test.ts`, `scrub.test.ts`, task-ref guards) fail on copies of rules or old names; add to `scripts/always-run-tests.mjs` when new. source: scripts/always-run-tests.mjs
- Every MCP tool takes a ref where it takes a task id; a test fails on a raw numeric id (OP #665). source: apps/api/src/mcptaskarg.ts
- Schema changes must be additive; applied on every start. source: apps/api/src/schema.sql
- GitHub writes throw unless `OPENPOCKET_ENV=production`. source: apps/api/src/config.ts
- Plan/diagnosis docs must not contain instance addresses (OP #677). source: apps/api/src/docscrub.ts
- PRs opened by `GITHUB_TOKEN` trigger no workflows, so OpenPocket opens PRs itself.
- Colours are CSS variables; `ui:check` enforces 4.5:1 contrast. source: scripts/ui-check.mjs
