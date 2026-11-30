# Automations and the autopilot engine

Part 4 of plan 303. Every automation that acts in the owner's place, and who runs it now. The autopilot engine
(`autopilotengine.ts`, settings in `autopilot.ts`, per project) is the single place that decides. A hard-coded
automation is switched off for a project once its autopilot is on; with autopilot off, today's behaviour stays.

| Automation | Where | Status |
|---|---|---|
| Send back failing checks (2 per task) | engine `send_back` | Engine only (never hard-coded) |
| Re-run hiccup / cancelled checks | engine `rerun_checks` | Engine only |
| Re-run cancelled or failed preview | engine `rerun_preview` | Engine only |
| Approve low-risk work, go live for docs/plans/review | engine `approve`, `mayGoLive` | Engine only |
| **Auto-deploy when checks pass** (`projects.auto_deploy`) | `autodeploy.ts` | **Handed over**: skipped when the project's autopilot is on (`autopilotOn`); the engine's settings (risk, categories, `goLive`) decide instead. Still works for projects with autopilot off. |
| Re-run CI after a no-change follow-up with red checks | `recheck.ts` | Stays hard-coded: the engine skips tasks with follow-ups. To hand over, the engine must first act after follow-ups. |
| Conflict resolvers (mechanical, AI), prod-time sync and retry | workflow, `conflicts.ts`, `autoRetryConflict` | Stay: part of the pipeline, bounded to 2 rounds, not owner decisions |
| Held deploy resumes by itself (`resumeDeploy`) | `resume.ts` | Stays: continues an approval the owner already gave |
| Dispatch watch (re-dispatch once) | `dispatchwatch.ts` | Stays: infrastructure, not a decision |
| Sweeps: refresh, awaiting start, deploy-after, send-after, archive | `sweep.ts`, `service.ts` | Stay: owner-set schedules and state upkeep |
| Usage limits hold | `usagelimits.ts` | Stays: a guard, not an action |

Not yet in the engine (later parts): plan question auto-answers, stuck-PR detection, lowering risk, tasks waiting on
a fixing task, splitting out manual steps.
