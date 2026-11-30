# Diagnosis: Secret scan before going public

- Task: #649
- Title: Secret scan before going public
- Date: 2026-11-29
- Link: https://<your-instance>/?task=649

## Summary
No live credential was found in the current tree, in any of the 232 branches, or in the full git history: the only credential-shaped strings are dummy values and test fixtures. The repo is not yet clean for going public as-is, because history (not the current tree) still holds a second project's identifiers (a real GCP project id, a service-account name, customer/project names), the owner's personal email addresses as commit authors, and 62 screenshots that nobody has looked at; I am confident about the secret scan, less about the screenshots and anything outside git.

## Timeline
- 2026-11-09, commit `7f57ad1e`: `ENCRYPTION_KEY=<44 chars, 2 distinct characters>` added to the `test` script in `apps/api/package.json` (still there, line 14). Dummy test value (gitleaks hit 1).
- 2026-11-09 to 2026-11-14, commits `461640bf`, `2b3286e8`, `1c14bffe`, `a25e2fa6` and 5 others: another project's GCP project id, a deployer service-account name and two customer/project names used as fixtures in `failure.test.ts`, `manual.test.ts`, `manual.ts`, `scripts/deploy.sh`, `docs/open-source-plan.md`. Last seen in `e5602d18` (2026-11-15), which removed them from the tree.
- 2026-11-15, `c3acc6d3`: last commit that mentions the owner's own GCP project id (the owner's GCP project id); 10 commits in total.
- 2026-11-21, `affd7b11`: `apps/api/src/apikey.test.ts` adds a fake `sk-ant-api03-ABCDEFGHIJKL...` key (44 chars, alphabetic filler).
- 2026-11-26, `d52694c7`: `apps/api/src/firstrun.test.ts:139` has `sk-ant-api03-whatever` (gitleaks hit 2, fake).
- 2026-11-28, `6dd87f07`: CI database URL with user `openpocket` and a throwaway password in `.github/workflows/deploy.yml:311`; the same password is used for a Docker container started in the same job (line 299). Not a secret.
- 2026-11-29: this scan. the old release plan (public-readiness audit, F1 to F12) already predicted most of this; the results below agree with it.

## Root cause
Nothing leaked a real secret, so there is no incident. What the scan found, by kind:

**A. Scanner hits** (gitleaks 8.30.1: `gitleaks git` over every ref, 957 commits, and `gitleaks dir` over the working tree, all with `--redact`)
1. `apps/api/package.json:14` (introduced `7f57ad1e`): test `ENCRYPTION_KEY` with only 2 distinct characters. Dummy. Rotate: no.
2. `apps/api/src/firstrun.test.ts:139` (`d52694c7`): `sk-ant-api03-whatever`. Fake. Rotate: no.
3. `gitleaks dir` reports one hit in the working tree: hit 1 again.

**B. Manual pattern search over all history** (AWS, GitHub `ghp_`/`gho_`/`ghs_`/`github_pat_`, Slack, Neon `napi_`, Stripe, Google `AIza`/`ya29`, xAI, Resend, OpenAI-style `sk-`, PEM private keys, `"private_key"` service-account JSON, bearer tokens, credentialed URLs, quoted `secret/token/password = "..."` assignments, ntfy topics):
- Real-looking matches: none.
- `sk-ant-oat0...` appears in 8 commits only as a truncated placeholder prefix in tests (with `'a'.repeat(40)` filler) and one doc note. Fake.
- Credentialed database URLs: 1 commit (`6dd87f07`, CI throwaway DB, see Timeline), plus `apps/api/src/spike-fixtures/neon-connection-uri.json` (fixture host `ep-fixture-1.example.neon.tech`) and `user:pass@ep-xxx` placeholders in docs.
- `sk_live_` matched only the word `mark_live_` (false positive).

**C. Files.** The only `.env`-style file ever committed is `.env.example`; every value is blank or a harmless default. No file that looked like an env, key or credential file was ever deleted. No `.pem`, `.key`, `.p12` or service-account JSON was ever added. JSON files ever added: `openpocket.config.json` (empty fields), `.openpocket/screenshots.json`, `site/vercel.json`, `templates/starter/vercel.json`, and five `apps/api/src/spike-fixtures/*.json` (Neon/Vercel API response samples with fake hosts).

