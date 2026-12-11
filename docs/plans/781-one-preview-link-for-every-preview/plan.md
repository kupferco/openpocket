# Plan: One preview link for every preview

- Task: OP-743
- Title: One preview link for every preview
- Date: 2026-12-08
- Link: /?task=OP-743

Planning only. Nothing in code, workflows, the deploy script or Cloudflare changes in this task.

## Goal

One stable address per task and per feature. The person holding the link cannot tell whether the preview runs on a machine or in the cloud, and moving it
between the two (the preview toggle, OP-725 and OP-729, `previewplace.ts`) never changes the link. It works for every project, not only OpenPocket.

## What exists today

- **Machine preview.** `previewaddress.ts` names `<code>.<TUNNEL_DOMAIN>` (the switcher) and `t<n>--<code>.` / `f<n>--<code>.` (one version, its own origin). `tunnels.ts`
  `ensurePreviewRoutes` creates one proxied DNS name and one `*.` tunnel ingress per machine through the Cloudflare API. The agent proxy routes by Host, checks a signed
  10-minute link, swaps it for the 8-hour `op_preview` cookie on the whole domain and never forwards that cookie to the app.
- **Cloud preview (OpenPocket's own, and any app on the Cloud Run template).** `deploy.yml` job `preview` runs `scripts/deploy.sh` with `OPENPOCKET_ENV=preview`: service
  `viber-preview-<n>`, its own database, a `.run.app` address that the workflow reports to `/hooks/preview` and the server stores as the task's preview URL.
  `previewplace.ts` decides `where` (`machine` or `cloud`); `cloudStep` creates or deletes the service on a switch. The `run.app` address differs per service and dies with it.
- **The app** is at its own `app.` name on the same domain, reached through a Cloudflare Worker that forwards to the Cloud Run address (Cloud Run domain mappings are not
  available in europe-west2). `docs/hosted-deployment.md` still says "domain mapping, DNS only" for that row: it is out of date and should be corrected by the task that builds this (see Q7).
- Other kinds exist for other projects (`preview_kind`: `firebase`, `static`, Vercel). They report a URL the same way.

So a link today is one of two shapes, and a toggle changes it. The cause is that the link is the target's own address. The fix is to make the link ours and the target a lookup.

## The mechanism: one address, a route table behind it

**Rule.** The preview link of a version is always `t<project number>--<code>.<domain>` (task) or `f<n>--<code>.<domain>` (feature), exactly the machine shape that exists now.
Behind it, OpenPocket keeps one **route** per version: `host -> target`, where the target is a `machine` (machine id) or a `url` (any https origin: a Cloud Run service,
a Vercel or Firebase preview). A preview toggle rewrites one row. Nothing else knows where a preview runs.

This is the "treat special cases like the others" rule: the machine is just one kind of target.

### Where the routing happens (the real choice)

| Option | How | For | Against |
|---|---|---|---|
| A. Cloudflare Worker keyed on host (recommended) | One Worker on `*.<domain>/*`. For a request it looks up the route (asks the app, cached 30 s), checks the preview cookie, then `fetch`es the target and streams the answer. A more specific route keeps `app.` on its own Worker. | Cheap, no load on the app, the same Worker mechanism already used for the app, WebSockets pass through (hot reload). | Free plan request cap (below); a second moving part to deploy; same-zone subrequests to a tunnel name must be proven in a spike. |
| B. The app proxies previews | Wildcard DNS to the app, the app reads Host and pipes. | No new parts. | Every preview asset goes through the one Cloud Run service (CPU, instances, 60 min request limit, WebSockets cost). Previews could starve the app. Rejected. |
| C. A tunnel to the cloud service too | `cloudflared` in front of each Cloud Run service. | Same path as machines. | A process per service, breaks scale to zero. Rejected. |

Recommendation: **A, one mechanism.** The route lookup and every name rule stay in the central rules files (`previewaddress.ts` for names, `previewplace.ts` for where a version runs,
plus one new pure file `previewroute.ts` for "host -> target"). The Worker is only a thin shell that calls them through one endpoint (`GET /preview-route?host=`, signed with a shared secret), so there is no logic copy in the Worker.

How a request goes:
1. Browser opens `t12--op.<domain>`. Worker asks for the route (cached).
2. No `op_preview` cookie: redirect to `/api/projects/:id/preview-open` (today's flow), which signs the 10-minute token and sends the browser back; the Worker swaps it for the cookie.
   The token and cookie are today signed with `ENCRYPTION_KEY`; the Worker verifies with a derived key (one secret, not the master key).
3. Target `machine`: Worker fetches the machine's stable tunnel name with the original path. Target `url`: Worker fetches that origin and sets `Host` to it.
4. Worker adds the existing safety headers (`noindex`, `frame-ancestors` for OpenPocket and the switcher, drops the app's `X-Frame-Options`) and removes `op_preview` from what it forwards.

### Cookies, sign-in and the one-tap test login

- **`op_preview`** stays the only access cookie, on the whole domain, set by the Worker, never forwarded, never read by the app (`domain.test.ts` keeps guarding that). Cloud previews now get the same gate machine previews have; today a `run.app` address is public to anyone with the link.
- **The preview app's own cookies** (its session) have no `Domain`, so the browser keeps them host-only on `t12--op.<domain>`: one origin per version, as now. They do not leak between versions or into `app.` (that name is a different host).
  A cloud app that sets `Domain=` explicitly would be refused by the browser for a mismatching host; the Worker rewrites `Domain` to the version host (one small rule, tested).
- **Absolute URLs.** A cloud preview that builds links from its own address (OAuth redirect, emails) must be told its public address. `deploy.sh` already passes env to the service; it will pass `PUBLIC_URL=<fixed address>` for previews. The address is known before the service exists because it comes from the names, not from Cloud Run.
- **One-tap test login** (`previewlogin.ts`) is decided inside the preview app by `APP_ENV=preview` and `PREVIEW_TEST_PASSWORD`; it never depends on the URL. So it works the same on both targets, and the workflow's "test login works" check keeps calling the service directly (the `run.app` address stays an internal, never user-facing, value). No change to the rules in CLAUDE.md.
- **Redirects.** `Location` headers pointing at the target origin are rewritten to the fixed host.

### What the address looks like

Keep the existing names: `<code>.<domain>` (switcher), `t<n>--<code>.<domain>`, `f<n>--<code>.<domain>`. No new names, no new domain. The only new part is that the same name now also exists
for cloud previews. The switcher page (a dropdown of versions) is today served by the agent; with a cloud target there may be no agent, so it must be served by the Worker or the app for every project
(Q4). Reserved labels (`app`, `www`, `api`, ...) already exist, so no new collision.

DNS: today one proxied record per address. With the Worker, one wildcard proxied record plus the Worker route is enough, and no record is created per version.

### Switching machine and cloud

The toggle changes `previewPlace` as now. The only new step is `routeFor(version)` writing the row: `machine` or the cloud URL once the service is Ready. While the new target is starting
the route keeps the old target (no gap) or, if there is none, the Worker answers a small "starting, about 40 seconds" page with automatic retry (same text the switcher uses). The workflow's report of a `run.app` URL
no longer replaces the task's link: it fills the route target, and the task's link is computed from the names. Delete the service: delete the cloud target, route falls back or shows "not running".

## Links already issued

- Machine links already have this shape: unchanged.
- `?task=OP-12` links and the preview switcher link are unchanged (they are names).
- Stored `run.app` previews: keep working until their service is deleted (on PR close). Stored URLs are rewritten to the fixed address by a one-time migration for open tasks;
  the old `run.app` address keeps answering for as long as its service lives, so a link someone already pasted does not break before the PR ends. After that, an old link is dead, as it is today.
- A hand-made link to a machine tunnel name never was supported: not kept.

## What is deleted or simplified

- Per-address DNS records and per-address tunnel ingress (`ensurePreviewRoutes` per version): one wildcard and one Worker; per machine only a stable internal name stays.
- The two ways a task gets a preview link (`syncHostPreviews` writing the fixed address, and `/hooks/preview` writing a reported URL; `previewReady`, `withPreviewPath`, `dropHostLinks`, the `OPENPOCKET_PREVIEW_HOST` fall-back that swaps links when a machine goes offline): the link is one computed value; only the route target changes.
- "Show it in the cloud instead" no longer changes the link, so the notices and `link_rev` bumps for a toggle go away. A `v=<rev>` cache-bust stays for new builds.
- The separate login path for cloud previews (the public `run.app` is no longer user-facing). The service can later be made non-public (ingress internal plus Worker secret header) if wanted (Q6).
- Not removed: `previewplace.ts` choice, `cloudStep`, `branchDeploys`: they decide where it runs, not what the link is.

## Cost and limits

- **Workers free plan: 100,000 requests a day and 10 ms CPU per request** (plus 1,000 subrequests). The app already goes through a Worker, so the cap is shared. A page of a dev-server preview can be 50 to 300
  requests (unbundled modules, images, hot reload socket), a built page 10 to 40. Roughly 300 to 1,500 full page loads a day on the free plan before the cap, and past it requests fail. Proxying is streaming and needs almost no CPU.
  The paid plan (about 5 dollars a month, 10 million requests) is the realistic setting once several people use previews; the plan should be told this up front (Q3). The Worker can reduce load by letting static assets with a hashed name be cached at Cloudflare.
- **Cloud Run:** no change in the number of services; scale to zero stays. Egress is the same bytes, now also through Cloudflare. No extra Cloud Run cost; the Worker adds none.
- **Cloudflare:** DNS wildcard and Workers routes are free. No Cloudflare Tunnel cost change.
- **Limits to test in the spike:** WebSocket through a Worker for hot reload (supported, each connection one request), long requests, a Worker fetching a same-zone proxied tunnel name, response sizes, and `Set-Cookie` multiples.
- Per-user preview-slot limits (OP-727) are unaffected; the route table is small (one row per version).

## Overlaps with other plans

- **OP-475 (rethink previews):** this extends it. Its Q12 asked whether the card's "Live preview" and "Try the preview" become one link to the fixed address; this plan makes that link the same for cloud. Its Q10 (move OpenPocket's own previews to the warm host) becomes a toggle instead of a migration. See Q2.
- **OP-590 (preview domain):** uses `TUNNEL_DOMAIN` as the one domain, as here.
- **OP-690 (one instance on openpocket.cloud):** same zone and the `app.` Worker. Host-only app cookies and reserved codes stay. See Q7.
- **OP-675 (preview database):** untouched; databases stay per version regardless of the link.
- **OP-554 and OP-557 (feature versions):** `f<n>--<code>` is used as is. Feature previews in the cloud become a route target too.

## Suggested tasks

1. Preview route rules: pure `previewroute.ts` (host to target, name rules reuse `previewaddress.ts`), the `preview_routes` table and tests; the link is computed from names, not from a reported URL.
2. Route lookup endpoint and token verification: `GET /preview-route`, derived signing key, cache headers (after 1).
3. Preview Worker and DNS wildcard: one Worker, wildcard record, `app.` route kept, deployment script and docs, with a spike test of tunnel names, WebSocket and cookies (after 2). Workflow/deploy config only.
4. Machine target through the Worker: agent and tunnel stable name per machine, remove the per-address DNS and ingress (after 3).
5. Cloud target: `/hooks/preview` fills the route target, `deploy.sh` passes the public address as `PUBLIC_URL` for previews, toggle rewrites the route, one-time rewrite of open tasks' stored links (after 3). Workflow/deploy config only.
6. Delete the second link path: `syncHostPreviews` link writing, `dropHostLinks`, fall-back variable use, toggle notices (after 4 and 5).
7. One link in the UI: task card, feature page and switcher use the computed link; the starting/not running page; Machines page wording (after 6). Visual only.
8. Correct `docs/hosted-deployment.md` and `docs/machines.md` for the Worker (after 3).

## Open questions
### Q1. Is a Cloudflare Worker keyed on the preview name the one routing mechanism?
Context: Options are the Worker, the app proxying previews, or a tunnel per cloud service. Only the Worker keeps previews away from the app's instances and scale to zero.
Assumed: Yes, one Worker on the wildcard, with the app's own Worker kept more specific.
Type: technical
Answer: Yes, one Worker on the wildcard, with the app's own Worker kept more specific. Owner's requirement: the Worker is deployed once and never redeployed to change where a preview goes. It only looks up the route (cached 30 s) from the route table in the database; switching a preview between machine and cloud is a database write, not a deploy.

### Q2. Should this replace the parts of OP-475 that keep GitHub-built and machine previews as two different kinds of link?
Context: OP-475 Q12 asked about one link for the card's two buttons and kept cloud previews separate; this plan makes cloud a route target as well.
Assumed: Yes, this plan supersedes that part of OP-475.
Type: business
Answer: Yes, this plan supersedes that part of OP-475.

### Q3. May we pay for the Workers paid plan when the free cap (100,000 requests a day, shared with the app) gets close?
Context: A dev-server preview page can use 50 to 300 requests. About 5 dollars a month lifts the cap to 10 million.
Assumed: Start on free, switch to paid when daily requests pass 60 percent of the cap (an alert, not an automatic purchase).
Type: business
Answer: Start on free, switch to paid when daily requests pass 60 percent of the cap (an alert, not an automatic purchase).

### Q4. Where does the switcher page (the dropdown of versions) live when a project has only cloud previews?
Context: Today the agent serves it, so there is none without a machine.
Assumed: The Worker serves one switcher for every project, from the route table.
Type: technical
Answer: Yes, the Worker serves one switcher for every project, from the route table. Owner's points: the switcher must not depend on either target; it works the same for a machine preview and a cloud preview; and its list of versions comes from the database, never from a deploy.

### Q5. Do other hosts (Vercel, Firebase) behind the same address count, or only Cloud Run and machines at first?
Context: The route target is any https origin, but Vercel deployment protection and Firebase channel rules may need their own care.
Assumed: Cloud Run and machines first; other kinds keep their own link until a later task.
Type: business
Answer: Build the targets the onboarding offers: machines, Cloud Run and Vercel (Vercel is the only hosting option in onboarding today). No Firebase now. Rule: a hosting provider becomes a preview route target automatically, in the framework, at the moment it becomes an option in onboarding; no manual adding of hosts or routes. Vercel deployment protection needs its own care in the plan.

### Q6. Should cloud preview services stop being public and accept only the Worker?
Context: Today a run.app address opens for anyone with the link; behind the Worker it can require a secret header. It costs a small deploy change and the preview check in the workflow then needs the header too.
Assumed: Not in this plan; the gate at the address is enough for now.
Type: technical
Answer: Not in this plan; the gate at the preview address is enough for now. Roadmap item for later: preview access management. Previews are private by default, with a per-project setting and a way to make a preview public (for example to share before going live).

### Q7. Which description of the app's address is right: the Worker or a Cloud Run domain mapping?
Context: The hosted deployment doc says domain mapping, but the app is reached through a Worker because mappings are not available in the region. The preview Worker must not clash with it.
Assumed: The Worker is right; the doc is corrected in task 8.
Type: technical
Answer: The Worker is right; the doc is corrected in task 8.

### Q8. How long should an old cloud address keep answering after the link moves?
Context: Pasted run.app links die when the service is deleted at PR close; the Worker cannot keep them alive.
Assumed: No extra time; they work as long as the service exists.
Type: business
Answer: No extra time; they work as long as the service exists.
