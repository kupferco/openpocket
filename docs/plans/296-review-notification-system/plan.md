# Plan: Review notification system

- Task: #296
- Title: Review notification system
- Date: 2026-11-17

## Goal

Notify the owner only when something truly needs him: a task lands in Needs action, or a decision is his
(approve, deploy, fix by hand). Say nothing for things the system handles itself, and never send a
notification for a state the task has already left by the time it is sent. This is a plan; nothing is built yet.

## How notifications are sent today

- One funnel: `announce(event, push)` in `apps/api/src/activity.ts`. It always writes a row to the activity feed;
  it sends a phone push (ntfy) and email (`notify`, `notify.ts`) only when `push` is `true`. Archived tasks are
  skipped; `OPENPOCKET_ENV=preview` sends nothing.
- The decision to push is made by each call site, **before** anything checks the task's current stage. `announce`
  does not look at whether the task is in Needs action, was just sent back automatically, or is already
  somewhere else. That is the root of the bug in the brief.
- Three callers use `notify` directly, outside `announce`: the admin test push (`routes/admin.ts:146`), the
  "draft will be deleted soon" warning (`sketch.ts:151`) and the deploy code push (`sendCodePush`,
  `service.ts:1398`, enhanced security).
- Wording is built by `formatTitle` (`#n Project: status`) and `pushBody` (summary, then next step).

### What went wrong with task 130 (OpenBlah)

`handleFollowUpReport` (`service.ts:~1170`) pushes "Follow-up updated / The follow-up changes are in. Check the
changes." whenever a follow-up run pushed commits and the project has no preview (or nothing was pushed). It does
not ask why the follow-up ran. The follow-up was the automatic conflict send-back (`autoRetryConflict`, plan step 4
of the conflict strategy), and the task was back in checks / waiting on the deploy, not in Needs action. The push
pointed at nothing the owner could act on.

## Inventory

"Push" = `announce(..., true)`. "Feed only" = recorded in the activity feed, no phone push.
Line numbers are in `apps/api/src/service.ts` unless another file is named. Classification:
**Owner** = something only the owner can do or decide; **Auto** = the system handles it; **Mixed** = depends on
the cause, so the call site must decide.

### Start and follow-up

| # | Where | Trigger | Text (title status / summary → action) | Push | Class |
|---|---|---|---|---|---|
| 1 | :204 | Task run dispatched | "started" / "The coding run was started." | Feed only | Auto |
| 2 | :167 | Dispatch of a run failed (reason from GitHub) | "Needs action" / "The coding run did not start, so nothing changed." → Send the follow-up again. | Push | Owner |
| 3 | :174 | Deploy dispatch did not start | "Deploy failed" / "The <env> deploy did not start." → Re-run it from GitHub. | Push | Owner |
| 4 | :354 | Task could not start (awaiting/backlog start failed) | "Needs attention" / "The task could not start." → Open it to see why. | Push | Owner |
| 5 | :539 | Follow-up sent | "follow-up sent" + the follow-up text | Feed only | Auto |
| 6 | :545 | Owner's follow-up did not start | "Needs action" / "Your follow-up did not start." → Send it again. | Push | Owner |
| 7 | :693 | Start/dispatch of a (re)run failed | "Needs action" / "The coding run did not start, so nothing changed." → Start it again. | Push | Owner |
| 8 | :716 | Task cannot be merged as is (send-back stage) | "Send back to fix" / "The change cannot be merged as it is." → Send it back to fix. | Push | Mixed: owner only if it is not already being sent back automatically |

### End of a coding run

| # | Where | Trigger | Text | Push | Class |
|---|---|---|---|---|---|
| 9 | :1175 | Follow-up run ended, project has no preview or nothing was pushed: "Follow-up updated / unchanged / failed to push" | "The follow-up changes are in." → Check the changes. / "finished without changing anything" → Open the task. / "could not be saved" → Send it back to fix. | Push | **Mixed. This is the task 130 bug.** Owner-asked follow-ups: yes. Automatic ones (conflict send-back, scheduled, resolver, "run after") must stay quiet while checks run |
| 10 | :1177 | Follow-up run ended, project has a preview (the preview hook will notify) | "updated" + comment | Feed only | Auto |
| 11 | :1186 | Work done but push to GitHub failed | "Send back to fix" / "The work was done but could not be saved to GitHub." | Push | Owner (or auto retry first, see Q4) |
| 12 | :1205 | First run ended with no changes, or failed | "No changes" / "The session finished without changing anything." → Open the task to read why; or "Send back to fix" / "The coding run failed." | Push | Owner (both land in Needs action) |
| 13 | :1242 | PR opened, project without a preview | "ready for you" / "The change is ready; there is nothing to run." → Review, then merge. | Push | Owner (task is Ready) |
| 14 | :1244 | PR opened, preview deploying | "pull request opened" | Feed only | Auto |

