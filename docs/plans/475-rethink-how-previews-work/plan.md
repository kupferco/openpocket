# Plan: Rethink how previews work

- Task: #475
- Title: Rethink how previews work
- Date: 2026-11-26
- Link: https://<your-instance>/?task=475

## Goal

Today a preview is built per task, cold, on GitHub Actions (Cloud Run service `<app>-preview-<n>`, a Vercel or Firebase
PR preview, or a static path), and it takes minutes after every round. The owner wants previews that are **always
ready**: each project has **one fixed address**, a **dropdown** there switches between versions (task branches), a few
versions are **kept running** so switching is instant, and it runs on a **warm machine** (the owner's own, through a
tunnel, or a cloud machine reached directly). Database tasks get their own database copy; everything else shares one
preview database. The preview is a plain page that can later be put in an iframe inside OpenPocket.

This is not staging: nothing is merged to show a version. Each version is one task branch as it is, so several people
can look at several changes at the same address without seeing each other's work.

## Owner decisions this builds on (26 Nov 2026)

1. Warm preview machine option, on the owner's machine or in the cloud (GitHub Actions can't stay warm).
2. One fixed preview address per project.
3. A dropdown there switches between versions (task branches). Not a staging environment.
4. Local machine: through a tunnel. Cloud: direct access.
5. A few branches kept running, so switching doesn't rebuild.
6. Database tasks get their own preview database copy (a Neon branch); everything else shares one preview database.
7. The preview is just an iframe; it doesn't need to live inside OpenPocket yet.

Being built separately, and assumed here: checks only on changed code, previews only (and always) for tasks that need
one, a manual preview switch per task, and one full run before merge (OP #479 light rounds already skip the preview on
in-between rounds).

## What exists already

- **Preview kinds** (`projects.preview_kind`: `cloudrun`, `firebase`, `static`; Vercel through `vercelpreview.ts`) and
  the rule of when a preview is needed (`previewrule.ts`, `tasks.needs_preview`, the `visual` job in
  `templates/deploy-cloudrun.yml`).
- **Never Ready without a link** (`status.ts` `nopreview`, `previewlink.ts`), deep links with
  `OpenPocket-Preview-Path` (`deeplink.ts`) and the cache-buster `v=<rev>` (`cacheBust`).
