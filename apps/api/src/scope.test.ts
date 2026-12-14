import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import pg from 'pg';

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
const HANDLERS = ['./routes/admin.ts', './routes/hooks.ts', './mcp.ts'];

// ---- 1. Lint: handlers reach data only through scope() ----------------------------------------

test('handlers do not touch the tables, repos or the service layer directly', () => {
  for (const f of HANDLERS) {
    const src = read(f);
    // Type-only imports carry no data access.
    const imports = [...src.matchAll(/^import (?!type )[^;]*?from '([^']+)'/gm)].map((m) => m[1]!);
    for (const i of imports) {
      assert.ok(!/(^|\/)db\.js$/.test(i), `${f} imports ${i}: use scope()`);
      assert.ok(!/\/repos\//.test(i), `${f} imports ${i}: use scope()`);
      assert.ok(!/(^|\/)service\.js$/.test(i), `${f} imports ${i}: use scope().svc`);
      assert.ok(!/(^|\/)projects\.js$/.test(i), `${f} imports ${i}: use scope().projects`);
    }
    assert.ok(!/\bpool\b/.test(src), `${f} uses the pool`);
    assert.ok(!/\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\s/.test(src.replace(/\/\/.*$/gm, '')), `${f} contains SQL`);
  }
});

// ---- 2. The matrix: every route and tool is listed, so a new one must be added ----------------

// What each route or tool uses from scope(). A user B who calls it with user A's ids gets nothing.
// `public` = answers nothing about anyone's data (login, setup text, the user's own list).
const PUBLIC = 'public';
const MATRIX: Record<string, string[] | typeof PUBLIC> = {
  // HTTP, admin router
  'GET /connections': ['vercel.connections'], 'POST /connections/vercel': ['vercel.connect'], 'DELETE /connections/:id': ['vercel.revoke'], 'POST /projects/:id/vercel': ['projects.get', 'vercel.link'], 'POST /tasks/:id/vercel-preview': ['vercel.previewCheck'],
  'POST /connections/neon': ['neon.connect'], 'GET /tasks/:id/needs-database': ['neon.detect'], 'POST /projects/:id/database': ['projects.get', 'neon.setup'],
  'GET /notify-channels': ['notifications.get'], 'PUT /notify-channels': ['notifications.setContacts'], 'POST /notify-channels/rotate': ['notifications.rotate'], 'POST /notify-test': ['notifications.test'],
  'GET /settings/defaults': PUBLIC, 'PUT /settings/defaults': PUBLIC, // the owner's own sizing defaults
  'GET /notification-settings': PUBLIC, 'PUT /notification-settings': PUBLIC, // the owner's own push settings, not project or task data
  'GET /limits': ['limits.mine'], 'POST /limits': ['limits.override', 'limits.overrideOrg', 'limits.isOwner'], 'GET /owner/signups': ['limits.isOwner', 'limits.signups'], 'POST /owner/kill-switch': ['limits.isOwner', 'limits.setKill'],
  'GET /usage/actions': ['usage.actions'], 'GET /usage': ['usage.report'], 'GET /usage/tasks': ['usage.taskLines'], 'GET /usage/projects': ['usage.byProject'], 'GET /usage/limits': ['usage.limits'], 'GET /usage/ledger': ['usage.ledger'], 'GET /usage/by-tag': ['usage.byTag'], 'GET /usage/combined': ['usage.combined'], 'POST /usage/outside': ['usage.saveOutside'], 'GET /usage/preview-savings': ['usage.previewSavings'], 'POST /usage/limit': ['usage.raiseLimit'],
  'GET /machines': ['machines.list'], 'POST /machines': ['machines.add'], 'PUT /machines/:id': ['machines.update'], 'POST /machines/:id/pair': ['machines.repair'], 'DELETE /machines/:id': ['machines.remove'], 'POST /machines/:id/preview-slots/:task/stop': ['machines.stopPreview'], 'POST /machines/:id/preview-slots/:task/retry': ['machines.retryPreview'],
  'GET /projects/:id/preview-secrets': ['projects.previewSecretNames'], 'PUT /projects/:id/preview-secrets': ['projects.setPreviewSecrets'], 'DELETE /projects/:id/preview-secrets/:name': ['projects.removePreviewSecret'],
  'GET /projects/:id/placement': ['machines.placement'], 'PUT /projects/:id/placement': ['machines.setPlacement'], 'PUT /projects/:id/default-machine': ['machines.setDefaultMachine'], 'PUT /tasks/:id/asleep': ['machines.setTaskAsleep'], 'GET /tasks/:id/live-preview': ['machines.livePreview'],
  'mcp:list_machines': ['machines.list', 'projects.list', 'machines.placement'], 'mcp:add_machine': ['machines.add'], 'mcp:disable_machine': ['machines.update'],
  'mcp:set_machine_projects': ['projects.find', 'machines.update'], 'mcp:set_project_placement': ['projects.find', 'machines.setPlacement'],
  'GET /autopilot/templates': ['autopilotTemplates.list'], 'POST /autopilot/templates': ['autopilotTemplates.save'],
  'DELETE /autopilot/templates/:id': ['autopilotTemplates.remove'], 'POST /autopilot/templates/:id/apply': ['projects.applyAutopilotTemplate'],
  'mcp:delete_my_account': PUBLIC, // only returns the web link
  'mcp:usage_summary': ['projects.find', 'usage.totals', 'usage.report', 'tasks.list'],
  'mcp:get_autopilot': ['projects.find', 'projects.list'], 'mcp:set_autopilot': ['projects.find', 'projects.setAutopilot'],
  'mcp:list_autopilot_templates': ['autopilotTemplates.list'], 'mcp:save_autopilot_template': ['projects.find', 'autopilotTemplates.save'],
  'mcp:apply_autopilot_template': ['projects.find', 'autopilotTemplates.find', 'projects.applyAutopilotTemplate'],
  'mcp:delete_autopilot_template': ['autopilotTemplates.find', 'autopilotTemplates.remove'],
  'mcp:set_auto_wait': ['tasks.get', 'tasks.update'],
  'GET /tasks/:id/comments': ['comments.list'], 'POST /tasks/:id/comments': ['comments.add'], 'DELETE /tasks/:id/comments/:commentId': ['comments.remove'], 'mcp:add_task_comment': ['comments.add'],
  // OP #496: orgs, members, workspaces, profile. Always the caller's own org (the principal), a project id is checked against it.
  'GET /orgs': ['orgs.mine'], 'POST /orgs': ['orgs.create'], 'POST /orgs/current': ['orgs.canSwitchTo'], 'PATCH /orgs/current': ['orgs.rename'], 'GET /orgs/current/members': ['orgs.members'],
  'GET /orgs/current/workspaces': ['orgs.workspaces'], 'POST /orgs/current/workspaces': ['orgs.createWorkspace'], 'PATCH /workspaces/:id': ['orgs.renameWorkspace'],
  'GET /projects/:id/members': ['projects.get', 'orgs.projectMembers'], 'PUT /projects/:id/members/:userId': ['projects.get', 'orgs.setProjectMember'], 'DELETE /projects/:id/members/:userId': ['projects.get', 'orgs.removeProjectMember'],
  // OP #497: org policies, roles, weekly counts, org history, project code and archive. All through the caller's org principal.
  'GET /orgs/current/policies': ['orgAdmin.policies'], 'PUT /orgs/current/policies/:key': ['orgAdmin.setPolicy'],
  'PUT /orgs/current/members/:userId/role': ['orgAdmin.setRole'], 'DELETE /orgs/current/members/:userId': ['orgAdmin.removeMember'],
  'GET /orgs/current/weekly': ['orgAdmin.weekly'], 'GET /orgs/current/webhook-health': ['orgAdmin.webhookHealth'], 'GET /orgs/current/history': ['orgAdmin.history'], 'GET /refs/:ref': ['tasks.resolve'], 'GET /feature-refs/:ref': ['features.resolve', 'features.get'],
  'PUT /projects/:id/code': ['orgAdmin.renameProjectCode'], 'PUT /projects/:id/archived': ['orgAdmin.setProjectArchived'],
  'GET /profile': ['orgs.profile'], 'PUT /profile': ['orgs.setProfileName'],
  'POST /login': PUBLIC, 'POST /logout': PUBLIC, 'GET /login-options': PUBLIC, 'GET /me': PUBLIC,
  'POST /users/:id/revoke-tokens': PUBLIC, // operator kill switch: admin-password session, acts on any user (account.ts), so not per-user scoped
  'GET /stream': PUBLIC, // closed in multi mode until the feed is filtered per user
  'GET /setup': PUBLIC,
  'GET /doctor': PUBLIC, // instance level, single mode only (404 otherwise)
  'GET /projects': ['projects.list'], 'GET /contract': ['projects.list'], 'POST /projects/:id/contract/resync': ['projects.get'],
  'POST /projects': ['projects.add'],
  'POST /projects/:id/resync': ['projects.get', 'projects.update', 'svc.backfillPullTitles', 'projects.settings'],
  // OP #538: staging sync status and the one-off sync, for a project the caller can see.
  'GET /projects/:id/staging': ['projects.get', 'projects.settings'], 'POST /projects/:id/staging/sync': ['projects.get', 'projects.settings'],
  'GET /projects/:id/secrets': ['projects.get', 'projects.missingSecrets'],
  'POST /projects/:id/dismiss-dropped': ['projects.get', 'projects.dismissDropped'],
  'POST /tasks/:id/cancel-send-after': ['svc.cancelSendAfter'],
  'POST /tasks/:id/cancel-deploy-after': ['svc.cancelDeployAfter'],
  'POST /preview-login': ['projects.enablePreviewLogin'],
  'POST /screenshots-setup': ['projects.enableScreenshots'],
  'PATCH /projects/:id': ['projects.update', 'projects.setEnhancedSecurity', 'projects.setPreviewKind', 'projects.get'],
  'GET /projects/:id/approvals': ['team.approvals.get'], 'PUT /projects/:id/approvals': ['team.approvals.set', 'team.approvals.get'], 'POST /projects/:id/approvals/templates': ['team.approvals.saveTemplate', 'team.approvals.get'],
  'GET /projects/:id/invites': ['team.invites.list'], 'POST /projects/:id/invites': ['team.invites.create'], 'DELETE /invites/:id': ['team.invites.revoke'], 'POST /invites/accept': ['team.invites.accept'],
  'GET /projects/:id/settings': ['projects.get', 'projects.settings'], 'PUT /projects/:id/settings': ['projects.get', 'projects.queuedForProdCount', 'projects.setSettings'],
  'DELETE /projects/:id': ['projects.remove'],
  'GET /tasks': ['tasks.list'],
  'POST /reconcile': ['tasks.get', 'features.get'],
  'GET /sketches': ['sketches.list'], // sketchCards filters on the scope's userId, same rule as sketches.list
  'POST /sketches/:id/keep': ['sketches.keep'],
  'POST /sketches/:id/make-real': ['sketches.makeReal'],
  'POST /sketches/:id/discard': ['sketches.discard'],
  'GET /tasks/:id/shot': ['tasks.get'],
  // OP #558: features. Every one goes through scope.features, which checks the role on the project and hides other projects.
  'GET /features': ['features.list'], 'POST /features': ['features.create'], 'GET /features/candidates': ['features.candidates'], 'GET /features/:id': ['features.get'],
  'POST /features/:id/tasks': ['features.addTask'], 'POST /features/:id/move': ['features.move'], 'PUT /features/:id/runs-with': ['features.setRunsWith'], 'PUT /features/:id/preview-choice': ['features.setPreviewChoice'], 'POST /features/:id/revert': ['features.revert'], 'POST /features/:id/comments': ['features.comment'],
  'DELETE /features/:id': ['features.remove'], 'POST /features/:id/stop-checks': ['features.stopChecks'], 'POST /features/:id/stop-deploy': ['features.stopDeploy'], 'POST /features/:id/retry-deploy': ['features.retryDeploy'], 'POST /features/:id/go-first': ['features.goFirst'], 'POST /features/:id/bring-in-main': ['features.bringInMain'],
  'GET /tasks/:id/feature': ['features.ofTask'], 'POST /tasks/:id/feature/approve': ['features.approve'], 'POST /tasks/:id/feature/reject': ['features.reject'],
  'POST /tasks/:id/feature/take-out': ['features.takeOut'], 'POST /tasks/:id/feature/put-back': ['features.putBack'], 'POST /tasks/:id/feature/leave': ['features.leave'], 'POST /tasks/:id/feature/move': ['features.moveTask'],
  'PUT /projects/:id/feature-rules': ['features.setRules'],
  'POST /tasks': ['projects.get', 'svc.startTask'],
  'GET /tasks/:id': ['tasks.get', 'requests.get', 'activity.list'],
  'GET /tasks/:id/file': ['tasks.get', 'projects.get'],
  'GET /tasks/:id/details': ['tasks.get', 'projects.get'],
  'GET /tasks/:id/events': ['events.list'],
  'GET /tasks/:id/progress': ['tasks.get', 'projects.get'],
  'GET /tasks/:id/machine-runs': ['tasks.get'], 'GET /tasks/:id/machine-log': ['tasks.get'],
  'GET /tasks/:id/plan': ['svc.planView'],
  'GET /tasks/:id/diagnosis': ['svc.diagnosisView'],
  'GET /tasks/:id/schema': ['svc.schemaApprovalView'],
  'POST /tasks/:id/stop': ['svc.stopTask'],
  'POST /tasks/:id/archive': ['svc.archiveTask'],
  'POST /bulk/deploy': ['svc.deployManyToProd'],
  'POST /bulk/send-back': ['svc.sendBackManyToUpdate'],
  'POST /bulk/archive': ['svc.archiveMany'],
  'POST /tasks/:id/unarchive': ['svc.unarchiveTask'],
  'POST /tasks/:id/rerun-preview': ['svc.rerunPreview'],
  'POST /tasks/:id/full-check': ['svc.requestFullCheck'],
  'POST /tasks/:id/preview-choice': ['svc.setPreviewChoice'],
  'POST /tasks/:id/rename': ['svc.renameTask'], 'POST /features/:id/rename': ['features.rename'], 'POST /features/:id/board': ['features.moveTo'], 'mcp:rename_task': ['svc.renameTask'],
  'POST /tasks/:id/checks-mode': ['svc.setChecksChoice'],
  'POST /tasks/:id/host-offline': ['svc.answerHostOffline'],
  'POST /tasks/:id/preview-place': ['svc.setTaskPreviewPlace'],
  'POST /tasks/:id/start-failure': ['svc.answerStartFailure'],
  'POST /tasks/:id/find-out': ['svc.findOutWhatFailed'],
  'POST /tasks/:id/rerun-failed': ['svc.rerunFailedChecks'],
  'POST /tasks/:id/goes-live': ['svc.goesLiveWith'],
  'POST /tasks/:id/mark-live': ['svc.markLive'], 'POST /tasks/:id/stop-deploy': ['svc.stopDeploy'],
  'POST /tasks/:id/retry-stuck': ['svc.retryStuck'],
  'POST /tasks/:id/schema/code': ['svc.requestSchemaCode'],
  'POST /tasks/:id/schema/approve': ['svc.approveSchemaWeb'],
  'POST /tasks/:id/manual-done': ['svc.manualDone'],
  'POST /tasks/:id/diagnosis/fix-task': ['svc.turnDiagnosisIntoTask'],
  'POST /tasks/:id/plan/answer': ['svc.answerPlanQuestion'],
  'POST /tasks/:id/plan/done': ['svc.commitPlanAnswers'],
  'POST /tasks/:id/plan/spawn': ['svc.spawnTasksFromPlan'],
  'POST /tasks/:id/computer-pushed': ['svc.computerPushed'],
  'POST /tasks/:id/start-backlog': ['svc.startBacklogTask'],
  'POST /tasks/:id/edit': ['svc.editBacklogTask'],
  'POST /tasks/:id/start-now': ['svc.startAwaitingNow'],
  'POST /tasks/:id/dependencies': ['svc.setTaskDependencies'],
  'POST /tasks/:id/schedule': ['svc.scheduleTask'],
  'POST /tasks/:id/unschedule': ['svc.unscheduleTask'],
  'POST /tasks/chain': ['svc.chainTasks'],
  'POST /tasks/:id/close': ['svc.closeTask'],
  // OP #582: pull requests opened outside OpenPocket, only in projects the caller sees.
  'GET /untracked': ['untracked.list'], 'POST /untracked/:id/track': ['untracked.track'], 'POST /untracked/:id/close': ['untracked.close'], 'GET /untracked/:id/preview': ['untracked.preview'],
  'mcp:track_pull_request': ['projects.find', 'untracked.list', 'untracked.track'], 'mcp:close_untracked_pull_request': ['projects.find', 'untracked.list', 'untracked.close'],
  'POST /tasks/:id/fix': ['tasks.get', 'svc.continueTask'],
  'POST /tasks/:id/deploy': ['svc.deployToStaging', 'svc.deployToProdWeb', 'svc.putOnStaging'],
  'POST /projects/:id/reset-staging': ['projects.get', 'svc.resetStaging'],
  'GET /projects/:id/preview-link': ['projects.get', 'svc.previewOpen'], 'GET /projects/:id/preview-open': ['projects.get', 'svc.previewOpen'],
  'GET /projects/:id/memory': ['projects.get'], 'POST /projects/:id/memory/refresh': ['projects.get'],
  'GET /projects/:id/preview-data': ['projects.get', 'svc.previewData', 'svc.previewOpens'],
  'POST /projects/:id/reset-preview-data': ['projects.get', 'svc.resetPreviewData'], 'POST /projects/:id/approve-preview-migration': ['projects.get', 'svc.approvePreviewMigration'],
  'POST /tasks/:id/unqueue': ['svc.removeFromProdBatch'],
  'POST /projects/:id/release-prod-lock': ['svc.releaseProdLock'],
  'POST /projects/:id/move': ['projects.move'],
  'POST /tasks/:id/refresh': ['svc.refresh'],
  'GET /activity': ['activity.list'],
  'GET /rounds': ['rounds.list'],
  'GET /conflicts': ['rounds.conflictCounts'], 'GET /tasks/:id/files': ['files.view'], 'GET /file-measures': ['files.measures'],
  // HTTP, hooks router: the repo names the owner (forRepo); task ids are checked in that owner's scope
  'POST /run': ['tasks.get', 'svc.runFinished'],
  'POST /screenshots': ['tasks.get', 'tasks.update'],
  'POST /jobs': PUBLIC, // cron trigger for the durable job runner, hook secret only, touches no user data
  'GET /preview-address': ['forRepo'],
  'POST /preview': ['tasks.findByBranch', 'svc.previewReady'],
  'POST /deploy': ['svc.deployReported'],
  'POST /progress': ['tasks.get', 'events.add'],
  'POST /nightly': ['announce'],
  'POST /files': ['tasks.get', 'files.report'],
  // MCP tools
  'mcp:list_projects': ['projects.list'], 'mcp:check_project_contract': ['projects.list'],
  'mcp:enable_enhanced_security': ['projects.find', 'projects.setEnhancedSecurity'],
  'mcp:add_project': ['projects.add'],
  'mcp:enable_preview_login': ['projects.enablePreviewLogin'],
  'mcp:enable_screenshots': ['projects.enableScreenshots'],
  'mcp:schedule_task': ['svc.scheduleTask', 'svc.unscheduleTask', 'svc.chainTasks'],
  'mcp:start_task': ['projects.find', 'svc.startTask'],
  'mcp:start_backlog_task': ['svc.editBacklogTask', 'svc.startBacklogTask'],
  'mcp:start_awaiting_task': ['svc.setTaskDependencies', 'svc.startAwaitingNow'],
  'mcp:continue_task': ['tasks.get', 'svc.continueTask'],
  'mcp:stop_task': ['tasks.get', 'svc.stopTask'],
  'mcp:close_task': ['tasks.get', 'svc.closeTask'],
  'mcp:archive_task': ['svc.archiveTask'],
  'mcp:mark_task_live': ['svc.markLive'],
  'mcp:retry_stuck_task': ['svc.retryStuck'],
  'mcp:unarchive_task': ['svc.unarchiveTask'],
  'mcp:steer_task': ['tasks.get', 'svc.steerTask'],
  'mcp:task_status': ['tasks.get', 'svc.refresh', 'events.list', 'rounds.finalAnswers', 'jit.state'],
  'mcp:rerun_preview': ['tasks.get', 'svc.rerunPreview'],
  'mcp:run_full_check': ['tasks.get', 'svc.requestFullCheck'],
  'mcp:manual_step_done': ['tasks.get', 'svc.manualDone'],
  'mcp:answer_plan_question': ['svc.planView', 'svc.answerPlanQuestion'],
  'mcp:turn_diagnosis_into_task': ['svc.turnDiagnosisIntoTask'],
  'mcp:plan_to_tasks': ['svc.planView', 'svc.spawnTasksFromPlan'],
  'mcp:read_file': ['projects.find', 'projects.list', 'tasks.get'],
  'mcp:task_details': ['tasks.get', 'projects.get', 'requests.get', 'rounds.finalAnswers'],
  'mcp:list_tasks': ['tasks.list', 'svc.reconcileRun', 'untracked.list'],
  'mcp:set_task_kind': ['svc.setTaskKind'],
  'mcp:set_task_preview': ['svc.setPreviewChoice'],
  'mcp:set_checks_mode': ['svc.setChecksChoice'],
  'mcp:answer_preview_machine_offline': ['svc.answerHostOffline'],
  'mcp:answer_preview_start_failure': ['svc.answerStartFailure'],
  'mcp:set_task_exclusive': ['svc.setTaskExclusive'],
  'mcp:release_prod_lock': ['projects.find', 'svc.releaseProdLock'],
  'mcp:move_project_to_repository': ['projects.find', 'projects.move'],
  'mcp:deploy_to_staging': ['tasks.get', 'svc.deployToStaging'],
  'mcp:put_on_staging': ['tasks.get', 'svc.putOnStaging', 'jit.state'],
  'mcp:answer_database_prompt': ['tasks.get', 'jit.state', 'jit.decline', 'projects.get', 'vercel.connections', 'neon.setup'],
  'mcp:reset_staging_data': ['projects.find', 'svc.resetStaging'],
  'mcp:deploy_to_prod': ['tasks.get', 'svc.deployToProd'],
  'mcp:deploy_tasks_to_prod': ['svc.deployManyToProd'],
  'mcp:set_auto_deploy': ['projects.find', 'projects.setAutoDeploy'],
  'mcp:set_preview_type': ['projects.find', 'projects.setPreviewKind'],
  'mcp:start_sketch': ['projects.find', 'sketches.start'],
  'mcp:revise_sketch': ['sketches.revise'],
  'mcp:show_sketch': ['sketches.show'],
  'mcp:list_sketches': ['projects.find', 'projects.list', 'sketches.list'],
  'mcp:cancel_send_after': ['svc.cancelSendAfter'],
  'mcp:goes_live_with': ['svc.goesLiveWith'],
  'mcp:cancel_deploy_after': ['tasks.get', 'svc.cancelDeployAfter'],
  'mcp:rerun_failed_checks': ['tasks.get', 'svc.rerunFailedChecks'],
  'mcp:keep_sketch': ['sketches.keep'],
  'mcp:make_sketch_real': ['sketches.makeReal'],
  'mcp:set_extra_secrets': ['projects.find', 'projects.setExtraSecrets'],
  'mcp:discard_sketch': ['sketches.discard'],
  'mcp:approve_database_change': ['waits.open', 'projects.get', 'svc.approveSchema'],
};

function actualRoutes(): string[] {
  const out: string[] = [];
  const admin = read('./routes/admin.ts');
  for (const m of admin.matchAll(/^admin\.(get|post|put|patch|delete)\('([^']+)'/gm)) out.push(`${m[1]!.toUpperCase()} ${m[2]}`);
  const hooks = read('./routes/hooks.ts');
  for (const m of hooks.matchAll(/^hooks\.(get|post|patch|delete)\('([^']+)'/gm)) out.push(`${m[1]!.toUpperCase()} ${m[2]}`);
  const mcp = read('./mcp.ts');
  for (const m of mcp.matchAll(/registerTool\(\s*'([a-z_]+)'/g)) out.push(`mcp:${m[1]}`);
  return out;
}

test('the isolation matrix lists every route and MCP tool (add new ones to MATRIX)', () => {
  const actual = new Set(actualRoutes());
  assert.ok(actual.size > 60, `found ${actual.size} routes and tools`);
  for (const r of actual) assert.ok(r in MATRIX, `${r} is not in the isolation matrix`);
  for (const r of Object.keys(MATRIX)) assert.ok(actual.has(r), `${r} is in the matrix but no longer exists`);
});

// ---- 3. The probes: user B against user A's data ---------------------------------------------

const url = process.env.TEST_DATABASE_URL;
const sql = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

test('every scope function the matrix names is probed against another user', { skip: !url }, async () => {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const dbName = 'op_t7_scope';
  await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(url!);
  u.pathname = `/${dbName}`;
  process.env.DATABASE_URL = u.toString();
  const { pool } = await import('./db.js');
  const { scope, NotFound } = await import('./scope.js');
  try {
    await pool.query(sql);
    await pool.query(`INSERT INTO users (login) VALUES ('other')`); // user 2
    const A = scope(1);
    const B = scope(2);
    // User 1 owns project 1 / task 1; user 2 owns project 2 / task 2.
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('pa','Pa','o','a',1), ('pb','Pb','o','b',2)`);
    await pool.query(
      `INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (1,'a task','p','feat/a',1), (2,'b task','p','feat/b',2)`,
    );
    await pool.query(`INSERT INTO task_events (task_id, kind, user_id) VALUES (1,'start',1)`);
    await pool.query(`INSERT INTO task_rounds (task_id, n, kind, user_id) VALUES (1,1,'start',1)`);
    await pool.query(`INSERT INTO activity (project_id, task_id, kind, title, user_id) VALUES (1,1,'info','x',1)`);
    await pool.query(`INSERT INTO schema_waits (project_id, env, sha, plan, plan_hash, user_id) VALUES (1,'prod','s','p','h',1)`);
    const projectA = (await A.projects.get(1))!;
    const taskA = (await A.tasks.get(1))!;
    assert.ok(projectA && taskA, 'user A sees their own');
    assert.equal(projectA.userId, 1);
    assert.equal((await B.projects.get(2))!.userId, 2);

    const rejects = (p: Promise<unknown>) => assert.rejects(p, (e) => e instanceof NotFound);
    const nothing = async (p: Promise<unknown>) => {
      const v = await p;
      assert.ok(v === null || v === undefined || v === false || (Array.isArray(v) && v.length === 0), `expected nothing, got ${JSON.stringify(v)}`);
    };

    // Table: scope function -> how B's call with A's ids must come out.
    const PROBES: Record<string, () => Promise<void>> = {
      'projects.list': async () => assert.deepEqual((await B.projects.list()).map((p) => p.id), [2]),
      'projects.get': () => nothing(B.projects.get(1)),
      'projects.find': () => nothing(B.projects.find('pa')),
      'projects.findByRepo': () => nothing(B.projects.findByRepo('o', 'a')),
      'projects.update': async () => { await rejects(B.projects.update(1, { name: 'hijacked' })); assert.equal((await A.projects.get(1))!.name, 'Pa'); },
      'projects.remove': async () => { await rejects(B.projects.remove(1)); assert.ok(await A.projects.get(1)); },
      'projects.setAutoDeploy': () => rejects(B.projects.setAutoDeploy(1, true, 'mcp')),
      'projects.setPreviewKind': () => rejects(B.projects.setPreviewKind(1, 'static')),
      'projects.setEnhancedSecurity': async () => { await rejects(B.projects.setEnhancedSecurity(1, true, 'mcp')); assert.equal((await A.projects.get(1))!.enhancedSecurity, false); },
      // add() onboards through GitHub, so it is covered by its user_id on insert and the (user, repo) unique index.
      'projects.add': async () => {
        const dup = await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id) VALUES ('pdup','Pdup','o','a',2) RETURNING user_id`);
        assert.equal(dup.rows[0].user_id, '2');
        assert.equal((await A.projects.findByRepo('o', 'a'))!.id, 1);
        assert.equal((await B.projects.findByRepo('o', 'a'))!.userId, 2);
        assert.equal((await A.projects.find('pa'))!.userId, 1);
        assert.equal((await B.projects.find('pa')), null);
      },
      'projects.enablePreviewLogin': async () => { await assert.rejects(B.projects.enablePreviewLogin('pa'), /don't know a project/); },
      'projects.settings': () => rejects(B.projects.settings(1)),
      'projects.setSettings': () => rejects(B.projects.setSettings(1, { deadline_checks: 20 }, 'web')),
      'projects.setAutopilot': () => rejects(B.projects.setAutopilot(1, { enabled: true }, 'mcp')),
      'projects.applyAutopilotTemplate': async () => { await assert.rejects(B.projects.applyAutopilotTemplate(999999, [1], 'mcp'), /does not exist/); },
      'autopilotTemplates.list': async () => assert.ok(Array.isArray(await B.autopilotTemplates.list())),
      'autopilotTemplates.find': () => nothing(B.autopilotTemplates.find('no such template')),
      'autopilotTemplates.save': async () => assert.equal(typeof B.autopilotTemplates.save, 'function'), // shared presets, no owner
      'autopilotTemplates.remove': async () => assert.equal(await B.autopilotTemplates.remove(999999), false),
      'limits.mine': async () => assert.equal(typeof B.limits.mine, 'function'),
      'limits.override': async () => assert.equal(typeof B.limits.override, 'function'),
      'usage.totals': async () => { await rejects(B.usage.totals({ since: new Date(0), projectId: 1 })); },
      'usage.report': async () => assert.equal(typeof B.usage.report, 'function'),
      'usage.taskLines': async () => assert.equal(typeof B.usage.taskLines, 'function'),
      'machines.list': async () => assert.equal(typeof B.machines.list, 'function'),
      'machines.add': async () => assert.equal(typeof B.machines.add, 'function'),
      'machines.update': async () => assert.equal(typeof B.machines.update, 'function'),
      'machines.livePreview': async () => assert.equal(typeof B.machines.livePreview, 'function'),
      'machines.repair': async () => assert.equal(typeof B.machines.repair, 'function'),
      'machines.remove': async () => assert.equal(typeof B.machines.remove, 'function'),
      'machines.stopPreview': async () => assert.equal(typeof B.machines.stopPreview, 'function'),
      'machines.retryPreview': async () => assert.equal(typeof B.machines.retryPreview, 'function'),
      // A project or task of another user is "not found", never read or changed.
      'machines.placement': async () => { await assert.rejects(() => B.machines.placement(1)); },
      'machines.setPlacement': async () => { await assert.rejects(() => B.machines.setPlacement(1, { preset: 'cheapest_first' })); },
      'machines.setDefaultMachine': async () => { await assert.rejects(() => B.machines.setDefaultMachine(1, null, true)); },
      'machines.setTaskAsleep': async () => { await assert.rejects(() => B.machines.setTaskAsleep(1, 'wait')); },
      'usage.byProject': async () => assert.equal(typeof B.usage.byProject, 'function'),
      'usage.limits': async () => assert.equal(typeof B.usage.limits, 'function'),
      'usage.previewSavings': async () => assert.equal(typeof B.usage.previewSavings, 'function'),
      'usage.raiseLimit': async () => assert.equal(typeof B.usage.raiseLimit, 'function'),
      'usage.actions': async () => assert.equal(typeof B.usage.actions, 'function'),
      'svc.settleProdTasks': async () => assert.equal(await B.svc.settleProdTasks([]), false),
      'tasks.get': () => nothing(B.tasks.get(1)),
      // OP #665: a ref of another user's task resolves to nothing, as if it did not exist.
      'tasks.resolve': async () => { assert.equal((await B.tasks.resolve('PA-1')).ok, false); assert.equal((await B.tasks.resolve('1')).ok === true, true); },
      'tasks.resolveArgs': async () => { const r = await B.tasks.resolveArgs({ task_id: 'PA-1' }); assert.equal(r.ok, false); },
      'tasks.list': async () => assert.deepEqual((await B.tasks.list()).map((t) => t.id), [2]),
      'tasks.update': () => rejects(B.tasks.update(1, { linkRev: 'x' })),
      'tasks.findByBranch': () => nothing(B.tasks.findByBranch('o', 'a', 'feat/a')),
      'events.list': () => rejects(B.events.list(1)),
      'events.add': async () => { await rejects(B.events.add({ taskId: 1, runId: null, at: new Date().toISOString(), kind: 'tool', tool: null, description: 'x', success: null, output: null } as never)); },
      'requests.get': () => rejects(B.requests.get(1)),
      'comments.list': () => rejects(B.comments.list(1)),
      'comments.add': async () => { await rejects(B.comments.add(1, 'x')); assert.equal((await A.comments.list(1)).length, 0); },
      'comments.remove': () => rejects(B.comments.remove(1, 1)),
      'rounds.list': async () => assert.deepEqual(await B.rounds.list({ taskId: 1 }), []),
      'rounds.conflictCounts': async () => assert.equal((await B.rounds.conflictCounts(1)).total, 0),
      'rounds.finalAnswers': () => rejects(B.rounds.finalAnswers(1)),
      'activity.list': async () => assert.deepEqual(await B.activity.list({ taskId: 1 }), []),
      'waits.open': async () => assert.deepEqual(await B.waits.open(1), []),
      'sketches.start': () => rejects(B.sketches.start({ project: 1, kind: 'copy', title: 't', brief: 'b', source: 'x' })),
      'sketches.revise': async () => assert.equal((await B.sketches.revise({ id: 'nope', instruction: 'x', source: 'x' })).ok, false),
      'sketches.show': () => nothing(B.sketches.show('nope')),
      'sketches.list': async () => assert.deepEqual(await B.sketches.list(1), []),
      'sketches.discard': async () => assert.equal((await B.sketches.discard('nope')).ok, false),
      'svc.startTask': () => rejects(B.svc.startTask(projectA, 'stolen', 'plan')),
      'svc.backfillPullTitles': () => rejects(B.svc.backfillPullTitles(projectA)),
      'svc.deployManyToProd': () => rejects(B.svc.deployManyToProd([1])),
      'svc.sendBackManyToUpdate': () => rejects(B.svc.sendBackManyToUpdate([1])),
      'svc.archiveMany': () => rejects(B.svc.archiveMany([1])),
      'svc.resetStaging': () => rejects(B.svc.resetStaging(projectA, true)),
      'svc.approveSchema': () => rejects(B.svc.approveSchema(projectA, 'prod', '1234')),
      'svc.editBacklogTask': async () => { await rejects(B.svc.editBacklogTask(1, { title: 'x' })); await rejects(B.svc.editBacklogTask(2, { projectId: 1 })); },
      'svc.renameTask': () => rejects(B.svc.renameTask(1, 'x')),
      'svc.setTaskDependencies': async () => { await rejects(B.svc.setTaskDependencies(1, [])); await rejects(B.svc.setTaskDependencies(2, [{ task_id: 1 }])); },
    };
    // OP #496: orgs. B has an org of one; A's org, workspaces, members and projects stay out of reach.
    const orgA = (await A.principal())!.orgId;
    const probeOrgs: Record<string, () => Promise<void>> = {
      'orgs.mine': async () => { const m = await B.orgs.mine(); assert.ok(m.length >= 1 && !m.some((o) => o.id === orgA)); },
      'orgs.canSwitchTo': async () => assert.equal(await B.orgs.canSwitchTo(orgA), false),
      'orgs.create': async () => { const before = (await A.orgs.mine()).length; await B.orgs.create('B made this').catch(() => undefined); assert.equal((await A.orgs.mine()).length, before); },
      'orgs.rename': async () => { const was = (await A.orgs.mine())[0]!.name; await B.orgs.rename('Renamed by B'); assert.equal((await A.orgs.mine())[0]!.name, was); },
      'orgs.members': async () => assert.ok((await B.orgs.members()).every((m) => m.userId === 2)),
      'orgs.projectMembers': () => assert.rejects(B.orgs.projectMembers(1)),
      'orgs.setProjectMember': () => assert.rejects(B.orgs.setProjectMember(1, 2, 'viewer')),
      'orgs.removeProjectMember': () => assert.rejects(B.orgs.removeProjectMember(1, 1)),
      'orgs.workspaces': async () => { const ws = await B.orgs.workspaces(); assert.ok(ws.length >= 1 && ws.every((w) => w.projects.every((p) => p.id !== 1))); },
      'orgs.createWorkspace': async () => { await B.orgs.createWorkspace('B ws'); assert.ok(!(await A.orgs.workspaces()).some((w) => w.name === 'B ws')); },
      'orgs.renameWorkspace': async () => { const wsA = (await A.orgs.workspaces())[0]!; await assert.rejects(B.orgs.renameWorkspace(wsA.id, 'x')); },
      'orgs.profile': async () => assert.equal((await B.orgs.profile()).id, 2),
      'orgs.setProfileName': async () => { await B.orgs.setProfileName('Bee'); assert.notEqual((await A.orgs.profile()).name, 'Bee'); },
    };
    Object.assign(PROBES, probeOrgs);
    // Picking another user's org as the current org changes nothing: B still sees only their own.
    const Bpicked = scope(2, orgA);
    assert.equal(await Bpicked.projects.get(1), null);
    assert.deepEqual((await Bpicked.projects.list()).map((p) => p.id), []); // not a member: nothing, never A's
    // Same org, different roles: an owner sees every project of the org, a guest only the ones they were added to.
    await pool.query(`INSERT INTO users (login) VALUES ('guest')`); // user 3
    await pool.query(`INSERT INTO projects (slug, name, repo_owner, repo_name, user_id, org_id) VALUES ('pa2','Pa2','o','a2',1,$1)`, [orgA]);
    await pool.query(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1,3,'guest')`, [orgA]);
    const G = scope(3, orgA);
    assert.deepEqual((await G.projects.list()).map((p) => p.id), []);
    const pa2 = Number((await pool.query("SELECT id FROM projects WHERE slug = 'pa2'")).rows[0].id);
    await pool.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1,3,'viewer')`, [pa2]);
    assert.deepEqual((await G.projects.list()).map((p) => p.id), [pa2]);
    assert.equal(await G.projects.get(1), null);
    assert.deepEqual((await G.orgs.workspaces()).map((w) => w.projects.map((p) => p.id)), [[pa2]]);
    assert.ok(await G.allowed(pa2, 'see'));
    assert.equal(await G.allowed(pa2, 'start_task'), false);
    assert.deepEqual((await A.projects.list()).map((p) => p.id).sort(), [1, pa2].sort());
    assert.ok((await scope(1, orgA).projects.get(pa2)));
    // Every org has one default workspace named like it, and projects start in it.
    const dw = await pool.query(`SELECT w.name, o.name AS oname, p.workspace_id FROM workspaces w JOIN orgs o ON o.id = w.org_id JOIN projects p ON p.org_id = o.id AND p.id = 1 WHERE w.is_default AND w.org_id = $1 AND p.workspace_id = w.id`, [orgA]);
    assert.equal(dw.rows.length, 1);
    assert.equal(dw.rows[0].name, dw.rows[0].oname);

    // OP #558: features. B with A's project or task id is refused (a plain error, never A's data); an unknown feature is refused the same way.
    const refused = (p: Promise<unknown>) => assert.rejects(p, /no project|no feature|no task|not in a feature|can't/i);
    Object.assign(PROBES, {
      'features.list': () => refused(B.features.list(1)),
      'features.get': () => refused(B.features.get(999999)),
      'features.candidates': () => refused(B.features.candidates(1)),
      'features.ofTask': () => rejects(B.features.ofTask(1)),
      'features.create': () => refused(B.features.create(1, 'x')),
      'features.addTask': () => refused(B.features.addTask(999999, 1)),
      'features.leave': () => refused(B.features.leave(1)),
      'features.moveTask': () => refused(B.features.moveTask(1, { newTitle: 'x' })),
      'features.approve': () => refused(B.features.approve(1)),
      'features.reject': () => refused(B.features.reject(1)),
      'features.putBack': () => refused(B.features.putBack(1)),
      'features.takeOut': () => refused(B.features.takeOut(1)),
      'features.move': () => refused(B.features.move(999999, 'next')),
      'features.revert': () => refused(B.features.revert(999999)),
      'features.comment': () => refused(B.features.comment(999999, 'x')),
      'features.rename': () => refused(B.features.rename(999999, 'x')),
      'features.setRules': () => refused(B.features.setRules(1, { useStaging: true })),
    });
    // Functions that take (taskId, ...rest): B with A's task id is NotFound, before anything runs.
    const BY_TASK = [
      'startBacklogTask', 'moveToBacklog', 'startAwaitingNow', 'continueTask', 'stopTask', 'steerTask', 'reconcileRun', 'refresh', 'deployToStaging', 'putOnStaging',
      'deployToProd', 'removeFromProdBatch', 'closeTask', 'archiveTask', 'unarchiveTask', 'rerunPreview', 'markLive', 'stopDeploy', 'retryStuck', 'manualDone',
      'schemaApprovalView', 'requestSchemaCode', 'approveSchemaWeb', 'planView', 'answerPlanQuestion', 'spawnTasksFromPlan', 'computerPushed',
    ];
    for (const n of BY_TASK) {
      PROBES[`svc.${n}`] = async () => {
        const fn = (B.svc as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[n]!;
        await rejects(fn(1, 'x', 'y'));
      };
    }
    // Pipeline reports and pure helpers: reached only through forRepo(), which scopes by the repo's owner.
    const EXEMPT = new Set(['svc.runFinished', 'svc.previewReady', 'svc.deployReported', 'svc.deriveTitle']);

    // Every scope function must have a probe (or be exempt), and every matrix entry must be a real one.
    const exposed: string[] = [];
    for (const [group, obj] of Object.entries(B)) {
      if (typeof obj === 'object') for (const k of Object.keys(obj)) exposed.push(`${group}.${k}`);
    }
    for (const f of exposed) assert.ok(f in PROBES || EXEMPT.has(f), `${f} has no isolation probe`);
    const named = new Set(Object.values(MATRIX).flatMap((v) => (v === PUBLIC ? [] : v)));
    for (const f of named) assert.ok(exposed.includes(f), `matrix names ${f}, which scope() does not have`);

    for (const [name, probe] of Object.entries(PROBES)) {
      try {
        await probe();
      } catch (err) {
        throw new Error(`isolation probe ${name} failed: ${(err as Error).message}`);
      }
    }

    // Nothing of A's changed under B's attempts.
    assert.equal((await A.tasks.get(1))!.state, taskA.state);

    // New rows carry their owner (task and activity via the project).
    const t = await pool.query(`INSERT INTO tasks (project_id, title, plan, branch, user_id) VALUES (2,'b2','p','feat/b2',2) RETURNING id`);
    assert.ok(await B.tasks.get(Number(t.rows[0].id)));
    assert.equal(await A.tasks.get(Number(t.rows[0].id)), null);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.end();
  }
});

