# Why tasks get stuck: root cause of Example app #240, and the pattern behind it

Task #367. Diagnosis only: no app code is changed by this task (an earlier round's
self-healing patch was reverted on purpose). Written as input for #366 (central task rules).

Evidence level: everything below is read from code and git history. I have no production logs
or database access, so where a claim depends on what the Cloud Run revisions were doing at the
time, it is marked **inferred** and the check that would confirm it is given.

## 1. What happened to #240

**Plain words.** #240 was confirmed for prod, so its row got `state = 'prod_queued'` in Postgres.
The batch it was supposed to join lives only in the memory of one OpenPocket process
(`prodQueue`, `service.ts`). The thing that starts the batch (the window timer) is a row in a
shared jobs table that *any* OpenPocket instance may claim. When the instance that claims the timer is
not the instance that holds the queue, the timer does nothing and is thrown away as "done". The
database says "queued", no process owns a batch, and nothing else is looking.

### The exact path

1. `deployToProd` → `prodQueue.request(...)` (`service.ts` ~1600) puts the task in `q.pending` in
   **this process's** memory and calls `deps.setTimer`.
2. `setTimer` (`service.ts` ~2252) stores `fn` in the process-local `timerFns` map under the key
   `prod.timer:${++timerSeq}` and enqueues a **durable** job `prod.timer` with that key as
   `dedupeKey` (`jobstore.ts`, `ON CONFLICT (dedupe_key) ... DO UPDATE SET run_at, payload`).
3. `updateTask(... state: 'prod_queued', prodQueuedAt ...)` writes the shared state.
4. Every instance runs `setInterval(runDueJobs, 1000)` (`index.ts` ~117) and `POST /hooks/jobs`
   also runs it. `claim` leases any due job to whoever asks first (`FOR UPDATE SKIP LOCKED`).
5. The handler (`service.ts` ~2245):
   `const fn = timerFns.get(key); timerFns.delete(key); fn?.();` If this instance has no such
   function, `fn?.()` is a no-op, the handler returns normally and `runJobs` calls `store.done(job.id)`,
   which **deletes the job**. Nothing retries; the window never closes; `closeWindow` never runs;
   `pump` never runs; no batch.
6. `status.ts` ~217 then reports exactly what the owner saw: `prodQueueMissing` is
   `state === 'prod_queued' && !queueView(...)` (`repos/tasks.ts` ~369), evaluated in whichever
   instance answered the request. "Queued for prod, but not in a running batch yet. Next: nothing, OpenPocket puts it back in a batch on its next check."

Why it was not picked up for ~27 minutes although `watchProdQueue` exists (sweep, every 60 s):

- The watchdog runs on whichever instance claims the `sweep.tasks` job. It asks that instance's own
  `prodQueue.healthy(...)`. On an instance that does not hold the queue the answer is "not healthy", so it calls
  `prodQueue.ensure(...)`, which opens a *new* window and a *new* timer **in the sweeping instance's memory**,
  with a key from that process's own `timerSeq`. The same race (step 5) then applies again, so each
  restart has a real chance of being lost the same way. Every restart also resets `prodQueuedAt`
  (`lastNote: 'Queued for prod again...'`), which restarts the 60 s grace, so the task looks freshly queued each time.
- When the instance that holds the queue also holds the sweep, the queue looks healthy (`ok`) and the
  watchdog does nothing, while a different instance, serving the web UI, keeps reporting "not in a running batch". The two views disagree and neither is
  authoritative.
- The key space is also shared but not unique: `timerSeq` starts at 0 in every process and
  after every restart, and `dedupeKey` collisions overwrite another instance's pending job's `run_at`
  and payload (`ON CONFLICT DO UPDATE`), and `clearTimer` (`pgJobStore.cancel(key)`) deletes by
  that key, so instance A can cancel or replace instance B's timer.

