// The one table of what each MCP tool does to data (OP #782). `build` in mcp.ts reads it and gives every tool its
// standard annotations (readOnlyHint, destructiveHint), so clients can skip the approval prompt for reads.
// A tool without an entry here fails mcptoolkinds.test.ts: new tools cannot ship without one.
export type ToolKind = 'read' | 'write' | 'destructive';

export const TOOL_KINDS: Record<string, ToolKind> = {
  // Only reads.
  usage_summary: 'read', list_machines: 'read', list_projects: 'read', get_autopilot: 'read', list_autopilot_templates: 'read',
  check_project_contract: 'read', task_status: 'read', task_details: 'read', list_tasks: 'read', list_features: 'read',
  read_file: 'read', show_sketch: 'read', list_sketches: 'read',
  // Delete, close, archive, merge, deploy, revert, pause or discard.
  delete_my_account: 'destructive', delete_autopilot_template: 'destructive', disable_machine: 'destructive', close_task: 'destructive',
  archive_task: 'destructive', close_untracked_pull_request: 'destructive', stop_task: 'destructive', deploy_to_staging: 'destructive',
  put_on_staging: 'destructive', deploy_to_prod: 'destructive', deploy_tasks_to_prod: 'destructive', approve_into_feature: 'destructive',
  remove_task_from_feature: 'destructive', revert_feature: 'destructive', reset_staging_data: 'destructive', discard_sketch: 'destructive',
  approve_database_change: 'destructive', move_project_to_repository: 'destructive',
  // Changes data, nothing is lost.
  add_machine: 'write', set_machine_projects: 'write', set_project_placement: 'write', enable_enhanced_security: 'write', set_auto_deploy: 'write',
  set_autopilot: 'write', save_autopilot_template: 'write', apply_autopilot_template: 'write', set_extra_secrets: 'write', set_preview_type: 'write',
  add_project: 'write', enable_preview_login: 'write', enable_screenshots: 'write', start_task: 'write', turn_diagnosis_into_task: 'write',
  set_task_kind: 'write', start_backlog_task: 'write', set_auto_wait: 'write', release_prod_lock: 'write', set_task_exclusive: 'write',
  start_awaiting_task: 'write', schedule_task: 'write', continue_task: 'write', track_pull_request: 'write', goes_live_with: 'write',
  retry_stuck_task: 'write', mark_task_live: 'write', unarchive_task: 'write', steer_task: 'write', rename_task: 'write', add_task_comment: 'write',
  rerun_preview: 'write', set_checks_mode: 'write', answer_preview_start_failure: 'write', answer_preview_machine_offline: 'write',
  set_task_preview: 'write', create_feature: 'write', add_task_to_feature: 'write', reject_from_feature: 'write', move_feature: 'write',
  rename_feature: 'write', comment_on_feature: 'write', set_project_checks_mode: 'write', set_project_rules: 'write', set_project_train: 'write',
  run_full_check: 'write', rerun_failed_checks: 'write', manual_step_done: 'write', answer_plan_question: 'write', plan_to_tasks: 'write',
  answer_database_prompt: 'write', cancel_send_after: 'write', cancel_deploy_after: 'write', start_sketch: 'write', revise_sketch: 'write',
  keep_sketch: 'write', make_sketch_real: 'write',
};

export function toolAnnotations(name: string): { readOnlyHint: boolean; destructiveHint?: boolean } {
  const kind = TOOL_KINDS[name];
  if (!kind) throw new Error(`MCP tool "${name}" has no entry in TOOL_KINDS (mcptoolkinds.ts)`);
  return kind === 'read' ? { readOnlyHint: true } : { readOnlyHint: false, destructiveHint: kind === 'destructive' };
}
