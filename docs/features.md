# Features

A **feature** is a group of tasks that goes to prod together. The UI says Feature; code and tables say `release`
(plan #554, OP #555 engine, OP #558 UI and tools). **Always on for every project, with no switch** (OP #669): a task
made without a choice gets a feature named after it, and every task of every kind (also diagnosis and planning) lives in one
(OP #696, plan #694). A task's pull request opens against its feature branch `release/<n>-<slug>` (the task branch is cut from the
feature head) and merges into it; only the feature's pull request merges into `main`. All features are listed. Tasks made from a plan
join the plan task's feature. An empty feature stays until the owner acts. Open tasks without a feature get one at start, and open
task PRs that target `main` are retargeted (`backfillFeatures`, safe to run twice). Checks are split by stage: light on the task PR,
full on the feature's pull request into `main`.

**No lock of ours.** Several features may go out close together. Each merges to `main` after its own branch's checks
passed (it waits, and says so, until they do; a conflict with `main` merges `main` into the feature branch once and goes
again). GitHub's `deploy-production` concurrency group (`cancel-in-progress: false`, checked by `prodconcurrency.test.ts`
in `deploy.yml` and the app template) queues the production deploys; a run cancelled by a newer push is followed to the
later run that carries the commit, never marked failed. A feature that never got a sha, or has no run, frees itself.

## Where it is in the app

- **Tasks / Features** tab bar on the board. The Project filter works on both; **Type is greyed out** on Features.
  The button reads "New task" or "New feature".
- **Features list**: name, project, stage pill, "N of M tasks in" (or "No tasks yet"). Click a row to open it.
- **Feature screen** (`web/src/features.tsx`): Progress (stage timeline with a line per stage), Back, Next
  (labelled by what it does), Revert feature; Tasks in this feature with their state and actions; History with
  comments; Project rules (Use staging, Require QA approval); Checks.
  - *Waiting for you*: **Approve into feature**, **Reject**. *In feature*: **Take out**. *Rejected* / *Taken out*:
    greyed, **Put back in**.
  - Every approve, reject, take out, Next and Revert opens a sheet with an optional **Reason**. It is stored on the
    History row.
  - **Comment on this feature**: any role on the project. One comment is one History row and one `feature.comment`
    event into the existing notification dispatch.
- **Ways to put a task in a feature**: the Feature picker in New task, the Feature selector in the task drawer
  (disabled for live tasks and for tasks already merged), **Add task** on the feature screen, and **New feature**.

## API and tools

`featureapi.ts` (`scope.features`) is the one layer: it checks the role on the project (`feature.manage`,
`feature.approve`, `feature.comment`, `change_project_settings`) and calls `releaseengine.ts`.

| Web / REST | MCP |
|---|---|
| `GET /features`, `GET /features/:id`, `POST /features` | `list_features`, `create_feature` |
| `POST /features/:id/tasks` | `add_task_to_feature` |
| `POST /tasks/:id/feature/leave`, `/take-out` | `remove_task_from_feature` (`merged: true` = Take out) |
| `POST /tasks/:id/feature/approve`, `/reject`, `/put-back` | `approve_into_feature`, `reject_from_feature` (`put_back: true`) |
| `POST /features/:id/move` (`next` / `back`) | `move_feature` |
| `POST /features/:id/revert` | `revert_feature` |
| `POST /features/:id/comments` | `comment_on_feature` |
| `PUT /projects/:id/feature-rules` (staging, QA, checks mode) | `set_project_rules`, `set_project_checks_mode` |

`start_task` and `POST /tasks` take `feature_id` / `featureId`. `deploy_to_prod`, `put_on_staging` and
`deploy_to_staging` on a task that is in a feature say that the feature goes out, not the task.

## Not yet (parts 2 and 3 of the plan)

Staging and QA stages (Next refuses with staging on), the QA role, the offline-host prompt, fast-mode checks on the
machine and the "Preview whole feature" address (the chip is shown, without a link, until the preview host serves
the feature branch). Back has nothing to go back to until staging exists.

## Feature page, merged (OP #684)

The Tasks card is the shared task table (`apps/web/src/TaskTable.tsx`), the same component as the main Tasks list. The caller passes its chips, columns and rows (`tasktablerules.ts`: `LIST_CHIPS` / `listColumns` for the list, `FEATURE_COLUMNS` and the feature stage chips for this page). After approval one GitHub status box sits in the Live step (checking with Stop checks, waiting its turn, deploying with Stop deploy, failed with Retry deploy). Checks sit inside Project rules. The Release queue lists features going out in order; Go first moves this one to the front and warns about shared files. Delete feature is its own card, enabled only for an empty open feature. All wording and gates come from `apps/api/src/featurepage.ts`.
