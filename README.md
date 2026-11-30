# OpenPocket

**Build apps just by talking, with your phone in your pocket.**
Describe a change out loud in the Claude app, and OpenPocket gets it coded in the cloud, then sends you a link to try it. Say "ship it" when you like what you see.

> **Warning: this runs your code with your credentials.** OpenPocket starts coding sessions in your GitHub repos, holds a GitHub token and (when self-hosted) a Claude token, and can merge and deploy. Run it only for repos you own, on infrastructure you control, with tokens limited to the repos you chose. Read what a task changed before you ship it.

## What it is

OpenPocket is a small server you run yourself: an API, an admin web app and an MCP endpoint that connects the Claude app to your GitHub repos. It is for developers who have ideas, bug fixes and small features come up away from the keyboard and want them built without opening a laptop. Your source stays in your own repos, and the coding runs on your existing Claude plan rather than pay-per-token API billing.

## How it works

1. **Talk.** In Claude voice mode, with OpenPocket added as a custom connector, agree a change for one of your apps.
2. **Hand off.** Claude starts a task. OpenPocket runs a GitHub Actions workflow in that app's own repo and returns straight away.
3. **Build.** Claude Code works on a `feat/<feature>` branch. OpenPocket opens the pull request when it finishes.
4. **Preview.** Your app's own pipeline deploys a preview and you get a push notification with the link.
5. **Ship.** Ask "how's it going?" any time. When you are happy, ask for staging or production. Production is never one unconfirmed command away: you must say back a four-digit code, and by default the deploy also waits for your approval on GitHub.

Long jobs run in GitHub Actions, voice is only the trigger.

## Run your own

OpenPocket is meant to be run by you, for your own repos. Nothing in this repo points at anyone's account.

```bash
git clone <your fork of this repo> && cd openpocket
npm install
cp .env.example .env          # fill it in
npm run typecheck && npm test && npm run build
```

Then set it up for your own accounts:

- You need a Neon database, a GitHub token limited to your repos, and a Claude token from `claude setup-token`.
- `npm run setup` asks for your names and region, then `npm run deploy:init`, `npm run deploy:secrets` and `npm run deploy` put it on Google Cloud Run (the first deploy target; moving to Vercel is planned, see [`docs/roadmap.md`](docs/roadmap.md)).
- Sign in to the web app, open **Setup**, copy the connector URL into Claude, and add your first app with **Projects → Add a project**.

More detail:

- [`docs/hosted-deployment.md`](docs/hosted-deployment.md) for running it as a multi-user service
- [`docs/machines.md`](docs/machines.md) to run coding sessions on your own computer
- [`docs/project-contract.md`](docs/project-contract.md) for what an app needs to report back
- [`docs/task-types.md`](docs/task-types.md) and [`docs/features.md`](docs/features.md) for how tasks and features behave

Claude subscription tokens are for personal use on your own instance only. Do not share them or run a service for others on top of them; check Anthropic's current terms before relying on this.

## Docs and contributing

- Everything else lives in [`docs/`](docs/).
- Working on OpenPocket itself: read [`CLAUDE.md`](CLAUDE.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[MIT](LICENSE)
