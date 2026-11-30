# Plan: Team data model plan

- Task: #434
- Title: Team data model plan
- Date: 2026-11-21
- Link: the task page on this OpenPocket instance, `?task=434`

Planning only. No app code changes. Decision from the owner, 21 Nov 2026: plan the data model now so the MVP is team-ready; the full
"OpenPocket Enterprise" team features are the sprint after the MVP.

## 1. Where we are today

- `users` (T6) exists, with the implicit single-mode user id 1. `projects`, `tasks`, `task_rounds`, `task_events`, `schema_waits`,
  `activity` and `deploy_codes` carry `user_id` (default 1). `scope(userId)` is the one door to data; `scope.test.ts` fails if a handler
  imports `db`/`repos`/`service` directly, and `multiuser.test.ts` is the isolation matrix. Task numbers (`#n`) are per user (`user_task_seq`).
- Ownership is therefore **one user owns a project**. A second person can only see it by being that user. There is no "my team's projects".
- Per-project `settings` (task 398, `settings.ts`) is keyed `(project_id, key)`; `notify_live` is the first per-user setting.
- `task_transitions` (task 399, plan 366 section B2) will log every state change with a driver (`owner`, `sweep`, `github`, ...). It has no actor.
- `task_comments` (task 433, branch `feat/task-comments`) has `author TEXT DEFAULT 'owner'`, a plain string, not a user.
- Prod confirmation codes (`codes.ts`, `deploy_codes`) are keyed per task/commit/hour; `user_id` was added in T6.

The existing design is one hop away from team-ready: `user_id` on every row is the right shape, it just names the wrong owner. The
cheapest correct move is to introduce the **workspace** as the owner and keep `user_id` meaning "who did it".

## 2. Data model

### 2.1 Tables (all additive, `CREATE TABLE IF NOT EXISTS`)

```
workspaces        id, slug (unique), name, created_by -> users, status (active|deleting|deleted), created_at
workspace_members id, workspace_id, user_id, role, status (active|removed), invited_by, joined_at, removed_at
                  UNIQUE (workspace_id, user_id) where status = 'active'
workspace_invites id, workspace_id, email (lowercased), role, token_hash (SHA-256, like oauth_tokens), invited_by,
                  expires_at (7 days), accepted_by, accepted_at, revoked_at
```

Columns added (nullable first, backfilled, then treated as required by code; never a destructive change):

```
projects.workspace_id          -> workspaces(id)   -- who owns the project
tasks.workspace_id, task_rounds.workspace_id, activity.workspace_id   -- denormalised for scope and listing
tasks.created_by_user_id       -- who started it (today: user_id)
task_transitions.actor_user_id -- who caused it (null for sweep/github/run drivers)
task_comments.author_user_id   -- alongside the old text `author`, which stays for display of old rows
users.default_workspace_id     -- the one opened at sign-in
```

`user_id` on existing tables keeps its current meaning and is **not** dropped or renamed. New code reads `workspace_id` for "can I see
it" and `user_id` / `*_user_id` for "who did it".

### 2.2 Migration: every existing user becomes a workspace of one

On start, after the schema is applied (idempotent, in one transaction):
1. For each user without a membership: insert a workspace (`name` = user's name or login, slug from login), insert a `workspace_members` row
   with role `owner`, set `users.default_workspace_id`.
2. `UPDATE projects SET workspace_id = (the owner's workspace) WHERE workspace_id IS NULL`, and the same for the denormalised columns on
   tasks, rounds and activity (join through `projects`).
3. Single mode: user 1 gets workspace 1 ("Owner" / `OWNER_NAME`). Nothing the owner sees changes.
Re-running is a no-op. A check in `npm test` lists every user-owned table and fails if one has rows with a null `workspace_id`.

### 2.3 Roles

Fixed roles, not custom: a small closed list is testable; custom role editors are an Enterprise item.

| Action | owner | admin | approver | contributor | viewer |
|---|---|---|---|---|---|
| See board, tasks, history, previews | yes | yes | yes | yes | yes |
| Comment on tasks | yes | yes | yes | yes | no |
| Start, steer, stop, close own tasks; add to backlog | yes | yes | yes | yes | no |
| Start/stop/close **other people's** tasks | yes | yes | yes | no | no |
| Answer plan questions | yes | yes | yes | yes | no |
| Approve a change to merge (staging, "Merge to main") | yes | yes | yes | no | no |
| Approve database or workflow (pipeline) changes | yes | yes | yes | no | no |
| Deploy to prod (request, spoken code, web tap) | yes | yes | yes | no | no |
| Change project settings (deadlines, autopilot, risk limit, train) | yes | yes | no | no | no |
| Add/remove projects, connections (GitHub, Vercel, Neon) | yes | yes | no | no | no |
| Invite/remove members, change roles | yes | yes (not owners) | no | no | no |
| Turn enhanced security off, delete workspace, billing, usage limit | yes | no | no | no | no |

Rules: at least one active `owner` per workspace (last owner cannot leave or be demoted). `approver` is the role that lets a company
separate "who builds" from "who ships". Permissions live in one table in code (`permissions.ts`: `can(role, action)`), the same way
settings and transitions are central (plan 366), so the web UI, MCP tools and `scope()` ask one function. A setting may narrow who can
approve (for example "database changes need an owner") but never widen beyond the table.

**Approval by the author.** Default: you may not be the only approver of your own prod deploy when the workspace has 2+ people who can approve
(four-eyes). Off by default in a workspace of one. See Q4.

## 3. How it fits the existing pieces

### 3.1 `scope()` and the isolation matrix
- `scope(userId)` becomes `scope(principal)` where `principal = { userId, workspaceId, role }`, resolved once per request from the session or
  the OAuth token (token is bound to a user **and** the workspace picked on the consent page; see 4.1). Every method filters on
  `workspace_id = principal.workspaceId`, never on `user_id`. A project in another workspace stays "NotFound", as today.
- Permission checks sit inside `scope()` methods, not in handlers: `scope(p).svc.startTask` throws `Forbidden` (403, plain reason) when the role cannot.
  The handler-lint in `scope.test.ts` stays as is.
- Isolation matrix grows a second axis: workspace A vs B (no access), and within one workspace, each role against each action (generated from
  the permission table, so a new action without a row fails the test).
- Single mode: principal is `{1, 1, owner}` always.
- Background work (sweep, hooks) stays unscoped but reads `workspace_id` from the project row, so notifications and audit lines name the right workspace.

### 3.2 Per-project settings (task 398)
- Unchanged key `(project_id, key)`; project belongs to a workspace, so access follows the project. `changed_by` becomes the user id (text kept).
- Two new **scopes** of settings, same typed-list-with-defaults mechanism: **per workspace** (default role for invites, four-eyes, which kinds
  need an owner/approver) and **per user** (`notify_live` and the notification choices, already per user in plan 296). Two small tables
  `workspace_settings(workspace_id, key, value, changed_by, changed_at)` and `user_settings`-style keys, no new engine. Rule from plan 366 holds:
  settings change how long or how much, never which transition exists.
- Who can change them: workspace settings and project settings need `admin`; user settings need only that user.

### 3.3 Transitions log (task 399) as the audit trail
- `task_transitions.actor_user_id` (nullable) plus the existing driver: "Ana approved deploy" is `driver=owner, actor=Ana`;
  sweep and GitHub transitions have no actor and say so. History rounds show the name (already shows "who approved" for database changes).
- Non-task events (member invited, role changed, member removed, setting changed, connection added) go to the existing `audit_log`
  (extended with `workspace_id` and `actor_user_id`), not to transitions. One feed per workspace for admins; one per task from transitions.
- Append-only, no deletion on member removal: `actor_user_id` stays and shows the name from the member's user row (or "former member").

### 3.4 Task comments (task 433)
- Comment rows get `author_user_id`; the UI shows the member's name and avatar. Old rows keep `author = 'owner'`. Who may comment: all but `viewer`.
- Comments never start runs, so no permission beyond "comment". Mentions (`@name`) are deferred (Enterprise: notifications).

### 3.5 Notifications
- Today topic and push channel are per user (notifychannels). Keep that: **recipient = a user, not the workspace.** Rules for who is told:
  task starter gets their task's events; approvers in the workspace get "needs approval" for tasks where they can act; the person who
  approved gets "went live". Everyone's own preferences apply (per-user settings). Title format stays `#n Project: status` (`formatTitle`); `#n` is
  the **workspace** number for team workspaces (see Q6), because two people hearing "#12" must mean the same task.
- No workspace-wide broadcast channel in the MVP; Slack/email are Enterprise (section 6).

### 3.5b Confirmation codes for prod (per user)
- Already user-bound (T6). Rule: the code is bound to `(task, commit, hour, approving user)` and delivered **to that user** (ntfy topic of that
  user in enhanced security; read out to that user otherwise). A code issued to one member cannot be used by another's session or token. Only roles with
  "deploy to prod" can request one. With four-eyes on, the requester and the confirmer differ and both are recorded in the transition log.
- The GitHub Environment `production` reviewer stays the workspace owner's GitHub account (or the team reviewer they name); a member without
  that account cannot satisfy it. Follow-up (not MVP): per workspace "GitHub approver" setting.

## 4. Fit with T36 (task 181, single tenant mode)

T36 says "implicit user 1, admin auth". The brief for T36 wants single tenant to mean **one workspace per deployment, not one user**. Checked
`feat/op-t36-single-tenant-mode` (scope.ts, config.ts, `modeguard.ts`): it keeps `SINGLE_USER_ID = 1`, hides GitHub sign-in, uses the admin
password. It does not forbid more users, but the admin-password login has no identity, so a second person cannot sign in as themselves.
**It needs a small change, not a rewrite:**
1. Resolve `principal = { userId: 1, workspaceId: 1, role: 'owner' }` in single mode, so the later switch is only the principal's source.
2. Mode guard rule: `single` = exactly one workspace; creating a second workspace is refused (clear error). Members/invites **are allowed** in
   single mode once the member model ships: an invited person signs in with the sign-in provider the instance has (GitHub OAuth, if
   configured, or an emailed link); the admin password stays the owner's login.
3. Boot check: if `workspaces` has more than one active row in single mode, refuse to start (as it refuses hosted env today).
4. Docs: "single tenant" in README and tasks.md means "one workspace" ("your company's instance"); "multi" means many workspaces (hosted).
Because T36 may already be in flight, do (1) and (3) as a follow-up commit on it only if it hasn't merged; otherwise as the first MVP task below.

## 5. Rules for the upcoming milestone tasks

### 5.1 Task 429: GitHub App features (webhooks, repo creation, account page, delete account, Copilot)
1. **Installations belong to a workspace**, not a user: `github_installations` gets `workspace_id` (and keeps `user_id` as "who installed"). Webhook
   events find the project by `(installation_id, repo)` and from it the workspace; never by user.
2. **Repo creation** creates a project in the *current* workspace and requires `admin`. Never offered to approver/contributor/viewer.
3. **Account page vs workspace members page.** *Account* = me: profile, sign-in method, notification preferences, my tokens/connected clients, my
   engine default, delete my account. *Workspace* = us: name, members, invites, roles, GitHub/Vercel/Neon connections, project settings, limits, audit.
   A person with several workspaces has one account page and a workspace switcher.
4. **Delete account vs leave workspace.** Leaving a workspace removes the membership only (status `removed`), revokes that user's tokens for that
   workspace, keeps their history attributed. Deleting an account leaves all workspaces first; refused while the user is the **last owner** of a
   workspace that has other members (they must transfer ownership or delete the workspace). The last member of a workspace deleting their account
   starts the workspace-delete flow (typed name and code) from the saas plan. A user's personal data (email, avatar, name) is removed or
   replaced by "former member"; audit and transition rows stay (legal/audit need), without personal data.
5. **Copilot** engine choice is a per-user default and per-project setting; the Copilot/Actions identity bills the workspace's connection, not the
   starter. Task `created_by_user_id` is kept for attribution.
6. Webhook handlers are unscoped like hooks today but must write `workspace_id` on everything they create.

### 5.2 Task 430: Neon and schema
1. All new tables in the team model follow the rules already in CLAUDE.md: `IF NOT EXISTS`, additive; backfill in the start-up migration, not in `schema.sql` as destructive SQL.
2. **Neon connections are workspace-level** (`provider_connections.workspace_id`, plus `user_id` = who connected). Preview and staging branches are
   named by project and task number, never by user.
3. New project-level columns Neon adds (branch ids etc.) need no workspace column of their own; they inherit it from `projects`.
4. If row-level security is introduced (saas plan phase 0), the policy key is `workspace_id`, not `user_id`.
5. Database-change approval is the "approve database/workflow changes" permission, role `approver` and up; the single-use code is bound to the approving user.
6. Tests: the schema test that lists user-owned tables adds `workspace_id` to its required list.

### 5.3 Task 431: self-hosting
1. A self-hosted instance is **one workspace**, created at first start (the migration in 2.2). Setup asks for the workspace name (default `OWNER_NAME`).
2. Inviting members works without a hosted service: invite link is shown in the web app and copyable; email sending is optional (needs SMTP or a
   provider key; without it, only the link). Never require a third-party service to add a teammate.
3. Sign-in for invited members: GitHub OAuth if configured; else the owner issues a one-time link. SSO is out (Enterprise).
4. No platform-admin or cross-workspace features in self-host builds; `doctor` (T37) checks "at least one owner exists".
5. OpenPocket config gets no team fields in v1; roles are data, not config.

## 6. Enterprise features for later (listed, not designed)

- **Shared board for the team**: one board per workspace with filters by member and project, assignment and "my tasks".
- **Notifications** to Slack, email and WhatsApp per member or per channel, with mentions from comments.
- **Company sign-in (SSO)**: SAML/OIDC, domain-verified workspaces, enforced sign-in, SCIM provisioning.
- **Sprints**: named time boxes grouping tasks, burn-down from the transitions log.
- **Jira integration** (optional, two-way link between a Jira issue and a task) **or a built-in mini board** (decision in Q9).
- **Plugin system with a catalog**: installable extensions (integrations, checks, notification targets) with declared permissions, per workspace.
- Also likely: custom roles, per-project membership (restrict a member to some projects), audit export, usage by member, billing per seat.
Every one of these builds on the tables above; none needs a change to them. That is the test for the MVP slice below.

## 7. The smallest MVP slice

**Build now (so nothing is rebuilt later):**
1. `workspaces`, `workspace_members`, roles table in code, `workspace_id` on projects/tasks/rounds/activity, migration to a workspace of one.
2. `scope(principal)` filtering by workspace, with `can(role, action)`; owner role only is reachable in the UI (everyone is `owner` of their workspace of one).
3. `actor_user_id` on transitions, `author_user_id` on comments, `created_by_user_id` on tasks, `workspace_id` on installations and provider connections.
4. Tests: the extended isolation matrix and the "every table has workspace_id" check.
5. The workspace number for `#n` decided (Q6) before more task numbers are issued.

**Wait (after MVP, "Enterprise" sprint):** invitations by email, members page, role UI, four-eyes setting, workspace switcher, workspace settings,
sending notifications to approvers, shared board, SSO, Slack/WhatsApp/email, sprints, Jira/mini board, plugins, custom roles.

**Explicitly not in MVP:** changing the sign-in flow, billing per seat, per-project membership.

## 7b. Approvals and review policy

Owner's decisions, 21 Nov 2026. Everything below builds on the roles in 2.3, the transitions log (task 399, section 3.3), the per-project
settings (task 398) and the existing risk score and autopilot engine; it adds no second approval mechanism.

**Wording.** Everything a user sees says "change", never "PR" (web, notifications, MCP replies, connector messages). GitHub names stay inside
code and logs. The existing "Approve", "Merge to main" and "Deploy to prod" buttons keep their words; only "PR" in copy becomes "change".

### 7b.1 Approval layers (configurable per workspace, override per project)

An **approval layer** is an ordered step a change must pass before it ships. A workspace defines a list of layers; a project may replace
that list (only if the workspace allows it). Each layer has: a name, who may approve (a role, named people, or a group), how many approvals
(default 1), and what it certifies in plain words.

Example, as the owner described it:
1. **Engineering**: an engineer guarantees the change is fit for purpose, regression tests passed and it will not break production.
2. **Business**: a business owner (marketing director, product owner) confirms the functionality and service design are as the team intended.

Approvers are not only engineers, so the role table in 2.3 gains one idea: a layer's approvers are *members with `can(role, 'approve_layer')`
for that layer*, and the `approver` role is the default for it. A business approver needs no GitHub account and does not need to see the code;
they see the preview, the plain summary and the layer's question. Layers run in order by default, or in parallel when marked so.
Deploy to prod still needs the existing confirmation code and GitHub Environment gate (Q8); layers decide when a change is *ready to ship*,
they do not replace the prod gate.

Tables (additive): `approval_policies(id, workspace_id, project_id NULL, name, layers JSONB, bypass JSONB, version, created_at)` and
`approvals(id, task_id, round_id, policy_version, layer, decision approve|reject|bypass|agent_approve, actor_user_id NULL, actor_kind
user|agent|connector, connector NULL, reason, head_sha, created_at)`. An approval is bound to the change's head commit; a new commit
voids it, as prod approval does today.

### 7b.2 Bypass rules

A layer can be skipped when configured criteria hold, evaluated by code (not by the agent) when the change reaches Ready and again at
approval time:
- risk score at or below a limit (the existing risk score, per layer);
- business relevance low (a label on the project or on paths, for example "internal tooling" or "docs only");
- change kind or type (docs, repo-only; see `kind.ts` and `changetype.ts`);
- author is in a trusted group; the change touches only listed paths.
Criteria combine with all/any. Never bypassable, whatever the settings: database changes that lose data, workflow/pipeline changes, auth and
secrets (the same "risky" list as the resolver). A bypass is an `approvals` row with `decision = bypass` and the criteria that matched, so
the audit shows why a layer was skipped.

### 7b.3 Written review policy and the agent reviewer

Each workspace (and optionally project) has a **review policy written in plain words**: what a change must show (summary, tests, preview),
which checks must pass, what counts as risky. It is stored as markdown on the policy (`approval_policies.policy_text`), versioned, and
editable by owners and admins.

An **agent reviewer** checks every change against the policy, the way B4A's change-intent review checks against intent, ticket and
knowledge base: it reads the brief, the plan, the diff, the check results and the policy, and returns findings plus a recommendation and a
risk assessment. It runs as a coding session on the Claude subscription like other sessions (no API key), is read-only on the branch, and
its output is stored with the round.

**How far the agent may go**, set per role/layer: `none` (only advises), `approve_up_to_risk` (approves that layer on its own at or below a
risk limit, otherwise hands over), `always_hand_over`. Hand-over names a person or a role ("pass to the product owner"). This reuses the
risk limit and autopilot settings of 398 and the autopilot engine (`autopilotengine.ts`): autopilot's "approve low-risk work" becomes the
agent reviewer with `approve_up_to_risk` on the engineering layer, so existing autopilot projects keep working. The agent may not approve a
layer it could not bypass if it were a person with that role, may never approve its own earlier output beyond the limit, and its limits
are shown on the card ("Agent can approve up to risk 2, otherwise asks Anna").

### 7b.4 Approve from any tool: API and events first

Approvals are a **public API and an event stream**, with the web screens as one client of them. Connectors (a Slack bot, an email link, an
OpenPocket plugin for Sunday, B4A's open-source work management tool with boards and approval chains) drive the same calls.

- **Calls** (REST and MCP, same service function): list changes waiting on me or on a layer; read a change's approval summary (plain
  summary, preview link, checks, agent review, policy excerpt); `approve`, `reject` (with reason) and `request_changes` for a layer.
  Each call carries the `head_sha` it was shown, and fails if the change moved.
- **Events** (outbound webhooks and a pull feed with a cursor): `change.ready_for_review`, `approval.requested`, `approval.recorded`,
  `approval.bypassed`, `agent.reviewed`, `change.approved` (all layers done), `change.shipped`. Each event has a stable id, a workspace id,
  the task, the layer and a deep link; delivery is signed and retried.
- **Identity for connectors.** A connector acts as a member: either an OAuth token bound to that user (the existing MCP OAuth server, 10) or a
  workspace connector credential that maps an external user (the Sunday user's email) to a member. The mapping must be explicit and
  confirmed by the member; an unmapped external user cannot approve. `actor_kind = connector` and the connector name are recorded.
- **Sunday example.** The Sunday plugin subscribes to `approval.requested`, creates or updates a card in the board's approval chain, and
  when the chain's business approver approves it, calls `approve` for the business layer. OpenPocket remains the source of truth; Sunday
  shows state. A plugin for OpenPocket packages the credential, event subscription and mapping (ties to the plugin catalog in section 6).
- Prod deploys still need the confirmation code, which goes to the approving user's own phone (3.5b), never through a connector.

### 7b.5 Audit

Every approval, rejection, bypass (with matched criteria), agent decision (with its findings and the limit that allowed it), policy change
and connector call is written to the task transitions log (task 399) with actor user, actor kind, connector, policy version and head sha,
and to `task_rounds` History as a plain line ("Business approval by Anna via Sunday"). Policy edits are logged in the workspace activity.
No approval can be recorded without an actor; there is no silent path.

### 7b.6 MVP slice versus Enterprise

**MVP (build now, nothing to rebuild later):**
- the word "change" in user-visible copy;
- `approvals` table and `approval_policies` table (with `layers` and `bypass` JSON), one default policy per workspace with a single layer
  that is today's behaviour (the owner approves), so nothing changes for existing users;
- `actor_user_id`, `actor_kind`, `head_sha` and `policy_version` on every approval and transition row;
- the approval service functions (`approve`, `reject`, `list waiting`) used by the web and MCP, with `can()` checks;
- audit rows for approvals and agent decisions.

**Enterprise (after the MVP sprint):** more than one layer and the layer editor, bypass rules UI, the written policy editor and agent
reviewer with per-role limits and named hand-over, outbound webhooks and the event feed, connector identity mapping, the Sunday plugin and
plugin catalog, per-project policy overrides, parallel layers.

### 7b.7 Fit and risks

- Roles: `approver` becomes layer-aware; `can()` gets `approve_layer`. The owner-only items in 2.3 (enhanced security off, billing) stay so.
- `scope()`: approvals carry `workspace_id` (through the task); the isolation matrix gains approvals and policies.
- Settings (398): policy text and layers are not settings; the risk limit and autopilot choices stay settings and are read by the policy.
- Risk: an agent that approves is only as good as its policy and risk score; bypass rules widen what ships unseen. Hence the never-bypass list,
  the limit shown on the card and the audit trail.

### 7b.8 Update 21 Nov 2026 (second round): legs, agents, templates, layered rules

These owner decisions refine 7b.1 to 7b.7. Where they differ, this section wins; the "layers" of 7b.1 become the **legs** below.

**Plain words.** Everywhere a non-technical person reads (web, notifications, MCP replies, connector messages, invites, policy text) we say
"feature" and "change". Never "PR", "merge" or "deploy" there; use "put it live", "ready to go live", "the change is approved". The
words stay in code, logs and the developer-facing detail view.

**Three legs of approval, the framework default.**
- **Tech**: safe, tested, won't break production.
- **Design** (service design): works and feels as designed.
- **Business**: it's what the business wants.

Each leg is **optional per change**: an important change may need all three, a small one some or none. A leg is data on the approval
template (below), not code. Zero human approvals must be possible when the rules allow it (all legs bypassed or done by agents within
their limits); it is still recorded in the audit (7b.5) and the never-bypass list of 7b.2 still holds, so database changes that lose data,
pipeline/workflow changes, auth and secrets always keep at least one human approval.

**Each leg: a person or an agent.** A leg names a role, a person, or an agent: **tech owner agent**, **design agent**, **business owner agent**.
Each agent has its own written criteria (a markdown text per leg, versioned like the policy in 7b.3) and a **delegation limit set by a
person**: `none` (advises only), `approve_up_to_risk <n>`, or `always_hand_over`, plus optional limits by kind and size. The agent runs as
a read-only coding session (same as 7b.3), decides only inside its limit, and otherwise hands over to a named person or role. An agent
never widens its own limit. Limits show on the card ("Design agent can approve up to risk 2, otherwise asks Lena").

**Approval templates.** An **approval template** is: which legs apply, who or which agent holds each leg, the bypass criteria per leg (7b.2),
and whether legs run in order or in parallel. A project has a **default template**; a single change may use a **different template** (chosen
when it is started, or set by a rule, or switched by an owner/admin with a reason in the audit). Templates are rows of `approval_policies`
(7b.1) with `kind = template`; the change records `approval_template_id` and `policy_version` so a later edit never changes a change in
flight. Starter templates: "Solo" (Tech by the owner, as today), "Small team" (Tech by agent within limit, otherwise owner), "Full" (all three legs).

**Layered, data-driven rules (fits plan 366, task 420).** Plan 366 makes one declarative rules table the central brain (`lifecycle.ts` and
`taskrules.ts`: for a task type, state and event, the next state, the owner's ask, the deadline, with gates as guards; XState reads it; task
420 builds that table engine). The owner now wants those rules **layered and editable**:

1. **Workspace defaults**, then 2. **project overrides**, then 3. **per-task overrides**. The most specific layer wins, per rule key.
2. Rules are **data the owner edits**, not hard-coded per path. Approval templates, bypass criteria, deadlines, the risk limit and autopilot
   choices are all rule values in the same store, shown in plain words.
3. Layers may only **tighten or loosen inside what the layer above allows** (a workspace can lock a key: "projects may not change this").
   The never-bypass list is locked at the top and cannot be loosened by data.

How it fits the 366 table: the table keeps defining **which transitions exist** (the shape: states, events, guards). The layered store
supplies the **values** the guards and asks read (which legs, which agent limit, which deadline, which risk limit). This matches the
decision already in the 366 settings step (S1, task 398): settings "change how long or how much, never which transition exists". The
layering generalises S1's `settings` (per project, typed keys with code defaults) with a scope.

**Does 420 need anything now so it does not have to be rebuilt?** Yes, small and cheap, all additive:
- Rule and setting lookups go through **one resolver** `resolve(key, {workspace, project, task})` that returns the value and the layer it came
  from, with the code default as the bottom layer. In 420, guards must call the resolver, never read a column or constant directly.
- The 398 `settings` table gets a **scope** (`scope_kind` workspace | project | task, `scope_id`) and, with the workspace tables in section 2,
  `workspace_id`. Today's rows are project scope and stay valid. Without this, 420 would have to be re-plumbed later.
- A rule row refers to **keys and template ids, not literal paths or kinds**; the kind and path lists live as data, versioned.
- Each evaluation records **which layer decided** (and the policy/template version) in the transition row (399), so audit shows "bypassed by
  project rule: docs only".
- Rule values are **typed and validated** on write (the same "missing or invalid falls back to default and logs" rule as 398); a rule edit is
  an audited event.
Everything else (the layer editor UI, locks, per-task override UI, rule history screen) can wait for Enterprise.

**MVP slice versus later Enterprise for this section.**
- **MVP:** plain-words wording; the `resolve()` function and the scope columns on settings (workspace/project/task, only project in use);
  the default Tech-only template (today's behaviour) stored as data; `approvals` rows carrying the leg, actor kind (user/agent/connector),
  `approval_template_id`, `policy_version`; 420 calls the resolver. Zero-human approval is **not** switched on in MVP except what autopilot
  already does within its risk limit.
- **Enterprise:** Design and Business legs and their agents with written criteria, delegation limits UI, the template editor and per-change
  template switch, workspace/project/task rule editor with locks, rule history, zero-human approval policies, connector-driven approvals.

**Risks.** Layered data rules are harder to reason about: always show the effective value and the layer it came from, and a "why" line on the
card. An agent-only path with zero humans needs a loud audit and a workspace-level switch that only an owner can turn on.

## 8. Overlap with other plans

- `docs/saas-plan.md` (task 76, branch `feat/multi-tenant-saas-plan`): uses `tenants` + `memberships(role: owner/admin/member/viewer)`, tenant_id,
  RLS, platform admin. This plan **names the same idea `workspace`** and uses five roles (adds `approver`, calls `member` `contributor`). The
  existing schema also already uses `user_id` (T6), not `tenant_id`. Raised as Q1 and Q2; if the owner prefers the saas-plan names this plan
  should be edited, not both followed.
- `docs/open-source-plan.md` (branch `feat/open-source-release-plan`): `projects.user_id` unique `(user_id, repo_owner, repo_name)` and "one
  implicit user (id 1)" for single tenant. This plan changes the unique key to `(workspace_id, repo_owner, repo_name)` and single tenant to one
  workspace. Raised as Q3.
- Plan 366 (settings, transitions): consistent; adds `actor_user_id`, workspace/user settings scopes. Plan 296 (notifications): consistent
  (per-user recipients); adds "approvers get needs-approval". Plan 368 (prod train): the train stays per project, so unaffected; the approving
  user is recorded per task on the batch.
- Task 433 (comments, open branch): its `author TEXT` stays; this plan adds `author_user_id` later, no conflict.

## Suggested tasks

1. Team data model: tables and migration: `workspaces`, `workspace_members`, `workspace_invites` (unused yet), `workspace_id` columns and the start-up backfill to a workspace of one.
2. Permissions table and principal in scope() (after 1): `can(role, action)`, `scope(principal)` filtering by workspace, extended isolation matrix and the "every table has workspace_id" test.
3. Attribution columns (after 1): `actor_user_id` on transitions, `author_user_id` on comments, `created_by_user_id` on tasks, `workspace_id` on installations and connections.
4. Small change to T36 single tenant (after 1): principal in single mode, one workspace per deployment, boot check, docs wording.
5. Rules into the milestone briefs: add the rules in section 5 to tasks 429, 430 and 431.
6. Members, invites and roles UI (after 2, post-MVP): members page, email/link invites, role change, leave workspace, account vs workspace pages.
7. Prod approval for teams (after 2, post-MVP): four-eyes setting, approvers notified, code bound to the approving user.
8. Approvals MVP (after 1 and 2): "change" wording, `approvals` and `approval_policies` tables, approval service functions, audit rows (section 7b.6).
9. Approvals Enterprise (after 8, after 6): three legs with agents, templates, layered rules editor (7b.8), layers editor, bypass rules, written policy and agent reviewer, events and webhooks, connector identity, Sunday plugin.
10. Resolver for layered rules (before or inside task 420): `resolve(key, scope)`, scope columns on `settings`, layer recorded in transitions (7b.8).
11. Enterprise backlog (after 6): shared board, Slack/email/WhatsApp, SSO, sprints, Jira or mini board, plugin catalog, each its own plan.

## Open questions
### Q1. Do we call the owning unit "workspace" (not "tenant" as in the saas plan)?
Context: `docs/saas-plan.md` (task 76) says `tenants`; the UI and this plan say workspace. Two names for one thing causes bugs.
Assumed: "workspace" everywhere (tables, UI, docs); the saas plan is read with that rename.
Type: business
Answer: No. Call the owning unit "organisation" (short "org"), matching GitHub orgs (e.g. B4AGroup), not "workspace" or "tenant". A project stays one repo/product (like a monorepo opened as one VS Code workspace). Don't use the word "workspace" anywhere (tables, UI, docs), to avoid clashing with VS Code. Read every later "workspace" in this plan as "organisation".

### Q2. Are five roles (owner, admin, approver, contributor, viewer) right, and is the saas plan's `member` now `contributor`?
Context: the saas plan has four roles with prod deploy as a separate permission; here `approver` carries it, which is simpler to explain.
Assumed: the five roles in section 2.3, fixed, no custom roles until Enterprise.
Type: business
Answer: Changed. There are five roles in total, at two levels. At org level there are two. Owner owns the org account: billing, deleting the org, final say, and can't be removed by admins. Admin manages people and settings across the org. At project level there are three. Project admin manages the project and its settings. Contributor creates and steers tasks, talks to the agent, looks at previews, comments, and can be named as an approver; contributors don't write code directly, because the agents do. Viewer can look and comment only, and can't start or change anything. There is no separate "approver" role, because approvers are named in the approval rules (tech, design and business legs) and can be any project member. No custom roles until Enterprise.

### Q3. Should projects be unique per workspace instead of per user, and single tenant mean one workspace?
Context: this changes the unique key from the open-source plan and T36's "implicit user 1" wording.
Assumed: yes, `(workspace_id, repo_owner, repo_name)`; single = one workspace, several members allowed.
Type: technical
Answer: Yes. Projects belong to the org, not the person, and are unique per (org_id, repo_owner, repo_name). There is only one OpenPocket, with no separate "Enterprise" edition and no version without an org. Every user always has an org: a solo user is one org, one member (the owner) and their projects. Single tenant mode means one org, with several members allowed. The org section always shows, even for a solo org: a small Org section with an invite button that grows as members join, so there are no empty team screens and the option to invite stays visible. Read "Enterprise" elsewhere in this plan as a later phase, not a separate edition.

### Q4. Can a person approve their own prod deploy when others could?
Context: "four-eyes" is what companies expect but slows a two-person team.
Assumed: allowed by default; a workspace setting turns on four-eyes (only effective with 2+ approvers).
Type: business
Answer: Yes, self-approval is allowed by default. Four-eyes (someone else must approve) is a project-level setting, following the layered rules (org default, project overrides). An org can also enforce it across all projects (e.g. "every change needs two approvers") so projects can't switch it off; see Q22, org locks. It only takes effect when the project has 2+ eligible approvers.

### Q5. May contributors answer plan questions and approve nothing?
Context: plans are cheap to change; approving merges is what carries risk.
Assumed: yes, contributors answer plans, comment and start tasks, but cannot approve or deploy.
Type: business
Answer: Changed. Contributors can answer plan questions, comment, and start and steer tasks. They can also approve and put changes live, but only when the approval rules name them (see Q2). Viewers can never approve.

### Q6. Should task numbers (`#n`) be per workspace?
Context: today they are per user; in a team two members hearing "#12" must mean the same task. Changing it later renumbers history, so decide before MVP.
Assumed: per workspace; existing numbers kept (a workspace of one keeps its current numbers).
Type: technical
Answer: Changed. Task numbers are per project, Jira-style: each project has a short code (e.g. VIB, POND) and its own counter, shown as VIB-12. Existing tasks keep their current numbers, with their project's prefix added; new tasks continue each project's counter from its highest existing number.

### Q7. Is it OK that members and invites are allowed in single tenant (self-host) mode, with the admin password staying the owner's login?
Context: needed for "one workspace, many people", otherwise self-hosters cannot have a team.
Assumed: yes; invited members sign in with GitHub if configured, otherwise with a one-time link from the owner.
Type: business
Answer: Yes, members and invites are allowed in single tenant (self-host) mode, and the admin password stays the owner's login. Invited members sign in with GitHub OAuth if configured, or by magic link sent through Resend (recommended in the setup docs) or any SMTP service. If no email service is set up, the owner copies a one-time invite link by hand and sends it themselves. Keep self-host simple: the cloud version is the priority, so self-host gets the minimum.

### Q8. Is the GitHub Environment `production` approver still just the workspace owner's account in the first team version?
Context: a real team approver may not be that GitHub account; a per-workspace "GitHub approver" setting is a later task.
Assumed: yes, owner's account for now; the spoken code covers the per-person approval.
Type: technical
Answer: Changed. We checked: today OpenPocket does everything in GitHub as the owner's account (kupferco). Merges, comments and deploys all show as him, and there is no GitHub production approval step; the real lock is the spoken code. For teams, anything done through OpenPocket shows in GitHub as OpenPocket itself, via the GitHub App bot (e.g. "openpocket[bot]"), the way Claude Code commits show as Claude. Who actually approved goes in the merge commit (trailers like "Approved-by: <name>") and in a PR comment, and OpenPocket keeps its own audit record. Until the GitHub App lands (429), the owner's account is used. It stays a normal GitHub workflow: people who prefer can still work, review and merge directly in GitHub, and that shows under their own account.

### Q9. For Jira later: integrate Jira, build a small board, or both?
Context: affects whether the shared board is a product feature or an integration.
Assumed: build the shared board first (no external dependency), Jira as an optional later integration.
Type: business
Answer: Both. Build OpenPocket's own simple board first, with no external dependency. External boards come in as connectors through the plugins and connectors plan (435): Sunday first (B4A's open-source Monday.com-like tool, which has an MCP server), then Jira. Connectors sync tasks both ways and allow approving from the external tool (see Q15 for user mapping).

### Q10. Should this plan's section 5 rules be pasted into the briefs of tasks 429, 430 and 431 now?
Context: they are written as briefs but only bind those tasks if added there (suggested task 5).
Assumed: yes, add them now, before those tasks start.
Type: business
Answer: yes, add them now, before those tasks start.

### Q11. Should the default second layer (business owner) be on or off for a new workspace, and may a workspace of one skip it?
Assumed: off. A new workspace has one layer (the owner approves, as today); more layers are added by the owner.
Answer: off. A new org has one layer (the owner approves, as today); more layers are added by the owner. A solo org can never be stuck waiting for a second approver who doesn't exist.

### Q12. Which risk score do bypass rules and the agent limit use, and who may change the limits?
Assumed: the existing risk score (setting `risk limit`, 398). Only owners and admins change layer limits; an agent limit can never exceed the project's risk limit.
Answer: the existing risk score (setting `risk limit`, 398). Only owners and admins change layer limits; an agent limit can never exceed the project's risk limit.

### Q13. Who may an agent hand over to when nobody with the named role is a member, and what happens when the named person does not answer?
Assumed: hand over to the owner; no timeout approval, the change waits and a reminder is sent (notifications plan 296).
Answer: Changed. Each task knows its approvers as soon as it's created, resolved from the business rules (org, project and task layers). Every task always has at least one approver: the org owner is the fallback, so a solo user's owner is the approver for everything. When an agent hands over a change above its risk limit and nobody holds the named role, it goes to the owner. As an org grows it can add rules, e.g. "no self-approval": whoever created the task can't approve it, even the owner (see Q4). When the named person doesn't answer, there is no timeout approval: the change waits and a reminder is sent (notifications plan 296).

### Q14. May a business approver who is not an engineer see the code, or only the preview and the plain summary?
Assumed: preview, plain summary, checks and agent review; the code only if they also have the contributor role or higher.
Answer: Changed. Code isn't hidden: anyone with project access, viewer or above, can see it. Business approvers see the preview, plain summary, checks and agent review first, with the code one tap away.

### Q15. For Sunday and other connectors: map external users by email, by an explicit link the member confirms, or both?
Assumed: explicit link confirmed by the member (email match alone is not enough to approve).
Answer: Explicit link via OAuth, like MCP authorization. OpenPocket is an MCP server, and Sunday (or any connector) is an MCP client of it. Each member starts the auth journey in Sunday, signs in to OpenPocket and authorizes there. That ties their Sunday account to their OpenPocket member, so Sunday can read OpenPocket data and send actions and approvals as that person. Email match alone is never enough to approve. Tokens are per person, scoped, and revocable in OpenPocket settings. Other direction: the Sunday plugin exposes a webhook endpoint, and OpenPocket sends signed webhooks to it when tasks change, so no second login is needed.

### Q16. Do approval layers apply to staging merges too, or only to prod?
Assumed: layers gate "ready to ship" for both; staging merges need only the first (engineering) layer.
Answer: Changed. Approval rules are configured separately for staging and for prod, and admins set each (org default, project override, org locks apply). Default: staging needs only the first (engineering) layer, prod needs all configured layers. Admins can make staging lighter or stricter as they like.

### Q17. Are Tech, Design and Business the right three legs, and are they the same names in every workspace or renamable?
Assumed: these three by default; names renamable per workspace, up to three legs in the MVP framework, more later.
Answer: these three by default; names renamable per org, up to three legs in the MVP framework, more later.

### Q18. Should a workspace be allowed to run with zero human approvals, and who may switch that on?
Assumed: yes, only an owner, only for changes outside the never-bypass list, with every agent decision audited and a weekly summary to the owner.
Answer: yes, only an owner, only for changes outside the never-bypass list, with every agent decision audited and a weekly summary to the owner.

### Q19. Is an agent's delegation limit one number (risk score) or several (risk, change kind, size, project)?
Assumed: risk score plus change kind in the first version; size and project later.
Answer: Changed. The agent is a normal project member: turning on autopilot in project settings adds the agent as a member, so it fits the same framework with no special rules. Approval rules can name it like any other approver. Approval limits are per member, for humans and agents alike: each member can have an approval limit, risk score plus change kind in the first version, size and project later. For example, a junior engineer may approve changes up to risk 0.3, and anything above goes to a member with a higher limit (fallback: the owner). No limit set means no cap beyond the project's rules. Guardrails: an agent can never be owner or admin (at most contributor-level, plus approver where the rules name it), it can never approve anything on the never-bypass list, and an agent's limit can never exceed the project's risk limit (Q12). Only owners and admins set member limits.

### Q20. Can a single change pick any template, or only ones a workspace allows, and who may switch it?
Assumed: only templates the project allows; the author may pick a stricter one, only owners/admins a looser one, with a reason.
Answer: Changed. Each project sets one default approval template, which every new task uses automatically, so normally nobody thinks about it. A task's rules can be overridden, either by swapping in a different template or by editing them by hand, but only by members who have the "override approval rules" permission. That permission is part of each member's settings, alongside their approval limit (risk score, Q19) and which legs they may approve (e.g. business but not tech). By default only project admins and above have it. Tightening is always allowed for the task's author; loosening needs the override permission and a reason, which is logged. Any set of rules can be saved as a new template. Org locks (Q22) still apply.

### Q21. Should task 420 add the resolver and the settings scope now, even if it delays 420 slightly?
Assumed: yes, it is small; adding it later means touching every guard.
Answer: yes, it is small; adding it later means touching every guard.

### Q22. May a workspace lock a rule so projects cannot override it?
Assumed: yes, locks exist from the first Enterprise version; MVP has no locks but the data model has a `locked` flag.
Answer: Changed. Yes, and locks work from the first version, as part of the layered settings. An org admin or owner can lock any org-level rule (e.g. "every change needs two approvers", four-eyes, no self-approval) so projects and tasks can't loosen it; they may still make it stricter. Locked rules show as locked in project and task settings, with who locked them. The task-level override permission (Q20) can't bypass an org lock.

### Q23. Are the plain-words replacements ("put it live" for deploy, "approved" for merged) fixed by us, or editable per workspace?
Assumed: fixed by us for now, so support and docs stay consistent.
Answer: fixed by us for now, so support and docs stay consistent.
