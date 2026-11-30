# Plan: Prod deploy train redesign

- Task: #368
- Title: Prod deploy train redesign
- Date: 2026-11-20
- Link: the task page on this OpenPocket instance, `?task=368`

Planning only. No app code is changed by this task. Input: `docs/plans/stuck-tasks-root-cause.md` on branch `feat/fix-stuck-prod-deploy-queue` (#367). Everything below is read from code (`prodqueue.ts`, `service.ts`, `jobs.ts`, `jobstore.ts`, `schema.sql`, `.github/workflows/deploy.yml`); I have no production logs.

## 1. Plain summary

Today the prod "train" (the batch of tasks that go to prod together) exists only in the memory of one OpenPocket process, but the timer that makes it leave is a database job any instance can claim. If the wrong instance claims it, it does nothing and is marked done, so the train never leaves.

The redesign:

1. The train is a database row (`prod_batches`) with members, a departure time and a status. Any instance can run the departure; a lease says which one does.
2. The train waits smartly: a task approved for prod whose checks are still running holds the train (up to a hard cap), boards if the checks pass, and is left behind if they fail.
3. One lock row per project says "a prod deploy is in progress", and it is released by the same events GitHub's concurrency group uses.
4. Fewer, fuller trains mean fewer deploy runs, so fewer Actions minutes (estimate in section 8).

## 2. What exists today (the parts that change)

| Piece | Where | Problem |
|---|---|---|
| `ProdQueue` (pending, waiting batches, current batch, release callback) | `prodqueue.ts`, instance `prodQueue` in `service.ts` | Process memory only; each instance has its own |
| Window timer | `setTimer` in `service.ts` → durable `prod.timer:<seq>` job, function in process-local `timerFns` | Handler does `fn?.()` and returns success when this instance lacks `fn`; `store.done` deletes the job. `timerSeq` restarts at 0 per process, so keys collide and instances overwrite or cancel each other's jobs |
| Deploy wait (45 min) | `DEPLOY_WAIT_MS`, same timer mechanism | Same loss |
| "Is it queued" | `queueView` per request, `prodQueueMissing` in `status.ts` | Different instances answer differently |
| Recovery | `watchProdQueue`, `resumeProdQueue`, `deployToProd` re-queue | Three copies of "put it in a batch"; each restart rewrites `prodQueuedAt` |
| One at a time | `q.current` / `q.release` in memory + GitHub `concurrency: deploy-production` | Two authorities that can disagree |
| Checks gate | `readyToDeploy` refuses on running/failing checks unless forced | A task whose checks are still running cannot be approved at all, so the owner re-taps later |

Deploy.yml already has `concurrency: deploy-production` with `cancel-in-progress: false` for main, so GitHub itself serialises prod runs (a second run waits, and a third supersedes the waiting second: GitHub keeps only one pending run per group).

## 3. Data model

All additive and `IF NOT EXISTS`, per the schema rule.

```sql
CREATE TABLE IF NOT EXISTS prod_batches (
  id               BIGSERIAL PRIMARY KEY,
  project_id       INT NOT NULL REFERENCES projects(id),
  status           TEXT NOT NULL,           -- open | departing | merging | deploying | done | failed | cancelled
  opened_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  window_closes_at TIMESTAMPTZ NOT NULL,    -- soft: moves with each request
  hard_deadline_at TIMESTAMPTZ NOT NULL,    -- opened_at + cap; never moves
  locked_by        TEXT,                    -- instance id holding the lease
  locked_until     TIMESTAMPTZ,             -- lease expiry
  attempts         INT NOT NULL DEFAULT 0,
  deploy_sha       TEXT,                    -- final main sha, set after merging
  deploy_run_id    BIGINT,
  merged_at        TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ,
  result           TEXT,                    -- live | failed | timeout | cancelled
  note             TEXT
);
-- At most one batch per project is still collecting members.
CREATE UNIQUE INDEX IF NOT EXISTS prod_batches_one_open ON prod_batches (project_id) WHERE status = 'open';
-- At most one batch per project is in flight (merging or deploying): THE "one deploy at a time" authority (section 6).
CREATE UNIQUE INDEX IF NOT EXISTS prod_batches_one_inflight ON prod_batches (project_id) WHERE status IN ('departing','merging','deploying');

CREATE TABLE IF NOT EXISTS prod_batch_members (
  batch_id    BIGINT NOT NULL REFERENCES prod_batches(id) ON DELETE CASCADE,
  task_id     INT NOT NULL,
  pr_number   INT NOT NULL,
  force       BOOLEAN NOT NULL DEFAULT false,
  approved_sha TEXT,                         -- head the owner approved
  state       TEXT NOT NULL,                -- boarding | waiting_checks | ready | merged | skipped | left
  waiting_since TIMESTAMPTZ,
  skip_reason TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, task_id)
);
-- A task is in at most one live batch.
CREATE UNIQUE INDEX IF NOT EXISTS prod_batch_members_one_live ON prod_batch_members (task_id) WHERE state IN ('boarding','waiting_checks','ready');
```

`tasks.state = 'prod_queued'` stays as the owner-facing stage; the membership row is the truth about *which* batch. Invariant: every `prod_queued` task has exactly one live member row, and vice versa (checked in a test and by the watchdog).

"Waiting behind a running batch" needs no extra status: the next batch stays `open` until the in-flight one finishes, and may keep collecting members meanwhile (this is what today's `waiting` phase does, but it is durable).

## 4. Transitions

```
open ──(window closes AND every member is ready or left, or hard deadline)──▶ departing
departing ──(project lock acquired)──▶ merging ──(merged, deploy_sha stored)──▶ deploying
deploying ──(/hooks/deploy live | reconcileProd live)──▶ done
deploying ──(failure report | 45 min timeout)──▶ failed
open ──(all members removed)──▶ cancelled
```

Member states:

- `boarding`: approved, checks already green. Counts as ready.
- `waiting_checks`: approved while checks were pending (the new part). Holds the train.
- `ready`: checks green at the last look and the head sha equals `approved_sha`.
- `left`: checks failed, PR closed, head changed, conflict, or hard deadline hit while still waiting. The task goes back to Needs action with a plain note (same as today's `prod_skipped`), the train carries on.
- `merged`, `skipped`: outcome of `processBatch` (unchanged logic: update from main, conflict resolver, merge in `orderBatch` order).

### One tick, one function

A single function `tickBatch(batchId, instanceId)` does all the work, and everything calls only it: the durable `prod.batch` job, the sweep, `deployToProd`. It is idempotent and reads the database only.

1. Claim: `UPDATE prod_batches SET locked_by=$me, locked_until=now()+lease, attempts=attempts+1 WHERE id=$id AND (locked_until IS NULL OR locked_until < now()) RETURNING *`. No row → someone else is working: **throw a "not mine" result the job runner treats as retry-later, never success** (decision 1).
2. By status:
   - `open`: refresh each `waiting_checks` member (`checks` from the PR, same read as `readyToDeploy`): green and same sha → `ready`; failed → `left`; still pending → keep. If now ≥ `window_closes_at` and no member is `waiting_checks` (or now ≥ `hard_deadline_at`, then pending ones are `left`) → try to move to `departing`. If not ready to leave, schedule the next look (section 5) and release the lease.
   - `departing`: acquire the project lock (section 6) by the status change itself (unique index). If another batch is in flight, stay `open`/`departing`; the finish of the in-flight batch enqueues our tick.
   - `merging`: run `processBatch` per member, writing each member row as it goes (`merged` / `skipped`); store `deploy_sha`; set `deploying`. Re-entrant: members already `merged` are not merged again, which is what makes a crash mid-batch safe.
   - `deploying`: no work on a tick except the timeout check; the exit comes from `deployReported` / `reconcileProd`, which set `done` / `failed` and then enqueue the next open batch's tick.
3. Extend the lease while working (heartbeat every 30 s inside `merging`) so a long merge is not stolen; release at the end.

### Job handler rule

`prod.batch` payload is only `{ batchId }`, dedupe key `prod.batch:<batchId>`. The key is the row id, which is unique across instances and restarts, so the `timerSeq` collision disappears. Handlers return success only when the row is in a state that needs no further timer. The general rule goes into `jobs.ts`: a handler may throw `RetryLater(runAt)` and the runner re-schedules without counting an attempt; a test fails the build if any handler contains `?.()` on a lookup. The old `prod.timer:*` jobs and `timerFns` are removed in the last step.

## 5. Smart wait

Inputs: `window_closes_at` (default 10 s, each request extends it, as today), `hard_deadline_at = opened_at + MAX_TRAIN_WAIT` (assumed 5 minutes, Q1).

- Approving a task whose checks are running is now allowed (today `readyToDeploy` refuses). It boards as `waiting_checks`, with its `approved_sha`. Failing checks are still refused up front unless forced (unchanged); forcing still needs the code.
- A `waiting_checks` member holds the departure past the soft window, but never past `hard_deadline_at`.
- While waiting, the tick re-runs on a short cadence: 15 s for the first 2 minutes, then 30 s (a `prod.batch` job with `run_at` moved forward; GitHub check reads cost one API call per member per tick). Also poked early by the checks-complete event OpenPocket already receives through refresh, so most waits end the moment the last check finishes, not at the next poll.
- Outcome per member: checks pass on the approved sha → `ready`, same train. Checks fail → `left` with "Checks failed (names). It did not go to prod; the rest did", train leaves without it. Still running at the hard cap → `left` with "Checks did not finish in 5 minutes" (not failed: the owner can re-approve and it boards the next train). New commit pushed (head ≠ `approved_sha`) → `left`: the approval was for other code.
- Rule for the owner's trust: the train never leaves *early* because of the wait; it leaves at the first moment when all members that can still make it are in, or at the cap. Other tasks that are ready are therefore delayed by at most the cap (Q1 asks whether a task that is ready for a minute should also be able to leave without waiting for the slow one: assumed no, one train).
- Notifications: one quiet line when a train is held ("Waiting for #n's checks, up to 5 min"), one when someone is left behind. History gets a round per member, as today.

## 6. One prod deploy at a time: one authority

Authority = the database: at most one `prod_batches` row per project in `departing | merging | deploying` (partial unique index above). Taking the lock is the `UPDATE ... SET status='merging'` that either succeeds or violates the index; no separate lock table is needed, and the lease on the row says who is working on it. Release is the batch reaching `done`, `failed` or `cancelled`.

Agreement with GitHub:

- GitHub's `deploy-production` concurrency group stays as the backstop, `cancel-in-progress: false`. With the database lock, OpenPocket normally never pushes a second main commit while a deploy runs, so the group is rarely used; if some other push to main happens (a hand merge), GitHub queues it and OpenPocket's lock does not know. To cover that, `deploying` is released only by the report for `deploy_sha` or a descendant (existing `reconcileProd` logic), and while a run of the prod workflow on `main` is `queued`/`in_progress`/`waiting` on GitHub, the tick does not depart (read on the tick, one call). This is the "agreeing with GitHub" check, and it also covers the Environment approval wait.
- Lock timeout: 45 min as now (`DEPLOY_WAIT_MS`), but enforced by comparing `merged_at` in the tick, not a timer; failing it sets `failed` with "No deploy report in 45 minutes" and a notification rather than silently releasing.
- Heavy deploys (database, workflow) keep going through `heavyDeployBlockers`, which now reads the in-flight batch row.

## 7. Failure and restart behaviour

| Event | Behaviour |
|---|---|
| Instance dies while `open` | Nothing in memory. The durable `prod.batch` job is claimed by any instance at its `run_at`. |
| Instance dies mid-`merging` | Lease expires (60 s lease, heartbeat 30 s). Next claimer resumes; merged members are skipped, unmerged are merged. A merge that happened but whose row update was lost is found by comparing the PR's `merged` flag with the row. |
| Two instances tick at once | One wins the `UPDATE ... WHERE locked_until < now()`; the other gets a "not mine" result and its job retries later. Never "done". |
| Revision rollover (old and new instances live) | Same as above; no per-process state, so rollover is harmless. |
| Job lost or deleted | Sweep checks every non-final batch has a pending `prod.batch` job and re-enqueues one (the batch id key makes this idempotent). Not a second copy of the transition: it only enqueues the same tick. |
| Batch stuck anywhere | Every non-final status has a deadline (`window_closes_at`/`hard_deadline_at`, lease, 45 min deploy wait). Past it the tick moves the row and notifies the owner; nothing rewrites `opened_at` or `requested_at`, so the evidence of how long it waited is kept. |
| Owner removes a task from an open train | Member row deleted, task restored by existing code. If last member, batch `cancelled`. |
| Merge conflict / failing checks at merge | Member `skipped`, existing send-back flow; others carry on (unchanged). |
| Deploy fails | Batch `failed`, all members get `prod_state` failed (unchanged), lock released. |

Status in `status.ts` is derived from the member and batch rows, read from the database, so every instance gives the same answer. The "not in a running batch" message (`prodQueueMissing`) disappears as a state: a `prod_queued` task without a member row is an invariant violation that the sweep repairs by creating the member (via `enqueueProd`, the one transition) and tells the owner.

## 8. Estimated Actions minutes saved

Each prod deploy of an app costs one `deploy.yml` run on `main`: checks job plus the deploy job. From the workflow file the timeouts are 10 and 30 minutes; I have no run history, so I assume a typical OpenPocket-style run is **about 9 minutes** (3 checks + 6 build and deploy), plus about 1 minute for the `sync-staging` job that follows a prod deploy: **about 10 minutes per prod deploy.** Please replace with real numbers from the Actions usage page.

- Today the train already merges several PRs and deploys once, but windows are 10 s, so tasks approved a minute apart ride separate trains. And a task whose checks were still running is approved later by hand and therefore never rides the one train that was leaving.
- If the smart wait turns an average of 1 of every 3 prod deploys into a shared one, deploys fall by about 25 to 33 %.
- Example: 5 prod deploys per day across projects × 10 min = 50 min per day; saving 25 to 33 % is **about 12 to 17 min per day, roughly 6 to 8 hours a month**. The estimate is proportional to deploy volume; the real driver is how often two approvals land within the cap of each other.
- What does not save minutes: tasks that finish hours apart. The merge-queue plan (section 9) saves a different cost (the per-PR checks and conflict reruns), not this one.
- Cost side: each waiting tick makes one or two GitHub API calls (not Actions minutes). Cloud Run: the wait is on a job, not a held request, so no instance is kept busy.

## 9. How this fits with the merge-queue plan

The merge-queue plan (combining several tasks' PRs before main) is its own task and I did not read a finished document for it; its plan is not on any branch I could fetch (see Q6). The boundary assumed here:

- **Train (this plan)** decides *when* a set of approved, individually green PRs leaves and guarantees it leaves exactly once. Its unit is the member (a PR). Its output is "PRs merged in order, one main sha, one deploy".
- **Merge queue** decides *what main will look like* before the merge: it would test the combination (PR A + PR B) before it touches main. It would sit between `ready` and `merging` as an extra gate: the train asks it "is this combination green?" and waits (that is just another `waiting_checks`-style hold with the same hard cap).
- The data model leaves room: `prod_batch_members` could gain `group_id` later; `merging` already merges in an order chosen by `orderBatch`, which the merge queue would refine.
- Risk of building both: two things deciding order. Rule: the train owns departure time and the lock; the merge queue owns the order and the combined-checks verdict. If the merge queue is not built, nothing here depends on it.

## 10. Overlap with other plans

- **#366 Central task rules** (`feat/central-task-rules-audit`): it says (section about the in-memory queue) that the queue and a lost timer are the cause, and proposes a single `transition()` function and an obligation/deadline on every waiting state. This plan is consistent with it and supplies its prod-queue part: the batch row is the obligation, and `tickBatch` is the only transition for it. Q5 asks whether to build this first (as a self-contained fix) or wait for #366's transition function. Assumed: build first; the member and batch writes sit behind one module (`prodtrain.ts`) so #366 can later call it.
- **#367 root cause** (`feat/fix-stuck-prod-deploy-queue`): this plan is the proposed fix for its item 1 to 3 and 8. Its other waiting states (`awaiting`, `deploy_after`, `send_after`) are not changed here, only the hand-off into the train.
- Plans #296, #303 and #325 do not touch the prod queue (checked by search). Autopilot's auto-deploy (`auto_queued`, #335) enqueues into the same train, so it must go through the one `enqueueProd`; nothing else changes for it.
- Existing deliberate decisions kept: the code and confirmation flow, the GitHub Environment approval, the batch order (`orderBatch`), per-project independence, "nothing unapproved is ever merged", the AI-resolution rule that clears the owner's approval. The "no confirmation, one tap" web button is unchanged.

## 11. Migration in small safe steps

Each step is one task, can be deployed on its own, and leaves the old path working until the last.

1. **Make timer handlers total.** `RetryLater` in `jobs.ts`; the `prod.timer` handler throws it when `fn` is missing, so the worst case becomes a delayed train instead of a lost one. Per-instance unique timer keys (use `taskId`/project plus instance id). Tiny, shippable today, and it stops the incident while the rest is built.
2. **Schema + module, dark.** Add the three tables and `prodtrain.ts` (pure functions + DB repo), with no callers. Unit tests with a fake clock and the real database.
3. **Write-through.** `enqueueProd` and removal also write the batch and member rows, but the in-memory queue still runs the batch. A sweep check logs any difference between memory and rows (invariant check, no action). Run for a few days.
4. **Switch departure.** The `prod.batch` job and `tickBatch` run the batch; `ProdQueue` is no longer consulted for departing. A project-level flag `train_durable` (default false, turned on per project, first for OpenPocket itself) allows rollback in one click. In-flight batches at deploy time: the old code finishes them; new requests use rows.
5. **Smart wait.** Allow approval with pending checks, `waiting_checks` members, the hard cap, notifications, History lines. A flag per project, or the config constant `MAX_TRAIN_WAIT` set to 0 to switch it off.
6. **One authority.** `deploying` and the lock from rows; the GitHub in-progress check; remove `q.release` use; `heavyDeployBlockers` reads rows. Status derived from rows.
7. **Remove the old path.** Delete `ProdQueue`, `timerFns`, `watchProdQueue`, `resumeProdQueue`, `prod.timer` jobs, `prodQueueMissing`; the invariant checks stay. `deploy.yml` concurrency comment updated. Old `prod.timer` rows drained: the handler for them stays one release and just enqueues a `prod.batch` tick for the project.

Rollback for steps 4 to 6 is the flag; the tables are additive and harmless if unused.

## 12. Tests

- **Pure logic** (fake clock, in-memory repo): window extension up to the soft cap; hard deadline; each member transition (checks pass, fail, pending at cap, sha changed, PR closed); batch status transitions; one open batch per project; two projects independent.
- **Concurrency** (real Postgres, as `ui:check` already requires): two simulated instances calling `tickBatch` at once for one batch, only one acts; the loser's job returns retry, never done; the unique indexes reject a second in-flight batch and a task in two batches.
- **Crash and restart**: stop after each step of `merging` (merged PR 1 of 2, rows not updated) and resume; the PR is merged once. Lease expiry hands over. A deleted job is re-created by the sweep.
- **Job rule**: a handler returning success without work is a test failure (the `prod.timer` regression test from the #240 path: claim the job on an instance that has no function).
- **Smart wait**: approved with pending checks → boards; fails → leaves without it; two tasks approved 3 minutes apart with a slow check → one train, one `deploy.yml` run; cap reached → left with the right note.
- **Agreement with GitHub**: a prod run in progress on main blocks departure; waiting Environment approval counts as in progress; a descendant sha counts as live.
- **Status**: all instances produce the same status from the same rows (a test that builds status from two fresh repo handles).
- **Migration**: the write-through invariant check compares memory and rows in step 3; a test of the replay of old `prod.timer` rows in step 7.
- Existing `prodqueue.test.ts` cases are ported, not deleted, so batch behaviour (order, skip on conflict, stop and re-queue) stays covered.

## 13. Not in this plan

- A queue for staging deploys (same bug class, but staging deploys are not batched).
- Changing the other waiting states (`awaiting` and friends); that is #366.
- Per-project concurrency above one prod deploy, or deploy cancel.
- Combining PRs before main (merge queue).

## Suggested tasks

1. Make job handlers total: add `RetryLater` to `jobs.ts`, make the prod window handler retry instead of succeeding when it can't act, unique timer keys, and a regression test (stops the #240 incident now).
2. Prod train tables and module: add `prod_batches` / `prod_batch_members`, the `prodtrain.ts` repo and `tickBatch` with tests, no callers (after 1).
3. Write-through and invariant check: record every enqueue and removal in the new tables, log differences against memory (after 2).
4. Durable departure: run the train from `prod.batch` jobs and the lease, per-project flag, status from rows (after 3).
5. Smart wait: approve with pending checks, `waiting_checks`, hard cap, notices and History (after 4).
6. One deploy at a time from the database: in-flight batch as the lock, GitHub run check, 45 min timeout in the tick, heavy-deploy blockers read rows (after 4).
7. Remove the in-memory queue: delete `ProdQueue`, `timerFns`, the old watchdogs and `prod.timer`; drain old jobs (after 5, after 6).

## Open questions
### Q1. Is 5 minutes the right hard cap for how long the train may wait for checks?
Context: A longer cap batches more but delays every other approved task in the train by up to that long.
Assumed: 5 minutes, a constant per project that can be lowered; 0 turns the smart wait off.
Type: business
Answer: 5 minutes, a constant per project that can be lowered; 0 turns the smart wait off.

### Q2. Should tasks that are already ready leave on time while a slower task catches the next train, instead of the whole train waiting?
Context: One train keeps deploy runs low; leaving on time keeps latency low for what is ready.
Assumed: No, one train waits for the slow one up to the cap (fewer deploy runs was the point).
Type: business
Answer: No, one train waits for the slow one up to the cap (fewer deploy runs was the point).

### Q3. If checks are still running at the cap, should the task be left behind (and need a new tap) or stay approved for the next train automatically?
Context: Staying approved means no re-tap, but it is a standing approval on code that has not passed yet.
Assumed: Left behind with a clear note, you tap again; nothing is merged that has not passed.
Type: business
Answer: It stays approved and catches the next train automatically, no new tap. Trains are created on demand: there is no train until a task is ready to deploy. So when a left-behind task's checks pass, it starts a new train itself (with the normal smart wait for others). If its checks fail, it drops to Needs action with the failure; nothing is merged that has not passed.

### Q4. What is a typical prod deploy run time, so the minutes-saved estimate can be real?
Context: I assumed about 10 minutes per prod run including the staging sync; no run history was available to me.
Assumed: 10 minutes; replace with the Actions usage number.
Type: technical
Answer: 10 minutes; replace with the Actions usage number.

### Q5. Should this be built before the central task rules work (#366), or wait for its single transition function?
Context: #366 proposes one `transition()` for all task states; the train fix is smaller and the incident is recurring.
Assumed: Build first, behind one module (`prodtrain.ts`) that #366 can call later.
Type: technical
Answer: Build first, behind one module (`prodtrain.ts`) that #366 can call later.

### Q6. Where is the merge-queue plan, and is the boundary in section 9 (train owns departure and the lock, merge queue owns order and combined checks) right?
Context: I found no merge-queue plan on any branch, so the fit is my assumption; I do not want the two to decide order twice.
Assumed: The boundary in section 9 is right and the merge queue is optional for this plan.
Type: business
Answer: The boundary in section 9 is right and the merge queue is optional for this plan.

### Q7. Should a prod deploy that waits more than 45 minutes for its report fail the batch and notify, instead of quietly releasing the lock?
Context: Today's timer releases silently; a failed state with a notice shows the problem.
Assumed: Fail the batch (members show a failed deploy), notify you, keep the lock until you re-run or mark it live.
Type: technical
Answer: Yes, fail the batch (members show a failed deploy), notify the owner, and keep the lock until he re-runs or marks it live. But not 45 minutes: the deadline is 20 minutes by default (about twice a typical deploy), tunable per project.

### Q8. Is it fine to turn the new train on per project with a flag, starting with OpenPocket itself, before all apps?
Context: A flag gives one-click rollback during steps 4 to 6 but means two code paths for a few days.
Assumed: Yes, OpenPocket first, then all apps after a few clean days.
Type: technical
Answer: Yes, OpenPocket first, then all apps after a few clean days.
