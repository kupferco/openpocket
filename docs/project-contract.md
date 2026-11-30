# Project contract (OP #612)

Every onboarded project, whatever its own workflow, produces the same events and says which workflow and job is its
production deploy (and staging, if any). OpenPocket records that at set-up (`detectContract`, `contract.ts`) and keeps it
in `projects.prod_deploy_workflow` / `prod_deploy_job` / `staging_deploy_*`. It is not guessed from file names later.

## The universal events

push, merge, pull request opened or updated, checks started and finished, deploy started, finished and failed for staging
and for prod (`UNIVERSAL_EVENTS`). They come from GitHub through a **webhook on each project's repo** (not the GitHub App).

## Webhook

Onboarding (`add_project`, re-sync) creates or repairs it: URL `<PUBLIC_URL>/hooks/github`, events `check_suite`,
`deployment_status`, `pull_request`, `workflow_run`, a per-project secret derived from the server key (never stored).
The sweep repairs a missing, inactive or incomplete one every 30 minutes. Every delivery is logged in `webhook_log`
(event, action, repo, sha, run id, what OpenPocket did), including events that normalise to nothing.

## Live

A task is Live only when the declared production deploy run for its merge commit finished successfully. While the run is in
its check job the task is **Checking**; **Going live** is the deploy job (and sync-staging). A failed run is not Live.
Mark as live is refused while any run on the merge commit is active; "Mark as live anyway" (confirmed) is for a stuck deploy.

## The check

`GET /contract`, MCP `check_project_contract` (with `resync: true` it repairs first) and the 30-minute sweep flag a project with
no declared production deploy, a declared file that is gone, a missing, inactive, incomplete or failing webhook, or tasks that
turned Live with no deploy event.

## Learned durations

`stage_durations` keeps the time of each successful finished run per project and stage (checks, preview, deploy, staging;
merge is the fixed deadline only). The typical time is the median of the newest 20, used with 5 or more samples. A task in an
in-flight stage for over twice that (never under 2 minutes, never over the fixed deadline) gets one live read of GitHub; if
that changes the task, "webhook missed" is logged (`webhook_log`, event `live_read`).
