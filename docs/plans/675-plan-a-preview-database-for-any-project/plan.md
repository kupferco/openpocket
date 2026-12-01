# Plan: Plan a preview database for any project

- Task: #675
- Title: Plan a preview database for any project
- Date: 2026-11-30
- Link: https://viber-f7sxvx63aq-nw.a.run.app/?task=675

## Goal

Every project, today's and tomorrow's, gets a working preview database on a preview machine without special setup, so
`.openpocket/dev.sh: DATABASE_URL: This version has no database url yet` never happens. OpenPocket's own tasks (#665, #670,
#672) then get a preview the owner can look at. We do not patch OpenPocket's `dev.sh`; the fix is in the agent and the contract.

## 1. How a preview gets its database today, and why OpenPocket gets none

There are three separate paths, and only one of them reaches the preview machine.

| Path | Who uses it | How the database is made |
|---|---|---|
| A. GitHub / Cloud Run PR preview of OpenPocket itself | `deploy.yml` | `ensurePreviewDatabase` (`db.ts`) runs `CREATE DATABASE viber_preview_<n>` on the viber-staging Neon server (`config.serverUrl`), schema from `schema.sql` on start, fake data from `seed.ts`. Works, but is hard-wired to OpenPocket and needs a server URL. |
| B. Vercel apps on GitHub | Neon through Vercel (OP T28/T29) | `neonpreview.ts`: branch `preview/pr-<n>` from `preview-seed`, `DATABASE_URL` set as a Vercel Preview variable. Needs a Vercel link and a Neon connection (`neonconnect.ts`). |
| C. Preview host (the Mac agent, plans #475, #590) | every served project | `previewslots.ts` `collectDb` asks `previewDbUrl(projectId, taskId)`: a database task gets `preview/pr-<n>`, everything else the shared `preview-shared` branch (made from `preview-seed`); without Neon, `ensureSqlShared` makes `<app>_preview` on the server named by `PREVIEW_DATABASE_URL`. The url is sealed to the machine (`slotDb`) and the agent passes it as `DATABASE_URL` to `.openpocket/dev.sh`. |

Why OpenPocket gets nothing on path C:

1. `databaseCanBeMade(projectId)` (`sharedpreviewwire.ts`) is true only with `PREVIEW_DATABASE_URL` set on the production
   instance, or a Neon link for the project. OpenPocket has neither: it is not linked to a Vercel project (it runs on Cloud Run),
   and nobody set `PREVIEW_DATABASE_URL`.
2. Neon is reached only through the Vercel link (`neonLink`), and `answerDatabase` (`justintime.ts`) refuses with "link it first"
   when `projectLinked` is false. So the owner's one way to get a database is closed for every Cloud Run project.
3. `.openpocket/dev.sh` of OpenPocket demands `DATABASE_URL` (`:?`). Because nothing can make one, the version starts without it
   (before #666's `holdForDatabase`, which only holds when a database *can* be made) and the script dies at line 9.
4. The framework has no answer for "the project needs a database and none can be made". It depends on the owner's cloud accounts.

The root cause is a design gap, not a bug in `dev.sh`: **a preview's database is tied to accounts (Vercel, Neon, a server URL)
instead of to the machine that runs the preview.**

## 2. Options for the framework answer

### Option A. The agent starts a throwaway local Postgres (recommended default)
The agent keeps one Postgres server per machine, started on demand, and one database per version inside it.
- **Needs installed:** a Postgres binary on the Mac (`brew install postgresql@16`; the agent already finds `postgres`, `initdb` and `pg_ctl` if present). A first run can offer one command to install; no Docker needed. Alternative: a bundled embedded Postgres (e.g. `embedded-postgres` npm binaries, about 50 MB download once); decided in Q2.
- **Cost:** nothing. No account, no network, no GitHub Actions minutes. The server idles at about 30 MB.
- **How it works:** `initdb` once in `~/.openpocket/pg/data`, listen only on a unix socket or `127.0.0.1` on a free port, trust auth for the local user. Per version: `CREATE DATABASE op_<project>_<task>`, load schema, load seed, hand `DATABASE_URL=postgres://127.0.0.1:<port>/op_...` to the slot.
- **Schema and fake data:** the contract below (section 3): `db/schema.sql` (the same Atlas file OpenPocket already uses for `preview.db.migrate`), then the project's seed command. Schema is applied from the version's own worktree, so a database task simply gets the changed `schema.sql` and a fresh database; nothing shared is touched.
- **Database tasks:** the version's own database is dropped and recreated from schema plus seed whenever `schema.sql` or the seed file changes (digest of both). No plan, no approval, nothing destructive exists: it is throwaway. "Loses data" prompts only apply to the shared Neon path.
- **Cleanup:** drop the database when the slot is evicted or the task ends; on agent start drop databases of versions that no longer exist; stop the server after idle (2 h, like dev servers). Databases never leave the machine and are never backed up.
- **Limits:** not available on GitHub or Cloud previews (no machine); data is per machine, so a second machine has its own copy; Postgres only (a MySQL/SQLite project is out of scope, SQLite needs nothing from us).

### Option B. An OpenPocket-managed Neon account, not tied to Vercel
OpenPocket holds one Neon API key (or the owner connects Neon without Vercel) and makes `preview-seed`, `preview-shared` and `preview/pr-<n>` branches per project, with the url handed out through the existing `previewDbUrl` path.
- **Needs:** a Neon account and API key per instance (or per org in multi mode), a seed branch per project loaded once.
- **Cost:** Neon free tier is one project and limited hours; a project per app and a branch per database task exceed it with many projects. Real money and a key to protect at scale in the hosted product.
- **Pros:** works for GitHub/Cloud previews too (a url reachable from the internet), shared across machines, supports branching of real data shape.
- **Cons:** the owner and each new user must create and connect an account before a preview works: exactly the special setup we want to remove. Seed loading still needs the same contract.
- **Fit:** this is what paths B and C already do once linked; the change is only removing the Vercel precondition (`projectLinked`).

### Option C. Both, with a clear order (recommended)
For each version, the first rule that applies wins:
1. The project's own setting says no database (`needs_database` false and no `db/schema.sql` and no seed command): none, nothing is made.
2. Neon is connected for the project (with or without Vercel, after Option B's small change): Neon url, as today.
3. `PREVIEW_DATABASE_URL` is set on the instance: a database on that server, as today.
4. Otherwise: the machine's local Postgres (Option A).
GitHub and Cloud previews, which have no machine, keep rules 2 and 3 only; without them the project's preview workflow supplies its own database (as today) and OpenPocket reports "No preview database here" in plain words, never a crash.
Honest comparison: A alone fixes every project with a preview host today at zero cost and zero setup beyond one install. B alone keeps the account burden. C costs one extra decision point but loses nothing; **recommend A first, B's "no Vercel needed" later (Q1).**

## 3. The contract a project follows (to be written into `docs/machines.md` and `docs/guides/local-preview.md`)

What `.openpocket/dev.sh` can rely on, for every project:
- `PORT`, `HOST` (127.0.0.1), `OPENPOCKET_API_PORT`, `OPENPOCKET_PREVIEW_TASK`, `APP_ENV=preview` (as today).
- **`DATABASE_URL` is always set when the project declares a database**, never half-set: either the preview database is ready or the version is not started and the reason says what is missing. A project that declares none gets no `DATABASE_URL` and must not ask for one (`${DATABASE_URL:-}`).
- Declared in `.openpocket/project.json` (already written by onboarding): `"database": { "engine": "postgres", "schema": "db/schema.sql", "seed": "npm run seed" }`. Defaults: engine `postgres`, schema `db/schema.sql` if the file exists, seed none. `"database": false` says none.
- The seed command runs after the schema, with `DATABASE_URL` and `APP_ENV=preview` set, must be safe to run on an empty database, fake data only (never production), and finish in under 60 s. Its output lands in the version's log.
- Apps that create their own schema on start (OpenPocket's `schema.sql` is applied on every start) may declare no schema; the database is created empty and the app does the rest. Seed then runs after the app is up, or is done by the app (`PREVIEW_ID`/`SEED_REV` as OpenPocket does today); decided per project by the `seed` field and documented.
- OpenPocket's own `dev.sh` then drops the `:?` check and relies on this contract (its seed is its start-up `seed.ts`).

## 4. What changes in the engines (kept small)

- **Rule files.** The business rules live in the central files, not in the wires:
  - `apps/api/src/taskrules.ts`: "does this version need a database, and where does it come from" as one pure function `previewDatabaseSource(project, task, env)` returning `none | neon | server | local`, in the order of Option C. Today the same question is answered in three places (`collectDb`, `databaseCanBeMade`, `holdForDatabase`). `needsOwnDatabase` moves here.
  - `apps/api/src/status.ts`: one plain status/reason for "preview database not ready / cannot start: Postgres is not installed on <machine>" so the board never says only "No preview yet". Wording lives in this file.
  - `apps/web/src/tasks.ts`: shows that reason on the task card and the Machines page; no rule logic added there.
  - A test fails if `justintime.ts`, `sharedpreview*.ts` or the agent re-implement the source choice (same pattern as `gates.test.ts`).
- **API.** `collectDb` asks the pure rule; for `local` it sends no url but a `slotDbSpec` (`engine`, `schema` text digest, `seed` command) so no secret travels. `answerDatabase`: remove the "link it first" dead end for non-Vercel projects: say "Previews on your machine use a local database, nothing to set up" or offer Neon without Vercel.
- **Agent (version bump, picked up by self-update).** New module: locate or install Postgres, `initdb`, start/stop with idle timeout, create/drop database per version, run schema (via `psql -f`; Atlas is not needed for a throwaway database) and the seed, return the url in `slotEnv`, report `db: { source: 'local', state, digest }` in `load.slots`. Preflight at heartbeat: `capabilities.postgres: true|false` so the server knows before it assigns a version.
- **Hold rule.** Replaces #666's `holdForDatabase(canBeMade)`: a version waits for a database only when the source is `local` and the machine reports Postgres ready, `neon`/`server` and the job is queued; otherwise it fails with the status reason instead of starting without a url.
- **Not changed:** Neon/Vercel code, the PR preview workflows, the Cloud Run preview path of OpenPocket itself (path A), approval and deploy rules.

**Overlap with other work.** Task #666 (branch `feat/local-preview-works-for-any-project`, open) already changes `previewslots.ts`, `sharedpreview.ts`, `sharedpreviewwire.ts` (`holdForDatabase`, "if DATABASE_URL is needed and cannot be made, say so") and the agent. This plan builds on it and replaces its `canBeMade` with the pure rule; merge #666 first (Q4). Plans #475 (preview host; its Q9 decided how the shared copy is kept up to date) and #590 (dev server, start script) are extended, not contradicted: Neon stays the shared copy where linked; a local database is per machine. Plan #480's "no tunnels" is unrelated.

## 5. What could break, and how to check

| Risk | Check |
|---|---|
| Local seed accidentally pointed at a real database | The url is built by the agent from its own server only; a test fails if `DATABASE_URL` from the repo's `.env`/secrets is ever used for a preview, and the slot env drops inherited `DATABASE_URL` (as `APP_ENV` is forced today). |
| A project that needs no database starts waiting for one | Source rule `none` test table: no declaration + no schema file + no `needs_database` = no wait, no env var. |
| Projects on Neon change behaviour | Order test: with Neon linked the source is `neon`, same urls as today (existing `sharedpreview.test.ts`, `previewslots` tests stay green). |
| Postgres missing on the Mac | Agent test with a fake `PATH`: capability false, version fails with the status text and a copyable install command; the board shows it. |
| Orphan databases/ports pile up | Agent test: evict drops the database; restart removes databases of unknown versions; idle stop. |
| Schema/seed changes not picked up | Digest test: change `schema.sql` => database recreated; unchanged => reused, data kept. |
| Two versions collide | Names include project and task; port from the existing range; test with two slots at once. |
| Real check | Run OpenPocket's own #672 version on the Mac, open the fixed address, sign in with the preview test login, see seeded tasks. Then one non-Node demo project with only `schema.sql`. |

## 6. Build order (few, bigger tasks)

Each task leaves the app working: until task 1 is on, nothing changes for anyone.

1. **Local database on the machine (agent + contract + engine rule):** the agent's Postgres module, `db` declaration in `project.json`, `previewDatabaseSource` in `taskrules.ts`, hold rule, status reasons in `status.ts`, agent version bump, tests, contract in `docs/machines.md` and `docs/guides/local-preview.md`, OpenPocket's `dev.sh` loses the `:?` (after the agent is rolled out). (after #666 is merged)
2. **Remove the Vercel precondition for Neon and show the reasons:** `answerDatabase`/`justintime.ts` no longer say "link it first" for non-Vercel projects, optional Neon without Vercel (Option B), "No preview database here" for GitHub/Cloud previews. Business wording in the rule files only.
3. **Machines page and task card (visual):** Postgres capability per machine, database source per version, "Reset local data" button; reason on the card. (after 1)

## Open questions
### Q1. Should the local database on the machine be the default now, with Neon-without-Vercel only later?
Context: the local database costs nothing and needs no account; Neon without Vercel needs an account and key for every new user.
Assumed: Yes, local first; Neon without Vercel is a later, smaller task.
Type: business
Answer: Yes, local first; Neon without Vercel is a later, smaller task.

### Q2. Is "install Postgres once with Homebrew" acceptable, or should the agent bring its own Postgres?
Context: Homebrew is already on your Mac; a bundled Postgres adds a download of about 50 MB but no manual step for people who come after you.
Assumed: Use an installed Postgres (Homebrew) now and show the exact install command when it is missing; a bundled one later if people ask.
Type: technical
Answer: Use an installed Postgres (Homebrew) now and show the exact install command when it is missing; a bundled one later if people ask.

### Q3. Is a database declared in `.openpocket/project.json` (schema file, seed command) the right contract?
Context: it is the one file onboarding already writes and every project has; a project with no declaration gets a database only if `db/schema.sql` exists.
Assumed: Yes. Defaults: `db/schema.sql` when present, no seed, `"database": false` to say none.
Type: technical
Answer: Yes. Defaults: `db/schema.sql` when present, no seed, `"database": false` to say none.

### Q4. Should this wait until task #666 (local preview works for any project) is merged?
Context: #666 changes the same files (`previewslots.ts`, `sharedpreview*.ts`, the agent) and adds the hold-until-database rule this plan replaces.
Assumed: Yes, merge #666 first and build on it.
Type: business
Answer: Yes, merge #666 first and build on it.

### Q5. Is a throwaway database that is dropped when a version is evicted fine, or should data be kept between restarts?
Context: keeping it is a bit kinder to someone clicking through a preview, but a stale database hides schema mistakes.
Assumed: Throwaway: dropped on eviction or task end, recreated on schema/seed change, kept across plain restarts of the agent.
Type: business
Answer: Throwaway: dropped on eviction or task end, recreated on schema/seed change, kept across plain restarts of the agent.

### Q6. What should a GitHub or Cloud preview of a project with no Neon and no server url do?
Context: those previews have no machine, so no local database exists.
Assumed: Leave the project's own workflow alone and show "No preview database here, use the machine preview" on the card; never fail the task.
Type: business
Answer: Leave the project's own workflow alone and show "No preview database here, use the machine preview" on the card; never fail the task.

### Q7. Does this overlap or contradict plan #475 (preview host) or plan #590?
Context: #475 decided the shared preview copy is Neon `preview-shared`; this plan only adds a local source in front when Neon is not connected and keeps Neon where it is.
Assumed: No contradiction; read as an extension of #475 phases 1 and 4 and of #590's start script.
Type: business
Answer: No contradiction; read as an extension of #475 phases 1 and 4 and of #590's start script.

## Suggested tasks
1. Local preview database on the machine: agent Postgres module, `database` declaration in `project.json`, the pure source rule in `taskrules.ts`, status reasons, hold rule, contract in `docs/machines.md` (after #666 is merged)
2. Neon without Vercel and clear reasons for GitHub previews: remove the "link it first" dead end in `justintime.ts`, optional Neon connection for Cloud Run projects (after 1)
3. Machines page and task card for the preview database: capability, source, reset button, reason on the card (visual) (after 1)
