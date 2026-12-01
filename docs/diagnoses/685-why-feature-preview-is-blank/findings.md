# Diagnosis: Why feature preview is blank

- Task: #685
- Title: Why feature preview is blank
- Date: 2026-12-01
- Link: /?task=685

## Summary
The feature preview is blank because the OpenPocket API process inside the preview slot crashes at boot (it refuses to start in single mode without `GITHUB_TOKEN` and a coding engine), while the web server in front of it stays up and is reported as "Ready", so every `/api/me` call fails with a proxy 500. The feature page stays grey because the server hard-codes the feature's preview URL to `null`; the id/number mix-ups and the missing link in the task window are separate, smaller code gaps. I am sure about causes 1, 2 and 3 (read from the machine's own slot logs and the code) and fairly sure about 4.

## Timeline
- 2026-11-30 and earlier: slot logs `656`, `664`, `665`, `670`, `1000000046` (preview machine, `~/.openpocket/preview/<repo>/<version>.log`) all end at `.openpocket/dev.sh: line 9: DATABASE_URL: This version has no database url yet`. OpenPocket's own previews never started on the machine.
- 2026-12-01 00:52 UTC: commit `2c9bae0` (OP #679) removes the `DATABASE_URL` guard from `.openpocket/dev.sh`. From now on `dev.sh` gets further: it starts the API and Vite.
- 2026-12-01 08:46, 09:13 (logs `678`, `673`), 10:29 (`682`), 10:56 (`660`): the API process dies at `modeguard.ts:66` with "OpenPocket will not start in single mode: GITHUB_TOKEN is missing ... No coding engine".
- 2026-12-01 10:56: `ca8ae0a` "Feature #22" and the merge of OP-644 into feature #31 (run 46631569078) go out; feature #31 (release id 56) becomes a listed version, slot `1000000056` = 1e9 + 56.
- 2026-12-01 10:57:07: slot log `1000000056.log` shows the same crash, then two `[vite] http proxy error: /api/me ... connect ECONNREFUSED 127.0.0.1:46056`. That is the two 500s in the owner's console.

## Root cause

### 1. `/api/me` answers 500 on the feature host
Log `1000000056.log` (the feature version's slot, 10:57):

```
Starting the API on 46056
Starting the web app on 44056
  ➜  Local:   http://127.0.0.1:44056/
.../1000000056/apps/api/src/modeguard.ts:66
Error: OpenPocket will not start in single mode:
- GITHUB_TOKEN is missing. ...
- No coding engine: set CLAUDE_OAUTH_TOKEN ..., ANTHROPIC_API_KEY, or DEFAULT_ENGINE=copilot.
    at assertEnv (modeguard.ts:66:23)  at config.ts:19:1
10:57:07 AM [vite] http proxy error: /api/me
Error: connect ECONNREFUSED 127.0.0.1:46056
```

Chain:
- `.openpocket/dev.sh` starts the API (`tsx src/index.ts`) in the background and Vite in the foreground. It exports `OPENPOCKET_ENV=preview`, `ADMIN_PASSWORD`, `MCP_SECRET`, `ENCRYPTION_KEY`, but not `GITHUB_TOKEN` or an engine key.
- `apps/api/src/config.ts:19` calls `assertEnv(instanceMode, process.env)` before it even looks at `OPENPOCKET_ENV`. `modeguard.ts` `envProblems` (single mode) demands `GITHUB_TOKEN` and `engineConfigured` (lines 28 to 30). The preview exemption exists only for `assertHosted` (config.ts:23), not for this check. The API process exits.
- The agent starts a slot with `launchEnv(process.env, env)` (`openpocket-agent.mjs:831`), so only the agent's own environment and the slot's preview secrets are passed. Neither has those two values.
- Vite keeps running, so its port opens. The agent marks a version `warm` as soon as that web port accepts connections (`openpocket-agent.mjs:840`, `portOpen`). It never checks the API. The switcher then shows "Ready" (`openpocket-agent.mjs:144`) and loads the iframe.
- The page calls `/api/me` on start. Vite's proxy cannot reach the dead API port and answers 500. `api.ts:355` throws `Error 500` with no catch, so React renders nothing: blank page. A task preview of OpenPocket itself, started the same way, fails identically (logs `682`, `673`, `678`, `660`).
- If the two settings were supplied, the next failure would be `config.ts:35` `required('DATABASE_URL')`: this repo has no `db/schema.sql` and no `.openpocket/project.json`, so `databaseContract` (`openpocket-agent.mjs:552`) returns `null` and the agent sets no `DATABASE_URL`. `dev.sh` now relies on the agent for it (since `2c9bae0`) but nothing declares the contract in this repo. The seed (`seed.ts`) also needs a database that has the schema (`schema.sql` is applied by the API itself on start, `apps/api/src/schema.sql`), so the contract would need `"schema": null` plus a start-up seed, not `db/schema.sql`.
- Other start failures seen in the same folder: `680.log` ("npx canceled due to missing packages ... vite", `spawn sh ENOENT`, the version's dependencies were not installed) and `1000000047.log` ("Port 44047 is already in use", a stale server from an earlier start was left running).

### Why task previews at `/?task=...` seem to differ
The owner's task link opens the same switcher, but the task has a GitHub preview. `syncHostPreviews` (`previewtasklinkwire.ts:40`) skips features, and for a task whose host slot is not warm it keeps a GitHub preview as Ready (`hostPreview` with `githubUrl`; GitHub run "Preview · OpenPocket #682" succeeded at 10:27). So task previews of OpenPocket work only through GitHub's Cloud Run preview. The machine slot of a task would be just as dead (log `682.log`). The feature has no GitHub preview, so it shows the dead slot.

### Framework level
This affects every project, not only OpenPocket: any app whose `dev.sh` / dev server needs a value the agent does not pass (a database, a token, a required env check at boot) will show a "Ready" bar and a blank app. The two framework gaps are: "warm" means only "the port opens" (no health check), and the agent shows no log tail or reason when the page is up but the app behind it is broken. Failed starts do keep the log as the reason (`#596`), but only when the process exits, and here the foreground Vite never exits.

### 2. Feature preview greyed out "not ready yet"
- The server builds the feature detail in `apps/api/src/featureapi.ts:152` with `previewUrl: null`, a fixed value. Nothing sets it anywhere (search for `previewUrl` in `featureapi.ts`, `releases.ts`, `releaseengine.ts`: only the type at line 54 and this line).
- The web page (`apps/web/src/features.tsx:284`, `295 to 297`) shows the chip, dot and "Open preview" button only when `f.previewUrl` is set; otherwise it prints "Not ready yet. It updates each time a task is approved in."
- Task previews get their link through `syncHostPreviews` (`previewtasklinkwire.ts:40`), which filters out features (`.filter((x) => !x.feature)`). Features have a slot and a switcher entry (`featureversions.ts`, `previewhost.ts:71`) but nobody builds their address with `hostLink`/`switcherUrl` (`previewaddress.ts:44`, `?task=<1e8+number>`), nor ties "Ready" to the slot state.
- What would make it ready: the feature's slot is `warm` on the feature branch head (`preview_slots.release_id`, `head_sha`), and the project is served by an online machine. Because "warm" is wrong today (section 1), fixing only this would turn the button on for a blank page. Fix section 1's health check first.

### 3. Internal ids where people see numbers
- Task: `taskVersions` (`previewslots.ts:49`) sets `number: Number(t.id)` and `ref` separately. The address builder takes `number`: `hostLink({ ..., taskNumber: v.number })` (`previewtasklinkwire.ts:48`), so the link is `?task=682` while the person sees OP-644. The same internal id is used for the address, the dropdown fallback (`#${t.number}` in `previewhost.ts:71`) and the agent's switcher (`nm(v)`, `openpocket-agent.mjs:140`, uses `v.ref` only when the list carries it). CLAUDE.md lists "preview folders and addresses (`t<id>--`)" as still on the global id on purpose, but not the `?task=` of the host link.
- Features: screens use `releases.number` (#31, per project) but `list_features` prints `#${f.id}` (`mcp.ts:1297`, the global release id 56) and every feature tool takes `feature_id` as that id (`mcp.ts:541`, 1316 to 1358). Slots use `1e9 + id` as slot id and `1e8 + number` as address number (`featureversions.ts:9`, `14`), so one feature has three numbers: 56, 31 and 100000031. `featureapi.ts` `FeatureView` carries both `id` and `number`, the web shows `number`, the tools show `id`.
- Same pattern elsewhere: `Machines.tsx:50, 250` use `idRef`, but `RunLog.tsx:75`, `Viewer.tsx:37` ("← Task #{task}") and the notices built from release ids print or link the raw id.

### 4. The task window has no preview link
- `TaskLinks` (`apps/web/src/App.tsx:1409 to 1429`, rendered in the window at line 2046) shows the Preview link only when `task.status.stage === 'Review'` (line 1423: `review && task.previewUrl`). The other preview entries are on the board row (`taskIconLinks`, line 850) and the status action (`App.tsx:574`), not in the window.
- A task in a feature gets the stage word "In feature" (`featureStage` in `taskrules.ts:138`, used at `tasks.ts:116`), and Ready tasks with a preview have stage "Preview", never "Review". So the window prints nothing for them, and the "feature strip" (OP #673, `featureStripRows`) only has the feature title, status and "Runs with", with no link.
- Where it should go: one "Preview" row in the window's links, shown whenever `task.previewUrl` exists, plus the whole-feature preview link on the feature strip for tasks in a feature.

Confidence: confirmed

## Could not confirm
- Whether the machine agent's own environment really has no `GITHUB_TOKEN` or engine key. The log proves the API process did not get them. Check: run `env | grep -c GITHUB_TOKEN` in the agent's launch environment, or read the agent's start script.
- Cloud Run / server logs for the 500: there are none to read. The 500 is created by Vite's proxy on the preview machine, not by the OpenPocket server. The cloud log source was not asked for because `openpocket.config.json` has no project or region, and the request never reaches Cloud Run.
- Why `680` and `1000000047` failed differently (missing packages, stale port): the logs show the symptom only. Check: `ls <version>/node_modules/.bin/vite` in `680` and `lsof -i :44047`.
- Which tasks the owner saw as Ready on GitHub previews: inferred from the successful preview run of #682 and the `hostPreview` rules, not from the task record. Check: `task_details` for OP-644.

## Suggested fixes
1. Preview mode must not need production secrets (size: small, risk: low, kind: workflow): in `config.ts` skip the `GITHUB_TOKEN` and engine checks when `OPENPOCKET_ENV=preview` (or have `dev.sh` export throwaway values), with a test.
2. Declare the preview database for this repo (size: small, risk: low, kind: database): add `.openpocket/project.json` with `database: { schema: null, seed: null }` (API applies `schema.sql` and `seed.ts` on start) so `DATABASE_URL` is set.
3. Make "Ready" mean the app answers (size: medium, risk: low, kind: workflow): in the agent, mark a version warm only after the dev server and its health path (for example `/` or `/api/me`) answer; kill the slot and show the log tail when the app behind the page is broken; clean stale processes and ports.
4. Fill in the feature preview link and Ready state (size: medium, risk: medium, kind: preview): build it in `featureapi.ts` from the feature slot (`hostLink` for `1e8 + number`), show the failed/starting reason instead of "Not ready yet", and sync it like tasks.
5. Use the task code in preview addresses and labels (size: medium, risk: medium, kind: preview): `?task=OP-644` (resolved by `parseTaskRef`) in `hostLink`, the switcher and agent, keeping `t<id>--` hostnames; update the claim in CLAUDE.md.
6. One feature number for people and tools (size: medium, risk: medium, kind: review): `list_features` and the feature tools show and accept `#number` (with project) like task refs, and `feature_id` stays accepted as the machine id.
7. Show the preview link in the task window (size: small, risk: low, kind: preview): `TaskLinks` shows Preview for any task with `previewUrl`, and the feature strip links the whole-feature preview.
8. Add a test that boots the API with only the variables `dev.sh` sets (size: small, risk: low, kind: workflow): so this crash cannot return unnoticed.

Order: 1 and 2 (unblock the previews), 3 (so it cannot lie again), 4, 7, then 5 and 6.

## Ruled out
- The OpenPocket server on Cloud Run (`/api/me` in `routes/admin.ts:195`): it never throws, it catches profile and scope errors and returns 200 with `signedIn` or `needsSetup`. The 500 is not from there.
- Session or user missing on the preview host: `sessionUserId` null only gives `signedIn: false`, and the preview-open token flow (`previewaddress.ts`) is not involved in the failure.
- Cloudflare tunnel, DNS or hostname parsing of `f<n>--<label>` (`parseHost`, `previewaddress.ts:38`): the request reached the right slot and Vite (`1000000056`, port 44056), which proves routing works.
- Database or schema errors: the API died before it read `DATABASE_URL`.
- Feature 56 vs 31 being a data bug: both are correct values of different columns (`releases.id` and `releases.number`); the mix-up is in what each screen or tool prints.