**D. Private but not secret (decide before going public)**
1. Another project's identifiers, history only (9 commits touch the GCP project id, 5 the deployer account name): `failure.test.ts`, `manual.test.ts`, `manual.ts`, `scripts/deploy.sh`, `docs/open-source-plan.md`. Not a credential, but names a real project. Current tree: clean (`scrub.test.ts` builds a regex for the name in split form so it does not match itself).
2. Customer/project names in 4 commits' diffs (last `e5602d18`). Gone from the tree. The two old release-plan docs spelled out the private identifiers and the owner's emails as a clean-up list; they have since been removed (task #651).
3. The owner's personal email addresses as commit authors: about 320 commits under one personal address and 67 under a studio address (the rest use GitHub noreply addresses). A public repo shows author emails on every commit. Also named in the old release plan and as defaults in `.env.example`, `apps/api/src/config.ts`, `scripts/deploy.sh` (per that plan's F3).
4. The owner's own infrastructure identifiers: GCP project the owner's GCP project id in 10 commits and the live Cloud Run host `the instance's Cloud Run host` 14 times in the tree. Identifiers only, no access, but they tie the repo to the private instance.
5. The owner's first name appears on about 151 lines of code, comments and user-facing strings; `CLAUDE.md` holds owner-specific rules.
6. 62 PNGs under `docs/screenshots/` (29 commits). They come from `ui:check` on seeded data, but I did not open them.
7. 644 `claude[bot]` commit messages quote task briefs and private workflow details, and 232 branches (144 local `feat/*`, 80 `origin/feat/*`, 2 `drafts`) expose every unmerged experiment. No secrets in them per the scan.

Confidence: confirmed (no live secrets in git); likely (no private data in the screenshots)

## Could not confirm
- Content of the 62 screenshots: not opened. One check: open every file in `docs/screenshots/` and confirm only seeded fake data shows.
- Anything outside git: PR descriptions and comments, issue bodies, Actions logs and artifacts, task briefs (in the database). Git scanners do not see them, and `trufflehog` is not installed here. One check: `trufflehog github --repo=https://github.com/kupferco/viber --include-prs` with a token that can read PRs, or `gitleaks` over exported PR text.
- GitHub's own secret scanning: not run. One check: the repo's Security tab, Secret scanning alerts.
- Real secret values in Secret Manager / Actions secrets: no access. One check: confirm the production `ENCRYPTION_KEY` was never set from the 2-character test value.
- Unreachable objects and GitHub's hidden `refs/pull/*` refs (these stay public after a repo goes public): only local and `origin` branches were scanned. One check: `git fetch origin '+refs/pull/*:refs/remotes/pull/*'`, then `gitleaks git`.
- Cloud logs (`scripts/diag-logs.sh`) were not needed for this scan and were not read.

## Suggested fixes
1. Hold the switch to public until items 2 to 7 are decided (size: small, risk: low, kind: review): the secret scan passes, the private-data findings do not.
2. Look at all 62 screenshots (size: small, risk: low, kind: review): check for real names, emails, repo names; regenerate any that show them.
3. Scan PRs, issues and Actions logs (size: medium, risk: low, kind: review): trufflehog with `--include-prs`, or a manual read of recent PR descriptions.
4. Publish a fresh-history repo, as the old release plan already plans (size: medium, risk: medium, kind: workflow): drops personal emails, the other project's identifiers, customer names, brief-quoting commit messages and 232 branches in one step.
5. Or rewrite this repo's history (size: large, risk: high, kind: workflow): `git filter-repo` to remove the other project's identifiers, customer names and own GCP id, map author emails to the noreply address, delete stale branches, and recreate the repo so hidden PR refs go too; every hash changes and open PRs break.
6. Scrub the two planning docs in the tree (size: small, risk: low, kind: review): the old release plan and its task list name the identifiers and emails they warn about.
7. Replace owner defaults in code (size: small, risk: low, kind: review): personal email and sender defaults in `.env.example`, `config.ts`, `scripts/deploy.sh`, and the first-name strings in user-facing text.
8. Add gitleaks to CI and a pre-commit hook (size: small, risk: low, kind: workflow): allowlist the two known fake values so a real one cannot slip in after going public.
9. Rotate nothing because of this scan (size: small, risk: low, kind: review): no credential was exposed; optionally rotate `MCP_SECRET`, `HOOK_SECRET` and the ntfy topic when moving to a public instance, as the plan says.

## Ruled out
- Real API keys, tokens, private keys, service-account JSON, `.env` files with values, credentialed database URLs, webhook secrets: none in the working tree, in any local or `origin` branch (232), or in the 957 commits gitleaks walks.
- `ENCRYPTION_KEY` in `apps/api/package.json`: dummy (2 distinct characters), not the real key. The other test variables in that script are the literal `x`.
- The `sk-ant-...` strings in tests: fake filler (`ABCDEFGHIJKL...`, `whatever`, `'a'.repeat(40)`).
- `.env.example` and `spike-fixtures/*.json`: placeholders and fake hosts only.
- CI Postgres password in `deploy.yml`: throwaway container created in the same job.
- `site/vercel.json`, `templates/starter/vercel.json`, `openpocket.config.json`: no credentials.
