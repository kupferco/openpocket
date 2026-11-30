# Plan: Preview domain and dev server

- Task: #590
- Title: Preview domain and dev server
- Date: 2026-11-28
- Link: https://<your-instance>/?task=590

Investigation only. No code, setting or repo variable was changed. Everything below is read from the code, the docs, the agent log and the files on the Mac. A guess is marked ASSUMED.

## Short answer

1. **No link because the server has no preview domain.** The server needs one setting, `TUNNEL_DOMAIN`, plus three Cloudflare settings. None of the four can be set today in a way that survives a deploy: the deploy script replaces all settings each time and does not know these four.
2. **The dev server stopped because OpenPocket has no real "dev server" command at the top level.** The agent fell back to `npm run start`, which needs a build and a database that the preview folder does not have. It most likely exited at once. Fairly sure, not certain: the agent throws away the program's output, so the real error was never recorded.
3. **A preview can get stuck with no link.** With the tick on, the domain missing and the machine online, OpenPocket tells GitHub to build no preview, and builds no link itself. This is a real gap in the code. Today it did not happen to OpenPocket, because the variable is not set on the OpenPocket repo.
4. **A small end-to-end test is possible once the domain exists.** Owner steps are listed in section 4, and one of them is a change to the deploy script that a task must make first.

## 1. What is missing for a machine-built preview to get a link

### What the screen text means
The text "No link yet. The server needs a preview domain first." (`apps/web/src/Machines.tsx`) shows when the server's list of addresses has no entry for the project. That list is built in `apps/api/src/machines.ts` (`addressesOf`) and is empty when the server setting `TUNNEL_DOMAIN` is empty. So this server has no `TUNNEL_DOMAIN`. (ASSUMED: the screen was the production server, `the instance host`, which is the link in this task.)

### The preview domain: what provides it
- Setting: environment variable **`TUNNEL_DOMAIN`** on the OpenPocket server. Read once in `apps/api/src/config.ts` (`config.cloudflare.domain`), a leading dot is removed.
- Format: a bare domain name such as `previews.example.com` or `example-previews.dev`. No `https://`, no slash, no `*.`.
- It must be a domain **in the owner's Cloudflare account**, with DNS managed by Cloudflare. `.env.example` says to use a domain of its own, not OpenPocket's, so that cookies and sign-ins of previews cannot touch OpenPocket.
- Names it produces: `<project code>.<domain>` (the fixed address and switcher, for OpenPocket probably `vib.<domain>`; the code comes from `projects.code`, made unique if two orgs share one) and `t<task>--<project code>.<domain>` for one version (`previewaddress.ts`). Only one level below the domain, so Cloudflare's free certificate covers all of them.

### The three other settings (all four are needed for the tunnel part)
`tunnelsConfigured()` in `apps/api/src/tunnels.ts` is true only when all of these are set:
- `CLOUDFLARE_API_TOKEN` with permissions "Account > Cloudflare Tunnel > Edit" and "Zone > DNS > Edit" (from `.env.example`).
- `CLOUDFLARE_ACCOUNT_ID`.
- `CLOUDFLARE_ZONE_ID` (the zone of the preview domain).
- `TUNNEL_DOMAIN`.

Note: the Machines page link only needs `TUNNEL_DOMAIN`. A working tunnel needs all four. Setting only the domain would show a link that does not open.

