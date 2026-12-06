# Clear legacy features (one-off, 5 Dec 2026)

Old features whose work is already on production are stale records. `2026-12-05-clear-legacy-features.sql` marks them Live and
deletes empty ones. No application code changes. OP-F50, OP-F51 and OP-F68 are protected and refused by the script.

## Run it (production)
1. Back up: `pg_dump "$DATABASE_URL" -Fc -t releases -t release_tasks -t release_events -f legacy-features-backup.dump` (or take a Neon branch/snapshot).
2. Dry run: `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/ops/2026-12-05-clear-legacy-features.sql`. With `confirmed` empty nothing changes; STEP B lists the candidates and the tasks in each.
3. For each candidate check there is no release branch: `git ls-remote --heads origin 'release/<n>-*'` must print nothing. Drop any that has one.
4. Edit the `INSERT INTO confirmed` line (uncomment, list the numbers) and run the same command again. The script stops if a number is not a legacy candidate.
5. Read the verify output (STEP E), then reload the board: the features show Live.

Running it twice is safe: cleared features no longer match, and backups are written once.

## Roll back
Rows are saved in `ops_legacy_features_backup_20261205` (jsonb). To restore, in one transaction:
```sql
BEGIN;
INSERT INTO releases SELECT (jsonb_populate_record(NULL::releases, row)).* FROM ops_legacy_features_backup_20261205 WHERE tbl='releases' ON CONFLICT (id) DO UPDATE SET state=EXCLUDED.state, stage=EXCLUDED.stage, prod_state=EXCLUDED.prod_state, going_out_at=EXCLUDED.going_out_at, updated_at=EXCLUDED.updated_at;
INSERT INTO release_tasks SELECT (jsonb_populate_record(NULL::release_tasks, row)).* FROM ops_legacy_features_backup_20261205 WHERE tbl='release_tasks' ON CONFLICT (id) DO UPDATE SET state=EXCLUDED.state, updated_at=EXCLUDED.updated_at;
INSERT INTO release_events SELECT (jsonb_populate_record(NULL::release_events, row)).* FROM ops_legacy_features_backup_20261205 WHERE tbl='release_events' ON CONFLICT DO NOTHING;
DELETE FROM release_events WHERE kind='live' AND body LIKE 'Cleared by hand:%';
COMMIT;
```
Deleted features come back with their old ids. Or restore the dump from step 1.
