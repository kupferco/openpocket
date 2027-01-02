-- Applied on every start. Everything is IF NOT EXISTS or otherwise
-- idempotent, so it is safe to re-run. Additive only.

CREATE TABLE IF NOT EXISTS projects (
  id              BIGSERIAL PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,          -- how you say it: "demo-ledger"
  name            TEXT NOT NULL,
  repo_owner      TEXT NOT NULL,
  repo_name       TEXT NOT NULL,
  default_branch  TEXT NOT NULL DEFAULT 'main',
  staging_url     TEXT,                          -- where merged work lands, for the reply
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (repo_owner, repo_name)
);

-- The first version fired Claude Code routines; these columns held them.
-- Kept nullable so an old row doesn't block a start.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS routine_url TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS routine_token TEXT;
ALTER TABLE projects ALTER COLUMN routine_url DROP NOT NULL;
ALTER TABLE projects ALTER COLUMN routine_token DROP NOT NULL;

-- Set by the first preview a repo reports. Until then, OpenPocket pings when the
-- PR opens, since no preview ping is coming.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS staging_first BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS has_preview BOOLEAN NOT NULL DEFAULT FALSE;
-- Whether a repo has a deploy pipeline is detected from its workflows, never stored.
ALTER TABLE projects DROP COLUMN IF EXISTS has_deploy_pipeline;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS onboarded_at TIMESTAMPTZ;
-- How a task's preview link is produced: cloudrun, firebase (channel URL from the PR) or static (no preview host).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS preview_kind TEXT NOT NULL DEFAULT 'cloudrun';
-- Folders/globs that are the app even if they look like docs (a site kept in docs/).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS app_paths TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS sketch_kinds TEXT[] NOT NULL DEFAULT '{cad,ui,copy}';

-- Secret names (never values) passed to task sessions in the workflow's job env, and the env
-- names the last re-sync removed from the file on main.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS extra_secrets TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS workflow_dropped TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS tasks (
  id              BIGSERIAL PRIMARY KEY,
  project_id      BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  plan            TEXT NOT NULL,
  branch          TEXT NOT NULL,
  state           TEXT NOT NULL DEFAULT 'queued',
  -- queued → working → pr_open → preview_ready → merged   (or failed / closed / no_changes / stopped)
  session_url     TEXT,
  pr_number       INTEGER,
  pr_url          TEXT,
  preview_url     TEXT,
  last_note       TEXT,
  notified_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, branch)
);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS run_url TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS summary TEXT;

CREATE INDEX IF NOT EXISTS tasks_recent ON tasks (created_at DESC);

-- Stop, queue and steer. run_active is true from dispatch until the run's
-- report arrives; follow-ups sent meanwhile wait in followups, as
-- [{ "text": "...", "mode": "after" | "now", "at": "<iso>" }].
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS run_active BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS followups JSONB NOT NULL DEFAULT '[]'::jsonb;

-- The commit a deploy tool merged (into main or staging), so a deploy
-- report from the app's pipeline can be matched to its task.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deploy_sha TEXT;

-- What the last refresh saw on the pull request, for the plain-language
-- status: checks is passed | failed | running, conflicts means it can't merge.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checks TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checks_detail TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS conflicts BOOLEAN NOT NULL DEFAULT FALSE;