Why the manual re-deploy worked: `deployToProd` on the instance that served the request found the task
`prod_queued` but `!healthy`, called `ensure` there, and the request instance, being the one actively
serving traffic, was the one that claimed the timer a moment later. Same code, lucky placement.

**Preconditions (verified):** `scripts/deploy.sh` deploys with `--max-instances 2` for non-preview
services and `--min-instances 0`, so two instances can exist, and a revision rollover always overlaps
old and new. Nothing in the code pins jobs or the queue to one instance.

**Inferred, not proven:** that #240's timer was claimed by an instance without the function. Confirm with:
Cloud Run logs for the 27 minute window (two instance ids/revisions answering?); the `jobs` table is empty
of that `prod.timer:N` row with no `closeWindow` log following; `prodQueuedAt` on #240 being refreshed
every ~minute (the watchdog restarting it, `lastNote` "Queued for prod again").

### Is #348 the cause? Ruled out as code, plausible as the trigger

- `git diff 5a08d2e 3f023b8` (the #348 merge) does **not** touch `prodqueue.ts`, `jobs.ts`,
  `jobstore.ts`, `watchProdQueue`, `prodwatch.ts`, `deployToProd` or `setTimer`/`handlers`. It touches:
  `deploy.yml` (concurrency comment, checkout of `main`, Docker layer-cached image build),
  `scripts/deploy.sh` (`--image` vs `--source`), `templates/deploy-cloudrun.yml`, the livecheck
  ("live commit is missing task X") addition in `deployReported`, a prod window cap raised 60 s → 600 s in
  `routes/admin.ts`, and a test for a multi-minute window.
- The timer-in-memory design came from **#154** (`c7b4e33`, durable jobs, "move prod window ... onto
  it"), and the watchdog from **#231**/**#358**/**#361**. The bug is in #154's split: durable timer,
  non-durable queue and function table.
- #348 can still make it **more likely**: (a) a faster, cached image build changes when and how often the
  OpenPocket revision is replaced, and every rollover is a window with two instances; (b) windows
  up to 600 s are far longer than the 10 s default, so the time in which a restart, scale-down
  (min instances 0) or a second instance can swallow the timer grew from seconds to minutes. Neither is a defect in #348's own code.
  Stating it plainly: the root cause predates #348; #348 (and the deploy that shipped just before #240) is, at most, what exposed it.

## 2. Every place a task can wait on the system with nothing driving it

All of these are "state in the database says the system will do X; X depends on memory, a timer,
or one sweep step that may not run, and nothing tells the owner when it does not". "Stuck" here
means no owner-visible signal and no deadline.

| # | Waiting state | Who is supposed to move it | Where | Why it can stall silently |
|---|---|---|---|---|
| 1 | `prod_queued` (the #240 case) | window timer job → `closeWindow` → `pump` | `prodqueue.ts`, `service.ts` `prodQueue`, `watchProdQueue` | above: per-process queue, cross-instance timer, restart resets the grace; no maximum age |
| 2 | Batch merged, waiting for deploy report (`q.release`) | `/hooks/deploy` → `deployFinished`, or a 45 min timer (`DEPLOY_WAIT_MS`) | `prodqueue.ts` `pump`; `service.ts` ~2474 | the 45 min timer is the same lost-timer mechanism; the whole project's prod queue is blocked meanwhile. `judgeQueued` can `release`, but only for a task already in `prod_queued` |
| 3 | Batch merging (`q.merging`) | `runProdBatch` promise | `prodqueue.ts` `pump` | no timeout on the merging phase: a hung GitHub call leaves `healthy()` true forever and the project's queue held |
| 4 | `merged`, `prod_state` deploying | `/hooks/deploy` or `reconcileProd` in sweep | `service.ts` `reconcileProd`, `sweep.ts` `needsProdSettle` | depends on GitHub run matching by SHA; a run that never exists or is cancelled leaves "production is deploying" with no deadline (status.ts ~236) |
| 5 | `awaiting` (dependencies) | `checkAwaiting` sweep step | `service.ts` `checkAwaiting`, `checkAwaitingTask` | one thrown error is logged per task and retried forever; no age limit; the sweep runs steps in one job with a per-step timeout, so a slow earlier step delays it |
| 6 | `awaiting` + `deploy_after` | `checkDeployAfter` (sweep and every refresh) | `deployafter.ts`, `service.ts` ~1713 | same as 5; and it hands over into queue state #1 |
| 7 | `awaiting` + `send_after` | `checkSendAfter` | `service.ts` ~1809 | same as 5 |
| 8 | Scheduled (`awaiting` + `schedule_prev_state`) | `releaseScheduled` | `schedule.ts`, `service.ts` | same as 5 |
| 9 | `queued` before the run starts (dispatch sent, no run) | `checkDispatch`, `stopStuckRuns` | `service.ts` 154, 725 | `stopStuckRuns` only looks at tasks with `runActive` and a run `in_progress`; a dispatch GitHub dropped is covered only by `checkDispatch`'s own rules |
| 10 | `working` / run in progress | workflow's `/hooks/run`, `reconcileRun` | `service.ts` 792, `stopStuckRuns` | has a real inactivity judge (`judgeRun`) — the only state with one |
| 11 | `auto_wait` ("carries on by itself") | serial rules, `recomputeAutoWaits` | `serial.ts`, `status.ts` ~186 | `recomputeAutoWaits` runs once at start-up; the status is shown as Awaiting and hidden from Needs action by design |
| 12 | `resume_deploy` held back by a conflict | `refresh` → `resumeHeldDeploy` | `resume.ts`, `service.ts` | only a refresh moves it; archived or no-longer-active tasks are never refreshed |
| 13 | Auto-deploy queued (`auto_queued`) | `autodeploy.ts`, `cancelAutoDeploy` | `service.ts` ~3178 | ends in state #1 |
| 14 | Sync with main, conflict send-back (`autoRetryConflict`) | resolver steps in the workflow, then `resumeHeldDeploy` | `service.ts`, workflow | two rounds max, then waits for owner, but only by a note |
| 15 | Status fall-through `make('working', 'nothing, OpenPocket is on it')` | none | `status.ts` ~307 | the default for any open PR the rules don't recognise is "working, nothing to do", i.e. an unknown state is presented as healthy |
| 16 | Archive waits (7 days) | `archiveClosedTasks` | `service.ts` 2365 | benign; included for completeness |

Common factors, in order of how often they appear:

1. **Timers that are not owned by the state they wake.** Window and deploy-wait timers live in the jobs
   table; the data they act on lives in process memory (`timerFns`, `ProdQueue`).
2. **One sweep job runs ~8 independent steps** (`index.ts` ~95-105). Each swallows its own errors
   (`runSteps`), so a persistently failing step looks like silence, never like an alert.
3. **No deadline on any "Next: nothing" state** except runs (#10). `prodQueuedAt`, `updatedAt` etc. exist but
   no code compares them to a limit, and recoveries reset them (`prodQueuedAt: new Date()`), erasing the evidence.
4. **Status is computed per request from per-process memory** (`queueView`), so two instances can show different truths
   for the same task, and the UI text "OpenPocket puts it back on its next check" is a promise nothing enforces.
5. **Recovery is a second copy of the transition**, not the transition. `watchProdQueue`, `deployToProd` and
   `resumeProdQueue` each re-implement "put task in a batch", each with its own `updateTask` call and note.

## 3. What this says about the architecture (input for #366)

State changes are scattered: `updateTask(id, { state: ... })` is called directly from roughly 100 places in
`service.ts` (a 3,000+ line file), with the queue, jobs, GitHub reads and notifications each coordinated by
hand. `status.ts` then *infers* a task's meaning back from the combination of `state`, `prodState`,
`autoWait`, `deployAfter`, `sendAfter`, `scheduled`, `schedulePrevState`, `resumeDeploy`, `autoQueued`,
`runActive`, `manual`, `depBlock`... That is eight-plus overlapping flags standing in for one state machine,
which is why a state can be "valid" in the database and have no owner in the system.

What a single explicit task state machine / harness would need, so these cannot happen by design:

1. **One transition function.** `transition(task, event)` is the only code that writes the task's stage. It
   checks the allowed edges, writes the new state and the next obligation in one transaction, and appends the
   history round. No other `updateTask({ state })`.
2. **Every non-terminal, non-owner state carries an owner and a deadline.** The state record says *who moves it*
   (system step name, or owner) and `due_at` / `deadline_at`. "Waiting on the system" without an obligation is not
   representable. The transition writes the obligation row (a durable job keyed by task and state version), not an in-memory timer.
3. **Durable state is the only state.** The prod batch is a table (`prod_batches`, members, `window_closes_at`, status),
   claimed with a lease like jobs. Process memory is a cache at most. This removes the multi-instance split, the
   `timerSeq` key collisions and the "restart resets everything" behaviour in one move.
4. **Timers/handlers must be total.** A job whose handler cannot do its work must fail or retry, never return
   success (`fn?.()`); unknown kinds already fail (`No handler for job kind`), the in-handler lookup should too.
5. **A single watchdog over obligations**, not per-feature sweeps: "any task whose obligation is overdue is
   escalated to the owner with one sentence", and escalation is a transition (visible in History), not a silent retry.
   Recoveries must never rewrite the timestamps that prove how long it was stuck.
6. **Status is derived from `(state, obligation)` only**, and an unknown combination is `Needs action`, not "working".
7. **Invariants checked in tests and at runtime**, e.g. every `prod_queued` task is in exactly one batch row; every
   `awaiting` task names the tasks it waits on and those are open; no task is `merged` without a deploy to report on.
8. **Per-project serialisation by lock row** (advisory lock or lease), replacing "one queue in one process", so
   "one prod deploy at a time" (#348 on GitHub's side) and the OpenPocket-side queue agree on one authority.

Not in this task: any change to code. Owner decision recorded: stop patch fixes, do it in #366.

## 4. Second case: OpenBlah #140 (20 Nov 2026), three parts of OpenPocket, three answers

Seen: `task_status` said "Queued for prod, waiting for its batch to start", the board listed the task under
In progress with "Checks running", and `deploy_to_prod` replied "That one is already in production."
Diagnosis only; no code changed. What I could prove from the code is marked **Proven**; what depends on
timing I could not reproduce is marked **Likely**.

### Where each one reads its state

| Surface | Reads | Code |
|---|---|---|
| `task_status` text ("Queued for prod, waiting for its batch to start.") | The stored `tasks.state` after `refresh` carried it through, then a hard-coded sentence per state | `service.ts` ~1126, `case 'prod_queued'` in the summary switch |
| Board group (In progress + "Checks running") | The stored row only, mapped in `repos/tasks.ts` ~360 into `taskStatus()`; group by `boardGroup()`. Fields used: `state`, `runActive`, `checks`, `prodQueueMissing`, ... | `repos/tasks.ts`, `status.ts` `statusOf`/`boardGroup`/`activityOf` |
| `deploy_to_prod` ("already in production") | A fresh GitHub read: `readyToDeploy` calls `refresh`, which sets `state = 'merged'` as soon as GitHub says the PR is merged, then tests `task.state === 'merged'` | `service.ts` ~1450, `refresh` ~975 |

### Why they disagree

1. **Proven: the three surfaces do not read the same thing.** The deploy path asks GitHub (`pr?.merged`),
   the board reads whatever the database row held at the last write, and the status text is a fixed sentence
   keyed on `state` alone. The database row and GitHub are only reconciled inside `refresh`, so any surface
   that does not call it shows the older truth.
2. **Proven: "merged" is treated as "in production".** `readyToDeploy` returns "That one is already in
   production." for `state === 'merged'` without looking at `prodState`. A merged task that is `deploying`,
   waiting for approval or failed gets the same sentence. `bulkdeploy.ts` ~27 repeats it. So the reply was
   wrong in words even when it was right that nothing should be merged again: the PR was merged (by the
   batch, or the 2nd merge call), the deploy was not necessarily live.
3. **Proven: the batch merges on GitHub first and writes the database after.** `processBatch` merges the PR,
   and only then `updateTask({ state: 'merged', ... })`. Between the two (and for ever if the process dies
   or the write throws) GitHub says merged while the row says `prod_queued`. `task_status` and the board
   show the row; `deploy_to_prod` shows GitHub. This is the same "two copies of the truth" as case 1, with
   no transaction or retry tying them.
4. **Proven: the board's group is not a function of the task's stage.** `statusOf` first checks `runActive`,
   `autoWait`, `manual`, `failure`, and only then `state`. For a task whose row is `pr_open` /
   `preview_ready` with `checks = 'running'` it returns key `working` (`status.ts` ~266) and `boardGroup`
   puts that in In progress, labelled "Checks running" (`activityOf`). `checks` is a cached column, written by
   `refresh`/the checks hook, and nothing clears it when the task moves to `prod_queued` or `merged`; for those
   states `statusOf` never reads `checks`, but any path that wrote `state` back to `pr_open` would show the old
   value again.
5. **Likely: the board and `task_status` were looking at different rows of the same task.** "Checks running"
   can only come out of `statusOf` for open-PR states (`pr_open`, `preview_ready`), and "Queued for prod" only
   for `prod_queued`, so the two cannot come from one `state` value. The candidates, in order: (a) the board
   payload was older than the status call (the web list is fetched and pushed over SSE; `GET /tasks` only
   refreshes `runActive` and prod-settling tasks, not open-PR ones), (b) `refresh` itself rewrote the state:
   `refresh` keeps `prod_queued` only while the PR is open and not merged, so a concurrent `refresh` from a
   different instance or a sweep that read GitHub just before the merge landed can write `pr_open` back over
   `prod_queued` with no compare-and-set (`updateTask` is an unconditional write, `service.ts` ~990), and the
   batch's own later write then races it. I could not prove (b) from the code alone: it needs the task's
   History rounds and the `updated_at` sequence for #140, which this session cannot read.

### What this adds to the case for #366

* **A task's stage is a stored guess.** `state` is written by `refresh`, the batch, hooks and the sweep, each
  from its own read, with last-writer-wins `updateTask`. No version, no expected-previous-state. Any two
  concurrent writers can leave a task showing a stage that was true a moment ago.
* **Presentation re-derives meaning from many flags** (`state`, `runActive`, `checks`, `autoWait`, `manual`,
  `failure`, `prodState`, `prodQueueMissing`). The same row can legitimately land in "In progress" or
  "Deploying" depending on which stale flag is checked first; the board group is not stored, so the owner
  cannot even tell which write produced it.
* **Guards read different truth than displays.** The deploy guard uses live GitHub; the board and status use
  the row. A single `task_state` with a `version` and a `reconciled_at`, written by one `transition()`, would make
  the guard, the board and the text read one record, and a mismatch (row says queued, GitHub says merged)
  would be an explicit reconcile transition, visible in History, not a surprise in three places.
* **Guard messages must be states, not guesses.** "Already in production" must be a function of
  `prodState === 'live'`; a merged, deploying task should say "Merged, deploying, waiting for X".
* **Needed to confirm:** the History rounds and `updated_at` timestamps for OpenBlah #140 would settle
  case 5(a) vs 5(b). Add this as the first acceptance test of #366: replay that sequence against the state machine.