### What OpenPocket then does by itself (already built, plans 475 and #513)
- On a heartbeat from a machine with "The app" ticked, `ensureTunnel` creates one named Cloudflare tunnel for the machine through the Cloudflare API, plus a DNS name `m<id>-<random>.<domain>`, and gives the agent only the tunnel's run token.
- `ensurePreviewRoutes` (task #552) replaces the tunnel's rule with one wildcard `*.<domain>` and adds one DNS name per served project and per listed version. Nothing is typed in the Cloudflare dashboard.
- The owner does not have to make the tunnel, install `cloudflared` or create DNS names. The Mac's agent downloads `cloudflared` itself and, when it is given a named tunnel, starts it with `tunnel run --token` (`openpocket-agent.mjs`, around line 759). Agent 1.6.0 does this; it is already running on the Mac.
- Fact from the Mac: a `cloudflared` process has run since 11:40 today with `--url http://127.0.0.1:47821` and **no token**. That is the temporary "quick tunnel" the agent uses when the server gives no named tunnel. It confirms the server has no complete Cloudflare settings today. It also shows a quick tunnel cannot give a fixed address, which the preview host needs (plan 475 says so too).
- Sign-in on the preview address is also built: a 10-minute signed link, then an 8-hour cookie on the whole domain.

### What is built and what is not
Built: the pure rules and tables (task 1 of 475, #551), agent slots and sealed secrets (2 and 5, #551), the wildcard tunnel, sign-in, headers, the switcher and shared data (3, 4, 6, #552), task links, Ready from the host, the Machines screen and the repo variable (7, 8, 9, #553), fast mode, offline prompt and feature versions (#557), the Features screens (#558).

Not built, and relevant here:
- **Nothing sets the four settings on the server.** `scripts/deploy.sh` runs `gcloud run deploy ... --set-env-vars "$ENVS"`. `--set-env-vars` replaces every setting each deploy, and `$ENVS` contains only `OPENPOCKET_ENV`, `OPENPOCKET_REPO`, `SKETCH_BUCKET`, `PUBLIC_URL` and a few more. No `CLOUDFLARE_*` or `TUNNEL_DOMAIN`, and no secret for the API token (`--set-secrets` has the same replace behaviour). ASSUMED: a value typed into the Cloud Run console by hand would be wiped by the next deploy, which happens on every push to main. I did not test this (Cloud Run cannot be read from here).
- **The dev server command for projects like OpenPocket** (section 2). 475's "dev server" decision (Q5) works for apps that have a `dev` script; OpenPocket is not one.
- **The "main (live code)" entry** in the switcher, web screens and MCP tools for reset and the open log, a notification for a pending migration (listed as "Not yet" in `CLAUDE.md`).
- **The cloud VM host** (475 task 10): not started.
- Nothing warns the owner when "Serves previews" is ticked but the domain is missing, except the small grey line.

### Conflict with an earlier owner answer
Plan 475 Q3 was answered: "No domain purchase for now. Use free temporary addresses (e.g. Cloudflare quick tunnel trycloudflare.com addresses ...). Proper domain later." The built code (#552) cannot use temporary addresses: it needs a real domain. The owner's request in this task ("opened through a Cloudflare tunnel") now needs the domain. Raised as Q1. Also plan 480 Q12 answered "No tunnels for now"; 475 Q1 asked whether 475 replaces that, and the code was built after it, so I treat it as replaced. ASSUMED, see Q1.

## 2. Why the dev server stopped

### Which task it was
The screen read "#550". `slotView` in `machines.ts` shows the task's **own project number** (`COALESCE(project_number, id)`), while the link and the agent use the task's id. On the Mac there is exactly one preview folder, `~/.openpocket/preview/<owner>__<repo>/585`, named by the task id. So the failed entry is task **585**, "Taskless PR rows and labels", and "#550" is its number inside OpenPocket. ASSUMED that 585's project number is 550; I could not read the database. Task 550 ("Cloud preview host", old, closed) is not involved: no folder or log line exists for it.

### What happened, in order (from the agent log, the run log and file dates)
- 14:45 job 170 (a follow-up round of 585) started; the branch head was `9ce0866`.
- 14:49:06 the preview folder for 585 was created at head `9ce0866` (the host started the version while the round was still running). Dependencies were installed (`node_modules` is there).
- 14:49:25 the round pushed a new commit `f74fcca`; the run ended at 14:49:33.
- The folder has **no `apps/api/dist`, no `apps/web/dist` and no `.env`**.

### The cause I think is right
`devCommand()` in the agent looks for a `dev` script, then a `start` script, in the **top-level** `package.json`. OpenPocket's top level has no `dev`, only `"start": "npm run start -w @openpocket/api"`, which runs `node dist/index.js`. The folder was never built, so that file does not exist and `node` exits at once. The agent sees the program end and writes "The dev server stopped." (`openpocket-agent.mjs`, the `exit` handler near line 565). Even with a build, OpenPocket's server would also need a database address and other settings to start, and the web page only works after `npm run build`. The real OpenPocket dev setup is two commands (`npm run api` and `npm run web`), which the agent does not know about.

How sure: **fairly sure (about 80%)**. Facts: no `dev` script at the top, start needs `dist`, no `dist` in the folder, only one failed start recorded. Not a fact: the program's own error message. The agent starts it with its output thrown away, so no log holds it. To make it a fact, a task could keep that output in a file.

### The other possibilities, and why I rank them lower
- **A new round replaced the old dev server.** Unlikely. When the agent replaces a server on purpose (new commit with a changed lockfile, a database-address change, a stop) it first clears the slot's process, so the "stopped" message is not written. The new commit `f74fcca` arrived after the failure and, with no lockfile change, would not restart anything.
- **A crash later.** Possible in general, but the folder shows it never got a build, so it never ran well enough to crash.
- **The tick being on with no domain.** Not the cause of the exit. The domain only decides whether there is a link; the agent starts versions whichever the case. It does explain why the server still got started when no one could open it.
- **The two-hour idle stop.** Not used here: it sets "Stopped", not "Failed".

### Side effect
A failed version is retried about every two minutes (`RETRY_MS`), so the Mac will keep starting `npm run start` for 585 and any other OpenPocket task while OpenPocket stays ticked. That is why "Build previews" off for OpenPocket is the right state for now.

## 3. What `OPENPOCKET_PREVIEW_HOST` does, and can it strand a preview

### What it does today
- A repo variable on each app's GitHub repo, `1` or `0`. In `.github/workflows/deploy.yml` and `templates/deploy-cloudrun.yml` the `visual` job reads it: when set and not `0`/`false`, **GitHub builds no preview** for that repo. Otherwise task 534's rules apply as before.
- OpenPocket writes it (`previewtasklinkwire.ts`): every minute (`syncPreviewHostVariables`) and at onboarding / re-sync. Value `1` when a machine ticked for the project is **online**; `0` when not served, or offline (in fast mode it stays `1` while offline until someone picks "Use GitHub now", `fastHostVariable`). It is never written for a project that was never served. Only on the production server; test copies write nothing.
- "Online" means the agent's tunnel reports up and a heartbeat in the last 3 minutes (`hostOnline`). **It does not check that the preview domain exists, that the project has an address, or that any version is running.**

### Can it leave a preview stuck on the machine with no link? Yes.
Chain, all from the code:
1. "Serves previews" is on, OpenPocket is ticked, the machine is online (the quick tunnel counts as "up").
2. The server has no `TUNNEL_DOMAIN`. `syncHostPreviews` ends at its first line (`if (!domain ...) return 0`), so **no task ever gets a host link**.
3. The sweep still sets the variable to `1`, so **GitHub builds no preview**.
4. The task shows "No preview yet" with no way out, until the tick is removed or the machine goes offline (then `0` and the GitHub preview is asked for).

Second way: the domain exists, but the version's dev server cannot start (this task's 585). The slot is "failed", no host link, and the variable is `1`, so GitHub builds nothing either. The link only appears when a slot is warm; nothing falls back to GitHub because the machine is still "online". Plan 475 Q8 asked for "falls back to GitHub if no warm machine is available", and the code reads that as "machine offline", not "version failed to start".

### What the variable is today for OpenPocket
Read with `gh variable list -R <owner>/<repo>` (read only): the variable **is not set** (the repo has only `GCP_*`, `OPENPOCKET_REPO` and `OPENPOCKET_STAGING_SYNC`). So GitHub is building OpenPocket previews as normal, which matches what the owner sees. Why it was never written is not clear from here: either the sweep did not reach OpenPocket, the token lacked permission to write variables (the error would be in the server log, which I cannot read), or it ran with an older build. Needs: the production server log for `preview host variable of project`. The database value `projects.preview_host_var` also cannot be read from here.

### How to avoid it
- Now: keep "Build previews" off for OpenPocket (already done). Do not tick a project whose dev server has not been tried by hand.
- In code (suggested tasks 2 and 3): only write `1` when the project has an address (domain set) **and** at least one warm version, or better, per task: a task whose version failed or is not warm within about a minute asks GitHub for a preview (the existing `rerunPreview` path used by `dropHostLinks`). And the Machines page should say plainly "Previews are not built here until the preview domain is set" and refuse to turn the variable on without the domain.
- Switching off is safe: unticking or going offline sets `0` within a minute and asks GitHub for the preview.

## 4. A tiny end-to-end test once the domain exists

### What the test is
One design-type task on a small project whose dev server starts with one command (ASSUMED a project with a `dev` script, for example the bakery seed app, or a throwaway repo; not OpenPocket until suggested task 3 is done):
1. The tick for that project is on, Mac online, address shown on the Machines page.
2. Start a small visual task. Expected: the agent starts a version in `~/.openpocket/preview/<repo>/<task>`, the slot goes "Ready", the task shows the address `t<number>--<code>.<domain>`, and the GitHub run builds no preview.
3. Open the address on a phone, not on the Mac's network (Wi-Fi off). Expected: one sign-in through OpenPocket, then the app in the iframe; opens are listed in the open log.
4. Send a one-line follow-up. Expected: the page changes without a rebuild.
5. Turn the Mac's agent off (or the Wi-Fi). Expected: within about 3 minutes the variable goes `0` and GitHub builds the preview (or, in fast mode, the card asks "Use GitHub now / Wait").
6. Turn it back on and untick the project. Expected: variable `0`, no host link left.

### Owner-only steps
1. In Cloudflare, make sure the domain for previews is in your account (buy or add one; DNS by Cloudflare).
2. Create an API token with "Account > Cloudflare Tunnel > Edit" and "Zone > DNS > Edit", limited to that account and zone.
3. Copy the account id and the zone id (the domain's Overview page, right column).
4. Put the four values on the production server in a way a deploy keeps: the API token as a new secret in Secret Manager, the other three as plain values. This needs suggested task 1 first (the deploy script change); until then there is nowhere durable to put them. If done by hand first, a deploy would remove them.
5. Deploy (a normal merge to main).
6. Open Admin, Machines: the OpenPocket line should show a link instead of "No link yet". Cloudflare's dashboard should show the tunnel and DNS names appear by themselves; do not create any by hand.
7. Tick the test project only (not OpenPocket or any real project) and run the test above.

## Overlaps with other plans
- **475 (rethink how previews work)**: this plan finishes what 475 phases 3 to 6 need on the server side (domain settings) and finds two gaps in 475's Q5 and Q8 (dev server for projects without `dev`; fallback when a version fails). Q3's answer (no domain) conflicts with the code: Q1 below.
- **554 (preview-first feature releases)** and **docs/fast-mode.md (#557)**: fast mode only works for a project the host serves; the offline prompt covers "machine offline", not "version failed". Noted in Q3 below.
- **480 (runner machine registry)** Q12 "no tunnels" and Q13: treated as replaced by 475 Q1. I checked the other open plan branches by name; none other covers the tunnel or the preview domain.

## Suggested next step order
See "Suggested tasks" at the end.

## Open questions
### Q1. Do you now want a real preview domain, even though plan 475 Q3 said "no domain purchase for now"?
Context: The built code needs a real domain for the fixed address; the quick, free addresses cannot work with it. Without a domain, fast mode cannot work for any project.
Assumed: Yes, one cheap domain on your Cloudflare account, used only for previews, and plan 475 Q3 and 480 Q12 are replaced.
Type: business
Answer: Yes. One cheap domain on the owner's Cloudflare account, used for previews; plan 475 Q3 and 480 Q12 are replaced.

### Q2. Which domain name should be the preview domain?
Context: It will show in every preview link, and must be in your Cloudflare account. Previews of all projects share it.
Assumed: A new short domain used only for previews, not openpocket's own domain and not a subdomain of a production app.
Type: business
Answer: openpocket.cloud, bought 28 Nov 2026 and added to Cloudflare (Free plan); nameservers switched at the registrar, waiting for Cloudflare to activate it.

### Q3. If a version fails to start on the Mac, should GitHub build that task's preview automatically?
Context: Today only "machine offline" falls back to GitHub. A failed dev server leaves the task with no preview at all (section 3). In fast mode you decided nothing is silently moved to GitHub, but this would be a failure, not a choice.
Assumed: Yes, after one minute of failing, the task asks GitHub for a preview and says why on the card; the machine keeps trying in the background.
Type: business
Answer: No automatic fallback. If a version fails to start on the Mac, show a warning (a modal) explaining why and offering options, including "Build the preview on GitHub instead"; the owner chooses. Nothing moves to GitHub without a yes.

### Q4. How should OpenPocket start its preview server?
Context: OpenPocket needs both the API and the web app, a database and settings to run. The agent only knows one command. Options: (a) a small script in the OpenPocket repo that the agent runs (`.openpocket/dev.sh` style); (b) OpenPocket keeps GitHub previews and is never served by the Mac; (c) the first test uses another project.
Assumed: (c) now, then (a) later, because OpenPocket's own preview already works on GitHub and needs its own database per preview.
Type: technical
Answer: (a) A small start script in the OpenPocket repo that the agent runs. The Mac is a warm, fully installed machine, so the preview is simply the task's code running there; OpenPocket itself should be served from the Mac too, not kept on GitHub previews.

### Q5. May the agent keep the dev server's output in a log file on the Mac?
Context: Today the output is thrown away, so a failed start cannot be explained (this investigation could only infer the cause). The file would sit on the Mac, last 100 KB per version, and be shown as the reason on the Machines page. It may contain secrets printed by an app.
Assumed: Yes, last 100 KB, kept 7 days, shown only to people who can manage machines.
Type: technical
Answer: Yes, keep the dev server's output in a log file on the Mac, outside the project, in the agent's own OpenPocket folder (home folder) beside the preview versions: last 100 KB per version, kept 7 days, shown as the reason on the Machines page, only to people who can manage machines. Please state the exact path in the plan.

### Q6. Should the Cloudflare settings be set in the deploy script, with the token as a secret?
Context: The deploy script replaces all server settings each time, so values added by hand would vanish. The safe way is to read them from Secret Manager and the workflow variables like the other settings.
Assumed: Yes: the API token as a Secret Manager secret `<prefix>-cloudflare-api-token`, the account id, zone id and domain as plain values, production only.
Type: technical
Answer: Yes: API token as Secret Manager secret <prefix>-cloudflare-api-token; account id, zone id and domain (openpocket.cloud) as plain values; production only.

### Q7. Why was the variable never written on the OpenPocket repo, and may I look at the server log?
Context: `OPENPOCKET_PREVIEW_HOST` is not set on <owner>/<repo>, although OpenPocket was ticked. I cannot read the production server log or database from here, so the reason is unknown (section 3).
Assumed: You or a later task read the Cloud Run log for "preview host variable of project"; no change needed now.
Type: technical
Answer: Accepted as assumed: no change needed now; the owner or a later task reads the Cloud Run log for "preview host variable of project".

## Suggested tasks
1. Preview settings in the deploy: `scripts/deploy.sh` passes `TUNNEL_DOMAIN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID` (plain) and the API token (secret) for production only, and the setup guide in `docs/machines.md` lists the owner steps. A deploy-config change, so no visual part.
2. Host fallback when a version fails: write the repo variable `1` only for a project with an address, ask GitHub for a preview when a version stays failed for a minute, and keep the dev server's output in a file with the failure reason (after 1 is not needed; do after Q3 and Q5 are answered).
3. Dev command for apps without a `dev` script: let a project say how its preview starts (a file in the repo or a project setting), and show the reason when a start fails; use it for OpenPocket (answer Q4 first) (after 2).
4. Machines page honesty: say plainly when the domain is missing or no version is warm, and show the failed reason and a "Try again" for each version (visual, after 2).
5. End-to-end check of fast mode on one test project with the owner's steps in section 4 (after 1 and 2).