-- A database change an app's pipeline stopped for: any change on prod, a
-- destructive one on staging. Approving dispatches the pipeline with
-- plan_hash, and it applies only if its fresh plan still has that hash.
CREATE TABLE IF NOT EXISTS schema_waits (
  id           BIGSERIAL PRIMARY KEY,
  project_id   BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  env          TEXT NOT NULL,
  sha          TEXT NOT NULL,
  plan         TEXT NOT NULL,
  plan_hash    TEXT NOT NULL,
  run_url      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at  TIMESTAMPTZ,
  resolved_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS schema_waits_open ON schema_waits (project_id, env) WHERE resolved_at IS NULL;

-- Steps a running coding session reports about itself (hooks in the app's
-- workflow → /hooks/progress). Read only on request: task_status and the
-- web feed. Trimmed to the last ~500 per task, and gone 14 days after the
-- task finished.
CREATE TABLE IF NOT EXISTS task_events (
  id           BIGSERIAL PRIMARY KEY,
  task_id      BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id       TEXT NOT NULL DEFAULT '',
  at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind         TEXT NOT NULL,                 -- start | tool | stop
  tool         TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  success      BOOLEAN NOT NULL DEFAULT TRUE,
  output       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_events_by_task ON task_events (task_id, id DESC);

-- Whether coding sessions may search and fetch web pages (documentation).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS web_search BOOLEAN NOT NULL DEFAULT TRUE;
-- Everything OpenPocket did or told the user, newest first in the web feed.
-- pushed = true for events also sent as a notification (same wording).
-- Rows without a task are project-level (e.g. a deploy waiting).
CREATE TABLE IF NOT EXISTS activity (
  id          BIGSERIAL PRIMARY KEY,
  project_id  BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     BIGINT REFERENCES tasks(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  link        TEXT,
  pushed      BOOLEAN NOT NULL DEFAULT FALSE,
  backfilled  BOOLEAN NOT NULL DEFAULT FALSE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS activity_recent ON activity (id DESC);
CREATE INDEX IF NOT EXISTS activity_by_task ON activity (task_id, id DESC);

-- Backfill from task records, only for tasks with no activity yet.
INSERT INTO activity (project_id, task_id, kind, title, body, link, backfilled, at)
SELECT t.project_id, t.id, 'started', p.name || ': ' || t.title || ' started', '', t.run_url, TRUE, t.created_at
FROM tasks t JOIN projects p ON p.id = t.project_id
WHERE NOT EXISTS (SELECT 1 FROM activity a WHERE a.task_id = t.id);

INSERT INTO activity (project_id, task_id, kind, title, body, link, backfilled, at)
SELECT t.project_id, t.id,
  CASE t.state WHEN 'merged' THEN 'live' WHEN 'failed' THEN 'failed' WHEN 'on_staging' THEN 'staging'
    WHEN 'preview_ready' THEN 'preview' WHEN 'pr_open' THEN 'pr' ELSE 'update' END,
  p.name || ': ' || t.title || CASE t.state WHEN 'merged' THEN ' is live' WHEN 'failed' THEN ' failed'
    WHEN 'on_staging' THEN ' is on staging' WHEN 'preview_ready' THEN ' is ready' WHEN 'pr_open' THEN ': pull request open'
    ELSE ' ' || t.state END,
  COALESCE(t.last_note, ''), COALESCE(t.preview_url, t.pr_url, t.run_url), TRUE, t.updated_at
FROM tasks t JOIN projects p ON p.id = t.project_id
WHERE t.state NOT IN ('queued', 'working')
  AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.task_id = t.id AND a.kind <> 'started');

-- How production is guarded besides the spoken code. github_approval (the
-- opt-in since OP #605: the app's prod deploy job also waits on the
-- GitHub Environment "production" for a required reviewer. voice_confirm is
-- the default for new projects: OpenPocket's approval alone.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS prod_approval TEXT NOT NULL DEFAULT 'github_approval';
ALTER TABLE projects ALTER COLUMN prod_approval SET DEFAULT 'voice_confirm';
-- Enhanced security: deploy codes go only to the phone (ntfy), never into tool results. Off by default.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS enhanced_security BOOLEAN NOT NULL DEFAULT false;

-- Auto-deploy when checks pass: merge and deploy a finished task to prod with no review and no code. Off by default.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS auto_deploy BOOLEAN NOT NULL DEFAULT false;

-- Per-PR previews and investigation tasks: what the last refresh saw of the
-- latest preview deploy run (success | failed | cancelled | running) and
-- whether the PR changes any app code (false = notes/docs only, or nothing).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_deploy TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS code_changed BOOLEAN;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS needs_preview BOOLEAN;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS change_type TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS change_also TEXT[];

-- Manual archive: 'archived' hides a task from Active, 'active' keeps it
-- there although the automatic archive (7 days after Live, Closed or
-- Stopped) would have moved it. NULL = automatic.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS archive_override TEXT;
-- Optional free-text reason given when archiving by hand. Cleared on unarchive;
-- the archive round in task_rounds keeps it for the history.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS archive_reason TEXT;

-- One row per round of work on a task: the start, each follow-up or steer,
-- each deploy and each stop or close. History is built from these.
-- kind: start | followup | steer | staging | prod | stop | close | archive | unarchive | kind | conflict
-- outcome: running | done | failed | stopped | deployed
CREATE TABLE IF NOT EXISTS task_rounds (
  id          BIGSERIAL PRIMARY KEY,
  task_id     BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  n           INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  brief       TEXT NOT NULL DEFAULT '',
  summary     TEXT,
  outcome     TEXT NOT NULL DEFAULT 'running',
  detail      TEXT,                          -- why it failed, or a short note
  checks      TEXT,                          -- passed | failed | running
  preview_url TEXT,
  files       JSONB,                         -- [{ "path": "...", "add": 3, "del": 1 }]
  run_url     TEXT,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at    TIMESTAMPTZ,
  backfilled  BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS task_rounds_by_task ON task_rounds (task_id, n);
CREATE INDEX IF NOT EXISTS task_rounds_recent ON task_rounds (started_at DESC, id DESC);

-- Conflict events (kind 'conflict'): { files, type, resolution }, see conflicts.ts.
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS conflict JSONB;

-- Deploy confirmation codes: sent to the phone only, so only a hash is kept.
CREATE TABLE IF NOT EXISTS deploy_codes (
  key        TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL
);

-- A step only the owner can do by hand (reported by the app's pipeline).
-- null = none. Cleared when marked done or the next deploy succeeds.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS manual JSONB;

-- Batched prod deploys. Requests on one project within the window become one
-- batch (window in seconds, per project). prod_queued_at is set while a task
-- waits for its batch; prod_merge_sha is its merge into main, so the batch's
-- one deploy can be matched to it by commit.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS prod_window_seconds INTEGER NOT NULL DEFAULT 10;
-- Prod train redesign (#368 part 4; unused since part 7, every project uses the durable train): the train runs from prod_batches rows and prod.batch jobs, not process memory.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS train_durable BOOLEAN NOT NULL DEFAULT false;
-- Smart wait (#368 part 5): how long a train may wait for approved tasks' checks (0 = off), and how long a prod deploy
-- may go without a report before the batch stalls.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS train_max_wait_seconds INTEGER NOT NULL DEFAULT 300;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS train_deploy_deadline_seconds INTEGER NOT NULL DEFAULT 1200;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_queued_at TIMESTAMPTZ;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_force BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_approved_sha TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_merge_sha TEXT;

-- Merged is not live: where the production deploy of the merge commit is.
-- null = not known yet (older tasks, checked against GitHub) | deploying |
-- approval (waiting for GitHub Environment approval) | schema (waiting for a
-- database change) | failed | live. prod_state_at is set when a deploy is
-- started again (after a manual step or a database approval), so the older
-- run that stopped is not read as the result.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_state TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_run_url TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS prod_state_at TIMESTAMPTZ;

-- What was asked for. brief = the plan as given to start_task (plan itself
-- grows with follow-ups); request_summary = 1-2 plain sentences shown under
-- the title (summary is the run's result, a different thing).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS brief TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS request_summary TEXT;
-- 3-5 sentences: what the task is for, why, what done means. Follows scope changes.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS description TEXT;

-- Each follow-up or steer as sent. status: queued (waiting for a run to
-- end) | ran (went into a run) | dropped (stopped or closed first).
-- round_n links to the task_rounds row of the run it started.
CREATE TABLE IF NOT EXISTS task_requests (
  id          BIGSERIAL PRIMARY KEY,
  task_id     BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,                 -- followup | steer
  text        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued',
  round_n     INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ran_at      TIMESTAMPTZ,
  backfilled  BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS task_requests_by_task ON task_requests (task_id, id);

-- Why the task failed: step, key error, category (see failure.ts). null = no failure known.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS failure JSONB;

-- A deploy the owner already confirmed that was held back by a merge conflict (see resume.ts):
-- once the fix is in and checks pass, it goes ahead without asking again. null = nothing pending.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS resume_deploy JSONB;

-- Task dependencies. A task in state 'awaiting' is created but not started
-- until every dependency is met: depends_on is [{ "taskId": n, "criterion":
-- "after_ready" | "after_live" }]. base_branch is the branch an after_ready
-- task builds on; dep_block says why a dependency can never be met.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS depends_on JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS base_branch TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS dep_block TEXT;
-- An existing task scheduled after others (schedule.ts): it sits in 'awaiting', and
-- schedule_prev_state is the state it returns to when the schedule is removed or fires.
-- schedule_instruction is the optional custom follow-up (null = merge main, resolve, check).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS schedule_prev_state TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS schedule_instruction TEXT;
-- An existing task parked in the Backlog by hand: the state it returns to on start, and the owner's reason.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS backlog_prev_state TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS backlog_reason TEXT;

-- Short warning when another active task on the project changes the same files.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS overlap TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS conflict_with TEXT;

-- Every workflow dispatch waits here until GitHub shows a run created after it (see dispatchwatch.ts).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS pending_dispatch JSONB;
-- Follow-ups: queued (waits for the current run) | starting (dispatched, run not seen yet) | ran | not_started | dropped.
ALTER TABLE task_requests ADD COLUMN IF NOT EXISTS run_url TEXT;
ALTER TABLE task_requests ADD COLUMN IF NOT EXISTS reason TEXT;

-- The coding session's final answer for each run (claude-code-action's result
-- message), kept even when the run changed nothing. Capped at 8000 characters.
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS final_answer TEXT;
-- Who started the round: owner (follow-up, steer, deploy) or auto (conflict send-back, resolver, scheduled release, rerun).
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_path TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS review_url TEXT;
-- Changes on every new build or run, so preview and review links never load a cached page.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS link_rev TEXT;
-- The commit whose Vercel preview (or failed build) was last picked up, so 'Preview ready' goes out once per commit.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS vercel_sha TEXT;
-- What the session's final answer asked the user to do (OpenPocket-Todo: lines), shown in the plain summary.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS agent_note TEXT;
-- What the last sync with main did before Ready, one sentence ("Synced with main, fixed a conflict in App.tsx").
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS sync_note TEXT;
-- Steps the person must do outside the browser (OpenPocket-Step: lines, JSON array) and the session's merge-safety line (OpenPocket-Safe:).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS agent_steps TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS agent_safe TEXT;

-- 3D models (glb/gltf) and PNG renders the pull request changes: {models: [paths], images: [paths]}.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS media JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS shots JSONB;

-- Task types: 'change' (code and a preview, today's behaviour) or 'planning'
-- (a plan document with open questions, no preview). plan_path is the document
-- on the task's branch; plan_answered/plan_total are the last read of its questions.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS task_type TEXT NOT NULL DEFAULT 'change';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_path TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_answered INTEGER;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_total INTEGER;
-- A diagnosis (plan #510): confidence and suggested-fix count read from the findings document (a cache, like plan_answered).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS diagnosis_confidence TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS diagnosis_fixes INTEGER;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_spawned JSONB;

-- Preview copies only: the plan document stands in for the file on the branch (no GitHub there).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_doc TEXT;

-- ---------------------------------------------------------------------------
-- Multi-user (OP T6, plan section 8). Additive. OPENPOCKET_MODE=single (the
-- default) keeps working with one implicit user, id 1, the owner.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id               BIGSERIAL PRIMARY KEY,
  github_id        BIGINT UNIQUE,
  login            TEXT NOT NULL,
  name             TEXT,
  avatar_url       TEXT,
  email            TEXT,
  status           TEXT NOT NULL DEFAULT 'active',   -- active | deleting | deleted
  engine_default   TEXT,
  is_test          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ
);

-- The implicit single-mode user. The name is filled in from OWNER_NAME on start.
INSERT INTO users (id, login) VALUES (1, 'owner') ON CONFLICT (id) DO NOTHING;
SELECT setval(pg_get_serial_sequence('users', 'id'), GREATEST((SELECT max(id) FROM users), 1));

-- Tokens are stored encrypted (per-record data key); no 'anthropic' provider row.
CREATE TABLE IF NOT EXISTS provider_connections (
  id                 BIGSERIAL PRIMARY KEY,
  user_id            BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL,                  -- github | vercel | neon
  external_id        TEXT,
  scopes             TEXT,
  access_token_enc   TEXT,
  refresh_token_enc  TEXT,
  expires_at         TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'active', -- active | revoked | error
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS provider_connections_by_user ON provider_connections (user_id, provider);

CREATE TABLE IF NOT EXISTS github_installations (
  installation_id      BIGINT PRIMARY KEY,
  user_id              BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_login        TEXT NOT NULL,
  repository_selection TEXT,
  suspended_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS github_installations_by_user ON github_installations (user_id);

-- Tasks started per user and month ('YYYY-MM'): the hosted free-tier cap.
CREATE TABLE IF NOT EXISTS usage (
  user_id        BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  month          TEXT NOT NULL,
  tasks_started  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month)
);

-- The old global settings, split: owner config for the instance, and per user.
CREATE TABLE IF NOT EXISTS instance_settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id           BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  notify_channel    TEXT,
  enhanced_security BOOLEAN NOT NULL DEFAULT FALSE,
  owner_name        TEXT,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO user_settings (user_id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS audit_log (
  id       BIGSERIAL PRIMARY KEY,
  user_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,                            -- connect | disconnect | deploy | delete | token_use
  detail   TEXT NOT NULL DEFAULT '',                 -- never a secret
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_by_user ON audit_log (user_id, id DESC);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id  TEXT PRIMARY KEY,
  source       TEXT NOT NULL DEFAULT 'github',
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- user_id on every user-owned table. NOT NULL DEFAULT 1 gives every existing
-- row the owner (the backfill) and keeps single mode inserting as before.
-- (deploy_codes is the "codes" table; task_events is "progress events".)
ALTER TABLE projects     ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE task_rounds  ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE task_events  ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE schema_waits ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE activity     ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
ALTER TABLE deploy_codes ADD COLUMN IF NOT EXISTS user_id BIGINT NOT NULL DEFAULT 1 REFERENCES users(id);
CREATE INDEX IF NOT EXISTS projects_by_user     ON projects (user_id);
CREATE INDEX IF NOT EXISTS tasks_by_user        ON tasks (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS task_rounds_by_user  ON task_rounds (user_id);
CREATE INDEX IF NOT EXISTS task_events_by_user  ON task_events (user_id);
CREATE INDEX IF NOT EXISTS schema_waits_by_user ON schema_waits (user_id);
CREATE INDEX IF NOT EXISTS activity_by_user     ON activity (user_id, id DESC);
CREATE INDEX IF NOT EXISTS deploy_codes_by_user ON deploy_codes (user_id);

-- Projects: one repo per user (the older global unique stays until T7 scopes queries).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS installation_id BIGINT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS engine TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS vercel_project_id TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS vercel_team_id TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS neon_project_id TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS neon_preview_seed_branch TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS neon_staging_branch TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS custom_domain TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS custom_domain_state TEXT;   -- pending | verified | error
ALTER TABLE projects ADD COLUMN IF NOT EXISTS staging_subdomain TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS production_branch TEXT NOT NULL DEFAULT 'production';
CREATE UNIQUE INDEX IF NOT EXISTS projects_user_repo ON projects (user_id, repo_owner, repo_name);
-- OP T7: repo and slug are unique per user, not globally, so two users can each add the same repo.
-- (Dropping a constraint the per-user index above now covers; nothing is lost.)
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_repo_owner_repo_name_key;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_slug_key;
CREATE UNIQUE INDEX IF NOT EXISTS projects_user_slug ON projects (user_id, slug);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS engine TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS copilot_issue INTEGER;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS neon_branch TEXT;

-- Per-user task numbers: the "#n" a user hears. The internal id stays global.
-- Existing tasks keep #n = id (owner); new ones take the next number for their user.
CREATE TABLE IF NOT EXISTS user_task_seq (
  user_id  BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last     BIGINT NOT NULL DEFAULT 0
);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS user_task_number BIGINT;
UPDATE tasks SET user_task_number = id WHERE user_task_number IS NULL;
INSERT INTO user_task_seq (user_id, last)
SELECT user_id, max(user_task_number) FROM tasks GROUP BY user_id
ON CONFLICT (user_id) DO UPDATE SET last = GREATEST(user_task_seq.last, EXCLUDED.last);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_user_number ON tasks (user_id, user_task_number);

CREATE OR REPLACE FUNCTION assign_user_task_number() RETURNS trigger AS $fn$
BEGIN
  IF NEW.user_task_number IS NULL THEN
    INSERT INTO user_task_seq (user_id, last) VALUES (NEW.user_id, 1)
    ON CONFLICT (user_id) DO UPDATE SET last = user_task_seq.last + 1
    RETURNING last INTO NEW.user_task_number;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tasks_user_number_trg ON tasks;
CREATE TRIGGER tasks_user_number_trg BEFORE INSERT ON tasks
  FOR EACH ROW EXECUTE FUNCTION assign_user_task_number();

-- Durable jobs (OP T8): prod batch windows, periodic refresh and cleanup.
-- Lease-locked: a runner claims a row by pushing locked_until forward; a crashed
-- runner's lease simply expires and the job is claimed again.
CREATE TABLE IF NOT EXISTS jobs (
  id            BIGSERIAL PRIMARY KEY,
  kind          TEXT NOT NULL,
  payload       JSONB NOT NULL DEFAULT '{}',
  dedupe_key    TEXT,
  run_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until  TIMESTAMPTZ,
  attempts      INT NOT NULL DEFAULT 0,
  last_error    TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | failed (gave up)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_dedupe ON jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'pending';
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (run_at) WHERE status = 'pending';

-- Kind of a task (planning | preview | review | database | workflow), see kind.ts.
-- kind_source: chosen | predicted | detected. kind_also: lesser kinds. kind_changed_from / kind_reason: last change.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind_source TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind_also TEXT[];
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind_changed_from TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind_reason TEXT;
-- Risk score 0..1 of the change (risk.ts) and the reasons behind it.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS risk_score REAL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS risk_reasons TEXT[];

-- A deploy queued by auto-deploy: the kind guard is checked again when the batch merges.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS auto_queued BOOLEAN NOT NULL DEFAULT FALSE;

-- One-at-a-time kinds (serial.ts): exclusive = a big rename/move that runs alone;
-- wait_reason = why the task waits, in a sentence for the card and task_status.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS exclusive BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS wait_reason TEXT;
-- auto_wait = one plain line when the next step is handled by itself (another task, even in another project, or a fix that re-runs it). Shown under Awaiting.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS auto_wait TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS exclusive_off BOOLEAN NOT NULL DEFAULT FALSE; -- owner overrode the exclusive flag

-- Sketches (sketch.ts): throwaway visual previews made in the conversation, before any task.
-- Not tasks: no number, no notifications. state: open | kept | made_real | discarded.
-- Sources live here; PNG/GLB artifacts live in the Cloud Storage bucket (storage keys in sketch_versions.artifacts).
CREATE TABLE IF NOT EXISTS sketches (
  id               TEXT PRIMARY KEY,
  user_id          BIGINT NOT NULL DEFAULT 1 REFERENCES users(id) ON DELETE CASCADE,
  project_id       BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL,
  title            TEXT NOT NULL,
  brief            TEXT NOT NULL DEFAULT '',
  state            TEXT NOT NULL DEFAULT 'open',
  current_version  INTEGER NOT NULL DEFAULT 0,
  kept_version     INTEGER,
  task_id          BIGINT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kept_at          TIMESTAMPTZ,
  expiry_notice_at TIMESTAMPTZ,
  draft_branch     TEXT
);
-- Copy sketches changing an existing text: the current text, shown beside each version (before / after).
ALTER TABLE sketches ADD COLUMN IF NOT EXISTS before_text TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS sketches_by_project ON sketches (project_id, state);
CREATE TABLE IF NOT EXISTS sketch_versions (
  sketch_id   TEXT NOT NULL REFERENCES sketches(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  instruction TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT '',
  artifacts   JSONB NOT NULL DEFAULT '[]',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (sketch_id, version)
);

-- A task made from kept sketches (sketch.ts makeSketchReal): the first sketch; the others point back through sketches.task_id.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS sketch_id TEXT REFERENCES sketches(id) ON DELETE SET NULL;

-- "Deploy after" (deployafter.ts): an approved prod deploy waiting in 'awaiting' for other tasks to be Live.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deploy_after JSONB;

-- "Send back after" (deployafter.ts): a follow-up stored on the task, sent when the listed tasks are Live.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS send_after JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS goes_live_with INTEGER;

-- Task #305: OpenPocket's own project passes the spike tokens to task sessions (#302 part 3).
-- Only fills an empty list, so a later change through set_extra_secrets is never overwritten.
UPDATE projects SET extra_secrets = ARRAY['SPIKE_VERCEL_TOKEN', 'SPIKE_NEON_API_KEY']
  WHERE repo_name = 'viber' AND extra_secrets = '{}';

-- OP T25: the Vercel project linked to an app, and the connection that made it.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS vercel_project_id TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS vercel_connection_id BIGINT;
-- OP T27: the Neon connection that made the app's database project (ids of the branches are in neon_*).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS neon_connection_id BIGINT;
-- Usage per agent run (usage.ts, plan #325 part 1): what each run reported, one row per (run, kind) so a
-- re-sent report does not count twice. Null means "not reported", never 0. No prompts or output text.
CREATE TABLE IF NOT EXISTS run_usage (
  id                 BIGSERIAL PRIMARY KEY,
  task_id            BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  round_id           BIGINT,
  project_id         BIGINT NOT NULL,
  run_id             BIGINT,
  kind               TEXT NOT NULL DEFAULT 'session',
  input_tokens       BIGINT,
  output_tokens      BIGINT,
  cache_read_tokens  BIGINT,
  cache_write_tokens BIGINT,
  cost_usd           NUMERIC(10,4),
  duration_ms        BIGINT,
  api_ms             BIGINT,
  turns              INTEGER,
  actions_billable_ms BIGINT,
  model              TEXT,
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS run_usage_run ON run_usage (run_id, kind);
CREATE INDEX IF NOT EXISTS run_usage_day ON run_usage (recorded_at, project_id);
CREATE INDEX IF NOT EXISTS run_usage_task ON run_usage (task_id);
-- Usage per machine (OP #506, plan #480 part 8): where the run happened and how it was paid. billing is 'subscription'
-- (usage only, no dollars, outside the money limit), 'api_key' (real dollars, counted) or null (GitHub Actions, as before).
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS machine_id BIGINT;
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS billing TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS settle_push BOOLEAN NOT NULL DEFAULT FALSE; -- owner follow-up done: one push when the task reaches Ready or Needs action

-- GitHub Actions runs with their billable time (actionsbilling.ts, plan #325 part 2). One row per run,
-- filled by a sweep over each onboarded repo, so runs OpenPocket did not start (checks, previews, deploys)
-- count too. task_id is set when the run title carries a task number.
CREATE TABLE IF NOT EXISTS actions_runs (
  run_id         BIGINT PRIMARY KEY,
  project_id     BIGINT NOT NULL,
  task_id        BIGINT,
  workflow       TEXT NOT NULL DEFAULT '',
  kind           TEXT NOT NULL DEFAULT 'other',
  event          TEXT,
  ubuntu_ms      BIGINT NOT NULL DEFAULT 0,
  windows_ms     BIGINT NOT NULL DEFAULT 0,
  macos_ms       BIGINT NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(10,4) NOT NULL DEFAULT 0,
  run_started_at TIMESTAMPTZ,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS actions_runs_day ON actions_runs (run_started_at, project_id);
CREATE INDEX IF NOT EXISTS actions_runs_task ON actions_runs (task_id);

-- Hosting and database cost per provider and month (provider-generic). source: api (read from the provider's
-- billing API), estimate, or unavailable (amount null: nothing could be read and there is no basis to guess).
-- project_id 0 means the cost is not split by project.
CREATE TABLE IF NOT EXISTS cost_snapshots (
  provider    TEXT NOT NULL,
  project_id  BIGINT NOT NULL DEFAULT 0,
  period      TEXT NOT NULL,
  amount_usd  NUMERIC(10,2),
  source      TEXT NOT NULL,
  note        TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, project_id, period)
);

-- Usage limits (usagelimits.ts, plan #325 part 4). One row: the monthly agent money limit (API-equivalent
-- dollars), always on. usage_alerts keeps one row per warning already sent, so each goes out once per period.
CREATE TABLE IF NOT EXISTS usage_settings (
  id                INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  monthly_limit_usd NUMERIC(10,2) NOT NULL DEFAULT 100,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO usage_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
CREATE TABLE IF NOT EXISTS usage_alerts (
  key     TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Why a task is held: set when a new run could not start because of a limit, cleared when it resumes.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS usage_pause TEXT;

-- Autopilot settings per project (null: the defaults, off) and named templates applied to projects.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS autopilot JSONB;
CREATE TABLE IF NOT EXISTS autopilot_templates (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL DEFAULT 1 REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  settings    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

-- Autopilot engine: the action behind an audit row (task_rounds kind 'autopilot'), and when it approved a task.
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS auto_action TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS autopilot_approved_at TIMESTAMPTZ;

-- Prod train (plan #368 part 2, prodtrain.ts). A batch of approved tasks that go to prod together, kept in rows so
-- any instance can run its departure. Not used by any caller yet.
-- status: open | departing | merging | deploying | stalled | done | failed | cancelled
-- stalled = no deploy report by the deadline; it keeps the lock until the owner re-runs or marks it live.
CREATE TABLE IF NOT EXISTS prod_batches (
  id               BIGSERIAL PRIMARY KEY,
  project_id       BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status           TEXT NOT NULL,
  opened_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  window_closes_at TIMESTAMPTZ NOT NULL,
  hard_deadline_at TIMESTAMPTZ NOT NULL,
  locked_by        TEXT,
  locked_until     TIMESTAMPTZ,
  attempts         INTEGER NOT NULL DEFAULT 0,
  deploy_sha       TEXT,
  deploy_run_id    BIGINT,
  merged_at        TIMESTAMPTZ,
  finished_at      TIMESTAMPTZ,
  result           TEXT,
  note             TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS prod_batches_one_open ON prod_batches (project_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS prod_batches_one_inflight ON prod_batches (project_id)
  WHERE status IN ('departing', 'merging', 'deploying', 'stalled');
CREATE TABLE IF NOT EXISTS prod_batch_members (
  batch_id      BIGINT NOT NULL REFERENCES prod_batches(id) ON DELETE CASCADE,
  task_id       BIGINT NOT NULL,
  pr_number     INTEGER NOT NULL,
  force         BOOLEAN NOT NULL DEFAULT false,
  approved_sha  TEXT,
  state         TEXT NOT NULL,   -- boarding | waiting_checks | ready | merged | skipped | left
  waiting_since TIMESTAMPTZ,
  skip_reason   TEXT,
  merge_sha     TEXT,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, task_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS prod_batch_members_one_live ON prod_batch_members (task_id)
  WHERE state IN ('boarding', 'waiting_checks', 'ready');

-- Task events (plan #366 layer 1, task #395): every event that can move a task, from any source,
-- is stored here by recordEvent() before it is handled. Additive. dedupe_key is GitHub's delivery id.
CREATE TABLE IF NOT EXISTS task_event_log (
  id          BIGSERIAL PRIMARY KEY,
  type        TEXT NOT NULL,
  source      TEXT NOT NULL,
  task_id     BIGINT REFERENCES tasks(id) ON DELETE CASCADE,
  repo        TEXT NOT NULL,
  branch      TEXT,
  sha         TEXT,
  run_id      BIGINT,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key  TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_at  TIMESTAMPTZ,
  result      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS task_event_log_dedupe ON task_event_log (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_event_log_by_task ON task_event_log (task_id, id DESC);

-- Task transitions (plan #366 part E2, task #399): one row per real change of a task's state or prod_state,
-- written by the one logging function in repos/tasks.ts. Additive, log only.
CREATE TABLE IF NOT EXISTS task_transitions (
  id         BIGSERIAL PRIMARY KEY,
  task_id    BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field      TEXT NOT NULL DEFAULT 'state',   -- state | prod_state
  from_state TEXT,                            -- null on creation
  to_state   TEXT,
  cause      TEXT NOT NULL,                   -- event id or operation
  actor      TEXT NOT NULL,
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_transitions_by_task ON task_transitions (task_id, id);

-- ---------------------------------------------------------------------------
-- MCP OAuth authorization server (OP T10, plan section 4.4). Additive. Every
-- secret value (authorization code, access token, refresh token) is stored as
-- its SHA-256 hash only.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id      TEXT PRIMARY KEY,
  client_name    TEXT,
  redirect_uris  TEXT[] NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash       TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id       TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  code_challenge  TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS oauth_codes_by_user ON oauth_codes (user_id);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash   TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,                 -- access | refresh
  family_id    TEXT NOT NULL,                 -- one per authorization; reuse of a refresh token revokes the family
  client_id    TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,                   -- refresh tokens: rotated away
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_tokens_by_family ON oauth_tokens (family_id);
CREATE INDEX IF NOT EXISTS oauth_tokens_by_user ON oauth_tokens (user_id);

-- Per-user notifications and task numbers (OP T17). Additive.
-- notify_channels: the user's own secret ntfy topic, optional email, optional WhatsApp
-- number (stored only; sending is a later task). users.task_seq / tasks.user_seq give each
-- user their own "#1, #2, ..." while tasks.id stays global.
CREATE TABLE IF NOT EXISTS notify_channels (
  user_id     BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ntfy_topic  TEXT NOT NULL UNIQUE,
  email       TEXT,
  whatsapp    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  rotated_at  TIMESTAMPTZ
);
-- OP T33: per-user enhanced security (codes are sent to the user's channel, never spoken).
ALTER TABLE notify_channels ADD COLUMN IF NOT EXISTS enhanced_security BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS task_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS user_seq INTEGER;
-- Backfill once: the owner keeps their existing numbers, others count from 1 in creation order.
UPDATE tasks SET user_seq = CASE WHEN user_id = 1 THEN id::int ELSE NULL END WHERE user_seq IS NULL AND user_id = 1;
UPDATE tasks t SET user_seq = n.rn FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY id) AS rn FROM tasks WHERE user_id <> 1) n WHERE t.id = n.id AND t.user_seq IS NULL;
UPDATE users u SET task_seq = GREATEST(u.task_seq, COALESCE((SELECT max(user_seq) FROM tasks t WHERE t.user_id = u.id), 0));
CREATE UNIQUE INDEX IF NOT EXISTS tasks_user_seq ON tasks (user_id, user_seq);

-- Per-project settings (plan #366 S1). Code defaults live in settings.ts; a missing row means the default.
CREATE TABLE IF NOT EXISTS settings (
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      JSONB NOT NULL,
  changed_by TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, key)
);

-- Layered settings (plan #434 Q21/Q22): rows for the org, a project or a task. scope_id is the org id (1), project id or task id.
-- The old primary key (project_id, key) goes; existing rows are project rows and keep working.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'project';
ALTER TABLE settings ADD COLUMN IF NOT EXISTS scope_id BIGINT;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS locked BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_pkey;
ALTER TABLE settings ALTER COLUMN project_id DROP NOT NULL;
UPDATE settings SET scope_id = project_id WHERE scope_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS settings_by_scope ON settings (scope, scope_id, key);
-- Which settings layer decided a transition (org, project, task or default); null when no setting was involved.
ALTER TABLE task_transitions ADD COLUMN IF NOT EXISTS layer TEXT;

-- Moves the lifecycle table does not list (task #420 R-B): each is a bug in the code that asked for the write.
CREATE TABLE IF NOT EXISTS lifecycle_bugs (
  id         BIGSERIAL PRIMARY KEY,
  task_id    BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  from_state TEXT,
  to_state   TEXT NOT NULL,
  cause      TEXT NOT NULL,
  reason     TEXT NOT NULL,
  enforced   BOOLEAN NOT NULL DEFAULT false,
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Stuck safety net (task #420 R-C): the open catch on a task, and a log of every catch (each one is a bug: an event never came).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS stuck JSONB;
CREATE TABLE IF NOT EXISTS stuck_catches (
  id            BIGSERIAL PRIMARY KEY,
  task_id       BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  state         TEXT NOT NULL,
  deadline_key  TEXT,
  missing_event TEXT,
  overdue_min   INTEGER NOT NULL DEFAULT 0,
  action        TEXT NOT NULL,            -- retry | mark | wait
  at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- OP T26: the fixed three environments per project (preview per PR, staging = main, production branch).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS staging_subdomain TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS production_branch TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS environments JSONB;

-- OP T34: custom domain on the Vercel production project (staging_subdomain exists from T26).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS custom_domain TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS custom_domain_state TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS custom_domain_instructions JSONB;

-- Plain notes the owner adds to a task in any stage. Never start a run; the next run's brief carries them.
CREATE TABLE IF NOT EXISTS task_comments (
  id         BIGSERIAL PRIMARY KEY,
  task_id    BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author     TEXT NOT NULL DEFAULT 'owner',
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_comments_by_task ON task_comments (task_id, id);

-- Organisations (OP #438 builds on plan 434 T12, task 429). Everything a team shares is owned by an org, never by one user:
-- installations, projects. `user_id` stays as "who did it". Every user gets an org of one.
CREATE TABLE IF NOT EXISTS orgs (
  id          BIGSERIAL PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'active',   -- active | deleting | deleted
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS org_members (
  id         BIGSERIAL PRIMARY KEY,
  org_id     BIGINT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'owner',     -- owner | admin | contributor | viewer
  status     TEXT NOT NULL DEFAULT 'active',    -- active | removed
  joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  UNIQUE (org_id, user_id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS default_org_id BIGINT REFERENCES orgs(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE github_installations ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
CREATE INDEX IF NOT EXISTS projects_by_installation ON projects (installation_id, lower(repo_owner), lower(repo_name));

-- Every user without a membership gets an org of one (idempotent: only users with no membership).
INSERT INTO orgs (slug, name, created_by)
  SELECT lower(regexp_replace(u.login, '[^a-zA-Z0-9]+', '-', 'g')) || '-' || u.id, COALESCE(u.name, u.login), u.id
  FROM users u WHERE NOT EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = u.id)
  ON CONFLICT (slug) DO NOTHING;
INSERT INTO org_members (org_id, user_id, role)
  SELECT o.id, o.created_by, 'owner' FROM orgs o
  WHERE o.created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM org_members m WHERE m.user_id = o.created_by)
  ON CONFLICT DO NOTHING;
UPDATE users u SET default_org_id = (SELECT m.org_id FROM org_members m WHERE m.user_id = u.id AND m.status = 'active' ORDER BY m.id LIMIT 1) WHERE u.default_org_id IS NULL;
UPDATE projects p SET org_id = (SELECT default_org_id FROM users u WHERE u.id = p.user_id) WHERE p.org_id IS NULL;
UPDATE github_installations g SET org_id = (SELECT default_org_id FROM users u WHERE u.id = g.user_id) WHERE g.org_id IS NULL;

-- Account page (T15): tasks held because a connection was revoked (the provider's name), resumed on reconnect.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS connection_pause TEXT;
-- Status of the user's Claude API key (T22 writes it): only the last four characters, never the key.
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS api_key_last4 TEXT;

-- Delete my account (T16): a tombstone keeps only a hash of the GitHub id (so a deleted account is recognisable, never readable).
CREATE TABLE IF NOT EXISTS user_tombstones (
  github_id_hash  TEXT PRIMARY KEY,
  deleted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS deletion_notified_at TIMESTAMPTZ;

-- Copilot engine (T20/T21): the issue handed to the cloud agent, its draft PR's branch, and a quota pause.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS issue_number INTEGER;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS copilot_actions_checks BOOLEAN NOT NULL DEFAULT FALSE;

-- R-H (plan #366): kind flags and sub-state in storage. Additive; the old kind / kind_also / change_type / task_type
-- columns stay for one release. parts = {database, code, workflow, review, plan}; plan folds task_type in.
-- Written by updateTask/createTask (parts.ts); rows without parts are backfilled here, once.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS parts JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS substate TEXT;
UPDATE tasks SET parts = jsonb_build_object(
  'database', COALESCE(kind = 'database' OR 'database' = ANY(kind_also), false),
  'code', COALESCE(kind = 'preview' OR 'preview' = ANY(kind_also), false),
  'workflow', COALESCE(kind = 'workflow' OR 'workflow' = ANY(kind_also), false),
  'review', COALESCE(kind = 'review' OR 'review' = ANY(kind_also), false),
  'plan', COALESCE(task_type = 'planning' OR kind = 'planning' OR 'planning' = ANY(kind_also), false))
WHERE parts IS NULL;
UPDATE tasks SET substate = CASE
  WHEN state = 'merged' THEN COALESCE(prod_state, 'deploying')
  WHEN state IN ('working', 'queued') AND run_active THEN 'running'
  WHEN state IN ('pr_open', 'preview_ready') THEN CASE
    WHEN manual IS NOT NULL THEN 'manual_step'
    WHEN conflicts THEN 'conflict'
    WHEN checks = 'running' THEN 'checks_running'
    WHEN checks = 'failed' THEN 'checks_failed'
    WHEN preview_deploy = 'running' THEN 'preview_building'
    WHEN preview_deploy IN ('failed', 'cancelled') THEN 'preview_failed'
    ELSE 'ready' END
  END
WHERE substate IS NULL AND state IN ('merged', 'working', 'queued', 'pr_open', 'preview_ready');

-- Task sizing (#424): effort score, the plan a task came from, and the stored size choice on the planning task.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS plan_task_id INTEGER;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS effort_estimate INTEGER;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS effort_actual JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS offer_choice TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS offer_recommended TEXT;

-- Computer ("Do it") tasks and the big-task runner (#446). Additive only.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS is_computer BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS computer_items JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS big_steps JSONB;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS big_sendbacks JSONB;

-- OP T35: providers the person said no to on this task (never asked about again within the task).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS jit_declined TEXT[] NOT NULL DEFAULT '{}';

-- Not used yet (invites arrive with the members page). token_hash is a SHA-256, like oauth_tokens.
CREATE TABLE IF NOT EXISTS org_invites (
  id           BIGSERIAL PRIMARY KEY,
  org_id       BIGINT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'admin',
  project_id   BIGINT REFERENCES projects(id) ON DELETE CASCADE,
  project_role TEXT,
  token_hash   TEXT NOT NULL UNIQUE,
  invited_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  expires_at   TIMESTAMPTZ NOT NULL,
  accepted_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  accepted_at  TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_invites_by_org ON org_invites (org_id);

-- Project level membership. Org owners and admins reach every project of the org without a row.
CREATE TABLE IF NOT EXISTS project_members (
  project_id  BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'contributor',   -- project_admin | contributor | qa | viewer
  added_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);

-- Every new user gets an org of one with themselves as owner (single mode's user 1 included).
CREATE OR REPLACE FUNCTION org_for_new_user() RETURNS trigger AS $fn$
DECLARE
  new_org BIGINT;
  base    TEXT;
BEGIN
  IF NEW.default_org_id IS NOT NULL THEN RETURN NEW; END IF;
  base := lower(regexp_replace(coalesce(NULLIF(NEW.login, ''), 'org'), '[^a-zA-Z0-9]+', '-', 'g'));
  INSERT INTO orgs (slug, name, created_by)
    VALUES (base || '-' || NEW.id, coalesce(NULLIF(NEW.name, ''), NEW.login), NEW.id)
    RETURNING id INTO new_org;
  INSERT INTO org_members (org_id, user_id, role) VALUES (new_org, NEW.id, 'owner');
  UPDATE users SET default_org_id = new_org WHERE id = NEW.id;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS users_org_trg ON users;
CREATE TRIGGER users_org_trg AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION org_for_new_user();

-- org_id on every owned table. Nullable at the column level so old inserts keep working: a trigger fills it
-- from the row's user_id, and the backfill below covers existing rows. A test fails when a row has none.
ALTER TABLE tasks                 ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE task_rounds           ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE task_events           ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE schema_waits          ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE activity              ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE deploy_codes          ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE provider_connections  ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE audit_log             ADD COLUMN IF NOT EXISTS org_id BIGINT REFERENCES orgs(id);
ALTER TABLE audit_log             ADD COLUMN IF NOT EXISTS actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION fill_org_id() RETURNS trigger AS $fn$
BEGIN
  IF NEW.org_id IS NULL THEN
    SELECT default_org_id INTO NEW.org_id FROM users WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS projects_org_trg             ON projects;
DROP TRIGGER IF EXISTS tasks_org_trg                ON tasks;
DROP TRIGGER IF EXISTS task_rounds_org_trg          ON task_rounds;
DROP TRIGGER IF EXISTS task_events_org_trg          ON task_events;
DROP TRIGGER IF EXISTS schema_waits_org_trg         ON schema_waits;
DROP TRIGGER IF EXISTS activity_org_trg             ON activity;
DROP TRIGGER IF EXISTS deploy_codes_org_trg         ON deploy_codes;
DROP TRIGGER IF EXISTS github_installations_org_trg ON github_installations;
DROP TRIGGER IF EXISTS provider_connections_org_trg ON provider_connections;
DROP TRIGGER IF EXISTS audit_log_org_trg            ON audit_log;
CREATE TRIGGER projects_org_trg             BEFORE INSERT ON projects             FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER tasks_org_trg                BEFORE INSERT ON tasks                FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER task_rounds_org_trg          BEFORE INSERT ON task_rounds          FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER task_events_org_trg          BEFORE INSERT ON task_events          FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER schema_waits_org_trg         BEFORE INSERT ON schema_waits         FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER activity_org_trg             BEFORE INSERT ON activity             FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER deploy_codes_org_trg         BEFORE INSERT ON deploy_codes         FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER github_installations_org_trg BEFORE INSERT ON github_installations FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER provider_connections_org_trg BEFORE INSERT ON provider_connections FOR EACH ROW EXECUTE FUNCTION fill_org_id();
CREATE TRIGGER audit_log_org_trg            BEFORE INSERT ON audit_log            FOR EACH ROW EXECUTE FUNCTION fill_org_id();

UPDATE tasks                x SET org_id = p.org_id FROM projects p WHERE x.org_id IS NULL AND p.id = x.project_id;
UPDATE task_rounds          x SET org_id = t.org_id FROM tasks t WHERE x.org_id IS NULL AND t.id = x.task_id;
UPDATE task_events          x SET org_id = t.org_id FROM tasks t WHERE x.org_id IS NULL AND t.id = x.task_id;
UPDATE schema_waits         x SET org_id = p.org_id FROM projects p WHERE x.org_id IS NULL AND p.id = x.project_id;
UPDATE activity             x SET org_id = u.default_org_id FROM users u WHERE x.org_id IS NULL AND u.id = x.user_id;
UPDATE deploy_codes         x SET org_id = u.default_org_id FROM users u WHERE x.org_id IS NULL AND u.id = x.user_id;
UPDATE provider_connections x SET org_id = u.default_org_id FROM users u WHERE x.org_id IS NULL AND u.id = x.user_id;
UPDATE audit_log            x SET org_id = u.default_org_id FROM users u WHERE x.org_id IS NULL AND u.id = x.user_id;
CREATE INDEX IF NOT EXISTS projects_by_org ON projects (org_id);
CREATE INDEX IF NOT EXISTS tasks_by_org    ON tasks (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activity_by_org ON activity (org_id, id DESC);
-- Projects belong to the org: one repo once per org (the per-user index stays, it is implied by it).
CREATE UNIQUE INDEX IF NOT EXISTS projects_org_repo ON projects (org_id, repo_owner, repo_name);

-- Attribution: who did it, next to the old text columns, which stay for old rows.
ALTER TABLE tasks            ADD COLUMN IF NOT EXISTS created_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_transitions ADD COLUMN IF NOT EXISTS actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE task_comments    ADD COLUMN IF NOT EXISTS author_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
UPDATE tasks SET created_by_user_id = user_id WHERE created_by_user_id IS NULL;
CREATE OR REPLACE FUNCTION fill_created_by() RETURNS trigger AS $fn$
BEGIN
  IF NEW.created_by_user_id IS NULL THEN NEW.created_by_user_id := NEW.user_id; END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tasks_created_by_trg ON tasks;
CREATE TRIGGER tasks_created_by_trg BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION fill_created_by();

-- Task numbers per project, Jira-style: OP-12. Each project has a short code and its own counter.
-- Existing tasks keep their current number (the user's number, else the id) with the project's prefix;
-- new tasks continue from the highest number in their project.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS task_counter BIGINT NOT NULL DEFAULT 0;
ALTER TABLE tasks    ADD COLUMN IF NOT EXISTS project_number BIGINT;
DO $codes$
DECLARE
  p     RECORD;
  base  TEXT;
  cand  TEXT;
  n     INT;
BEGIN
  FOR p IN SELECT id, org_id, name, slug FROM projects WHERE code IS NULL ORDER BY id LOOP
    base := upper(substr(regexp_replace(coalesce(NULLIF(p.name, ''), p.slug), '[^a-zA-Z0-9]', '', 'g'), 1, 3));
    IF base = '' THEN base := 'PRJ'; END IF;
    cand := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM projects x WHERE x.org_id IS NOT DISTINCT FROM p.org_id AND x.code = cand) LOOP
      n := n + 1;
      cand := base || n;
    END LOOP;
    UPDATE projects SET code = cand WHERE id = p.id;
  END LOOP;
END
$codes$;
UPDATE tasks SET project_number = COALESCE(user_task_number, id) WHERE project_number IS NULL;
UPDATE projects p SET task_counter = GREATEST(p.task_counter, COALESCE((SELECT max(t.project_number) FROM tasks t WHERE t.project_id = p.id), 0));
CREATE UNIQUE INDEX IF NOT EXISTS projects_org_code ON projects (org_id, code);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_project_number ON tasks (project_id, project_number);

CREATE OR REPLACE FUNCTION assign_project_task_number() RETURNS trigger AS $fn$
BEGIN
  IF NEW.project_number IS NULL THEN
    UPDATE projects SET task_counter = task_counter + 1 WHERE id = NEW.project_id RETURNING task_counter INTO NEW.project_number;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS tasks_project_number_trg ON tasks;
CREATE TRIGGER tasks_project_number_trg BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION assign_project_task_number();

-- A new project gets a code when it has none (the backfill above only covers rows that existed).
CREATE OR REPLACE FUNCTION assign_project_code() RETURNS trigger AS $fn$
DECLARE
  base TEXT;
  cand TEXT;
  n    INT := 1;
BEGIN
  IF NEW.code IS NULL THEN
    base := upper(substr(regexp_replace(coalesce(NULLIF(NEW.name, ''), NEW.slug), '[^a-zA-Z0-9]', '', 'g'), 1, 3));
    IF base = '' THEN base := 'PRJ'; END IF;
    cand := base;
    WHILE EXISTS (SELECT 1 FROM projects x WHERE x.org_id IS NOT DISTINCT FROM NEW.org_id AND x.code = cand) LOOP
      n := n + 1;
      cand := base || n;
    END LOOP;
    NEW.code := cand;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS projects_z_code_trg ON projects;
CREATE TRIGGER projects_z_code_trg BEFORE INSERT ON projects FOR EACH ROW EXECUTE FUNCTION assign_project_code();

-- Approvals core (OP #439, part 2 of plan #434). Approval rules are "policies": per org (project_id NULL, the default) or per
-- project, per environment (staging | prod), one row per leg (1 = tech, 2 = design, 3 = business; the label is renamable per org).
-- A leg is named by a member (user_id) or a project role; nobody named means the org owner. `task_approvals` is the resolved list
-- a task gets when it is created; `approval_decisions` is the audit trail of every decision, human or agent.
CREATE TABLE IF NOT EXISTS approval_policies (
  id            BIGSERIAL PRIMARY KEY,
  org_id        BIGINT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id    BIGINT REFERENCES projects(id) ON DELETE CASCADE,
  environment   TEXT NOT NULL DEFAULT 'prod',          -- staging | prod
  leg           INT NOT NULL,                          -- 1..3
  label         TEXT NOT NULL,
  approver_role TEXT,                                  -- project_admin | contributor, or NULL
  approver_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  is_template   BOOLEAN NOT NULL DEFAULT FALSE,
  template_name TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_policies_by_scope ON approval_policies (org_id, project_id, environment, leg);

-- Per-member approval settings, the same shape for humans and the agent (agent = TRUE, user_id NULL).
CREATE TABLE IF NOT EXISTS member_approval_settings (
  id              BIGSERIAL PRIMARY KEY,
  project_id      BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  org_id          BIGINT REFERENCES orgs(id),
  user_id         BIGINT REFERENCES users(id) ON DELETE CASCADE,
  agent           BOOLEAN NOT NULL DEFAULT FALSE,
  risk_limit      NUMERIC(3,2),                        -- NULL = no cap beyond the project's rules
  change_kinds    TEXT[],                              -- NULL = any kind
  legs            INT[],                               -- NULL = any leg
  can_override    BOOLEAN,                             -- NULL = the role default (project admin and above)
  updated_by      BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS member_approval_user ON member_approval_settings (project_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS member_approval_agent ON member_approval_settings (project_id) WHERE agent;

CREATE TABLE IF NOT EXISTS task_approvals (
  id            BIGSERIAL PRIMARY KEY,
  task_id       BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  org_id        BIGINT REFERENCES orgs(id),
  environment   TEXT NOT NULL,
  leg           INT NOT NULL,
  label         TEXT NOT NULL,
  approver_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  approver_agent BOOLEAN NOT NULL DEFAULT FALSE,
  fallback      BOOLEAN NOT NULL DEFAULT FALSE,        -- the org owner stood in because nobody was named
  status        TEXT NOT NULL DEFAULT 'pending',       -- pending | approved | rejected
  decided_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_approvals_by_task ON task_approvals (task_id, environment, leg);

CREATE TABLE IF NOT EXISTS approval_decisions (
  id            BIGSERIAL PRIMARY KEY,
  task_id       BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  org_id        BIGINT REFERENCES orgs(id),
  environment   TEXT NOT NULL,
  leg           INT,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  actor_agent   BOOLEAN NOT NULL DEFAULT FALSE,
  decision      TEXT NOT NULL,                         -- approved | rejected | refused | handed_over | override | bypass
  reason        TEXT NOT NULL DEFAULT '',
  risk          NUMERIC(3,2),
  at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_decisions_by_task ON approval_decisions (task_id, id);
CREATE INDEX IF NOT EXISTS approval_decisions_by_org ON approval_decisions (org_id, at DESC);

-- Zero human approvals: only an owner switches it on; every agent decision is audited and summarised weekly.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS zero_human_approval BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS zero_human_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS zero_human_at TIMESTAMPTZ;
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS zero_human_summary_at TIMESTAMPTZ;

DROP TRIGGER IF EXISTS member_approval_org_trg ON member_approval_settings;
CREATE OR REPLACE FUNCTION fill_org_from_project() RETURNS trigger AS $fn$
BEGIN
  IF NEW.org_id IS NULL THEN SELECT org_id INTO NEW.org_id FROM projects WHERE id = NEW.project_id; END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
CREATE TRIGGER member_approval_org_trg BEFORE INSERT ON member_approval_settings FOR EACH ROW EXECUTE FUNCTION fill_org_from_project();

-- Transient API errors in a coding run are retried with backoff (transient.ts).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS transient_retries INT NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS transient_retry_at TIMESTAMPTZ;

-- When "Checks running" began, so a safety net can re-read GitHub for ones that stay up (checkstate.ts, OP #471).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checks_running_since TIMESTAMPTZ;

-- OP #479: in_between (lighter checks, no preview) or final (full checks and preview); null = final.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS round_mode TEXT;

-- OP #496 (part 2 of the team UI, plan #482 Q1): workspaces sit between an org and its projects. Every org has one
-- default workspace named like the org; existing projects go into it. No moving projects between workspaces yet.
-- A guest is an org member with role 'guest' (no new table): they see only the projects they are added to.
CREATE TABLE IF NOT EXISTS workspaces (
  id          BIGSERIAL PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  is_default  BOOLEAN NOT NULL DEFAULT FALSE,
  created_by  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_one_default ON workspaces (org_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS workspaces_by_org ON workspaces (org_id);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS workspace_id BIGINT REFERENCES workspaces(id);

CREATE OR REPLACE FUNCTION workspace_for_new_org() RETURNS trigger AS $fn$
BEGIN
  INSERT INTO workspaces (org_id, name, is_default, created_by) VALUES (NEW.id, NEW.name, TRUE, NEW.created_by)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS orgs_workspace_trg ON orgs;
CREATE TRIGGER orgs_workspace_trg AFTER INSERT ON orgs FOR EACH ROW EXECUTE FUNCTION workspace_for_new_org();

CREATE OR REPLACE FUNCTION fill_workspace_id() RETURNS trigger AS $fn$
BEGIN
  IF NEW.workspace_id IS NULL AND NEW.org_id IS NOT NULL THEN
    SELECT id INTO NEW.workspace_id FROM workspaces WHERE org_id = NEW.org_id AND is_default;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS projects_workspace_trg ON projects;
-- Runs after projects_org_trg (alphabetical order of trigger names) so org_id is already filled.
CREATE TRIGGER projects_workspace_trg BEFORE INSERT ON projects FOR EACH ROW EXECUTE FUNCTION fill_workspace_id();

INSERT INTO workspaces (org_id, name, is_default, created_by)
  SELECT o.id, o.name, TRUE, o.created_by FROM orgs o WHERE NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.org_id = o.id AND w.is_default)
  ON CONFLICT DO NOTHING;
UPDATE projects p SET workspace_id = (SELECT w.id FROM workspaces w WHERE w.org_id = p.org_id AND w.is_default) WHERE p.workspace_id IS NULL AND p.org_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS projects_by_workspace ON projects (workspace_id);

-- OP #504 (plan #480 part 1): runner machines. Where a coding run happens. GitHub Actions is the built-in machine
-- (kind github_actions, one per org, made on demand); local_agent machines pull jobs over HTTPS (runner.ts).
CREATE TABLE IF NOT EXISTS runners (
  id               BIGSERIAL PRIMARY KEY,
  org_id           BIGINT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  owner_user_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL DEFAULT 'local_agent',
  disabled         BOOLEAN NOT NULL DEFAULT FALSE,
  capacity         INT NOT NULL DEFAULT 2,
  -- subscription (the machine's own Claude login) or api_key (pushed from OpenPocket, never shown again)
  auth_mode        TEXT NOT NULL DEFAULT 'subscription',
  allow_app        BOOLEAN NOT NULL DEFAULT FALSE,
  allow_simulator  BOOLEAN NOT NULL DEFAULT FALSE,
  allow_browser    BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_projects BIGINT[] NOT NULL DEFAULT '{}',
  profile          JSONB NOT NULL DEFAULT '{}',
  credential_hash  TEXT,
  last_seen_at     TIMESTAMPTZ,
  agent_version    TEXT,
  load             JSONB,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS runners_by_org ON runners (org_id);
CREATE UNIQUE INDEX IF NOT EXISTS runners_credential ON runners (credential_hash) WHERE credential_hash IS NOT NULL;

-- One-time pairing codes: single use, 15 minutes, stored as a hash.
CREATE TABLE IF NOT EXISTS runner_enrollments (
  id         BIGSERIAL PRIMARY KEY,
  runner_id  BIGINT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

-- A run sent to a local machine. Leased: the agent renews it; an expired lease feeds the stuck path (Q11: one retry
-- on the next machine when no commits were pushed).
CREATE TABLE IF NOT EXISTS runner_jobs (
  id            BIGSERIAL PRIMARY KEY,
  runner_id     BIGINT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
  task_id       BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  op            TEXT NOT NULL DEFAULT 'start',
  payload       JSONB NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued',   -- queued, leased, done, cancelled, lost
  lease_until   TIMESTAMPTZ,
  pushed        BOOLEAN NOT NULL DEFAULT FALSE,
  cancel        BOOLEAN NOT NULL DEFAULT FALSE,
  attempt       INT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS runner_jobs_by_runner ON runner_jobs (runner_id, status);
CREATE INDEX IF NOT EXISTS runner_jobs_by_task ON runner_jobs (task_id);

-- Placement: per project preset and list (null list = the preset's), asleep choice; per task override; where each round ran.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS placement_preset TEXT NOT NULL DEFAULT 'always_github';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS placement_list BIGINT[];
ALTER TABLE projects ADD COLUMN IF NOT EXISTS asleep_choice TEXT NOT NULL DEFAULT 'wait_then_fall';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS asleep_choice TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS machine_id BIGINT REFERENCES runners(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS machine_wait_since TIMESTAMPTZ;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS machine_id BIGINT REFERENCES runners(id) ON DELETE SET NULL;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS machine_name TEXT;
-- OP #536: the Claude model asked for on this run (the run's own usage report, run_usage.model, wins when shown).
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS model TEXT;

-- Live preview through a Cloudflare Tunnel (OP #513): one stable hostname per machine, made by OpenPocket when Cloudflare is configured.
ALTER TABLE runners ADD COLUMN IF NOT EXISTS keep_available BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS auto_restart BOOLEAN NOT NULL DEFAULT FALSE;
-- OP #536: the Claude model for runs on this machine ('sonnet' or 'opus'); NULL follows the project (Sonnet unless it picked Opus).
ALTER TABLE runners ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS tunnel_id TEXT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS tunnel_hostname TEXT;

-- Live progress for machine runs (OP #528): when the machine took the job, what it is doing, and its run log
-- (the newest 512 KB; log_bytes counts everything ever sent, so a reader can follow it). Kept after the run, cleared after 30 days.
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS phase TEXT;
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS outcome TEXT;
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS log TEXT NOT NULL DEFAULT '';
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS log_bytes BIGINT NOT NULL DEFAULT 0;
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS log_at TIMESTAMPTZ;

-- Releasing jobs after a machine restart (OP #532, machinerelease.ts): heartbeats in a row the agent did not list the job,
-- why a job was released (restart, missing, silent, lease), and what the agent last said it runs.
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS missed_beats INT NOT NULL DEFAULT 0;
ALTER TABLE runner_jobs ADD COLUMN IF NOT EXISTS lost_reason TEXT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS agent_boot_id TEXT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS reported_jobs BIGINT[];
ALTER TABLE runners ADD COLUMN IF NOT EXISTS reported_at TIMESTAMPTZ;

-- Settings, users and project settings (OP #497, part 3 of plan #482).
-- A project can be archived (hidden, nothing runs); a renamed project code keeps its old code as an alias so old refs still resolve.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS project_code_aliases (
  org_id     BIGINT REFERENCES orgs(id) ON DELETE CASCADE,
  code       TEXT NOT NULL,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS project_code_aliases_org_code ON project_code_aliases (org_id, code);

-- Coding agent per round (OP #535, coder.ts): the task's own choice (null = the project's rule), and per round and usage row
-- who really did the work (claude or grok), its model and, when Grok was wanted but Claude ran, why.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS coder TEXT;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS coder TEXT;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS coder_model TEXT;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS coder_note TEXT;
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS coder TEXT;

-- First-run journey (OP #500): what a project started from /welcome is, a website or a mobile app. NULL for the rest.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS app_type TEXT;
-- A project can be a website and a mobile app. app_type stays (the first of them, website first) for anything that reads one value.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS app_types TEXT[];
UPDATE projects SET app_types = ARRAY[app_type] WHERE app_types IS NULL AND app_type IS NOT NULL;

-- Smarter checks and previews (OP #534, previewrule.ts). preview_choice: the owner's one-tap switch (null = the automatic
-- guess), preview_guess: what the guess says; head_sha: the PR's head when last read; preview_sha: the commit the current preview was built from, so a preview
-- task is never Ready on an older build; preview_label: the label last put on the PR for the pipeline (op-preview / op-no-preview).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_choice BOOLEAN;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_guess BOOLEAN;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS head_sha TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_sha TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_label TEXT;

-- Preview host (OP #541, plan #475 part 1; previewhost.ts). A machine may serve previews for the projects on its own list
-- (empty = none, same rule as allowed_projects); preview_max_slots caps the dev servers it keeps running across projects.
-- preview_slots is one row per version a host runs: task_id NULL is main (live code). Nothing reads or writes it yet.
ALTER TABLE runners ADD COLUMN IF NOT EXISTS serves_previews BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS preview_projects BIGINT[] NOT NULL DEFAULT '{}';
ALTER TABLE runners ADD COLUMN IF NOT EXISTS preview_max_slots INT NOT NULL DEFAULT 8;
-- Warm slots (OP #720, plan #710 part 1; slots.ts): per machine limits for the task and preview worktrees it keeps. NULL = the code default.
ALTER TABLE runners ADD COLUMN IF NOT EXISTS slots_per_project INT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS slot_disk_gb INT;
ALTER TABLE runners ADD COLUMN IF NOT EXISTS slot_idle_days INT;
CREATE TABLE IF NOT EXISTS preview_slots (
  id               BIGSERIAL PRIMARY KEY,
  runner_id        BIGINT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
  project_id       BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id          BIGINT REFERENCES tasks(id) ON DELETE CASCADE,
  state            TEXT NOT NULL DEFAULT 'cold' CHECK (state IN ('cold','starting','warm','failed','evicted')),
  port             INT,
  head_sha         TEXT,
  error            TEXT,
  last_request_at  TIMESTAMPTZ,
  last_opened_at   TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS preview_slots_by_project ON preview_slots (project_id, state);

-- Features engine (OP #555, plan #554 part 1; releases.ts). A feature is a group of tasks that ship together; "release" in code and tables.
-- Every task lives in a feature (OP #696). The solo column is no longer read or written; it stays so the schema is additive.
CREATE TABLE IF NOT EXISTS releases (
  id                  BIGSERIAL PRIMARY KEY,
  project_id          BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  org_id              BIGINT REFERENCES orgs(id) ON DELETE CASCADE,
  number              INT NOT NULL,
  title               TEXT NOT NULL,
  state               TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','going_out','live','closed')),
  stage               TEXT NOT NULL DEFAULT 'building',
  branch              TEXT NOT NULL,
  pr_number           INT,
  head_sha            TEXT,
  solo                BOOLEAN NOT NULL DEFAULT FALSE,
  staging_state       TEXT,
  prod_state          TEXT,
  target_branch       TEXT,
  merge_sha           TEXT,
  deploy_sha          TEXT,
  going_out_at        TIMESTAMPTZ,
  created_by_user_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS releases_project_number ON releases (project_id, number);
CREATE INDEX IF NOT EXISTS releases_by_project_state ON releases (project_id, state);

-- Which tasks are in a feature and where each stands: waiting (for approval), in_feature (merged), rejected, taken_out.
-- A task is in at most one feature. Rejected and taken-out tasks keep their row (greyed in the UI, "Put back in").
CREATE TABLE IF NOT EXISTS release_tasks (
  id          BIGSERIAL PRIMARY KEY,
  release_id  BIGINT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  project_id  BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  org_id      BIGINT REFERENCES orgs(id) ON DELETE CASCADE,
  task_id     BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  state       TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','in_feature','rejected','taken_out')),
  merge_sha   TEXT,
  merged_at   TIMESTAMPTZ,
  position    INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS release_tasks_task ON release_tasks (task_id);
CREATE INDEX IF NOT EXISTS release_tasks_by_release ON release_tasks (release_id, state);

-- The feature's History: approvals and rejections with their optional reason, stage moves, reverts and comments, one timeline.
CREATE TABLE IF NOT EXISTS release_events (
  id             BIGSERIAL PRIMARY KEY,
  release_id     BIGINT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  project_id     BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  org_id         BIGINT REFERENCES orgs(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  task_id        BIGINT REFERENCES tasks(id) ON DELETE SET NULL,
  actor_user_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  reason         TEXT,
  body           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS release_events_by_release ON release_events (release_id, id);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS release_id BIGINT REFERENCES releases(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_by_release ON tasks (release_id);

DROP TRIGGER IF EXISTS releases_org_trg ON releases;
DROP TRIGGER IF EXISTS release_tasks_org_trg ON release_tasks;
DROP TRIGGER IF EXISTS release_events_org_trg ON release_events;
CREATE TRIGGER releases_org_trg        BEFORE INSERT ON releases        FOR EACH ROW EXECUTE FUNCTION fill_org_from_project();
CREATE TRIGGER release_tasks_org_trg   BEFORE INSERT ON release_tasks   FOR EACH ROW EXECUTE FUNCTION fill_org_from_project();
CREATE TRIGGER release_events_org_trg  BEFORE INSERT ON release_events  FOR EACH ROW EXECUTE FUNCTION fill_org_from_project();

-- When a feature asked to go out, so waiting features start in request order (one at a time per project).
ALTER TABLE releases ADD COLUMN IF NOT EXISTS go_out_requested_at TIMESTAMPTZ;

-- The agent's public key (x25519, base64 DER) that preview secrets are sealed to; the private half never leaves the machine.
ALTER TABLE runners ADD COLUMN IF NOT EXISTS preview_key TEXT;

-- Preview-only secrets of a project, encrypted with ENCRYPTION_KEY. Never prod's: only names the owner put here for previews are
-- ever sent to a preview host (previewsecrets.ts).
CREATE TABLE IF NOT EXISTS preview_secrets (
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  value_enc  TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, name)
);

-- Fixed preview addresses and preview databases (OP #552, plan #475 phases 3 and 4).
-- preview_ingress: this machine's tunnel already carries the wildcard rule for the preview domain.
ALTER TABLE runners ADD COLUMN IF NOT EXISTS preview_ingress BOOLEAN NOT NULL DEFAULT FALSE;
-- The connection string a version's slot runs against: the project's shared preview database (task_id NULL) or a database
-- task's own branch. Fake data only (made from preview-seed), still encrypted. pending_plan: a destructive migration waiting for
-- the owner after a database task went Live ({hash, lines, destructive}).
CREATE TABLE IF NOT EXISTS preview_databases (
  id           BIGSERIAL PRIMARY KEY,
  project_id   BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id      BIGINT REFERENCES tasks(id) ON DELETE CASCADE,
  branch       TEXT NOT NULL,
  uri_enc      TEXT NOT NULL,
  pending_plan JSONB,
  migrated_at  TIMESTAMPTZ,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS preview_databases_one ON preview_databases (project_id, COALESCE(task_id, 0));
-- Who opened which version through the host's proxy (the open log, readable on the Machines page).
CREATE TABLE IF NOT EXISTS preview_opens (
  id         BIGSERIAL PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  runner_id  BIGINT REFERENCES runners(id) ON DELETE SET NULL,
  task_id    BIGINT,
  user_id    BIGINT,
  opened_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS preview_opens_by_project ON preview_opens (project_id, opened_at DESC);

-- OP #553: Stop on the Machines page. A slot stopped by hand stays stopped until someone opens that version again.
ALTER TABLE preview_slots ADD COLUMN IF NOT EXISTS stop_requested_at TIMESTAMPTZ;
-- OP #598: Try again on the Machines page for a failed version; cleared when the agent reports it is no longer failed.
ALTER TABLE preview_slots ADD COLUMN IF NOT EXISTS retry_requested_at TIMESTAMPTZ;
-- Why a task of a served project has no preview yet ("starting on the Mac mini"), set by the sync with the host; null once it is warm.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_host_note TEXT;
-- What OpenPocket last wrote to the repo variable OPENPOCKET_PREVIEW_HOST: '1' = GitHub builds no preview, '0' = it does.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS preview_host_var TEXT;

-- OP #557 (plan #554 part 3): fast mode and feature versions on the warm host.
-- A feature branch is a version of its own on the host: slot rows with release_id set and task_id NULL. The old unique index
-- (runner, project, task) would make those collide with the "main" row, so it is replaced by one that includes the release.
ALTER TABLE preview_slots ADD COLUMN IF NOT EXISTS release_id BIGINT REFERENCES releases(id) ON DELETE CASCADE;
DROP INDEX IF EXISTS preview_slots_version;
CREATE UNIQUE INDEX IF NOT EXISTS preview_slots_version_v2 ON preview_slots (runner_id, project_id, COALESCE(task_id, 0), COALESCE(release_id, 0));
-- The per-task choice of how many checks run between rounds (null = follow the project's checks_mode). 'none' shows as a chip.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checks_choice TEXT CHECK (checks_choice IN ('full','cheap','none'));
-- The preview machine was offline in fast mode: what the person chose for this round ('github' or 'wait'), and which round (tasks.followups) it was for.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS host_offline_choice TEXT CHECK (host_offline_choice IN ('github','wait'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS host_offline_round INT;
-- Set while the prompt is showing (the machine is offline and nobody answered yet).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS host_offline_asked_at TIMESTAMPTZ;

-- Staging, QA and approvals (OP #556, plan #554 part 2; staging.ts). Staging holds one feature at a time: `staging_state` is
-- 'queued' (asked, slot busy) or 'on_staging' (holds the slot). `stage` is building / ready_for_qa / qa_approved / on_staging / live.
ALTER TABLE releases ADD COLUMN IF NOT EXISTS staging_requested_at TIMESTAMPTZ;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS staging_merge_sha TEXT;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS qa_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS qa_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS releases_one_on_staging ON releases (project_id) WHERE staging_state = 'on_staging';

-- Pull requests opened in a project's repo outside OpenPocket (OP #582): no OpenPocket-Task line in the description.
-- Kept current by the webhook and the sweep; a row goes when the PR closes or is adopted as a task.
CREATE TABLE IF NOT EXISTS untracked_prs (
  id           BIGSERIAL PRIMARY KEY,
  project_id   BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pr_number    INTEGER NOT NULL,
  title        TEXT NOT NULL,
  branch       TEXT NOT NULL,
  url          TEXT NOT NULL,
  author       TEXT NOT NULL DEFAULT '',
  draft        BOOLEAN NOT NULL DEFAULT false,
  fork         BOOLEAN NOT NULL DEFAULT false,
  files        INTEGER,
  conflicts    BOOLEAN,
  checks       TEXT,
  head_sha     TEXT,
  opened_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, pr_number)
);

-- OP #596 (plan #590 part 2): a version that fails to start on the preview machine asks the owner. 'github' = build this task's preview
-- on GitHub (the PR label op-github-preview overrides OPENPOCKET_PREVIEW_HOST); 'machine' = keep trying there, for the round in start_failure_round.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_failure_choice TEXT CHECK (start_failure_choice IN ('github','machine'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS start_failure_round INT;
-- OP #666: the owner chose to approve this round without a preview (the preview could not start). Recorded in History, never automatic.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS approve_without_preview_round INT;
ALTER TABLE untracked_prs ADD COLUMN IF NOT EXISTS preview_url TEXT;

-- OP #638 (plan #633 part 3): what the tests of a round cost, shown in the task card History and read later by the task flow
-- efficiency score (#423). Seconds in the test step, tests selected, tests in the whole suite. Null when not reported.
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS test_seconds INTEGER;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS tests_selected INTEGER;
ALTER TABLE task_rounds ADD COLUMN IF NOT EXISTS tests_total INTEGER;

-- OP #634 (plan #614, foundation): live file tracking. The files a coding session declared it will touch ('declared', POST /hooks/files)
-- and the files it really edited ('edit', paths only, never contents). One row per task and path. 'pr' is reserved for rows read from the
-- pull request; today the PR's files are read from the rounds when nothing was reported. Whether a task still holds its files is judged from
-- its stage when read (filetrack.ts holdsFiles); released_at is History only. Removed 14 days after the task ends, like progress events.
CREATE TABLE IF NOT EXISTS task_files (
  task_id        BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  path           TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('declared','edit','pr')),
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at    TIMESTAMPTZ,
  PRIMARY KEY (task_id, path)
);
CREATE INDEX IF NOT EXISTS task_files_live ON task_files (task_id) WHERE released_at IS NULL;
-- OP #756 (plan #752, part 1): the conflict engine keys every file row by org and project, filled from the task by a trigger
-- (a test checks it). It reads WHERE org_id AND project_id, so a verdict never mixes projects.
ALTER TABLE task_files ADD COLUMN IF NOT EXISTS org_id BIGINT;
ALTER TABLE task_files ADD COLUMN IF NOT EXISTS project_id BIGINT;
CREATE OR REPLACE FUNCTION fill_task_files_scope() RETURNS trigger AS $fn$
BEGIN
  IF NEW.org_id IS NULL OR NEW.project_id IS NULL THEN
    SELECT t.org_id, t.project_id INTO NEW.org_id, NEW.project_id FROM tasks t WHERE t.id = NEW.task_id;
  END IF;
  RETURN NEW;
END
$fn$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS task_files_scope_trg ON task_files;
CREATE TRIGGER task_files_scope_trg BEFORE INSERT ON task_files FOR EACH ROW EXECUTE FUNCTION fill_task_files_scope();
UPDATE task_files f SET org_id = t.org_id, project_id = t.project_id FROM tasks t WHERE t.id = f.task_id AND (f.org_id IS NULL OR f.project_id IS NULL);
CREATE INDEX IF NOT EXISTS task_files_by_project ON task_files (org_id, project_id) WHERE released_at IS NULL;
-- OP #635: when a file was declared (kept when the same file is edited later), so "declared before editing" can be measured.
ALTER TABLE task_files ADD COLUMN IF NOT EXISTS declared_at TIMESTAMPTZ;
-- The numbers of the other tasks a task shares files with right now (the board chip), and each overlap once, when it first appeared.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS overlap_with INTEGER[];
CREATE TABLE IF NOT EXISTS file_events (
  id             BIGSERIAL PRIMARY KEY,
  project_id     BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id        BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,        -- the lower task id of the pair
  other_task_id  BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('early','late')),
  paths          JSONB NOT NULL DEFAULT '[]',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, other_task_id)
);
CREATE INDEX IF NOT EXISTS file_events_by_project ON file_events (project_id, created_at);

-- The business rules table for what to do about an overlap (avoid first, then resolve). Created now and left empty: nothing reads it yet.
-- The never-mechanical list is a fixed list in code (neverauto.ts) until it moves here.
CREATE TABLE IF NOT EXISTS business_rules (
  id          BIGSERIAL PRIMARY KEY,
  scope       TEXT NOT NULL DEFAULT 'org',    -- org | project
  scope_id    BIGINT,
  topic       TEXT NOT NULL,                  -- e.g. 'file_overlap'
  name        TEXT NOT NULL,
  condition   JSONB NOT NULL DEFAULT '{}',
  action      JSONB NOT NULL DEFAULT '{}',
  enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_rules_by_topic ON business_rules (topic, scope, scope_id);

-- Project contract, webhook log and learned stage durations (OP #612). Additive.
-- The workflow and job that are the project's production (and staging) deploy, set at onboarding, not guessed from file names.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS prod_deploy_workflow TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS prod_deploy_job TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS staging_deploy_workflow TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS staging_deploy_job TEXT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS webhook_id BIGINT;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS webhook_checked_at TIMESTAMPTZ;
-- Every webhook received, including those that normalise to nothing: what came and what OpenPocket did with it.
CREATE TABLE IF NOT EXISTS webhook_log (
  id          BIGSERIAL PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event       TEXT NOT NULL,
  action      TEXT,
  repo        TEXT,
  sha         TEXT,
  run_id      BIGINT,
  delivery    TEXT,
  result      TEXT
);
CREATE INDEX IF NOT EXISTS webhook_log_by_repo ON webhook_log (repo, id DESC);
-- Durations of finished successful runs per project and stage; the median of the newest ones is the typical time.
CREATE TABLE IF NOT EXISTS stage_durations (
  id         BIGSERIAL PRIMARY KEY,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage      TEXT NOT NULL,
  seconds    INTEGER NOT NULL,
  run_id     BIGINT,
  at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS stage_durations_run ON stage_durations (project_id, stage, run_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS stage_durations_by_project ON stage_durations (project_id, stage, id DESC);

-- Webhook deliveries are saved first and processed in the background, in order (OP #642). The same log, a few more columns.
-- status: queued, processing, retry, done, failed. Rows from before (status NULL) were handled inline and count as done.
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS status TEXT;
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS payload JSONB;
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ;
-- OP #822: true when the delivery was signed with the per-project secret of the repo webhook OpenPocket made (it carries no installation).
ALTER TABLE webhook_log ADD COLUMN IF NOT EXISTS via_repo_hook BOOLEAN NOT NULL DEFAULT FALSE;
-- One saved row per delivery id (older rows, which may repeat an id after a redelivery, have no status and are not covered).
CREATE UNIQUE INDEX IF NOT EXISTS webhook_log_delivery_once ON webhook_log (delivery) WHERE delivery IS NOT NULL AND status IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_log_open ON webhook_log (id) WHERE status IN ('queued', 'processing', 'retry');

-- OP #652: repositories a project lived in before it was moved ('owner/name'), so old PR links and titles keep resolving.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS previous_repos TEXT[] NOT NULL DEFAULT '{}';

-- Runs with (OP #672): one machine and one agent per feature. Machine: github | cloud | machine:<id>.
ALTER TABLE releases ADD COLUMN IF NOT EXISTS runs_machine TEXT;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS preview_choice TEXT;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS runs_agent TEXT;

-- Owners (OP #750): a feature made before owners existed belongs to the user of its project (user 1 on a converted instance).
UPDATE releases r SET created_by_user_id = p.user_id FROM projects p WHERE p.id = r.project_id AND r.created_by_user_id IS NULL;
-- OP #763: where a task's preview lives, chosen by the owner: cloud or machine (null follows the machine that serves the project).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS preview_place_choice TEXT CHECK (preview_place_choice IN ('cloud','machine'));

-- OP #721 (plan #710 part 2): one coding session per feature on an owner's machine, resumed for every task in it.
-- A cache: deleting a row only costs one cold start. The session itself stays in the CLI's own store on that machine.
CREATE TABLE IF NOT EXISTS feature_sessions (
  release_id          BIGINT NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  runner_id           BIGINT NOT NULL REFERENCES runners(id) ON DELETE CASCADE,
  session_id          TEXT NOT NULL,
  last_context_tokens INTEGER NOT NULL DEFAULT 0,
  rounds              INTEGER NOT NULL DEFAULT 1,
  state               TEXT NOT NULL DEFAULT 'active',
  started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (release_id, runner_id)
);

-- Actions ledger (OP #716, part 1 of plan #701; actionsledger.ts): one row per JOB of every run of an onboarded repo, with the
-- minutes it bills (wall time rounded up to a minute), the task and feature it belongs to and why the run happened.
CREATE TABLE IF NOT EXISTS actions_jobs (
  job_id      BIGINT PRIMARY KEY,
  run_id      BIGINT NOT NULL,
  project_id  BIGINT NOT NULL,
  workflow    TEXT NOT NULL DEFAULT '',
  job_name    TEXT NOT NULL DEFAULT '',
  event       TEXT,
  branch      TEXT,
  pr_number   INTEGER,
  task_id     BIGINT,
  release_id  BIGINT,
  started_at  TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  conclusion  TEXT,
  minutes     INTEGER NOT NULL DEFAULT 0,
  runner      TEXT,
  why         TEXT NOT NULL DEFAULT 'other',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS actions_jobs_day ON actions_jobs (started_at, project_id);
CREATE INDEX IF NOT EXISTS actions_jobs_task ON actions_jobs (task_id);
CREATE INDEX IF NOT EXISTS actions_jobs_run ON actions_jobs (run_id);

-- Usage tags (OP #716): what each coding run was for, provider-neutral (anthropic, xai, openai, google ...), and the feature and task type.
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS purpose TEXT;
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS release_id BIGINT;
ALTER TABLE run_usage ADD COLUMN IF NOT EXISTS task_type TEXT;

-- Usage outside OpenPocket (OP #716; ccusage.ts): Claude Code on the owner's Mac, read by `ccusage daily --json`. One row per source and day;
-- a re-read replaces the day. It cross-checks run_usage and completes the "how much is left in total" view.
CREATE TABLE IF NOT EXISTS outside_usage (
  source        TEXT NOT NULL,
  day           DATE NOT NULL,
  input_tokens  BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens  BIGINT NOT NULL DEFAULT 0,
  cache_write_tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd      NUMERIC(10,4) NOT NULL DEFAULT 0,
  models        TEXT[] NOT NULL DEFAULT '{}',
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source, day)
);

-- Plan answers held until "Done answering" (OP #718): one row per task and question; committed in one commit, or after 10 quiet minutes.
CREATE TABLE IF NOT EXISTS plan_pending_answers (
  task_id     BIGINT NOT NULL,
  question_id TEXT NOT NULL,
  answer      TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, question_id)
);

-- Preview routes (OP #798, plan #781; previewroute.ts). One row per preview version: its own address (host, computed from names) and where it runs.
-- The preview Worker asks the app for these rows (GET /preview-route), so moving a preview is a write here, never a deploy.
CREATE TABLE IF NOT EXISTS preview_routes (
  host        TEXT PRIMARY KEY,
  project_id  BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  number      BIGINT NOT NULL,
  provider    TEXT NOT NULL CHECK (provider IN ('machine','cloudrun','vercel')),
  runner_id   BIGINT REFERENCES runners(id) ON DELETE SET NULL,
  target_url  TEXT,
  up          BOOLEAN NOT NULL DEFAULT FALSE,
  title       TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS preview_routes_by_label ON preview_routes (label);
CREATE INDEX IF NOT EXISTS preview_routes_by_project ON preview_routes (project_id);
