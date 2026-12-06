# Plan: members in one shared workspace (OP-751)

Planning only. Nothing else is changed. Written 6 Dec 2026 after an inventory of the code, `git log` and the plans in `docs/plans`.
The inventory shows that **most of the data model and the rules already exist**. The missing part is small: reads still filter by the user
who created a row, there is no simple "join" path, and nobody is named as the person responsible. So this plan is mostly "switch on what
is there", not "build a team system".

Words: workspace here means **the org that owns projects** (the "org" in the code; the Workspace row inside an org is only a grouping, see
`workspaces` in `schema.sql`). The UI says "organisation" today; Q1 asks whether to keep that word.

## 1. Inventory: what exists, what is planned, what is missing

| Piece | Exists today (file / task) | Planned elsewhere | Missing |
|---|---|---|---|
| Users, one per GitHub login | `users` (`github_id`), GitHub sign-in `githubsignin.ts`, `routes/githubauth.ts`; multi-user conversion OP-687 (merged into feature #50) | One instance on openpocket.cloud, plan 690 (claim of user 1, App renamed "OpenPocket") | nothing for this plan |
| Org that owns projects | `orgs`, `org_members` (role owner/admin/guest...), trigger gives every user an org of one, `org_id` on every owned table, `orgs.ts`, `orgapi.ts` (`scope().orgs`: create, rename, members, switch org cookie `openpocket_org`) | OP #438 / #496 (plans 434, 482) | nothing: **this is the shared workspace** |
| Workspaces inside an org | `workspaces`, default one per org, `projects.workspace_id`; web `team.tsx` | "move projects between workspaces" is "Coming later" (`docs/roadmap.md`) | not needed for sharing; leave alone |
| Join by invite | `org_invites` (email, project, project role, hashed token, 7 days), `invites.ts`, `POST /projects/:id/invites`, `POST /invites/accept`, web `teamproject.tsx` invite modal and `/invite/<token>` page (OP #498). The person becomes a **guest** (`org_members.role = guest`) plus a `project_members` row | owner promotes guest to member (`orgAdmin.setRole`) | invite by GitHub login (the invite is by email today but sign-in is by GitHub, so the email may not match); an org-wide invite link that makes a full member; the invite is per project only |
| Remove access | `org_members.status = removed`, `orgAdmin` | | check that removal also ends the person's open sessions, tokens and machine pairings |
| Roles and rules | `permissions.ts`: org `owner`, `admin`; project `project_admin`, `contributor`, `qa`, `viewer`; one `can(role, action)` table incl. `feature.manage`, `feature.approve`, `feature.qa_approve`, `release_prod_lock`, `manage_connections`, `set_member_limits`, `invite_members`, `change_roles` | | the table is richer than the owner wants: see section 3 |
| Who sees what | `scope(userId, orgId)` with `visibleProjects`: org owner/admin see all org projects, others only projects they were added to (OP #496). **But the main reads (tasks, features, history) still filter on `user_id`** ("Reads still filter on user_id; switching scope to the org principal comes with the members page", `CLAUDE.md`, OP #438) | | **the core gap**: a colleague added to a project sees none of the owner's tasks and features |
| Attribution | `tasks.created_by_user_id`, `task_transitions.actor_user_id`, `task_comments.author_user_id`, release approve/reject actor | OP-712 "Owners on features and tasks" (see section 5) | `assignee` on tasks and features; avatar and owner filter in the tables (the table engine from OP #712 part 2 is merged, `tasktablerules.ts`, row-type aware) |
| Approvals | `approvals.ts`, `repos/approvals.ts`, `approval_policies` (legs Tech/Design/Business, up to 3, per environment), `task_approvals`, `approval_decisions`, `member_approval_settings`, `approval_four_eyes`, `approval_no_self`, `resolveTaskApprovers`; web "Approvals" tab in `teamproject.tsx` (steps and approvers per project); features: `approveIntoFeature`, `goOut`, `qaApprove` in `releaseengine.ts` gated by `can()` | OP #439 notes "Not yet wired: MCP tools, PR comment post, weekly summary, gating deploys on `approveTask`" | the two feature approvals (into feature, feature live) check only the role, not the named approvers or a count; the board shows no "waiting for whom" |
| Notifications | `notifyrules.ts`, per-user `ntfy_topic` (one per user, `schema.sql`), `notify_live` per user setting, `announce` | | send to the task's owner/assignee and to named approvers, not only to the single instance topic of the creator |
| Machines | `runners` has `org_id` and `owner_user_id`; `placeRun` (`placement.ts`), `allowed_projects`, `can('machine.manage')` owner/admin; each machine paired by its owner | OP #504 plans 480 | rule for whose machine runs whose task (section 4) |
| Limits and usage | per-user limits `userlimits.ts` / `userlimitsdb.ts` (OP-689, defaults: 5 projects, 2 concurrent runs, 30 tasks a day...; admin override per user, `user_limits:<id>`), `usage.ts`, `usagelimits.ts` (instance-wide money cap), free monthly cap `monthlyTasks` | plan 690 Q9 (first limits, "overridable per org") | counting by org instead of by user; "who pays" |
| GitHub App access | App installation per org (`github_installations.org_id`), user-to-server tokens per user through the vault (`provider_connections`) | | which token does a colleague's task use (section 4) |
| Secrets | repo Actions secrets written by `onboard.ts`; coding key/token per user (plan 690 Q3) | | whose coding key runs a colleague's task |

Searched and found nothing: any `assignee` or "responsible" column; any "invite by GitHub login"; any web screen that lists approvers
next to a task or feature. OP-712's own plan (700) only covers the table engine; owners and avatars are listed there as the next step and
are not built.

## 2. Recommendation in one page (simplest option first)

1. **Join**: owner sends an **invite link** (or types a GitHub login). Whoever opens it signs in with GitHub and becomes a member of the
   workspace. No GitHub-org mapping in the first version.
2. **Two roles shown to people: Owner and Member.** Behind the scenes keep today's roles and table (`owner`, `admin`, `contributor`...):
   "Member" is `contributor` on every project of the org, "Owner" is `owner`. Admin, project_admin, qa and viewer stay in the code but
   are not offered in the first screen.
3. **Shared board**: every member sees all projects, features and tasks of the workspace (switch the reads from `user_id` to `org_id`).
4. **Responsible person**: add `assignee` to tasks and features (default = creator), show an avatar and an "Owner" filter.
5. **Approvals**: first version keeps exactly two approvals. A **member may approve a task into a feature**; **only the owner approves a
   feature live**. Then, optionally, the project's named approvers (already built) replace the fixed rule.
6. **Machines, usage, payment**: each person's machine runs only that person's tasks by default; limits and usage count per person; the
   instance owner pays, nobody is billed yet.

## 3. Answers to the owner's questions

### 3.1 What is a workspace, how does someone join, how is access removed

A workspace is the org (`orgs`) and its default `workspaces` row. Every user already has one; a colleague joins an **existing** org
instead of using their own. Options:

- **A. Invite link / invite by GitHub login (recommended).** Reuses `org_invites` and `/invite/<token>`. Changes: an invite without a
  project (`project_id` is already nullable), `role = member`, optional `github_login` instead of email, accepted people become a full
  `org_members` row (not a guest) with a `project_members` contributor row on every project (or "all projects" implied, see Q4).
  The invite email today does not have to match the GitHub account, so the check is the token only (as now).
- B. Everyone in a GitHub org of the owner may join. More magic: needs the `read:org` permission and a mapping table. Later.
- C. Open join link without expiry. Easiest, but anyone with the link joins. Not recommended.

Removal: owner sets `org_members.status = removed` (exists). Add: in the same step revoke the person's OAuth/MCP tokens for this org, end
their machine pairings, and keep their tasks and comments (attributed, not deleted). Their tasks stay in the workspace; the owner can
reassign them (section 3.3).

### 3.2 Roles

Recommendation: **Owner and Member only** in the UI; no new role in the code.

| Action | Member (`contributor`) | Owner |
|---|---|---|
| see everything, comment, create/steer/stop/close tasks, answer plan questions | yes (`start_task`, `steer_task`, `answer_plan` already `NOT_VIEWER`) | yes |
| approve a task into a feature | yes (`feature.approve`) | yes |
| approve a feature live, staging/QA decision | **no** (today `feature.approve` covers both; split the live step to a new action `feature.go_live` = owner/admin) | yes |
| rename, change project settings, delete tasks/features/projects | no (`rename`, `change_project_settings`, `add_remove_projects` are manager actions) | yes |
| secrets, GitHub connection, billing, machines of others, invite and remove people, change limits | no | yes |
| own machine and own coding key | yes, own only | yes |

What exists: `can()` already holds almost all of this. The new thing is the `feature.go_live` split. If the owner prefers to let members go
live, it is one line in `permissions.ts`.

### 3.3 How members see each other's work

- Shared board and History: reads by `org_id` (and `visibleProjects`) instead of `user_id`. This is the biggest and riskiest change;
  see section 6.
- Each task and feature shows its **assignee** (avatar), plus "created by" in details. A filter "Owner: me / everyone / <person>" in the
  table engine (OP-712 part 2 is merged: add a column and a chip there, do not build a second table).
- Notifications: the assignee gets the task's pushes (needs action, ready, failed); the owner additionally gets "feature ready to go live".
  Reuses `announce`, `notifyrules.ts` and the per-user `ntfy_topic`; the change is the recipient list.
- Comments and approvals already carry author names.

### 3.4 Machines, GitHub App, secrets, usage, who pays

- **Machines.** `runners.owner_user_id` already exists. Rule (recommended): a task runs on its **creator's or assignee's** machine first,
  else on GitHub Actions of the org; nobody's laptop runs a colleague's code unless that owner ticked the project in `allowed_projects`
  (exists, needs `confirmSeesCode`). This changes `placeRun` input only.
- **GitHub App.** The App is installed once per org by the owner; every member's tasks use the installation token. Members do not
  need repo access themselves. The user-to-server token is used only to sign in.
- **Secrets.** Repo secrets stay the owner's (written by onboarding). The **coding key/token is per person** (plan 690 Q3): a
  colleague's task uses the colleague's token, so their subscription pays for it. Missing token: the task says so and does not start.
- **Usage and limits.** Keep per user as built (OP-689). Add one per-org ceiling later (Q7). The money cap in `usage_settings` stays
  instance-wide.
- **Who pays.** Nobody is billed. Each person's own AI subscription covers their runs; GitHub Actions minutes belong to the repo owner.
  A paid plan is outside this plan (plan 690 Q10: lawyer before any paid plan).

### 3.5 Assignee and approvals (added by the owner's comment)

**Assignee.** Smallest change: `tasks.assignee_user_id` and `releases.assignee_user_id`, default creator; set in the card and the
feature screen, one history row per change (`task_rounds` kind `note`/transition log, `task_transitions` actor already exists), MCP
`assign_task` / `assign_feature`. A feature's assignee defaults to the person who created it. Full version: several assignees, "take
over", workload view. Not now.

**Approvals, smallest change.** Today: `approveIntoFeature` (task into feature) and `goOut` (feature live) check only `can()` (and
four-eyes if set). Smallest step: keep one approval each, **who** may do it is: task into feature = any member except the task's
author when `approval_no_self` is on (exists); feature live = owner/admin. Show on the board: a line "Waiting for approval by <names>"
and the approver's avatar; notification to those people. No new table.

**Approvals, fuller version (later).** Use the existing policies: a feature's "live" step gets one policy leg per environment
(`approval_policies`), named approvers, `approvals_needed` > 1, four-eyes. `resolveTaskApprovers` and `task_approvals` already do this
for tasks; the missing work is to attach the same rows to releases (`release_approvals`, or reuse `task_approvals` with a release id) and
to gate `goOut` on them (OP #439 "gating deploys on approveTask" is the same gap).

### 3.6 What moves from OP-712

OP-712 "Owners on features and tasks" stays only as the **display** part (avatar column, owner filter, row chips in `tasktablerules.ts`).
Move into this plan: the `assignee` data, who can change it, and the notifications to the owner. Task 4 below builds the column; OP-712 is
closed or becomes task 5 once the data exists.

## 4. Database, API, web (files and rough size)

Database (`apps/api/src/schema.sql`, additive, `IF NOT EXISTS`) (small):
- `tasks.assignee_user_id`, `releases.assignee_user_id` (backfill = `created_by_user_id`, trigger like `created_by_user_id` at line ~1093).
- `org_invites`: `github_login` column, allow `project_id` null with role `member` (check constraint stays loose).
- optional: `org_members.role` gets `member` as an alias of `contributor` (no data change).

API (`apps/api/src`) (medium, the risky part is the reads):
- `scope.ts` / `repos/tasks.ts`, `repos/releases.ts`, `repos/history`: filter by `org_id` and `visibleProjects`, not `user_id` (large, many queries; guarded by the isolation test generated from `PERMISSIONS`).
- `permissions.ts` (+ test): add `feature.go_live`; `releaseengine.ts` `goOut` uses it (small).
- `invites.ts`, `orgapi.ts`, `routes/admin.ts`: org-wide invites, accept as member, removal revokes tokens (medium).
- `service.ts`, `notify.ts`/`notifyrules.ts`: recipient list (small-medium).
- `placement.ts`, `machines.ts`: placement rule by creator/assignee (small).
- `userlimitsdb.ts`: count by acting user (check only; it already does).
- `mcp.ts`: `assign_task`, `assign_feature`, `invite_member` (small).

Web (`apps/web/src`) (medium): `team.tsx` (members page: invite link, remove), `teamproject.tsx` (invite modal without project),
`App.tsx` task card (assignee control), `features.tsx` (assignee, approver line), `tasktablerules.ts` (owner column and filter),
`tasks.ts`/`api.ts` types, `ui:check` pages in `.openpocket/screenshots.json`.

## 5. Order of tasks to build it

1. **Reads by org** (no new feature, behind the single-member case giving the same result): switch task, feature and history reads to `org_id` + `visibleProjects`. Tests: user A and B in one org see the same; user C in another org sees nothing. Do this first, alone.
2. **Join and remove**: org-wide invite link / GitHub login, member role in UI, removal revokes tokens, members page.
3. **Owner/Member rules**: `feature.go_live` split, UI shows only the two roles.
4. **Assignee**: columns, backfill, card and feature screen, MCP, history row, avatar column and owner filter (takes over OP-712).
5. **Notifications to assignee and approvers**; board line "Waiting for approval by ...".
6. **Machines and coding key per person**: placement rule, "this person has no coding key" message.
7. Later: named approvers and a count for features (section 3.5 fuller version), per-org limits.

## 6. Risks for the single-user case that works today

- Task 1 touches every read. Mitigation: org of one gives the same rows; run the isolation matrix and `ui:check`; ship behind the existing single-mode path first (single mode has one org by `checkSingleModeOrg`).
- A member sees the owner's code and previews (viewers already do). Say so on the invite page.
- A colleague's task on the owner's machine runs their prompt with the owner's files: avoided by the default rule in 3.4.
- Task numbers are per project (`OP-12`), so two members never clash. No renumbering.
- Removing a person must not delete their tasks (attribution stays).
- Per-user limits (5 projects, 2 runs) might block a colleague who uses the owner's projects: runs count for the person who started them, projects for the owner who created them.

## Also fixed in this task: `git fetch origin --prune` race on the machine

Run OP-713 job 507 failed with "cannot lock ref ... is at X but expected Y". Cause: the machine keeps one bare mirror per project
and several runs and the preview host fetch it at the same time (`ensureMirror` and `prepareWorkspace` in
`apps/agent/openpocket-agent.mjs`). Two `fetch --prune` calls update the same refs; one finds the ref moved and aborts. Fix (agent 1.9.4):
one `fetchMirror` helper used at both places, retried up to 4 times with a short random wait when git reports a ref or config lock, like
`gitRetry` does for config locks. Other errors still fail at once. Test: `isRefLockError` in `apps/agent/test/agent.test.mjs`.
The agent updates itself; no re-pairing.

## Open questions

### Q1. Do we keep the word "organisation" in the UI, or call it "workspace"?
Today the UI says organisation and the "workspace" is a grouping inside it. Recommendation: say **workspace** for the shared thing in the
UI and keep `org` in the code. Assumed: workspace.
Answer:

### Q2. Join by invite link (recommended), by GitHub login, or by GitHub org membership?
Recommendation: invite link first, optionally typed as a GitHub login; GitHub-org mapping later. Assumed: invite link.
Answer:

### Q3. Only two roles shown to people (Owner, Member)?
Admin, project admin, QA and viewer stay in the code, hidden in the first version. Assumed: yes.
Answer:

### Q4. Does a new member get every project of the workspace, or are projects added one by one?
Simplest: every project (and every later project). One-by-one already exists (`project_members`). Assumed: every project.
Answer:

### Q5. May a member approve a task into a feature, and only the owner approve a feature live?
Recommendation: yes to both. The alternative is that members may also go live. Assumed: yes to both.
Answer:

### Q6. May a member approve their own task into a feature?
`approval_no_self` exists and is off by default. Assumed: yes, allowed (you are one person, or two).
Answer:

### Q7. Do limits and usage count per person (as built) or per workspace?
Recommendation: per person now; a per-workspace ceiling later. Assumed: per person.
Answer:

### Q8. Whose machine runs a colleague's task?
Recommendation: the creator's or assignee's machine first, else GitHub Actions; never another person's machine without that owner's tick.
Assumed: as recommended.
Answer:

### Q9. Whose coding key or subscription pays for a task?
Recommendation: the person who started it (plan 690 Q3, one key per person). A member without a key cannot start a task. Assumed: yes.
Answer:

### Q10. Who is the assignee by default, and may a member change it?
Recommendation: creator by default; any member may reassign; each change is one history row and a push to the new assignee. Assumed: yes.
Answer:

### Q11. Smallest approval change first, or the fuller version with named approvers and a count?
Recommendation: smallest first (section 3.5), fuller version only when you ask. Assumed: smallest.
Answer:

### Q12. Should OP-712 be reduced to the display part (avatar, owner filter) with the data moved here?
Assumed: yes.
Answer:

### Q13. Task 1 (reads by workspace) first, alone and with no visible change?
Assumed: yes, nothing else starts before it is merged and calm.
Answer:

### Q14. When a member is removed, what happens to their open tasks?
Recommendation: they stay, attributed to them, the owner is asked to reassign. Assumed: yes.
Answer:
