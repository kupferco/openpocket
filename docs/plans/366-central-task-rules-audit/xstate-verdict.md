# XState spike: verdict

`apps/api/src/taskmachine.ts` describes today's task states and the events that move them as plain data in XState's
config shape, plus a Mermaid diagram generator (`toMermaid`). Read-only; nothing depends on it; no `xstate` dependency
was added.

Verdict: **fits, worth doing as layer 2.** The states and the events from layer 1 map one to one onto a machine, and the
handlers become transitions with guards (for example `pr.merged` from `prod_queued` or `pr_open`). Two cautions:
`prod_state` (deploying/approval/schema/failed/live) is a second axis inside `merged`, so it should be a child state, not
more top-level states; and persistence must be our own (state in Postgres, event log from `task_event_log`), not
XState's in-memory interpreter, so every instance agrees. A hand-written transition table would do as well for the
current size; XState pays off once guards, delays (smart wait) and child states multiply.
