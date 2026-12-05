// One way to name a GitHub Actions run (OP #754). Every run OpenPocket starts, or that a workflow it manages
// names itself, reads  <kind> · <human ref> · <title>  so the Actions page can be scanned:
//
//   Task OP-711 · One-off SQL to clear legacy features
//   Task OP-711 · follow-up · One-off SQL to clear legacy features
//   Feature OP-F74 · More feature board updates
//   Going live · Feature OP-F74 · More feature board updates · to main
//   Prod deploy · Feature OP-F74 · More feature board updates
//
// Pure. The same shape is built here for runs OpenPocket dispatches (the coding run) and as an Actions expression
// (`deployRunName`) for the deploy workflows, whose runs are named from the PR title or merge subject that carry the
// same labels (`featureLabel`, `featureTitle`).

const SEP = ' · ';

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** "Task OP-711 · title", or "Task OP-711 · follow-up · title". */
export function taskRunName(ref: string, title: string, opts: { followUp?: boolean } = {}): string {
  return [`Task ${ref}`, ...(opts.followUp ? ['follow-up'] : []), clean(title)].join(SEP);
}

/** "Feature OP-F74 · title": the feature's own runs (checks, preview on its branch). Also the PR title and merge subject. */
export const featureTitle = (ref: string, title: string): string => `Feature ${ref}${SEP}${clean(title)}`;

/** "Feature OP-F74 · title · to main": the merge subject of a feature going out. */
export const featureMergeSubject = (ref: string, title: string, target: string): string => `${featureTitle(ref, title)}${SEP}to ${target}`;

/** "Going live · Feature OP-F74 · title · to main". */
export const goingLiveName = (ref: string, title: string, target: string): string => `Going live${SEP}${featureMergeSubject(ref, title, target)}`;

/** "Prod deploy · Feature OP-F74 · title". */
export const prodDeployName = (label: string): string => `Prod deploy${SEP}${label}`;

/** Does a run's display title belong to this task ref? (Names from `taskRunName`, any follow-up form.) */
export const runIsTaskRef = (displayTitle: string, ref: string | null | undefined): boolean =>
  !!ref && (displayTitle.startsWith(`Task ${ref}${SEP}`) || displayTitle === `Task ${ref}`);

// The Actions expression for the deploy workflows (OpenPocket's own and the app template). A run is named from what it
// is about: a PR title (`OpenPocket #n: …` for a task, `Feature OP-F74 · …` for a feature) or the commit message on a push.
export function deployRunName(): string {
  const pr = 'github.event.pull_request.title';
  const msg = 'github.event.head_commit.message';
  const isFeaturePr = `startsWith(${pr}, 'Feature ')`;
  const isFeatureMsg = `startsWith(${msg}, 'Feature ')`;
  const taskPr = `contains(${pr}, 'OpenPocket #')`;
  const taskMsg = `contains(${msg}, 'OpenPocket #')`;
  const pull = `github.event_name == 'pull_request'`;
  const push = `github.event_name == 'push'`;
  // What a pull-request run does, said once for every workflow: it builds a preview only for a PR carrying the op-preview
  // label (previewrule.ts: the label is the task's preview setting, and the pipeline's `visual` job follows it); a closed PR
  // is Cleanup; everything else (review, workflow, planning, diagnosis, database, docs, no label) only runs the checks.
  const verb = `github.event.action == 'closed' && 'Cleanup' || contains(github.event.pull_request.labels.*.name, 'op-preview') && 'Preview' || 'Checks'`;
  const where = `github.ref_name == 'main' && 'Prod deploy' || github.ref_name == 'staging' && 'Staging deploy' || 'Deploy'`;
  return (
    `\${{ ${pull} && ${isFeaturePr} && format('{0} · {1}', ${verb}, ${pr}) ` +
    `|| ${pull} && ${taskPr} && format('{0} · {1}', ${verb}, ${pr}) ` +
    `|| ${push} && ${isFeatureMsg} && format('{0}{1}', github.ref_name == 'main' && 'Going live · ' || '', ${msg}) ` +
    `|| ${push} && ${taskMsg} && format('{0} · {1}', ${where}, ${msg}) ` +
    `|| ${pull} && ${pr} ` +
    `|| ${push} && ${msg} ` +
    `|| github.workflow }}`
  );
}

/** The expression older versions of OpenPocket wrote; an app that still has exactly it gets the new one. */
export const PREVIOUS_DEPLOY_RUN_NAME =
  `\${{ github.event_name == 'pull_request' && contains(github.event.pull_request.title, 'OpenPocket #') && format('{0} · {1}', github.event.action == 'closed' && 'Cleanup' || 'Preview', github.event.pull_request.title) ` +
  `|| github.event_name == 'push' && contains(github.event.head_commit.message, 'OpenPocket #') && format('{0} · {1}', github.ref_name == 'main' && 'Deploy prod' || github.ref_name == 'staging' && 'Deploy staging' || 'Deploy', github.event.head_commit.message) ` +
  `|| github.event_name == 'pull_request' && github.event.pull_request.title ` +
  `|| github.event_name == 'push' && github.event.head_commit.message ` +
  `|| github.workflow }}`;