- **Machines** (#480, #504, #513, #528, #532): the agent on the owner's Mac pulls jobs, keeps per-project mirrors and a
  warm dependency cache, and can already run a task's dev server and expose it through a **Cloudflare Tunnel**
  (`livepreview.ts`, `tunnels.ts`, `docs/machines.md`): one named tunnel and DNS name per machine made through the
  Cloudflare API, a small proxy on `127.0.0.1:47821`, a 10-minute signed link swapped for an 8-hour cookie, dev servers
  stopped after 2 idle hours, and `.openpocket/preview.sh` to build the shareable preview on the machine.
  Today that live preview exists only for the task the machine coded, one address per machine, while the machine still
  has the worktree.
- **Preview databases**: Neon branch `preview/pr-<n>` from `preview-seed` per PR (`neonpreview.ts`, jobs
  `neon.preview.create/.delete`), and for OpenPocket itself `viber_preview_<n>` per task on the viber-staging server
  (`previewdb.ts`, `seed.ts`).
- **One-tap test login** on previews (`previewlogin.ts`, `PREVIEW_TEST_PASSWORD`), never prod data.

So most of the parts exist. The new things are: a **preview host** role that serves many versions of many projects
(not "the task I just coded"), the **fixed address with a switcher**, **warm slots with eviction**, and the **shared
preview database**.

## Architecture

### The pieces

```
 browser ──► https://vib.<preview-domain>              switcher page (dropdown + iframe), fixed per project
               │ iframe
               ▼
         https://t475--vib.<preview-domain>            one version = one task branch (own origin)
               │
   Cloudflare (tunnel for a local machine, proxied DNS for a cloud machine)
               │
         agent proxy on the preview host  ── checks the signed link/cookie, routes by hostname
               │
         slots: dev server per warm version (own port, own worktree), shared deps cache per project
               │
         shared preview database   |   Neon branch for database tasks
```

- **Preview host**: a machine (kind `local_agent` today, a cloud VM running the same agent later) with the new
  capability "Serves previews" on the Machines page and a list of projects it serves (same `allowed_projects` rule:
  empty means none, adding one confirms the machine sees the code). One preview host per project at a time; a project
  without one keeps today's previews unchanged.
- **Slot**: one running version on the host: its own worktree (`~/.openpocket/preview/<project>/<task>`, separate from
  coding worktrees, which are removed after a run), its own port, its environment and database URL. States `cold`,
  `starting`, `warm`, `failed`, `evicted`. Reported in the agent heartbeat (the `previews` field of the load already
  carries per-task state) and kept in a `preview_slots` table so OpenPocket can list and show them.
- **Following pushes**: when a task branch gets a new commit (the run's push, a follow-up, the sync with main),
  OpenPocket tells the host in the next heartbeat; a warm slot does `git fetch` + reset in its worktree, reinstalls only
  if the lockfile changed, and the dev server reloads. No rebuild, no GitHub run.
- **Rules are pure and in one place** (`previewhost.ts`, like `placement.ts`): which versions are listed, which are
  warm, what to evict, what the link is. Tested as a table.

### The fixed address and the switcher

- **Address**: `https://<project-code>.<preview-domain>` (the project code from #438, e.g. `vib`), fixed for the life
  of the project. Each version has its own hostname `t<task number>--<project-code>.<preview-domain>`, plus
  `main--<code>` for the live code if wanted (Q7).
- **Why one hostname per version** and not a cookie or path: each version is its own origin, so local storage, service
  workers and cookies of one branch never leak into another; apps with absolute paths work unchanged; and a version's
  address can be put in an iframe anywhere later (decision 7). One wildcard DNS record and one wildcard tunnel ingress
  rule cover all of them; Cloudflare issues the wildcard certificate.
- **The switcher page** is served by the agent proxy at the fixed address: a slim bar with the dropdown (task number,
  title, who asked, state: warm / starting / cold) and the selected version in an iframe below it, full height. Picking
  a version changes the iframe and the URL (`?task=475&path=/settings`), so the URL can be shared and the back button
  works. The selection is per browser, so two people at the same address can look at different versions.
  The query keys are `task` and `path`, never `v`, which is the cache-buster in `deeplink.ts`.
- **Task links** point at the fixed address with the task preselected and the `OpenPocket-Preview-Path` route, so
  "Try the preview" on a card opens the switcher on the right version. `link_rev` cache-busting still applies.
- **A cold version** shows "Starting #475, about 40 seconds" in the iframe and switches when the slot is warm.
- **Embedding later** (decision 7): OpenPocket can put the version URL in an iframe beside the task. Because it is a
  different site from OpenPocket, the auth cookie would be a third-party cookie there; that task uses partitioned
  cookies (CHIPS) or a token in the iframe URL. Not part of this plan's first build.

### How many versions are kept warm, and eviction

- **Per project**: up to 3 warm slots by default (setting `preview_warm_slots`, #366 settings table). The newest
  versions that need a preview are warmed first: tasks that are Ready for you or Needs action, then In progress ones
  whose branch exists.
- **Per host**: a cap from the machine's memory (about 1 GB per dev server; a 16 GB Mac mini about 8 across all
  projects, `preview_max_slots` on the machine, editable). The project limit and the host cap both apply.
- **Eviction order**, least recently used first, by last request seen by the proxy:
  1. At once: versions whose task is Live, Closed, Archived or merged (their code is on main).
  2. Then idle versions (no request for 2 hours, the rule #513 already has).
  3. Then the least recently opened. A version opened in the last 10 minutes is never evicted, and a version is never
     evicted to make room for a pre-warm, only for a version someone asked for.
- **Evicted** keeps the worktree and installed dependencies (disk is cheap), only stops the process, so restarting it
  is seconds, not a full install. Worktrees are deleted when the task ends or after 7 days unused.
- **Pre-warm**: when a task becomes Ready for you, its slot is started so the first tap is instant.

### Databases

- **Shared preview database** per project: a Neon branch `preview-shared` made from `preview-seed` (never from `main`,
  so never prod data). Every version that doesn't change the schema uses it. Projects without Neon get one database
  `<app>_preview` on their existing preview database server (for OpenPocket: `viber_preview` on the viber-staging server).
- **Database tasks** (kind `database` or change type `database`) get their own copy: the existing `preview/pr-<n>`
  Neon branch (`neonpreview.ts`), with the task's migrations applied by the existing Atlas preview path. Same for
  OpenPocket's own database tasks, `viber_preview_<n>` as today.
- **Keeping the shared database current**: when a database task goes Live, main's schema changes; the host applies
  main's migrations to `preview-shared` (Atlas plan, non-destructive only; a destructive one asks, Q9). "Reset preview
  data" recreates it from the seed (like `reset_staging_data`).
- Branches share data but not code, so one person's test data is visible to another on the shared database. That is
  the trade-off accepted by decision 6.

### Environment and secrets on the host

A slot runs with `APP_ENV=preview`, the database URL above, `PREVIEW_TEST_PASSWORD` (the one-tap login) and the
project's preview secrets (the same ones `PREVIEW_SECRETS` names for Cloud Run). Following #480 Q6 (hands-free, set up
from OpenPocket), OpenPocket sends the preview-only secrets to the host over the agent channel, encrypted, and the agent
keeps them encrypted at rest (Q11). Prod secrets never go to a preview host.

### Local machine: tunnel choice

**Cloudflare Tunnel**, already built (#513) and free:

| | Cloudflare Tunnel | ngrok | Tailscale Funnel |
|---|---|---|---|
| Custom domain, wildcard | yes, through the API OpenPocket already calls | paid plans | no custom domain |
| Price | free | from about $8-20/month for custom domains | free |
| Set-up by OpenPocket, no owner touch | yes (`tunnels.ts`) | needs the owner's account | needs the owner's tailnet |
| Already in the agent | yes | no | no |

Change needed: today the tunnel is one hostname per machine. It becomes one wildcard ingress per project served
(`*.<preview-domain>` and `<code>.<preview-domain>` to the agent proxy), the proxy routes by hostname. The quick
`trycloudflare.com` fallback can't give a fixed address, so a preview host requires the Cloudflare settings
(`CLOUDFLARE_*`, `TUNNEL_DOMAIN`).

### Cloud option

The same agent on a small always-on VM, a machine like any other (#480 Q13 already says a company server is just
another machine). Direct access: proxied Cloudflare DNS (or Caddy with a wildcard certificate) to the VM's proxy port,
no tunnel. It is the answer for owners without a machine that stays on, and for previews that colleagues open when the
owner's Mac is asleep.

Cloud Run with warm instances is not a good fit: every version is a different build, and one always-on instance is
about $40-50 a month per service, so three warm versions of three projects would cost more than a whole VM.

### Fallback and the existing preview kinds

- **Host offline or project not served**: the task's preview is today's kind (Cloud Run / Vercel / Firebase / static,
  built by GitHub). "Never Ready without a link" stays: a task is Ready for you when its version is warm on the host or
  the GitHub preview exists.
- **Skipping GitHub preview builds** (saves Actions minutes and Cloud Run services): per project, once the host serves
  it (Q8). That is a workflow change (the `visual` job reads a repo variable `OPENPOCKET_PREVIEW_HOST`), kept apart from
  the visual tasks.
- Non-web projects (CAD renders, sketches, mobile builds) keep their current previews (Q14).

## Security of the fixed address

A fixed, permanent address is easy to find and share, so it must never be open:

- **Sign-in**: the switcher and every version need a cookie issued by the agent proxy after a signed link from
  OpenPocket (the #513 scheme: 10-minute token bound to the machine, project and user, swapped for an 8-hour cookie,
  scoped to the preview domain). Opening the fixed address without a cookie redirects to OpenPocket, which signs the
  user in and sends them back with a token. Only users with access to the project (viewer and above, #434) get one.
- **Separate domain**: previews live on their own registrable domain, not under OpenPocket's, so a branch's code can
  never set or read cookies for OpenPocket itself (Q3).
- **Version isolation**: one origin per version (above). The proxy strips the `op_token` from the URL, never forwards
  OpenPocket's cookie to the app, and adds `X-Robots-Tag: noindex` and a CSP `frame-ancestors` allowing the switcher
  and OpenPocket only.
- **Data**: fake seeded data only, the shared database comes from `preview-seed`, prod secrets never reach the host,
  the test login shows only when `APP_ENV=preview`.
- **Code on the owner's Mac**: the slots run branch code as the owner's user, the same trust as the "The app" switch
  (#480 Q5). Colleagues' machines don't serve previews (Q13).
- **Revoking**: disabling the machine revokes its credential and its tunnel; removing a person from the project stops
  new tokens at once and existing cookies within 8 hours (Q6 asks whether that is short enough).
- **Audit**: who opened which version is logged by the proxy (user, task, time) and readable on the Machines page.

## Cost

| | Today | Warm host, local | Warm host, cloud |
|---|---|---|---|
| Per preview round | GitHub Actions minutes for the build, a Cloud Run service per task | none | none |
| Always on | nothing | the Mac's electricity | VM: about €15-30/month (Hetzner 4 vCPU, 8 GB) or about $50-100/month (GCE e2-standard-2 to -4) |
| Tunnel / DNS | none | Cloudflare free | Cloudflare free |
| Domain | none | about $10-15/year for a separate preview domain | same |
| Neon | one branch per PR | one shared branch plus one per database task (fewer than today) | same |

The saving is the Actions minutes and Cloud Run time of every preview build; `GET /usage/preview-savings` already
measures skipped preview runs per week and can show the warm host's share. Figures above are rough and need checking
before buying anything.

## Overlaps with other plans

- **#480 runner machine registry.** Q12 there answered "No tunnels for now; previews stay hosted the normal way; a local
  machine builds and uploads the preview itself", and Q13 "No always-on hosted warm workspace now, it is just constant
  cost". Decisions 1 and 4 here partly reverse both (tunnels from #513 are now built anyway). Raised as Q1; this plan
  assumes the new decisions win, with the cloud host opt-in and built after the local one.
- **#513 live preview** (built, not a plan). Its per-machine hostname and "the task this machine coded" model become
  the preview host's per-project wildcard and slot model. The task card's "Live preview" button and "Try the preview"
  become one link (Q12).
- **CLAUDE.md "OpenPocket's own PRs get one preview each"** (`viber-preview-<n>` with `viber_preview_<n>`). Moving
  OpenPocket onto the warm host replaces that with the shared `viber_preview` database for non-database tasks (Q10).
- **#434 team data model.** Viewers and above see previews (Q14 there); Neon connections are workspace-level, so the
  shared preview branch belongs to the project's workspace connection.
- **#325 usage.** Count host slots and uptime per machine; local hosts are free, cloud host time is a cost line.
- **Inline screenshots plan** (`docs/plans/inline-screenshots-on-task-cards.md`): screenshots can be taken from a warm
  slot instead of a fresh preview, faster and cheaper. No conflict.
- **Sketch stage** (`docs/plans/sketch-stage.md`): sketches stay on their own sandboxed route; not part of this.
- **Put it on staging** (T30): staging stays a merged environment; this plan is explicitly not staging.
- No other open plan (510 diagnosis kind, 455 team UI mock, 509, conflict strategy) touches previews in a way that
  contradicts this.

## Phases

1. Rules and data: `previewhost.ts`, `preview_slots`, settings keys, the host capability on machines. No change for any
   project.
2. Agent slots on the owner's Mac for one project: worktree per version, start/stop/evict, follow pushes, report state.
3. Fixed address: wildcard tunnel per project, proxy routing by hostname, sign-in, switcher page.
4. Databases: shared preview branch, per-database-task branches wired to slots, keeping it migrated, reset.
5. Task links and Ready status read the host; fallback to the GitHub preview.
6. Skip GitHub preview builds per project once the host has proved itself.
7. Cloud host on a VM, when the owner switches it on.

## Suggested tasks

1. Preview host rules and tables: `previewhost.ts` pure rules (listed versions, warm count, eviction order, link), `preview_slots` table, settings `preview_warm_slots` and machine `preview_max_slots`, "serves previews" capability and project list on machines; nothing changes for projects yet.
2. Preview slots in the agent: per-version worktrees from the project mirror, shared dependency cache, start, stop and evict by the rules, follow new commits without a rebuild, slot state in the heartbeat (after 1).
3. Fixed address routing: one wildcard Cloudflare tunnel ingress and DNS name per served project in `tunnels.ts`, agent proxy routing by hostname, signed-link sign-in with a cookie on the preview domain, noindex and frame-ancestors headers, open log (after 2).
4. Shared preview database: `preview-shared` Neon branch (or `<app>_preview` database) per project, per-database-task branches handed to slots, main's migrations applied after a database task goes Live, Reset preview data (after 2).
5. Preview secrets to the host: send the project's preview-only secrets to the preview host encrypted over the agent channel, stored encrypted on the machine, never prod's (after 2).
6. Switcher page at the fixed address: dropdown of versions with state, iframe, starting and failed states, shareable `?task=&path=` URLs (after 3).
7. Task links and Ready status from the warm host: "Try the preview" opens the fixed address on the task's version and route, Ready when the slot is warm or the GitHub preview exists, fallback when the host is offline, pre-warm on Ready (after 3, 4).
8. Preview host settings in Admin: "Serves previews" and projects on the Machines page, warm slots per project, slot list with Stop and Reset preview data (after 1, 7).
9. Skip GitHub preview builds for served projects: the `visual` job in `deploy.yml` and `templates/deploy-cloudrun.yml` reads the repo variable `OPENPOCKET_PREVIEW_HOST` and builds no preview when it is set; onboarding sets it per project (after 7).
10. Cloud preview host: run the agent on a small VM, direct access through proxied DNS, set-up guide in `docs/machines.md`, cost shown in usage (after 3).

## Open questions

### Q1. Do these decisions replace plan #480's answers to Q12 (no tunnels) and Q13 (no always-on hosted workspace)?
Context: #480 chose no tunnels and no constant-cost cloud machine; this plan needs a tunnel for the local host and offers a cloud VM.
Assumed: Yes, they replace them. The local host on the owner's Mac comes first; the cloud host is built last and only switched on by the owner.
Type: business
Answer: Yes, they replace #480's Q12 and Q13 answers. Owner's Mac (local host) first; cloud host later, only switched on by the owner.

### Q2. Which project goes first on the warm host?
Context: OpenPocket itself has the most preview rounds per day but needs Postgres per slot and has its own preview rules; a simpler web app would prove the switcher faster.
Assumed: OpenPocket itself, on the owner's Mac mini, because it has the most previews and the biggest saving.
Type: business
Answer: OpenPocket itself and the household shopping app first.

### Q3. May we buy a separate domain just for previews?
Context: Previews on OpenPocket's own domain could set cookies on it; a separate domain (like vercel.app does) avoids that and costs about $10-15 a year.
Assumed: Yes, one separate domain on the same Cloudflare account, addresses `<project-code>.<domain>` and `t<task>--<project-code>.<domain>`.
Type: business
Answer: No domain purchase for now. Use free temporary addresses (e.g. Cloudflare quick tunnel trycloudflare.com addresses, or GCP default URLs). It's fine that the address changes when the machine or tunnel restarts; OpenPocket should just track and show the current address. Proper domain later.

### Q4. How many versions per project should be kept running?
Context: More warm versions means instant switching but more memory on the host (about 1 GB each).
Assumed: 3 per project, capped by the host's memory (about 8 on a 16 GB Mac mini), changeable per project.
Type: business
Answer: 3 per project by default, configurable per project by users (can increase), capped by host memory.

### Q5. Should a version run as a dev server or as a production build?
Context: A dev server starts fast and reloads on new commits; a production build is closer to what goes live but takes a build per commit.
Assumed: Dev server by default, with a per-project switch to build and start; the one full run before merge still checks the real build.
Type: technical
Answer: Dev server by default, with a per-project switch to build and start; the one full run before merge still checks the real build.

### Q6. Who may open the fixed address, and is an 8-hour sign-in short enough?
Context: The address never changes, so access is the only protection; someone removed from a project keeps their cookie until it expires.
Assumed: Signed-in people with access to the project (viewer and above); the cookie lasts 8 hours; no share links for outsiders yet.
Type: business
Answer: Signed-in people with access to the project (viewer and above); the cookie lasts 8 hours; no share links for outsiders yet.

### Q7. What does the dropdown list?
Context: Listing every branch is noisy; only tasks that need a preview are useful, and the live code is a handy comparison.
Assumed: Open tasks that need a preview, newest first, plus "main (live code)" at the top; closed, Live and archived tasks are not listed.
Type: business
Answer: Open tasks that need a preview, newest first, plus "main (live code)" at the top; closed, Live and archived tasks are not listed.

### Q8. When should GitHub stop building previews for a project on the warm host?
Context: Skipping them saves Actions minutes, but if the host is offline the task then has no preview at all.
Assumed: Keep GitHub previews on until the host has served the project reliably for two weeks, then switch them off per project; if the host is offline the task shows "No preview yet" with the reason.
Type: business
Answer: No double building and no two-week trial. A preview is built in exactly one place: if the project's previews run on the warm machine, GitHub does not build them; if no warm machine is available (offline), it falls back to GitHub.

### Q9. How is the shared preview database kept up to date?
Context: After a database task goes Live, the shared copy has the old schema and other versions break; resetting loses everyone's test data.
Assumed: Apply main's migrations to the shared copy automatically after each database task goes Live (ask first if it loses data), and reset it from the seed only with the Reset preview data button.
Type: technical
Answer: Apply main's migrations to the shared copy automatically after each database task goes Live (ask first if it loses data), and reset it from the seed only with the Reset preview data button.

### Q10. Should OpenPocket's own previews move from one Cloud Run service and database per task to the warm host?
Context: CLAUDE.md says each OpenPocket PR gets `viber-preview-<n>` with its own database; the warm host would share `viber_preview` for all but database tasks.
Assumed: Yes, once the warm host works for it; database tasks keep their own `viber_preview_<n>`, and Cloud Run per-task previews stay as the fallback.
Type: business
Answer: Yes, once the warm host works for it; database tasks keep their own viber_preview_<n>, and Cloud Run per-task previews stay as the fallback.

### Q11. May OpenPocket send preview-only secrets to the preview host?
Context: Apps need their preview secrets to run; #480 keeps project secrets on the machine by hand, but its Q6 answer wants machines set up from OpenPocket.
Assumed: Yes, preview-only secrets are sent encrypted and stored encrypted on the machine; prod secrets never are.
Type: technical
Answer: Yes, preview-only secrets are sent encrypted and stored encrypted on the machine; prod secrets never are.

### Q12. Should the task card's "Live preview" button (#513) and "Try the preview" become one link to the fixed address?
Context: Two buttons that both mean "look at it" confuse; the fixed address covers both cases for served projects.
Assumed: Yes, one "Try the preview" link to the fixed address on the task's version; "Live preview" stays only for projects without a preview host.
Type: business
Answer: Yes, merge them into a single "Preview" link on the task card that opens the fixed address on the task's version.

### Q13. May colleagues' machines be preview hosts?
Context: A colleague's machine would run every served version and see the preview secrets.
Assumed: No, only the owner's machines and the cloud host serve previews for now.
Type: business
Answer: Yes. Any machine can be a preview host: no distinction between the owner's machines, colleagues' machines, a Mac mini, GitHub or a cloud machine. A machine is a machine.

### Q14. Do non-web projects (CAD renders, mobile apps) keep their current previews?
Context: The switcher shows web pages; CAD renders and mobile builds are files or simulators, not a page to put in an iframe.
Assumed: Yes, they keep their current preview kinds; the warm host is for web apps only.
Type: business
Answer: Yes, non-web projects keep their current previews (e.g. CAD renders produced directly by the agent, as today); the warm host is for web apps only.

### Q15. If a cloud host is switched on, where should it run?
Context: A cheap provider costs about €15-30 a month; Google Cloud is about $50-100 but keeps one bill and Secret Manager next to OpenPocket.
Assumed: Google Cloud (GCE e2-standard-2) in OpenPocket's region, started only when the owner switches the cloud host on.
Type: business
Answer: Not decided now: the cloud host comes later. (Vercel isn't suitable since it can't keep a warm machine.) Decide the provider when the cloud host is actually built.


## Build status

- #551: rules, tables, agent slots, sealed secrets (tasks 1, 2, 5).
- #552: fixed address routing, sign-in, headers, open log; shared preview data and database-task branches; the switcher page (tasks 3, 4, 6). Left: `main (live code)` in the dropdown, task links and Ready from the host (7), Admin screens (8).

## Note from plan #554 (preview-first feature releases)

A feature branch is one more version on the warm host (`f<number>--<code>`, listed first as "Preview whole feature"); each task branch stays its own version. A preview is still built in one place only. The Features screen shows the chip; it links once the host serves the feature branch. See `docs/features.md`.
