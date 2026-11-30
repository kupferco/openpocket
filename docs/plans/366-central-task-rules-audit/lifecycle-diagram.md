# Task lifecycle (generated, read-only)

Source of truth: `apps/api/src/lifecycle.ts`. Regenerate with `npm run lifecycle:diagram -w @openpocket/api`. Machine states show their deadline setting; owner states have none.

## Change tasks

```mermaid
stateDiagram-v2
  [*] --> queued
  queued: queued (machine, liveness)
  working: working (machine, liveness)
  pr_open: pr_open (machine, deadline_checks/deadline_preview/deadline_conflict/deadline_staging)
  preview_ready: preview_ready (owner)
  on_staging: on_staging (owner)
  prod_queued: prod_queued (machine, deadline_queued_for_prod/deadline_merging)
  prod_skipped: prod_skipped (owner)
  merged: merged (machine, deadline_prod_deploy_report)
  failed: failed (owner)
  stopped: stopped (owner)
  awaiting_push: awaiting_push (owner)
  queued --> working: agent.started
  queued --> pr_open: agent.finished
  queued --> failed: agent.finished
  queued --> no_changes: agent.finished
  working --> pr_open: agent.finished
  working --> failed: agent.finished
  working --> no_changes: agent.finished
  queued --> failed: agent.run_ended
  queued --> stopped: agent.run_ended
  working --> failed: agent.run_ended
  working --> stopped: agent.run_ended
  queued --> failed: dispatch.failed
  awaiting --> failed: dispatch.failed
  queued --> stopped: usage.held
  working --> stopped: usage.held
  awaiting --> stopped: usage.held
  stopped --> queued: usage.resumed
  queued --> stopped: owner.stop
  working --> stopped: owner.stop
  failed --> pr_open: pr.opened
  queued --> pr_open: pr.opened
  working --> pr_open: pr.opened
  working --> queued: big.continue
  queued --> failed: big.step_failed
  working --> queued: big.step_failed
  working --> failed: big.step_failed
  awaiting_push --> pr_open: branch.pushed
  awaiting_push --> pr_open: pr.opened
  awaiting_push --> pr_open: owner.pushed
  awaiting_push --> closed: owner.close
  awaiting_push --> merged: pr.merged
  backlog --> queued: owner.start
  backlog --> awaiting: owner.start
  backlog --> pr_open: owner.start
  backlog --> preview_ready: owner.start
  backlog --> on_staging: owner.start
  backlog --> prod_skipped: owner.start
  backlog --> failed: owner.start
  backlog --> stopped: owner.start
  backlog --> no_changes: owner.start
  awaiting --> queued: owner.start
  awaiting --> queued: deps.live
  awaiting --> pr_open: deps.live
  awaiting --> preview_ready: deps.live
  awaiting --> on_staging: deps.live
  awaiting --> prod_skipped: deps.live
  awaiting --> failed: deps.live
  awaiting --> stopped: deps.live
  awaiting --> no_changes: deps.live
  awaiting --> pr_open: owner.unschedule
  awaiting --> preview_ready: owner.unschedule
  awaiting --> on_staging: owner.unschedule
  awaiting --> prod_skipped: owner.unschedule
  awaiting --> failed: owner.unschedule
  awaiting --> stopped: owner.unschedule
  awaiting --> no_changes: owner.unschedule
  awaiting --> prod_queued: deploy_after.ready
  awaiting --> queued: send_after.ready
  queued --> backlog: owner.park
  pr_open --> backlog: owner.park
  preview_ready --> backlog: owner.park
  on_staging --> backlog: owner.park
  prod_skipped --> backlog: owner.park
  failed --> backlog: owner.park
  stopped --> backlog: owner.park
  no_changes --> backlog: owner.park
  queued --> awaiting: owner.park
  queued --> awaiting_push: owner.choose_computer
  pr_open --> awaiting: owner.schedule
  preview_ready --> awaiting: owner.schedule
  on_staging --> awaiting: owner.schedule
  prod_skipped --> awaiting: owner.schedule
  failed --> awaiting: owner.schedule
  stopped --> awaiting: owner.schedule
  pr_open --> preview_ready: preview.ready
  pr_open --> preview_ready: checks.changed
  preview_ready --> pr_open: checks.changed
  on_staging --> pr_open: checks.changed
  on_staging --> preview_ready: checks.changed
  prod_skipped --> pr_open: checks.changed
  failed --> pr_open: checks.changed
  stopped --> pr_open: checks.changed
  prod_queued --> pr_open: checks.changed
  pr_open --> prod_queued: owner.deploy_prod
  on_staging --> prod_queued: owner.deploy_prod
  prod_skipped --> prod_queued: owner.deploy_prod
  failed --> prod_queued: owner.deploy_prod
  stopped --> prod_queued: owner.deploy_prod
  preview_ready --> prod_queued: owner.deploy_prod
  pr_open --> on_staging: owner.deploy_staging
  preview_ready --> on_staging: owner.deploy_staging
  prod_skipped --> on_staging: owner.deploy_staging
  prod_queued --> pr_open: owner.cancel_deploy
  prod_queued --> prod_skipped: train.skipped
  prod_skipped --> prod_queued: resume.deploy
  prod_skipped --> on_staging: resume.deploy
  prod_queued --> merged: pr.merged
  pr_open --> merged: pr.merged
  preview_ready --> merged: pr.merged
  on_staging --> merged: pr.merged
  prod_skipped --> merged: pr.merged
  failed --> merged: pr.merged
  stopped --> merged: pr.merged
  queued --> merged: pr.merged
  working --> merged: pr.merged
  no_changes --> merged: pr.merged
  pr_open --> closed: pr.changed
  preview_ready --> closed: pr.changed
  preview_ready --> pr_open: pr.changed
  on_staging --> closed: pr.changed
  on_staging --> pr_open: pr.changed
  prod_queued --> closed: pr.changed
  prod_queued --> pr_open: pr.changed
  prod_skipped --> closed: pr.changed
  prod_skipped --> pr_open: pr.changed
  failed --> closed: pr.changed
  failed --> pr_open: pr.changed
  stopped --> closed: pr.changed
  stopped --> pr_open: pr.changed
  no_changes --> closed: pr.changed
  no_changes --> pr_open: pr.changed
  queued --> closed: pr.changed
  queued --> pr_open: pr.changed
  working --> closed: pr.changed
  working --> pr_open: pr.changed
  closed --> pr_open: pr.changed
  closed --> pr_open: pr.reopened
  merged --> closed: owner.mark_done
  pr_open --> queued: owner.continue
  preview_ready --> queued: owner.continue
  on_staging --> queued: owner.continue
  prod_skipped --> queued: owner.continue
  failed --> queued: owner.continue
  stopped --> queued: owner.continue
  no_changes --> queued: owner.continue
  closed --> queued: owner.continue
  merged --> queued: owner.continue
  backlog --> closed: owner.close
  awaiting --> closed: owner.close
  pr_open --> closed: owner.close
  preview_ready --> closed: owner.close
  on_staging --> closed: owner.close
  prod_skipped --> closed: owner.close
  failed --> closed: owner.close
  stopped --> closed: owner.close
  no_changes --> closed: owner.close
```

