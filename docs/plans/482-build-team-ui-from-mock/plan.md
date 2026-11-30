# Plan: Build team UI from mock

- Task: #482
- Title: Build team UI from mock
- Date: 2026-11-24
- Link: OpenPocket task 482

Planning only. No app code changes. The design source of truth is the approved mock (task 472, PR #232) at `/mock/team`
(`apps/web/src/mock/`: `ui.tsx` components, `mock.css` tokens, `screens.tsx`, `modals.tsx`, `taskdetail.tsx`, fake `data.ts`).

## 1. What was read

- The mock (about 1,900 lines of TSX plus 345 lines of CSS) and the real web app (`App.tsx`, 3,018 lines, `styles.css`, `Usage.tsx`).
- Backend: `schema.sql` (orgs, org_members, org_invites, project_members, approval tables), `orgs.ts`, `permissions.ts`, `approvals.ts`,
  `repos/approvals.ts`, `routes/admin.ts`, `routes/account.ts`, `routes/githubauth.ts`, `scope.ts`.
- Other plans: #434 (team data model, merged), #480 (machines registry, branch `feat/runner-machine-registry`), #481 (Cloud sign-up and guides,
  branch `feat/openpocket-cloud-signup-and-guides`), #325 (usage and analytics), #303 (autopilot), #366 (settings layers). The older mock branches
  (`feat/m-team-ui-mock-designs`, `feat/op-m-team-ui-and-approval-templates`) are superseded by #472.

## 2. The most important finding: the mock has one level more than the real data

The mock is **org, workspace, project** (org switcher in the profile menu, "Workspaces & projects" accordion, workspace modal).
The real model, decided in #438 and written in CLAUDE.md, is **org, project**: "The owning unit is the org (never 'workspace' or 'tenant')".
Plan #434 used "workspace" for what became the org. So the mock's workspace is a **new grouping inside an org** that does not exist anywhere.
Everything else in the mock maps onto existing tables. This is Q1 and it changes the size of the work, so it comes first.
Plan #481 raises the related naming question (its Q5); the answer should be given once for both.

Other differences to settle:
- Mock tab "Going live" is "Deploying" in the app (`CLAUDE.md`: Deploying = merged or queued). Same stage, rename in the UI only (Q3).
- Mock shows approvers per leg (Tech / Design / Business) for staging and production, chosen by people. Backend has policies per leg and environment
  with `approver_role` or `approver_user_id` (`approval_policies`), so naming people is already possible. Templates in the mock
  ("One approver", "Four-eyes, two legs") exist as `is_template` / `template_name` columns.
- Mock "guest" (invited by email from a project, admin promotes later) has no role today. Real roles: org `owner`/`admin`; project
  `project_admin`/`contributor`/`viewer`. `org_invites` already has `project_id` and `project_role`, so a project invite with no org role is
  nearly a guest already; what is missing is "a member of a project only" as a visible state (Q4).
- Mock has no "approver" role on the Users page. This matches #438 ("no approver role, approvers come from approval rules").

## 3. Mock area against the real app

Legend: **Backed** = real data and API exist (web screen missing). **Backend** = new routes or logic, no schema change. **DB** = schema change.
**UI** = only front end.

