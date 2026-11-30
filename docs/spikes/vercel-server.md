# Spike T38: OpenPocket's server on Vercel functions

Status: **desk findings only. The live measurements are not done.** This run (a cloud coding session) has no
`SPIKE_VERCEL_TOKEN` or `SPIKE_NEON_API_KEY`, and cannot create a Vercel project, so every number below that needs a
deployment is marked **not measured**. Nothing here is invented: where a limit comes from Vercel's published
documentation it says so, and those figures can change, so re-check them when running the live part.

Recommendation: **no-go to T39 until the live part below is run.** The code looks portable, but three
things decide the port and only a deployment can answer them (cron on Hobby, long requests, background work). Per the
milestone brief, T39 and T40 are therefore not built in this task.

## What was checked in the code (measured, no deployment needed)

| Question | Finding |
|---|---|
| Is the MCP endpoint stateless? | **Yes.** `mcp.ts` creates a `StreamableHTTPServerTransport` per request with `sessionIdGenerator: undefined`, so no session lives in memory between requests. This works on functions. |
| Express as one function? | Possible: `export default app` from an `api/index.ts` (Vercel runs Express apps as a function). `index.ts` today calls `app.listen`, runs `migrate()` and the backfills at top level and starts timers, so it needs splitting into a runtime-neutral `app.ts` (routes only) and the existing `server.ts` adapter. |
| Timers | `index.ts` runs the sweep every 60 s (`SWEEP_EVERY_MS`, via the `periodic` job helper) and `setInterval(runDueJobs, 1000)`. A function does not stay alive between requests, so both must move to Vercel Cron plus pokes (below). |
| In-memory state | `prodqueue.ts` (`ProdQueue`, a `Map` per project) is the main one. With `projects.train_durable` on, the queue lives in `prod_batches` and the `prod.batch` job (CLAUDE.md, durable train), so the port needs that switch **on for every project**, and the in-memory queue is not used. Other module-level `Map`s (`last` in `index.ts`, caches in `github.ts`) are caches and can be lost on a cold start. |
| Live event stream | `GET /api/stream` is a server-sent-events feed held open up to 50 minutes (`STREAM_MAX_MS`). That cannot run on a function; the web app would poll (or use the hub). Needs a decision in T39. |
| Database driver | `pg.Pool` with `max: 5` per instance. On functions many instances open connections; use Neon's **pooled** connection string (PgBouncer) with a small `max`, or `@neondatabase/serverless`. Not measured. |
| Start-up work | `migrate()` and four backfills run on every start. On a function that means every cold start; move them to a deploy step (`npm run migrate` in the build) and keep the schema `IF NOT EXISTS`. |

## Questions that need a live Vercel project (**not measured**)

| Question | What to do | Documented expectation (verify) |
|---|---|---|
| Max duration for an MCP Streamable HTTP call on Hobby and Pro | Deploy a function that streams for N seconds; record the cut-off. Test `start_task` (should return in about a second) and `task_details` on a large task. | Function duration is capped per plan and can be raised with `maxDuration` up to the plan limit; Hobby is the shortest. |
| Cron limits | Add `crons` to `vercel.json` with `* * * * *` on Hobby and Pro; record whether the deploy is refused and how often it fires. | Hobby: cron may run once per day only; Pro: down to every minute. If true, the sweep (every 60 s today) cannot run on Hobby, so Hobby relies on webhook pokes (GitHub webhook, `/hooks/*`) plus a daily catch-up. |
| Cold start | Hit an idle deployment 20 times; record the time to first byte with the real `app.ts` (imports `@modelcontextprotocol/sdk`, `libsodium-wrappers`, `pg`). | Not known; the bundle is large, so measure it. |
| Neon serverless driver / pooled URL | Run 50 concurrent requests that each query; record connection errors. | Not measured. |
| Long work (a coding run dispatch, a prod batch merge) | A batch merges several PRs in sequence, which may exceed the function duration. The durable train's `tickBatch` is designed to resume from rows, so run it from cron and webhook pokes in slices. | Needs a test with 3 PRs. |

## Minimal code needed if the answers are good

1. `apps/api/src/app.ts`: builds and exports the Express `app` (all routes, no `listen`, no top-level `await`).
2. `apps/api/src/server.ts`: today's `index.ts` behaviour (listen, migrate, timers) so Cloud Run keeps working until it is retired (T50).
3. `api/index.ts` at the repo root: `export { default } from '../apps/api/dist/app.js'`, plus `vercel.json` with rewrites of `/api`, `/hooks`, `/mcp`, `/oauth`, `/authorize`, `/.well-known`, `/sketch` to it and `crons` calling `/hooks/tick`.
4. `POST /hooks/tick` (bearer `HOOK_SECRET`): runs one `sweepOnce` and `runDueJobs` slice; called by Vercel Cron, and poked from the GitHub webhook (`/hooks/github`) and the workflow reports.
5. A deploy step that runs `migrate()` once.
6. Replace the SSE feed with polling.

## Open questions for the owner

1. Is "Hobby works only with webhook pokes and a daily sweep" acceptable for self-hosters, or should the guide say "Pro recommended"?
2. Is the live event feed (SSE) allowed to become polling on Vercel?
3. Provide `SPIKE_VERCEL_TOKEN` and `SPIKE_NEON_API_KEY` as repo secrets (T24's may be reused), then re-run this task's live part. The measuring script is small: one function that sleeps and streams, one cron entry, one pooled-query loop.

## Result for the milestone

T37 is built. T38 is documented as above and cannot honestly give "go" without the live run, so T39 (port), T40 (deploy
button) and T41 (guide, which depends on the button) are **not built**.
