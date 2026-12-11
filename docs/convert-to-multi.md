# Converting the single instance to multi mode (OP #725)

One-time, in place. Part 1 of plan #690 (one instance on openpocket.cloud). The owner's data stays on user 1 and their organisation; nothing is copied.

1. **Back up** the Neon database (a branch or point-in-time copy) and write down every secret and env value. After outside sign-ups, rollback means restoring this.
2. **Dry run on a copy.** Restore the backup to a copy, then:
   `DATABASE_URL=<copy> OWNER_GITHUB_LOGIN=<your login> npm run convert -w @openpocket/api -- dry-run --copy`
   It applies the schema to the copy, runs the whole conversion and rolls it back, then prints row counts and any problem.
3. **Switch.** Deploy with `OPENPOCKET_MODE=multi`, `OWNER_GITHUB_LOGIN` (optionally `OWNER_GITHUB_ID`), `PUBLIC_URL`, the GitHub App values, and without `CLAUDE_OAUTH_TOKEN`, `NTFY_TOPIC`, `NOTIFY_EMAIL`. At boot the conversion runs once, in one transaction. `ADMIN_PASSWORD` stays a required value.
4. **Claim.** Sign in with GitHub as `OWNER_GITHUB_LOGIN`. That first sign-in takes user 1 and every project, task and history row. Anyone else signing in gets a normal new user. Then set your own Claude API key and ntfy topic on the Profile screen (no instance-wide ones exist).
5. **After the claim** the web password login is off. Emergency only, from the command line: `DATABASE_URL=<prod> npm run convert -w @openpocket/api -- recover` opens it for 30 minutes.

**Revert, before the claim only:** `npm run convert -w @openpocket/api -- revert` (mode row, conversion row, user 1's login), then redeploy the previous revision with `OPENPOCKET_MODE=single`. After the claim, or once other users exist, restore the backup.

The conversion state lives in `instance_settings` (`mode`, `conversion`). Not in this part: domain and cookies (task 2), per-user limits and rate limits (task 3), deploy config and the rewritten hosted doc (task 4).