### Preview and kind

| # | Where | Trigger | Text | Push | Class |
|---|---|---|---|---|---|
| 15 | :2012 | Preview hook: preview deployed. First time "is ready", later "Preview updated" | "The preview is ready." → Check the preview, then deploy. / "The preview has a new version." → Check it again, then deploy. | Push (both) | Mixed. First "ready" for a task that lands in Ready for you: Owner. "Updated" after an automatic round (conflict send-back, resolver, rerun): Auto, and it may arrive while checks still run |
| 16 | :2678 | Kind turned riskier after the diff (plan-task-types Q6) | "Now a <kind> change" → kind-specific step | Push | Owner (the next step changed). Already approved |
| 17 | :1063 | AI resolved a conflict in code the owner had approved for prod | "Needs you: AI changed approved code" → Look at the resolution, then deploy again. | Push | Owner |
| 18 | :1070 | Sync with main: risky file conflict or AI failed | "Needs action" / "The AI could not resolve a conflict with main." / "Merging main hit a conflict in a risky file." | Push | Owner |

### Conflicts and prod batches

| # | Where | Trigger | Text | Push | Class |
|---|---|---|---|---|---|
| 19 | :1460 | Conflict not fixed after the automatic send-backs (2 rounds) | "Needs you: conflict not fixed" → Resolve the conflict, then deploy again. | Push | Owner |
| 20 | :1489 | Held deploy cannot resume by itself (checks fail, files changed) | "Not deploying to <where> by itself" → Say "deploy to X" when happy. | Push | Owner |
| 21 | :1496 | Held deploy resumed by itself | "Back in the prod batch" / "Nothing to do." | Push | **Auto, remove push** |
| 22 | :1513 | Task went live after an automatic retry | "Live after an automatic retry" / "Nothing to do." | Push | Auto (a result, see Q2 on "live") |
| 23 | :1807 | Task left out of the prod batch (conflict or failing checks) | "Left out of the prod deploy" → Send it back to fix. | Push | Mixed: the send-back runs by itself for conflicts (`autoRetryConflict`); the push should fire only when it is not going back automatically |
| 24 | :1750 | A prod batch is merged and deploying | "Deploying N tasks to prod" → Approve it in GitHub if asked. | Push | Auto. The GitHub approval has its own push (#28), this one is a duplicate |
| 25 | :1614 | Prod deploy did not start | "Deploy did not start" → Read the reason, then try again. | Push | Owner |
| 26 | :1822 | Merged, project has no deploy pipeline | "is merged" / done | Push | Owner action finished; result |
| 27 | :1835 | Plan merged | "Plan merged" / "The plan is on main." / Nothing to do. | Push | Result of the owner's own action |
| 28 | :2058 | Prod deploy waits for GitHub approval | "Needs approving in GitHub" → Approve it in GitHub. | Push | Owner |
| 29 | :2238 | Database change waits for approval | "Database change waiting" → Approve it if it looks right. | Push | Owner |

### Deploy results

| # | Where | Trigger | Text | Push | Class |
|---|---|---|---|---|---|
| 30 | :2060 / :2274 | Prod deploy live (single task / batch) | "Live in production" / "It is live in production." → Nothing to do. | Push | Result (see Q2) |
| 31 | :2062 / :2279 | Prod deploy failed | "Deploy failed" → Re-run the failed jobs / Open the run. | Push | Owner. But: hiccups with `failure.rerun` could re-run by themselves first (Q4) |
| 32 | :2290 | Staging/other deploy failed | "Deploy failed" | Push | Owner |
| 33 | :2286 | Staging deploy live | "is live on <where>" | Feed only | Auto |
| 34 | :1362 | Task sent to staging | "sent to staging" | Feed only | Auto |
| 35 | :1092, :2210, :2258 | A step only the owner can do ("Fix on the computer") | "Fix on the computer" → Open the task for the steps, then tap Done. | Push | Owner |
| 36 | :1526 | Auto-deploy to prod queued because checks passed | "Auto-deployed" / "Nothing to do. Switch auto-deploy off..." | Push | Auto (owner opted into auto-deploy), only the result matters |
| 37 | :2661 | Auto-deploy cancelled (kind forbids it, etc.) | "Auto-deploy cancelled" → Check it, then deploy. | Push | Owner (task now waits for him) |

### Project settings, drafts, tests

| # | Where | Trigger | Text | Push | Class |
|---|---|---|---|---|---|
| 38 | `projects.ts:129`, `:143`, `:155` | Auto-deploy, preview type, enhanced security switched | "auto-deploy switched on/off" etc. | Feed only | Auto (owner did it) |
| 39 | `sketch.ts:151` | Kept sketch not made into a task, deleted in 3 days | "Draft ... will be deleted soon" | Push (direct `notify`) | Owner (decision, time-limited) |
| 40 | `service.ts:1398` via `notify.ts` `sendCodePush` | Deploy confirmation code, enhanced security on | "Code: ####" | Push (own channel) | Owner (always, he needs it) |
| 41 | `routes/admin.ts:146` | Test button | "Notifications are working." | Push | Owner (asked for) |

Not found but worth confirming in the build step: the sweep's awaiting to working start (`checkAwaiting`,
`releaseScheduled`) sends only the #1 "started" feed row today, no push. That already matches the owner's rule.
`notifiedAt` is set on several paths but is not used to suppress anything.

