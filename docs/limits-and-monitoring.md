# Limits, kill switch and health (OP #727)

Part 3 of the plan for one instance on openpocket.cloud. Multi mode only, except the kill switch and the health check.

## Limits

Defaults (`userlimits.ts`): 2 concurrent runs, 20 tasks a day (a safety cap against runaway loops, not a goal), 5 projects,
2 warm preview versions per user (across all their projects and hosts), 10 sign-up attempts per hour per address.
Order, most specific wins: defaults, instance, org, user. Set them with `POST /api/limits`:
`{ "instance": true | "orgId": n | "userId": n, "limits": { "projects": 8 } }`. Changing limits for others needs the instance owner (user 1).

The warm cap is applied where preview hosts plan their versions (`previewslots.ts`): a project may keep warm at most
what its own setting allows and what is left of the user's cap after their other projects.

## Sign-up

No flag and no `signups_open`. Sign up has no link until `APP_URL` is set on the landing project (last step). `/signup`,
`/auth/github` and `/account/signin` answer 429 after 10 attempts an hour from one address (in memory per instance).

## Kill switch

`KILL_SWITCH=1` in the environment, or the owner calls `POST /api/owner/kill-switch` `{ "on": true, "reason": "..." }`.
New tasks, new projects and new runs are refused with a plain sentence; nothing already running is stopped. Turn it off with `{ "on": false }`
(the environment value must also be unset).

## Health and alerts

- `GET /healthz`: the process is up (unchanged).
- `GET /healthz/deep`: 200, or 503 with `problems` when the database does not answer, the sweep has not finished in 5 minutes,
  or a webhook delivery failed in the last hour. Point the uptime check at this.
- `ALERT_WEBHOOK_URL`: a Slack-compatible webhook. The sweep step `health alerts` (every 5 minutes) posts `{ "text": ... }` once when the
  set of problems changes and once on recovery. Without the URL it only logs.
- Cloud Run alerts on 5xx rate, restarts and the budget are set in Google Cloud by hand.

## Owner view

`GET /api/owner/signups?days=30`: new users with project count, tasks in the last 24 hours and their resolved limits, the instance
limits and the kill switch. Screens come in task 5 of the plan.