## Planning tasks

```mermaid
stateDiagram-v2
  [*] --> queued
  queued: queued (machine, liveness)
  working: working (machine, liveness)
  pr_open: pr_open (machine, deadline_checks/deadline_preview/deadline_conflict/deadline_staging)
  preview_ready: preview_ready (owner)
  on_staging: on_staging (owner)
  prod_queued: prod_queued (machine, deadline_queued_for_prod/deadline_merging)
  prod_skipped: prod_skipped (owner)
  merged: merged (machine, deadline_prod_deploy_report)
  failed: failed (owner)
  stopped: stopped (owner)
  awaiting_push: awaiting_push (owner)
  queued --> working: agent.started
  queued --> pr_open: agent.finished
  queued --> failed: agent.finished
  queued --> no_changes: agent.finished
  working --> pr_open: agent.finished
  working --> failed: agent.finished
  working --> no_changes: agent.finished
  queued --> failed: agent.run_ended
  queued --> stopped: agent.run_ended
  working --> failed: agent.run_ended
  working --> stopped: agent.run_ended
  queued --> failed: dispatch.failed
  awaiting --> failed: dispatch.failed
  queued --> stopped: usage.held
  working --> stopped: usage.held
  awaiting --> stopped: usage.held
  stopped --> queued: usage.resumed
  queued --> stopped: owner.stop
  working --> stopped: owner.stop
  failed --> pr_open: pr.opened
  queued --> pr_open: pr.opened
  working --> pr_open: pr.opened
  working --> queued: big.continue
  queued --> failed: big.step_failed
  working --> queued: big.step_failed
  working --> failed: big.step_failed
  awaiting_push --> pr_open: branch.pushed
  awaiting_push --> pr_open: pr.opened
  awaiting_push --> pr_open: owner.pushed
  awaiting_push --> closed: owner.close
  awaiting_push --> merged: pr.merged
  backlog --> queued: owner.start
  backlog --> awaiting: owner.start
  backlog --> pr_open: owner.start
  backlog --> prod_skipped: owner.start
  backlog --> failed: owner.start
  backlog --> stopped: owner.start
  backlog --> no_changes: owner.start
  awaiting --> queued: owner.start
  awaiting --> queued: deps.live
  awaiting --> pr_open: deps.live
  awaiting --> prod_skipped: deps.live
  awaiting --> failed: deps.live
  awaiting --> stopped: deps.live
  awaiting --> no_changes: deps.live
  awaiting --> pr_open: owner.unschedule
  awaiting --> prod_skipped: owner.unschedule
  awaiting --> failed: owner.unschedule
  awaiting --> stopped: owner.unschedule
  awaiting --> no_changes: owner.unschedule
  awaiting --> prod_queued: deploy_after.ready
  awaiting --> queued: send_after.ready
  queued --> backlog: owner.park
  pr_open --> backlog: owner.park
  prod_skipped --> backlog: owner.park
  failed --> backlog: owner.park
  stopped --> backlog: owner.park
  no_changes --> backlog: owner.park
  queued --> awaiting: owner.park
  queued --> awaiting_push: owner.choose_computer
  pr_open --> awaiting: owner.schedule
  prod_skipped --> awaiting: owner.schedule
  failed --> awaiting: owner.schedule
  stopped --> awaiting: owner.schedule
  prod_skipped --> pr_open: checks.changed
  failed --> pr_open: checks.changed
  stopped --> pr_open: checks.changed
  prod_queued --> pr_open: checks.changed
  pr_open --> prod_queued: owner.deploy_prod
  prod_skipped --> prod_queued: owner.deploy_prod
  failed --> prod_queued: owner.deploy_prod
  stopped --> prod_queued: owner.deploy_prod
  prod_queued --> pr_open: owner.cancel_deploy
  prod_queued --> prod_skipped: train.skipped
  prod_skipped --> prod_queued: resume.deploy
  prod_queued --> merged: pr.merged
  pr_open --> merged: pr.merged
  prod_skipped --> merged: pr.merged
  failed --> merged: pr.merged
  stopped --> merged: pr.merged
  queued --> merged: pr.merged
  working --> merged: pr.merged
  no_changes --> merged: pr.merged
  pr_open --> closed: pr.changed
  prod_queued --> closed: pr.changed
  prod_queued --> pr_open: pr.changed
  prod_skipped --> closed: pr.changed
  prod_skipped --> pr_open: pr.changed
  failed --> closed: pr.changed
  failed --> pr_open: pr.changed
  stopped --> closed: pr.changed
  stopped --> pr_open: pr.changed
  no_changes --> closed: pr.changed
  no_changes --> pr_open: pr.changed
  queued --> closed: pr.changed
  queued --> pr_open: pr.changed
  working --> closed: pr.changed
  working --> pr_open: pr.changed
  closed --> pr_open: pr.changed
  closed --> pr_open: pr.reopened
  merged --> closed: owner.mark_done
  pr_open --> queued: owner.continue
  prod_skipped --> queued: owner.continue
  failed --> queued: owner.continue
  stopped --> queued: owner.continue
  no_changes --> queued: owner.continue
  closed --> queued: owner.continue
  merged --> queued: owner.continue
  backlog --> closed: owner.close
  awaiting --> closed: owner.close
  pr_open --> closed: owner.close
  prod_skipped --> closed: owner.close
  failed --> closed: owner.close
  stopped --> closed: owner.close
  no_changes --> closed: owner.close
```