## Which of these are wrong today

Pushes that should not go out as they do now:

- **#9** automatic follow-ups (conflict send-back, resolver, scheduled release): the task 130 bug.
- **#15 "Preview updated"** after an automatic round: arrives while the task is still checking or deploying.
- **#21, #24, #36** are announcements of things that need nothing from him ("Nothing to do").
- **#22, #30** are good news; the owner may want them (Q2).
- **#8 / #23** push even when the conflict send-back is already running by itself.
- **#11 / #31** fire before an automatic retry has been tried.

## Proposed rules

1. **One question decides a push: "Is the task, right now, in Needs action, Ready for you, or does it need a
   decision?"** If the answer is no, record it in the feed and do not push. Needs-owner pushes are: Needs action
   (including Send back to fix when it is not automatic, and Fix on the computer), Ready for you (first time and
   when a re-check after his own follow-up finishes), GitHub approval, database approval, and a kind that became riskier.
2. **Check the state at send time, not at trigger time.** `announce` gets an optional `needs: <stage>` (or the
   caller gives the stage the task should be in). Just before sending, it reloads the task and drops the push if the
   task is no longer in that stage, is archived, or has a newer round in flight (state `running`, `fixing` automatic,
   `awaiting`). The drop is recorded in the feed ("not pushed: task moved on"). This is the generic fix for the task
   130 class of bug.
3. **Every round has an origin: `owner` or `auto`.** `task_rounds` already records the kind of round; add the origin
   (owner follow-up/steer, vs conflict send-back, resolver, scheduled release, auto-retry, rerun of failed checks).
   Pushes for an `auto` round are suppressed unless the round ends in a state that needs him (rule 1). A run that
   ended `unchanged` or `failed` on an auto round retries or escalates to Needs action by its own rules.
4. **No push for "Nothing to do".** Any event whose action is "Nothing to do" is feed-only (or part of a digest, rule 6).
5. **Escalate once, at the end.** After automatic retries are used up (conflict send-back 2 rounds, rerun of a
   hiccup once), exactly one push says "needs you" with the reason. The earlier steps are feed-only.
6. **Quiet summary for automatic events.** Feed-only events are shown in the web app. Optionally, one daily (or on
   request) digest push/email: "3 tasks were fixed or re-run by themselves, 1 is live". Opt-in, default off (Q3).
