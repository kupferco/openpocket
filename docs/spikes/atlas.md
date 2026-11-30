# Spike T29: running Atlas from the job runner

Status: **written from Atlas's public documentation and the code in this repo. Not run against a live database
in this task** (the build environment has no Atlas binary, no Neon project and no Docker). The first real run is
a manual step, listed in the pull request.

## Decision

Run the **Atlas CLI binary** from the OpenPocket job runner (`atlasrun.ts`, `execFile`, arguments as an array, no
shell). Not the Go library (we are a Node app), and never in the Vercel build.

```
atlas schema apply --url <target branch uri> --to file://schema.sql --dev-url <scratch db> --dry-run
```

`--dry-run` prints the SQL it would run and changes nothing; the same command with `--auto-approve` applies it.
`schema.sql` is the PR's `db/schema.sql` (desired state). `atlasplan.ts` normalises the SQL (comments and spacing
dropped), hashes it (sha256) and, before applying, plans again and refuses if the hash is not the one that was read.

## What it needs

- **The `atlas` binary** on the runner (`ATLAS_BIN` if not on `PATH`).
- **A dev database** (`ATLAS_DEV_URL`): an empty scratch Postgres Atlas uses to normalise the desired schema. It
  is never a project's database. Cheapest option: one empty Neon project owned by OpenPocket itself, or a Postgres
  container where Docker exists. While `ATLAS_DEV_URL` is unset, planning is skipped everywhere (the feature check):
  previews keep the seed schema and "Put it on staging" applies no database change.
- The target URL carries a password. It goes only into the argument list and is removed from error text.

## Open-source core only (decision Q4)

Used: `atlas schema apply` with `--to file://`, `--dev-url`, `--dry-run`, `--auto-approve` (the declarative
workflow). That is part of the Apache-2.0 core.

Not used, and not needed:

- Atlas's own destructive-change detection (`atlas schema lint`, migration analyzers) and approval policies: these
  are listed by Ariga as Pro/Cloud features. Destructive changes are found by our own reading of the SQL
  (`schema-words.ts`: dropped tables and columns, narrowed types, deleted rows), so no paid feature is needed.
- Atlas Cloud (registry, deployments, drift detection), and the schema objects Ariga lists as Pro-only
  (for example views, triggers, functions and row-level security in the declarative workflow).
  **Consequence:** a `db/schema.sql` that uses those is not planned by the core; the plan would miss them. The
  rules for apps say to keep to tables, columns, indexes and constraints.

Do check this before the first real use: Ariga has moved features between the community and paid binaries before.
If a needed feature turns out to be paid, the fallback (Q4) is a minimal in-house diff for additive changes only.

## Safety rules the code enforces

- Preview branches: plan applied right after it is made, on creation and each push (fake data).
- Staging: planned from the PR before the merge; a destructive plan needs its approved hash first (T30).
- Production: never here; T32 applies a plan only after its own spoken approval.
- A changed plan (different hash) is never applied.
