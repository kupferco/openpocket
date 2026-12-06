-- One-off: clear legacy features on the OpenPocket project (project code OP). Owner's decision of 5 Dec 2026.
-- Legacy = a Building feature whose tasks were merged to main before the feature rule existed, so there is no release branch to merge.
-- Run with:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/ops/2026-12-05-clear-legacy-features.sql
-- One transaction, idempotent (a second run changes nothing), touches only features listed in `confirmed` below.
-- Table and column names are from apps/api/src/schema.sql (releases, release_tasks, release_events, tasks).
-- "Live" is written the way releaseengine.ts releaseLive does: state/stage/prod_state = 'live', plus a 'live' history event.

BEGIN;

-- STEP A. Feature numbers (the 14 in OP-F14) you confirm after reading the dry run in STEP B.
-- Leave this EMPTY on the first run: STEP B then shows the candidates and nothing changes. Then paste the numbers and run again.
-- OP-F50, OP-F51, OP-F68 are real work in progress and are refused below even if listed.
CREATE TEMP TABLE confirmed (number INT PRIMARY KEY) ON COMMIT DROP;
-- INSERT INTO confirmed (number) VALUES (14), (28);   -- <- example only; replace with the numbers from the dry run

-- Candidates: Building, never went out, nothing merged to a release branch, and every task is Live on prod or closed.
-- Whether a release/<n>-... branch exists on GitHub cannot be seen from SQL: check it for each number before confirming it
-- (git ls-remote --heads origin 'release/<n>-*' must print nothing).
CREATE TEMP TABLE cand ON COMMIT DROP AS
SELECT r.id AS release_id, r.number, r.title, r.project_id,
       (SELECT count(*) FROM release_tasks rt WHERE rt.release_id = r.id) AS n_tasks,
       CASE WHEN EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.release_id = r.id) THEN 'legacy' ELSE 'empty' END AS kind
FROM releases r
JOIN projects p ON p.id = r.project_id AND p.code = 'OP'
WHERE r.state = 'open' AND r.stage = 'building'
  AND r.go_out_requested_at IS NULL AND r.going_out_at IS NULL
  AND r.pr_number IS NULL AND r.merge_sha IS NULL AND r.prod_state IS NULL
  AND r.number NOT IN (50, 51, 68)
  AND NOT EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.release_id = r.id AND rt.state IN ('in_feature', 'rejected', 'taken_out'))
  AND NOT EXISTS (                       -- a task still in flight, or not yet live, keeps the feature out
        SELECT 1 FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id
        WHERE rt.release_id = r.id AND NOT (t.state = 'closed' OR (t.state = 'merged' AND t.prod_state = 'live')))
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.release_id = r.id AND NOT (t.state = 'closed' OR (t.state = 'merged' AND t.prod_state = 'live')))
  -- a feature with only closed tasks is not "already in production": leave it for a person
  AND (NOT EXISTS (SELECT 1 FROM release_tasks rt WHERE rt.release_id = r.id)
       OR EXISTS (SELECT 1 FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id WHERE rt.release_id = r.id AND t.state = 'merged' AND t.prod_state = 'live'));

-- STEP B. DRY RUN: exactly which rows change. 'ACTION' says what STEP C/D do; NOT CONFIRMED rows are untouched.
SELECT 'OP-F' || c.number AS feature, c.title, c.kind,
       COALESCE((SELECT string_agg(t.ref || ' (' || t.state || '/' || COALESCE(t.prod_state, '-') || ')', ', ' ORDER BY t.id)
                 FROM release_tasks rt JOIN tasks t ON t.id = rt.task_id WHERE rt.release_id = c.release_id), '(no tasks)') AS tasks,
       CASE WHEN c.number NOT IN (SELECT number FROM confirmed) THEN 'NOT CONFIRMED - untouched'
            WHEN c.kind = 'legacy' THEN 'MARK LIVE' ELSE 'DELETE (empty)' END AS action