7. **Dedupe.** At most one push per task and stage; if the task stays in the same stage, a second push for it is
   dropped. Batch events (prod batch) send one push for the batch, not one per task, and the batch "Going live"
   notice (#24) goes away because the GitHub approval push (#28) covers it.
8. **Keep always-on pushes small and fixed:** deploy code (#40), GitHub approval, database approval, Fix on the
   computer, failed prod deploy after retries, test button.

## Proposed behaviour per group

- Keep as push: #2, #3, #4, #6, #7, #12, #13, #16, #17, #18, #19, #20, #25, #28, #29, #31 (after retry rule), #32,
  #35, #37, #39, #40, #41, and #1x "ready" the first time (#15).
- Make feed-only: #21, #24, #36, and "Preview updated" / "Follow-up updated" after an automatic round (#9, #15).
- Guard with the state check (rule 2): #8, #9, #11, #15, #23, #31.
- Ask the owner (Q2): #22, #26, #27, #30 (good-news results).

## Build order

Sized to ship in small steps; each step is independently useful.

1. State check at send time in `announce` (rule 2) plus feed note when dropped; applies to every existing push, so
   task 130 type bugs stop.
2. Round origin (owner vs auto) on `task_rounds` and on the follow-up dispatch; suppress pushes of auto rounds (#9,
   #15 updated) (after 1).
3. Remove/downgrade the "Nothing to do" pushes #21, #24, #36 and the doubled batch pushes (rules 4, 7).
4. Escalate-once rules for conflicts and hiccups (#8, #11, #23, #31) (after 2).
5. Optional digest of automatic events (rule 6) (after 3).
6. Tests: a table-driven test listing every push call site, its class and expected push/no push for the task stage;
   fails if a new `announce(..., true)` is added without a class.

## Overlap with other plans

- `docs/plans/plan-task-types.md` Q6 (answered "yes") says a riskier kind change sends a notification. This plan
  keeps it (#16), because the owner's next step changed. Question Q5 confirms.
- `docs/plans/plan-conflict-strategy.md` says notifications follow the existing rule, "none for each automatic step
  that works". This plan implements exactly that for the conflict path (#9, #21, #23) and adds the missing send-time check.
- `docs/plans/sketch-stage.md` says sketches get no notifications. Draft deletion warning (#39) is an exception
  (a decision with a deadline); see Q6.
- No other open plan branch touches notifications.

## Open questions
### Q1. Should a task that was sent back automatically (conflict, resolver, rerun) stay completely silent until it lands in Needs action or Ready?
Context: This is the rule in your brief; confirming it makes "origin = auto means no push" the default for all rounds.
Assumed: Yes, silent until the task lands in Needs action, Ready for you, or needs a decision.
Answer: Yes, silent until the task lands in Needs action, Ready for you, or needs a decision. Also add a notification settings screen where the user chooses which events notify them (with these quiet defaults), rather than hard-coding it.

### Q2. Do you want a push when a task goes live, when a plan or no-pipeline project is merged, and when a prod deploy succeeds after an automatic retry?
Context: These need nothing from you, but you may like the confirmation that your own deploy finished (#22, #26, #27, #30).
Assumed: Yes for "live in production" after you approved it (it is the result of your own action); no for the automatic-retry variant and for merges of plans.
Answer: Default on: push when a task you approved goes live in production (no push for automatic-retry variants or plan merges). It's a setting the user can switch off; the owner will switch it off.

### Q3. Do you want an optional quiet summary of what the system handled by itself?
Context: One digest (push or email, daily or on request) instead of per-event pushes; everything is also in the feed.
Assumed: Not now; feed only. Add the digest later only if you miss the signal.
Answer: Not in this plan's scope. Make it a separate backlog task: reporting. Optional summaries (e.g. end of month) of what the system handled by itself, plus managerial info for more structured teams: development speed, tasks shipped, automatic fixes, time in each stage.

### Q4. Should a failed push to GitHub or a failed deploy that looks like a hiccup be retried by itself once before notifying you?
Context: `explainFailure` already marks hiccups with `rerun`; today you are pushed and must re-run by hand (#11, #31).
Assumed: Yes, one automatic re-run of failed jobs for hiccups on previews and staging; for prod, notify at once and do not re-run.
Answer: Yes. Whatever the system can fix by itself it should, without bothering the user: auto re-run hiccups on previews and staging. Prod: if it's clearly a hiccup, retry once by itself too, and notify only if it still fails. Offer a "strict" setting for users who want to see everything; the owner wants the opposite, just do it.

### Q5. Is the "now a riskier kind" push (#16) still wanted, given it is an automatic detection?
Context: plan-task-types Q6 said yes; this plan's rule says push only when the next step changed for you, which it does.
Assumed: Yes, keep it.
Answer: Yes, keep it. When a task becomes a high-risk kind (database, workflow), ping and stop for the owner.

### Q6. Should the "draft will be deleted soon" warning (#39) stay a push even though sketches have no notifications otherwise?
Context: plan-sketch-stage says sketches get no notifications; this one is a deadline you can act on.
Assumed: Yes, keep it as the one sketch push.
Answer: Make it a notification setting ("warn before a draft sketch is deleted"). Default can be on; the owner will switch it off.

### Q7. When a push is dropped because the task already moved on, should the feed show that?
Context: Rule 2 drops the push; a feed line "not pushed: task moved on" makes it traceable but adds a row.
Assumed: Yes, one short quiet line in the feed.
Answer: Yes. Log it as a quiet line in the feed / audit log. In general, keep audit logs of everything the system does or skips.

### Q8. When an owner-asked follow-up finishes while checks are still running, push now or wait for checks to finish?
Context: Today the push says "changes are in, check the changes" before checks or the preview are ready (#9, #15).
Assumed: Wait: one push when the task reaches Ready for you (or Needs action if checks fail).
Answer: Wait: one push when the task reaches Ready for you (or Needs action if checks fail).

## Suggested tasks

1. State check at send time: `announce` reloads the task before a push and drops it if the task is archived, already moved on, or has a round running; notes the drop in the feed.
2. Round origin: record owner vs automatic on rounds and follow-up dispatch, and keep automatic rounds silent unless they end in Needs action (after 1).
3. Remove "Nothing to do" pushes: auto-deployed, back in batch, batch "Going live" duplicate; one push per batch (after 1).
4. Escalate once: conflict, push-failed and hiccup failures send a single push after the automatic retries are used up (after 2).
5. Wait for Ready: follow-up and "Preview updated" push once the task reaches Ready for you instead of at run end (after 2).
6. Notification table test: every `announce(..., true)` call site has a class and an expected push per task stage (after 3).
7. Optional digest of automatic events, if you want it (after 3).