## Prod train (batches)

Source: `apps/api/src/trainlifecycle.ts`.

```mermaid
stateDiagram-v2
  [*] --> open
  open: open (deadline_queued_for_prod)
  departing: departing (deadline_merging)
  merging: merging (deadline_merging)
  deploying: deploying (deadline_prod_deploy_report)
  building: building (deadline_merging, planned #369)
  checking: checking (deadline_checks, planned #369)
  bisecting: bisecting (deadline_checks, planned #369)
  fast_forwarding: fast_forwarding (deadline_merging, planned #369)
  open --> departing: window over and nobody who can still ...
  open --> cancelled: no task left on the train
  departing --> merging: something is ready to leave
  departing --> cancelled: nothing was ready to leave
  merging --> deploying: at least one task merged
  merging --> cancelled: nothing could be merged
  deploying --> done: deploy reported live
  deploying --> failed: deploy reported failed
  deploying --> stalled: deadline_prod_deploy_report passed wi...
  stalled --> deploying: the batch was re-run
  stalled --> done: marked live by hand or reconciled
  stalled --> failed: marked failed by hand or reconciled
  departing --> building: queue on: build the integration branch
  building --> checking: integration branch pushed
  building --> cancelled: every task dropped on conflicts
  checking --> fast_forwarding: green and main is still at base_sha
  checking --> bisecting: red: find the culprit
  checking --> building: main moved: rebuild once
  bisecting --> checking: culprit dropped; re-test the subset
  bisecting --> merging: three bisect rounds used: fall back t...
  fast_forwarding --> deploying: main fast-forwarded; the push-to-main...
  fast_forwarding --> building: main moved meanwhile: one retry
```