FROM cand c ORDER BY c.number;

-- Safety: a confirmed number that is not a candidate (in flight, wrong state, protected) stops the whole run.
DO $$
DECLARE bad TEXT;
BEGIN
  SELECT string_agg('OP-F' || number, ', ') INTO bad FROM confirmed WHERE number NOT IN (SELECT number FROM cand);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'Not a legacy feature (or already cleared): %. Remove it from confirmed.', bad; END IF;
END $$;

-- Backup of every row touched (jsonb), kept after the transaction so it can be rolled back by hand (see the README).
CREATE TABLE IF NOT EXISTS ops_legacy_features_backup_20261205 (tbl TEXT NOT NULL, row_id BIGINT NOT NULL, row JSONB NOT NULL, saved_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (tbl, row_id));
INSERT INTO ops_legacy_features_backup_20261205 (tbl, row_id, row)
SELECT 'releases', r.id, to_jsonb(r) FROM releases r JOIN cand c ON c.release_id = r.id WHERE c.number IN (SELECT number FROM confirmed) ON CONFLICT DO NOTHING;
INSERT INTO ops_legacy_features_backup_20261205 (tbl, row_id, row)
SELECT 'release_tasks', rt.id, to_jsonb(rt) FROM release_tasks rt JOIN cand c ON c.release_id = rt.release_id WHERE c.number IN (SELECT number FROM confirmed) ON CONFLICT DO NOTHING;
INSERT INTO ops_legacy_features_backup_20261205 (tbl, row_id, row)
SELECT 'release_events', e.id, to_jsonb(e) FROM release_events e JOIN cand c ON c.release_id = e.release_id WHERE c.number IN (SELECT number FROM confirmed) AND c.kind = 'empty' ON CONFLICT DO NOTHING;

-- STEP C. Legacy features -> Live. The Live tasks count as in the feature ("1 of 1"); a closed task keeps its row as it is.
UPDATE release_tasks rt SET state = 'in_feature', updated_at = now()
FROM cand c, tasks t
WHERE c.release_id = rt.release_id AND c.kind = 'legacy' AND c.number IN (SELECT number FROM confirmed)
  AND t.id = rt.task_id AND t.state = 'merged' AND t.prod_state = 'live' AND rt.state = 'waiting';

INSERT INTO release_events (release_id, project_id, kind, body)
SELECT c.release_id, c.project_id, 'live', 'Cleared by hand: its work was already live on production before features existed.'
FROM cand c WHERE c.kind = 'legacy' AND c.number IN (SELECT number FROM confirmed);

UPDATE releases r SET state = 'live', stage = 'live', prod_state = 'live', going_out_at = NULL, updated_at = now()
FROM cand c WHERE c.release_id = r.id AND c.kind = 'legacy' AND c.number IN (SELECT number FROM confirmed);

-- STEP D. Empty features are deleted (release_events cascade; a task never points at them, checked above).
DELETE FROM releases r USING cand c
WHERE c.release_id = r.id AND c.kind = 'empty' AND c.number IN (SELECT number FROM confirmed);

-- STEP E. Verify: the confirmed features are now Live (or gone); the protected ones are untouched.
SELECT 'OP-F' || r.number AS feature, r.title, r.state, r.stage, r.prod_state,
       (SELECT count(*) FILTER (WHERE rt.state = 'in_feature') || ' of ' || count(*) FROM release_tasks rt WHERE rt.release_id = r.id) AS tasks_in
FROM releases r JOIN projects p ON p.id = r.project_id AND p.code = 'OP'
WHERE r.number IN (SELECT number FROM confirmed) OR r.number IN (50, 51, 68)
ORDER BY r.number;
SELECT 'still Building' AS what, count(*) FROM releases r JOIN projects p ON p.id = r.project_id AND p.code = 'OP' WHERE r.state = 'open' AND r.stage = 'building';

-- Review the output above. COMMIT saves it; use ROLLBACK instead to throw everything away.
COMMIT;