| Mock area | Status | Detail |
|---|---|---|
| Design system (tokens, Btn, Modal, Pop, Tabs, Table, Avatar, Toggle, Collapse, light/dark) | **UI** | Mock has its own CSS under `.tm`. Real app has `styles.css` with `--bg/--accent` variables and a 4.5:1 contrast check (`ui:check`). Needs the mock tokens merged into the real variables and components moved out of `mock/` into shared files. |
| Tasks page: state tabs with counts, filters row, Needs action groups with hints, whole card clickable | **UI** | All tabs, kinds and groups exist in `tasks.ts` (`needsGroup`, `sortNeedsActionFirst`). Counts and filters are already computed. Restyle plus rename "Deploying" or keep (Q3). Archive button and project/search stay. |
| Task detail modal: big main action, "more" menu, comments | **UI** | Actions, comments (`task_comments`, `scope.comments`) and the History rounds exist. The card in `App.tsx` is a large inline expansion; it becomes a modal with the same handlers. Largest single UI piece. |
| Create task sheet | **UI** | Exists (`start_task`, backlog flag); restyle. |
| Profile menu, theme, sign out, password | **Backed** / **UI** | `GET /me`, theme in localStorage, admin password. Profile page needs an edit endpoint for name and avatar in multi mode (**Backend**; `users` has name and avatar from GitHub). |
| Org switcher popover, Create organisation | **Backend** | `orgs`, `org_members`, `users.default_org_id` exist. Missing: list "my orgs", switch current org (session/token carries one org), create org, and `scope()` reading the org instead of `user_id` (CLAUDE.md: "Reads still filter on `user_id`; switching `scope` to the org principal comes with the members page"). That switch is the key unblocker. No schema change. |
| Org settings (name, four-eyes, guests, locks) | **Backend** / **DB** | Settings layers exist (`settingslayers.ts`, `settings.scope/scope_id/locked`); `approval_four_eyes`, `approval_no_self`, `approval_*_legs` exist. Org rename: `orgs.name` exists, no route. "Allow guests" has no key (new setting key, no table). Delete org: `orgs.status` exists, flow needs designing (typed name, code). |
| Workspaces & projects accordion | **DB** (if Q1 = keep workspaces) else **UI** | Projects list, code, repo, open count, autopilot are real (`projects`). Workspaces need a new table and `projects.workspace_id`. If Q1 drops them, the accordion becomes a flat project list. |
| Workspace modal (General, Members, Danger) | **DB** | Only with workspaces. Archive and delete of a project: `projects` has no archive status, needs a column (**DB**, small) and a safe delete (tasks, PRs, secrets cleanup is a real flow). |
| Project modal: General | **Backed** | Name, code, repo, settings via `GET/PUT /projects/:id/settings`. Rename and code change need a route; code change must keep `VIB-12` style refs stable (Q8). |
| Project modal: Approvals | **Backed** (rules) / **Backend** (routes) | Rules, policies, `resolveTaskApprovers`, `task_approvals`, `approval_decisions` exist; the weak spot in CLAUDE.md is "Not yet wired: web screens, MCP tools, PR comment post, gating deploys on `approveTask`". Needs read/write routes for policies and a people picker data route. The mock's "Any one of them can approve" matches several approvers on one leg: check that `approval_policies` allows several rows per leg (it does by shape: one row per approver) and that `approveTask` treats them as any-one. Gating deploys on `approveTask` is the larger backend part and must not break the single-user flow (owner is the fallback approver). |
| Project modal: Members | **Backed** (data) / **Backend** | `project_members` and `org_invites` (with `project_id`) exist; no routes or accept page. #481 task 4 builds invite routes and accept page for the org; reuse, do not duplicate. |
| Project modal: Autopilot | **Backed** | Autopilot settings and risk limit are real (settings keys, `syncAgentMember`). Per-member limits (`member_approval_settings`) are real. UI and routes only. |
| Project modal: Danger zone (last tab) | **Backend** | See archive and delete above. Transfer of a project between orgs/workspaces: new flow (Q9). |
| Users page (roles, invite, remove, access tree, "no approver role") | **Backend** | `org_members` roles, `can()`; needs list/change role/remove routes with "last owner" guard, and invite routes (#481). |
| Invite by email becomes guest | **Backend** / **DB** | See Q4. Probably no table change: an `org_members` row is not created until the person is promoted; they only get `project_members`. That needs "a user with no org membership" to be a first class case in `scope()`, which is a core change. |
| Analytics | **Backed** | Plan #325 shipped usage routes (`/usage`, `/usage/tasks`, `/usage/projects`, `/usage/actions`, `Usage.tsx`). Analytics in the mock (counts, bars) needs task counts per week from `task_transitions`: **Backend**, no schema change. |
| Usage | **Backed** | Same routes; restyle `Usage.tsx`. |
| History (org-wide feed: Task, Comment, Settings, Access) | **Backend** / **DB** | Task and comment events exist (`task_transitions`, `task_rounds`, `task_comments`). Settings and access changes: `audit_log` exists (`repos/audit.ts`), plan #434 says extend it with `org_id` and `actor_user_id`. Check what columns exist before building (open check, not a question). |

## 4. Rules for the whole build

1. **Single-user flow never breaks.** The current UI stays the default until the end. New screens live behind a switch (`?ui=team`, or a per-user
   setting) and share components. The last task flips the default and deletes the old styles. In single mode the org switcher shows one org, the
   Users page shows one owner, and Approvals shows "You" as the only approver.
2. **One component set.** Components move from `mock/ui.tsx` to a shared `ui/` folder with the mock CSS tokens; the mock keeps working from it
   (it is the visual reference and `ui:check` target) until it is removed.
3. **Backend first for anything that decides who sees what.** `scope()` by org must land before any members, switcher or guest screen, with the
   isolation matrix extended (#434 section 3.1).
4. **Small tasks, one thing.** Visual tasks (Preview) and pipeline tasks (Review) are never mixed. Only three tasks below touch the database.
5. Restyle is done by area, not by one huge PR: the `App.tsx` file is 3,000 lines, so each task also moves its area out of it.

## 5. Fit with #481 (Cloud sign-up and guides) and #480 (Machines registry)

- **#481** builds a hosted web session for multi-mode users, org name, invites (`org_invites` routes and accept page), a members list and
  `/welcome`. Those four pieces are exactly what the Users page, Org settings name field and invite modal need. Plan: **#481 owns the invite and
  accept routes and the hosted session; this plan's Users and Members screens call them and do not wait**: until they exist, the Users screen reads
  `org_members` and shows invite as "copy link" only in single mode. Task 5 below builds the members **read** API; task 11 adds invite UI once #481's
  routes exist, otherwise it builds the thin routes itself (Q10, to avoid two implementations).
  `/welcome` should use the new shared components but is not a dependency.
- **#480** adds a Machines registry (`runners`, placement, machine pages). The mock has no Machines screen. Reserve a **Machines** item in the
  Settings area (below Usage) and an empty "Machines" slot in the project modal tabs; do not build it here. #480 reads org roles, so it benefits from
  the `scope()` org switch (task 4). Nothing here blocks on it and it does not block on this.
- **Naming**: both plans and this one must agree on "workspace" (Q1) and on whether the hosted user gets a web board at all (#481 Q9; this plan assumes yes).
- **Overlap to avoid**: #481 task 3 (`/signup`, `/welcome`) and task 5 (guide system) are also visual. They should land after the design-system task (1)
  or they will be restyled twice. Suggested: ask the #481 owner to start them after task 2 below.

## 6. Build order, with dependencies

Foundation (visual, no database):
1. Shared design system.
2. Restyled Tasks page.
3. Task detail modal.

Backend foundations (no database):
4. `scope()` by org principal with current-org selection.
5. Org, members and my-orgs read API.

Then screens that need only the above:
6. Profile menu, org switcher, profile page.
7. Settings area shell (sections, routing, Org settings).
8. Users page.
9. Approvals: policy API, then project modal Approvals tab.
10. Project modal: General, Autopilot, Members, Danger zone.
11. Invite and guest flow.
12. Analytics, Usage, History sections.
13. Workspaces (only if Q1 says keep): table, modal, accordion.
14. Make the new UI the default and remove the old.

Database changes: task 13 (workspaces, `projects.workspace_id`), task 10 (`projects.archived_at`), task 11 (only if guests need a marker).
Everything else is additive routes or UI over existing tables.

## 7. Risks

- `scope()` by org (task 4) touches every handler; it is the highest risk task. Mitigation: org equals user in single mode, the isolation matrix
  runs both ways, and `user_id` stays as "who did it".
- `App.tsx` conflicts: many tasks edit the same file. #366 and other open tasks also touch it. Run these tasks one after another; extract each area into its own file first.
- Gating deploys on approvals (task 9) could stop a single owner from deploying if the fallback is wrong. Needs a test with a one-person org.
- Mock behaviours (outside-click and Escape close, tooltip hidden while open, no sideways scroll in modals) were fixed in the mock and are easy to lose when ported; carry them as tests in `ui:check`.

## Suggested tasks

1. Design system into the app: move the mock components and tokens (`ui.tsx`, `mock.css`) into shared files merged with the app's CSS variables, light and dark, with the contrast check passing; the mock keeps using them.
2. Restyle the Tasks page: state tabs with counts, filters row, Needs action groups with hints, whole card and title clickable, no sideways scroll (after 1).
3. Task detail modal: big main action, "more" menu, comments below, replacing the inline expanded card (after 2).
4. Scope reads by org: `scope()` takes the org principal and a selected current org, isolation matrix extended, single mode unchanged (backend, no database).
5. Org and members read API: my orgs, switch org, create org, org members with roles, rename org, project members read (after 4).
6. Profile menu, org switcher and profile page: popover closing on outside click and Escape, tooltip hidden while open, Create organisation sheet, edit name (after 1, after 5).
7. Settings area shell and Org settings: section list (Org settings, Projects, Users, Analytics, Usage, History), routes, locks, four-eyes and guests switches as settings keys (after 1, after 5).
8. Users page: list, change role, remove with last-owner guard, no approver role (after 7).
9. Approvals API and project Approvals tab: policy read and write routes, approver picker with search and "Any one of them can approve", templates, deploy gate on `approveTask` with the owner as fallback (backend part first; after 5).
10. Project modal tabs: General, Autopilot and Danger zone with archive and delete, last tab; adds `projects.archived_at` (database change; after 7).
11. Invite by email and guests: invite modal from a project, guest state, admin promotes later, reusing the #481 invite routes (after 8, after 9; database change only if Q4 needs a marker).
12. Analytics, Usage and History sections: restyle `Usage.tsx`, add weekly task counts and the org history feed from transitions, comments and audit log (after 7).
13. Workspaces grouping: `workspaces` table and `projects.workspace_id`, workspace modal, accordion, transfer (database change; only if Q1 is yes; after 10).
14. Switch the default UI: make the new UI the default, remove the old Tasks and settings code, update screenshots and `ui:check` (after 2, 3, 6, 8, 9, 10, 12).

## Open questions
### Q1. Should "workspace" exist as a level between org and project, or should the mock drop it?
Context: The mock is org, workspace, project; the real model and CLAUDE.md are org, project, and say never to use "workspace". Keeping it needs a new table and task 13; dropping it makes the mock's accordion a flat project list. Plan #481 (its Q5) asks the same naming question.
Assumed: Drop it for now. The org is the top, projects sit directly in it, and the accordion groups by nothing. Add workspaces later only if a customer needs sub-groups.
Type: business
Answer: Keep workspace as a level between org and project from the start, so it's easy to expand. Every new org starts with one default workspace with the same name as the org.

### Q2. Should the new UI replace the old one for everyone in one step, or sit behind a switch first?
Context: The old UI keeps the single-user flow safe while the new one is built; a switch costs a little extra work in each task.
Assumed: Behind a switch (`?ui=team` and a profile toggle) until task 14, then it becomes the default.
Type: technical
Answer: Replace the old UI for everyone in one step. No switch.

### Q3. Is the tab called "Going live" (mock) or "Deploying" (app)?
Context: Same stage, two names; notifications and docs use "Deploying".
Assumed: Use "Going live" everywhere, because the mock was approved with it, and change the words in docs and notifications in task 2.
Type: business
Answer: Use "Going live" everywhere, because the mock was approved with it, and change the words in docs and notifications in task 2.

### Q4. Is a guest a person with a project role and no org membership, or an org member with a "guest" role?
Context: The first needs `scope()` to accept a user without org membership; the second adds one more role value to `org_members`. The second is simpler and safer.
Assumed: An org member with role `guest`, who sees only the projects they are added to; an admin promotes them to contributor or admin. No new table.
Type: technical
Answer: An org member with role `guest`, who sees only the projects they are added to; an admin promotes them to contributor or admin. No new table.

### Q5. Should the approver picker offer only project members, or any org member?
Context: The mock picks from the project's people. Picking from the whole org lets someone approve a project they cannot see.
Assumed: Project members only, plus the org owner as fallback.
Type: technical
Answer: Project members only, plus org owners as fallback.

### Q6. Should "Any one of them can approve" be the only rule for several approvers on a leg, or also "all of them"?
Context: The mock only has any-one. "All" doubles the states in the gate and the notifications.
Assumed: Any one only; separate legs (Tech, Design, Business) already give "all of these".
Type: business
Answer: Any one approver per leg is enough. The project settings decide which legs are required: if only Tech is required, one Tech approval; if Tech and Design are required, one approval from each (two in total).

### Q7. May a person be a project's only approver for staging and prod while also being the requester?
Context: Four-eyes (`approval_four_eyes`, `approval_no_self`) says no when two or more people can approve; one-person orgs must still work.
Assumed: Follow the existing four-eyes setting: blocked when the org has two or more possible approvers, allowed for a one-person org.
Type: business
Answer: Follow the four-eyes setting. In a one-person org four-eyes is off and can't be turned on, so the requester may approve. Otherwise the project admin decides how their project runs, including whether the requester can approve, unless the org admin enforces a policy (e.g. four-eyes) at org level. The org admin chooses per policy: let project admins decide, or enforce it org-wide.

### Q8. Can a project's code (like BFA) be changed after tasks exist?
Context: The mock lets the project modal edit it; refs like `BFA-12` are already in PRs and notifications.
Assumed: Read-only after the first task; editable only before.
Type: technical
Answer: Allow renaming the project code at any time, like Jira and Linear. Inside OpenPocket, batch-rename everything to the new code, and keep the old code as an alias so old task IDs and links still resolve and redirect. External places (GitHub branches/PRs, Linear) keep the old code; don't try to rewrite them.

### Q9. Should projects be movable to another org (or workspace) in this build?
Context: The mock has a Transfer modal. Moving moves tasks, connections, installations and secrets; it is a large flow.
Assumed: Not in this build. Show the button disabled with "Coming later", and ask again after task 14.
Type: business
Answer: Not in the MVP. Add moving projects between orgs/workspaces to the roadmap as a later feature. Show the button disabled with "Coming later" meanwhile.

### Q10. If #481's invite routes are not merged when task 11 starts, should task 11 build them or wait?
Context: Two implementations of invites and the accept page would conflict.
Assumed: Wait: task 11 starts only after #481's invite task has merged. Task 8 shows "copy link" in single mode meanwhile.
Type: business
Answer: Don't wait. If #481's invite routes aren't merged when task 11 starts, task 11 builds them itself, sending invite emails with Resend. Coordinate with #481 so it doesn't build them twice.

### Q11. Should Analytics and History be visible to every member or only admins?
Context: Analytics and History reveal spend and who did what. Roles are in `permissions.ts` (`can()`).
Assumed: Admins and owners see Analytics, Usage and org History; contributors and viewers see a project's own History only.
Type: business
Answer: Admins and owners see Analytics, Usage and org History; contributors and viewers see a project's own History only.

### Q12. Should this plan start before #481's hosted web session lands?
Context: The Users, org switcher and invite screens only have a signed-in multi-user session to work with once #481 task 1 is done. Single mode works without it.
Assumed: Yes. Build tasks 1 to 5 now in single mode; tasks 6 onward can be tested in multi mode once #481 task 1 exists, but do not wait for it.
Type: business
Answer: Yes. Build tasks 1 to 5 now in single mode; tasks 6 onward can be tested in multi mode once #481 task 1 exists, but do not wait for it.

### Q13. Where should Machines (#480) live in the new Settings area?
Context: The mock has no Machines screen; #480 needs a page later. Reserving the slot avoids a redesign.
Assumed: A "Machines" section after Usage in Settings, hidden until #480 ships.
Type: business
Answer: A "Machines" item in the admin section of the left menu, after Usage. Admin-only. Hidden until #480 ships.
