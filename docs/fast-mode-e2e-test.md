# Fast mode end-to-end check (OP #599)

Part 5 of plan #590. It needs the owner's Mac, the Cloudflare account and a real GitHub repo, so a coding session cannot run it. This is the script to run by hand, and a place to write down what happened. Nothing here changes code.

## Before you start

1. Domain `openpocket.cloud` is active in Cloudflare (Free plan, nameservers switched). Cloudflare shows it as Active.
2. Secret Manager has the Cloudflare API token secret (`<servicePrefix>-cloudflare-api-token`) (permissions: Account > Cloudflare Tunnel > Edit, Zone > DNS > Edit, limited to this account and zone).
3. The repository variables `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ZONE_ID` are set on the OpenPocket repo; `TUNNEL_DOMAIN` defaults to `openpocket.cloud` (`scripts/deploy.sh`).
4. Production was deployed after that (a normal merge to main). The deploy log has no "Preview host not configured" notice.
5. The Mac's agent is 1.7.0 or newer and online. Admin, Machines: tick "Serves previews" and tick **only the test project** (a project with a `dev` script, or OpenPocket itself once its start script exists; plan Q4 chose a script in the OpenPocket repo).
6. Machines page shows the project's address, `<code>.openpocket.cloud`, not "No link yet". Do not create any tunnel or DNS name by hand.

## Steps and what to expect

| # | Do | Expect | Result |
|---|----|--------|--------|
| 1 | Start a small visual task on the test project. | A version starts in `~/.openpocket/preview/<owner__repo>/<task id>/`; its output goes to `~/.openpocket/preview/<owner__repo>/<task id>.log`; the slot becomes Ready; the task shows `t<n>--<code>.openpocket.cloud`; the GitHub run builds no preview; repo variable `OPENPOCKET_PREVIEW_HOST` is `1`. | |
| 2 | Open the address on a phone with Wi-Fi off. | One sign-in through OpenPocket, then the app in the iframe. The open appears in the open log (`GET /api/projects/:id/preview-data`). | |
| 3 | Send a one-line follow-up. | The page changes without a full rebuild. | |
| 4 | Make a version fail (break the dev command on a throwaway branch). | A modal on the task says why in one sentence with "Build the preview on GitHub instead" and "Keep trying on the machine". Nothing moves to GitHub until you pick. The Machines page shows the log's last lines. | |
| 5 | Pick "Build the preview on GitHub instead". | Label `op-github-preview` on the PR; GitHub builds the preview for that task only. | |
| 6 | Turn the agent off (or the Wi-Fi). | Within about 3 minutes the variable goes `0` and GitHub builds the preview; in fast mode the card asks "Use GitHub now / Wait for the machine". | |
| 7 | Turn the agent back on and untick the project. | Variable `0`, no host link left on the tasks. | |

## Where to look when a step fails

- Server log (Cloud Run): search `preview host variable of project` (plan Q7: why the variable was never written on OpenPocket).
- Machine: `agent.mjs status`, `~/.openpocket/agent.log`, the version's `.log` file above.
- Cloudflare dashboard: the tunnel and DNS names appear by themselves after the first heartbeat.

## Report

Fill the Result column and note date, agent version, project and task numbers. Anything that did not match "Expect" is a bug to file as its own task.
