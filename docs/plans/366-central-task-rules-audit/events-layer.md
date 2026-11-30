# Layer 1: events (task #395, part E1 of plan #366)

One intake, typed events, today's handlers behind it.

```
GitHub webhook ─┐ normaliseGithub()   (events.ts, pure)
workflow hooks ─┼─► TaskEvent ─► recordEvent() ─► task_event_log (Postgres) ─► handlers[type]
sweep / refresh ┘               (eventintake.ts)                              (eventhandlers.ts)
```

- `events.ts`: the closed union `TaskEvent` (`agent.finished`, `agent.run_ended`, `pr.merged`, `pr.changed`,
  `checks.changed`, `preview.ready`, `deploy.reported`, `deploy.observed`), each with source, repo, task id,
  branch, sha, run id, time. Also `TASK_EVENTS`, the catalogue: every event, its source, the state change, the gap
  found in the old code.
- `recordEvent()` (`eventintake.ts`): resolve the task, store the event (`task_event_log`, additive, a repeated GitHub
  delivery is dropped by `dedupe_key`), dispatch to the handler. A handler that throws leaves the row unhandled, so a
  redelivery runs it again.
- `eventhandlers.ts`: one small handler per type calling today's code (`runFinished`, `reconcileRun`,
  `markMergedByEvent`, `refresh`, `reconcileProd`, `previewReady`, `deployReported`), injected as `EventActions`
  (wired in `eventwire.ts`). `/hooks/run`, `/hooks/preview`, `/hooks/deploy` and `POST /hooks/github` only build an event
  and call `record`.

## The seam

Layer 2 (rules table / XState, state in Postgres) replaces **`handlers`** in `eventhandlers.ts`. The intake, the event
types, the normalisers and the table stay. `taskmachine.ts` is a read-only spike of that machine, nothing uses it.

## The four cases

| Case | Fix |
|---|---|
| #380 re-run | checks and prod runs are picked by the latest attempt start (`run_started_at`), by sha and workflow, never one run id; the re-run's webhook is a `checks.changed`/`deploy.observed` event |
| #391 no deploy | skipped deploy run and docs/plan-only merge are Live at once (`stageOfRun`, `stageWithoutRun`) |
| #382 merge | `pr.merged` (hand merge or train) → Deploying with the merge sha; `deploy.observed` for that sha or a descendant → Live |
| finished agent runs | `agent.run_ended` from `workflow_run` (cancelled, timed out, startup failure included) clears In progress; the workflow's report step already runs with `if: always()` |

## Set up once

Add a repo or org webhook to `https://<openpocket>/hooks/github`, content type JSON, secret = `GITHUB_WEBHOOK_SECRET`,
events: Workflow runs, Check suites, Pull requests, Deployment statuses. Without the secret the endpoint is 404 and the
workflow callbacks and the sweep carry on as before.

## What is still direct

`refresh` and the sweep still read GitHub and write state themselves (the 10-minute safety net is a separate task). The
state-writing code the handlers call is unchanged.
