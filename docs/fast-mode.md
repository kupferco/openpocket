# Fast mode and feature versions on the preview host

Part 3 of plan #554 (OP #557). Built on the features engine (#555) and the preview host (#551 to #553).

## Checks between rounds

Project setting `checks_mode` (default `full`), with a per-task choice (`tasks.checks_choice`, web card, MCP `set_checks_mode`):

| Mode | Between rounds | Chip |
|---|---|---|
| `full` | today's checks | none |
| `cheap` | typecheck, lint and tests of the changed files, on the machine; no build | "cheap checks" |
| `none` | nothing; the session commits | "no checks" |

- Database and workflow tasks ignore fast mode and run `full` (`FULL_ONLY_KINDS`, also when it is a lesser kind).
- Fast mode only applies to a project a preview machine serves; otherwise the full checks run, with a note.
- An org lock on `checks_mode` stops a task from loosening it.
- **The full run on the feature before staging or prod is not a mode** (`fullRunRequired`). No setting turns it off.
- Autopilot never approves a `none` task (`autopilotMayApprove`, and `canApproveIntoFeature`).
- A machine run gets `payload.checks` (`cheap` or `none`); agent 1.6.0 adds one line to the session prompt. `cheapSteps` is the pure list of commands (from the repo's scripts and the changed files; never the whole suite).

## The preview machine is offline

In fast mode OpenPocket never falls back silently (`offlineDecision`). The task card shows "The preview machine is offline. Use GitHub now (slower, costs Actions minutes) or wait for the machine?".

- **Use GitHub now**: the repo variable `OPENPOCKET_PREVIEW_HOST` goes to `0` and the GitHub preview is asked for.
- **Wait for the machine**: the task stays quiet until the machine is back (the sweep clears the answer then).
- The answer is for one round (`host_offline_round` = the follow-up count); a new round asks again. The choice is a History line (kind `machine`).
- While the machine is offline and someone has not answered, the variable stays `1` so GitHub builds nothing (`fastHostVariable`). One notice per project, not per task (`checkHostOffline`).
- Web: `POST /tasks/:id/checks-mode` `{ mode }`, `POST /tasks/:id/host-offline` `{ choice }`; MCP `set_checks_mode`, `answer_preview_machine_offline`.

## Feature versions on the warm host

A feature branch is one more version in the dropdown (`featureversions.ts`): "Whole feature #3 Name", listed first.

- Listed from the first merged task; warmed ahead of time from the second (`noPrewarm`); gone when the feature is Live or closed. Solo features have none (their task is the version).
- It reuses `planHost` unchanged: slot id `1_000_000_000 + release id`, number `100_000_000 + feature number`. Address `f<n>--<label>.<domain>`; the switcher link is `?task=<number>`.
- Storage: `preview_slots.release_id` (task id null). The old unique index was replaced by one that includes the release.
- It runs on the shared preview database copy. Task versions keep their own branch versions, so people can jump between a task and the whole feature.
- Agent 1.6.0 serves the `f<n>` address and labels it in the switcher.

## Not in this part

Staging and QA stages (part 2), the Features tab, feature screen and "Preview whole feature" chip (part 4), a feature-level "Ready" from the host, GitHub's own checks workflow reading `checks_mode` (the cheap/none rule is applied by the machine session; GitHub-run rounds still run what the workflow runs).

## A version fails to start on the machine (OP #596)

Nothing moves to GitHub by itself. When a version's dev server stops or does not open its port within 90 seconds, the task shows a warning
(a modal on the task) that says why in one sentence and offers **Build the preview on GitHub instead** or **Keep trying on the machine**.
"GitHub" puts the label `op-github-preview` on the pull request (it overrides `OPENPOCKET_PREVIEW_HOST` for that task only) and asks for the
preview; "Keep trying" quiets the warning for the round, and the machine retries every two minutes either way. REST `POST /tasks/:id/start-failure`
`{ choice }`, MCP `answer_preview_start_failure`. The repo variable `OPENPOCKET_PREVIEW_HOST` is written `1` only for a project that has an address
(the preview domain is set); without one it stays `0` and GitHub builds.

### The dev server's output (agent 1.7.0)

The agent keeps what a version's dev server prints in a file outside the project, beside the versions:

`~/.openpocket/preview/<owner__repo>/<task id>.log` (the version itself is `~/.openpocket/preview/<owner__repo>/<task id>/`)

Last 100 KB, removed 7 days after the last write. Values of the preview secrets are blanked in what is sent. The last lines go to OpenPocket as the failed
version's reason and show on the Machines page, which only people who can manage machines see; the warning on the task shows the first line only.
